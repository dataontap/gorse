import { Router } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { requireOwner } from "./middleware/auth";
import { clearProjectSimulationDemoData, getProjectSimulationDemoStatus } from "./demo-data-service";
import {
  simulationClearSchema,
  simulationResumeSchema,
  simulationStartRealSchema,
  simulationStartSchema,
} from "@shared/migration-simulation";
import {
  MigrationSimulationError,
  listSimulationCatalogOptions,
  readSimulationCanonicalSourcePage,
  readSimulationMembersPage,
  readServerSimulationCapacity,
  resumeMigrationSimulation,
  startMigrationSimulation,
} from "./migration/simulation";

type Query = (text: string, values?: readonly unknown[]) => Promise<{ rows: Array<Record<string, any>>; rowCount?: number | null }>;
export type MigrationSimulationRouterOptions = { query?: Query };
const uuid = z.string().uuid();

function defaultQuery(text: string, values?: readonly unknown[]) {
  return sessionPool.query(text, values as any);
}

function failure(res: any, error: unknown) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: "Invalid simulation request", code: "SIMULATION_REQUEST_INVALID" });
  }
  if (error instanceof MigrationSimulationError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  // Database/source details can contain controlled project metadata.
  return res.status(500).json({ error: "Synthetic migration simulation is unavailable", code: "SIMULATION_UNAVAILABLE" });
}

/**
 * Separate Owner route factory. In addition to the effective-role middleware,
 * every request confirms the current DB role/enabled state to prevent a stale
 * session from queuing or clearing durable population work.
 */
export function createMigrationSimulationRouter(options: MigrationSimulationRouterOptions = {}) {
  const router = Router();
  const query = options.query ?? defaultQuery;
  router.use(requireOwner);
  router.use(async (req, res, next) => {
    try {
      const actorId = String(req.user?.id || "");
      const current = await query(
        `SELECT id FROM users WHERE id=$1 AND role='owner' AND enabled IS DISTINCT FROM false LIMIT 1`,
        [actorId],
      );
      if (!actorId || !current.rows[0]) {
        return res.status(403).json({ error: "Owner access required", code: "OWNER_ACCESS_REQUIRED" });
      }
      res.set({ "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" });
      next();
    } catch (error) {
      failure(res, error);
    }
  });

  router.get("/projects/:projectId/simulation", async (req, res) => {
    try {
      res.json(await getProjectSimulationDemoStatus(uuid.parse(req.params.projectId)));
    } catch (error) { failure(res, error); }
  });

  router.get("/projects/:projectId/simulation/catalog-options", async (req, res) => {
    try {
      const selected = z.object({
        revisionId: z.union([uuid, z.array(uuid).min(1).max(20)]).optional(),
      }).strict().parse(req.query).revisionId;
      const ids = selected === undefined ? undefined : Array.isArray(selected) ? selected : [selected];
      res.json({
        options: await listSimulationCatalogOptions(uuid.parse(req.params.projectId), ids),
        readOnly: true,
        note: "Catalog selections are pinned source-plan provenance only; no BOSS/Kloudville target mapping or approval is asserted.",
      });
    } catch (error) { failure(res, error); }
  });

  router.get("/projects/:projectId/simulation/capacity", async (_req, res) => {
    try { res.json(await readServerSimulationCapacity()); } catch (error) { failure(res, error); }
  });

  router.post("/projects/:projectId/simulation/generate", async (req, res) => {
    try {
      const body = simulationStartSchema.parse(req.body);
      const result = await startMigrationSimulation({
        projectId: uuid.parse(req.params.projectId),
        actorId: req.user!.id,
        ...body,
      });
      res.status(result.reused ? 200 : 202).json(result);
    } catch (error) { failure(res, error); }
  });

  router.post("/projects/:projectId/simulation/resume", async (req, res) => {
    try {
      const body = simulationResumeSchema.parse(req.body);
      res.status(202).json(await resumeMigrationSimulation({
        projectId: uuid.parse(req.params.projectId), actorId: req.user!.id, ...body,
      }));
    } catch (error) { failure(res, error); }
  });

  router.post("/projects/:projectId/simulation/clear-and-start-real", async (req, res) => {
    try {
      const body = simulationClearSchema.parse(req.body);
      const result = await clearProjectSimulationDemoData({
        projectId: uuid.parse(req.params.projectId), actorId: req.user!.id, ...body,
      });
      res.status(202).json({
        ...result,
        retained: "An immutable synthetic summary archive is retained; no source users, lines, accounts, active progress, watermark, evidence, or approval carries into the real run.",
      });
    } catch (error) { failure(res, error); }
  });
  router.post("/projects/:projectId/simulation/start-real", async (req, res) => {
    try {
      const body = simulationStartRealSchema.parse(req.body);
      const result = await clearProjectSimulationDemoData({
        projectId: uuid.parse(req.params.projectId), actorId: req.user!.id,
        confirmation: body.confirmation, confirmProjectId: body.confirmProjectId,
        expectedFence: body.expectedFence, expectedRunId: body.runId,
      });
      res.status(202).json({ ...result, synthetic: true, liveWritesEnabled: false });
    } catch (error) { failure(res, error); }
  });

  // This owner-only, compact source page is a bridge/inspection seam. It does
  // not create a canonical watermark; engine integration must ingest every
  // returned user through accepted canonical records and then acknowledge it.
  router.get("/projects/:projectId/simulation/runs/:runId/source-users", async (req, res) => {
    try {
      const queryInput = z.object({
        afterUserNumber: z.coerce.number().int().nonnegative().optional(),
        limit: z.coerce.number().int().min(1).max(1_000).default(100),
      }).strict().parse(req.query);
      res.json({
        ...(await readSimulationCanonicalSourcePage({
          projectId: uuid.parse(req.params.projectId), runId: uuid.parse(req.params.runId), ...queryInput,
        })),
        synthetic: true,
        authority: "owner_read_only_source_bridge",
        liveWritesEnabled: false,
      });
    } catch (error) { failure(res, error); }
  });
  router.get("/projects/:projectId/simulation/members", async (req, res) => {
    try {
      const input = z.object({
        scope: z.enum(["user", "account", "line"]).default("user"),
        after: z.string().trim().min(1).max(300).optional(),
        limit: z.coerce.number().int().min(1).max(1_000).default(100),
      }).strict().parse(req.query);
      res.json({
        ...(await readSimulationMembersPage({ projectId: uuid.parse(req.params.projectId), ...input })),
        synthetic: true, authority: "owner_read_only_source_inspection", liveWritesEnabled: false,
      });
    } catch (error) { failure(res, error); }
  });
  return router;
}

export const migrationSimulationRouter = createMigrationSimulationRouter();
export const migrationSimulationRouteInternals = { failure };
