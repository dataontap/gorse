import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getEffectiveRole, requireOwner } from "./middleware/auth";
import {
  collectMigrationProjectReport,
  MigrationReportSnapshotError,
  type MigrationProjectReport,
  type MigrationReportReadClient,
  type MigrationReportSnapshotDependencies,
} from "./migration/report-snapshot";
import { renderMigrationProjectReport } from "./migration/report-pdf";
import { migrationWorkspaceEnabled } from "./migration/engine";
import { sessionPool } from "@shared/db";

export type MigrationProjectReportRenderer = (report: MigrationProjectReport) => Promise<Buffer>;

async function defaultResolvePrincipal(session: any): Promise<string | undefined> {
  const { resolveSessionPrincipal } = await import("./clerk-auth");
  return resolveSessionPrincipal(session);
}

export interface MigrationReportsRouterOptions {
  collect?: (
    projectId: string,
    dependencies?: MigrationReportSnapshotDependencies,
  ) => Promise<MigrationProjectReport>;
  render?: MigrationProjectReportRenderer;
  query?: (
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rows: Array<Record<string, any>>; rowCount?: number | null }>;
  connect?: () => Promise<MigrationReportReadClient>;
  now?: () => Date;
  /** Resolve the stored session's bound principal (defaults to the Clerk binding). */
  resolvePrincipal?: (session: any) => Promise<string | undefined>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_REPORT_WINDOW_MS = 60_000;
const DEFAULT_REPORT_RATE_LIMIT = 5;
const DEFAULT_GLOBAL_CONCURRENCY = 2;
const DEFAULT_OWNER_CONCURRENCY = 1;

type SlotState = { active: number; requests: number[] };
const ownerSlots = new Map<string, SlotState>();
let globalActive = 0;

function envInteger(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function migrationReportLimits() {
  return {
    windowMs: envInteger("MIGRATION_REPORT_RATE_WINDOW_MS", DEFAULT_REPORT_WINDOW_MS, 1_000, 3_600_000),
    requests: envInteger("MIGRATION_REPORT_RATE_LIMIT", DEFAULT_REPORT_RATE_LIMIT, 1, 100),
    global: envInteger("MIGRATION_REPORT_GLOBAL_CONCURRENCY", DEFAULT_GLOBAL_CONCURRENCY, 1, 32),
    owner: envInteger("MIGRATION_REPORT_OWNER_CONCURRENCY", DEFAULT_OWNER_CONCURRENCY, 1, 8),
    durationMs: envInteger("MIGRATION_REPORT_MAX_DURATION_MS", 45_000, 1_000, 90_000),
    statementTimeoutMs: envInteger("MIGRATION_REPORT_STATEMENT_TIMEOUT_MS", 5_000, 250, 15_000),
  };
}

function migrationReportError(
  message: string,
  status: number,
  code: string,
): MigrationReportSnapshotError {
  return new MigrationReportSnapshotError(message, status, code);
}

function sendFailure(res: Response, error: unknown) {
  if (error instanceof MigrationReportSnapshotError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  // Never log or return the renderer/database error: it can include body data,
  // private source information, SQL, or filesystem details.
  return res.status(500).json({
    error: "Migration project report could not be generated",
    code: "MIGRATION_REPORT_FAILED",
  });
}

function projectIdFrom(req: Request): string {
  const projectId = String(req.params.projectId || "");
  if (!UUID_RE.test(projectId)) {
    throw migrationReportError("Migration project not found", 404, "PROJECT_NOT_FOUND");
  }
  return projectId;
}

function ownerState(ownerId: string): SlotState {
  const existing = ownerSlots.get(ownerId);
  if (existing) return existing;
  const created = { active: 0, requests: [] };
  ownerSlots.set(ownerId, created);
  return created;
}

function acquireGenerationSlot(ownerId: string): () => void {
  const limits = migrationReportLimits();
  const now = Date.now();
  for (const [id, entry] of ownerSlots) {
    if (entry.active === 0 && entry.requests.every((at) => now - at >= limits.windowMs)) ownerSlots.delete(id);
  }
  const state = ownerState(ownerId);
  state.requests = state.requests.filter((at) => now - at < limits.windowMs);
  if (state.requests.length >= limits.requests) {
    throw migrationReportError(
      "Report generation rate limit reached; try again later",
      429,
      "MIGRATION_REPORT_RATE_LIMITED",
    );
  }
  if (state.active >= limits.owner || globalActive >= limits.global) {
    throw migrationReportError(
      "Report generation capacity is busy; try again later",
      429,
      "MIGRATION_REPORT_BUSY",
    );
  }
  state.requests.push(now);
  state.active++;
  globalActive++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.active = Math.max(0, state.active - 1);
    globalActive = Math.max(0, globalActive - 1);
    if (state.active === 0 && state.requests.length === 0) ownerSlots.delete(ownerId);
  };
}

async function withDuration<T>(operation: Promise<T>, durationMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(
      migrationReportError("Report generation timed out", 503, "MIGRATION_REPORT_TIMEOUT"),
    ), durationMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function currentOwner(query: NonNullable<MigrationReportsRouterOptions["query"]>, ownerId: string) {
  const result = await query(
    `SELECT id,role,enabled
       FROM users
      WHERE id=$1 AND role='owner' AND enabled IS DISTINCT FROM false
      LIMIT 1`,
    [ownerId],
  );
  return !!result.rows[0];
}

async function auditReport(
  query: NonNullable<MigrationReportsRouterOptions["query"]>,
  projectId: string,
  actorId: string,
  eventType: "report_generated" | "report_response_prepared",
  details: Record<string, unknown>,
) {
  // This is the only write associated with generation. Details are bounded
  // metadata and never include the report body or request body.
  await query(
    `INSERT INTO migration_audit_events (id,project_id,actor_id,event_type,details)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [randomUUID(), projectId, actorId, eventType, JSON.stringify(details)],
  );
}

function defaultQuery(
  text: string,
  values?: readonly unknown[],
): Promise<{ rows: Array<Record<string, any>>; rowCount?: number | null }> {
  return sessionPool.query(text, values as any);
}

/**
 * Owner-only on-demand report endpoint. The factory is exported so tests can
 * provide a real Express harness with fixture-bound collection and renderer
 * dependencies without replacing global database or PDF modules.
 */
export function createMigrationReportsRouter(options: MigrationReportsRouterOptions = {}) {
  const router = Router();
  const collect = options.collect ?? collectMigrationProjectReport;
  const render = options.render ?? renderMigrationProjectReport;
  const query = options.query ?? defaultQuery;
  const connect = options.connect;
  const now = options.now ?? (() => new Date());
  const resolvePrincipal = options.resolvePrincipal ?? defaultResolvePrincipal;

  // Keep this local as well as the parent migration router's gate: the
  // exported router is intentionally safe when mounted in a test or another
  // owner-only composition point.
  router.use(requireOwner);
  router.use((_req, res, next) => {
    res.set({ "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" });
    next();
  });

  router.post("/projects/:projectId/report.pdf", async (req, res) => {
    const ownerId = String(req.user?.id || "");
    let release: (() => void) | undefined;
    let generation: Promise<{ report: MigrationProjectReport; pdf: Buffer }> | undefined;
    let projectId = "";
    try {
      if (!migrationWorkspaceEnabled()) {
        return res.status(503).json({
          error: "Migration workspace is disabled",
          code: "MIGRATION_DISABLED",
        });
      }
      projectId = projectIdFrom(req);
      if (!ownerId) {
        throw migrationReportError("Owner identity is required", 403, "OWNER_IDENTITY_REQUIRED");
      }
      // This check is deliberately made against the database, not just the
      // session role, so a disabled/downgraded owner cannot receive a PDF from
      // a stale authenticated session.
      if (!(await currentOwner(query, ownerId))) {
        throw migrationReportError("Owner access required", 403, "OWNER_ACCESS_REQUIRED");
      }
      release = acquireGenerationSlot(ownerId);
      const startedAt = now().getTime();
      const startedClock = Date.now();
      const limits = migrationReportLimits();
      // Keep the slot until underlying work actually settles, even when the
      // HTTP deadline expires. Promise.race alone does not cancel DB/render work.
      generation = (async () => {
        const report = await collect(projectId, {
          connect,
          statementTimeoutMs: limits.statementTimeoutMs,
          now,
        });
        if (Date.now() - startedClock >= limits.durationMs || res.destroyed) {
          throw migrationReportError("Report generation timed out", 503, "MIGRATION_REPORT_TIMEOUT");
        }
        const pdf = await render(report);
        return { report, pdf };
      })();
      const { report, pdf } = await withDuration(generation, limits.durationMs);

      // Re-check immediately before auditing/sending: rendering can be
      // user-visible work and the role may have changed during that interval.
      if (typeof req.session?.reload === "function") {
        await new Promise<void>((resolve, reject) => req.session.reload((error) => {
          if (error) reject(migrationReportError("Owner session has expired", 403, "OWNER_ACCESS_REQUIRED"));
          else resolve();
        }));
        const principal = await resolvePrincipal(req.session);
        if (!principal || principal !== ownerId) {
          throw migrationReportError("Owner access required", 403, "OWNER_ACCESS_REQUIRED");
        }
      }
      if (!req.isAuthenticated() || getEffectiveRole(req) !== "owner" || !migrationWorkspaceEnabled()) {
        throw migrationReportError("Owner access required", 403, "OWNER_ACCESS_REQUIRED");
      }
      if (!(await currentOwner(query, ownerId))) {
        throw migrationReportError("Owner access required", 403, "OWNER_ACCESS_REQUIRED");
      }
      if (!Buffer.isBuffer(pdf) || pdf.subarray(0, 5).toString() !== "%PDF-" || pdf.length > 10 * 1024 * 1024) {
        throw migrationReportError("Report renderer returned no PDF", 500, "MIGRATION_REPORT_RENDER_FAILED");
      }
      const durationMs = Math.max(0, now().getTime() - startedAt);
      const metadata = {
        reportId: report.reportId,
        templateVersion: report.templateVersion,
        sectionCount: report.sections.length,
        durationMs,
      };
      await auditReport(query, projectId, ownerId, "report_generated", metadata);
      // This records preparation, not receipt: HTTP cannot prove the Owner
      // saved the file, and a connection may close after headers are written.
      await auditReport(query, projectId, ownerId, "report_response_prepared", {
        reportId: report.reportId,
        templateVersion: report.templateVersion,
        contentType: "application/pdf",
      });

      const timestamp = report.generatedAt.replace(/[^0-9]/g, "").slice(0, 14) || "report";
      const filename = `migration-report-${projectId.slice(0, 8)}-${timestamp}.pdf`;
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(pdf.length),
      });
      return res.status(200).send(pdf);
    } catch (error) {
      return sendFailure(res, error);
    } finally {
      if (generation && release) {
        const releaseSlot = release;
        void generation.then(releaseSlot, releaseSlot);
      } else release?.();
    }
  });

  return router;
}

export const migrationReportsRouter = createMigrationReportsRouter();

export const migrationReportRouteInternals = {
  acquireGenerationSlot,
  currentOwner,
  auditReport,
  withDuration,
};
