/**
 * Walkthrough capture console routes (Task #766).
 *
 * Owner/Admin-only management of the walkthrough scenario catalog and its
 * capture runs. All routes live under /api/admin/walkthroughs, which is
 * included in the sensitive request-log filter (server/index.ts) per the
 * media-endpoint convention.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { walkthroughScenarioValidationSchema } from "@shared/schema";
import { requireAuth, requireAdmin } from "./middleware/auth";
import { recorderAvailability } from "./walkthrough-jobs";
import {
  createWalkthroughScenario,
  listWalkthroughScenarios,
  previewWalkthroughArticle,
  proposeWalkthrough,
  queueWalkthroughCapture,
  retryWalkthroughCapture,
  saveCanonicalWalkthroughDraft,
  validateWalkthroughProposal,
  WalkthroughLifecycleError,
} from "./walkthrough-lifecycle";
import * as storage from "./storage";

export const walkthroughsRouter = Router();
walkthroughsRouter.use(requireAuth, requireAdmin);

function userId(req: Request): string | null {
  const id = (req.user as any)?.id;
  return id ? String(id) : null;
}

function describeZodError(error: z.ZodError) {
  return error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
}

const scenarioCols = `
  id, slug, title, description, role, feature_area AS "featureArea",
  steps, sort_order AS "sortOrder", is_active AS "isActive",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
`;

const runCols = `
  id, scenario_id AS "scenarioId", version, status, error_message AS "errorMessage",
  superseded, video_asset_id AS "videoAssetId",
  screenshot_asset_ids AS "screenshotAssetIds", cms_asset_ids AS "cmsAssetIds",
  routes, app_version AS "appVersion", demo_email AS "demoEmail",
  requested_by_user_id AS "requestedByUserId",
  started_at::text AS "startedAt", finished_at::text AS "finishedAt",
  created_at::text AS "createdAt"
`;

// Gate status for the console banner.
walkthroughsRouter.get("/availability", async (_req, res, next) => {
  try { res.json(await recorderAvailability()); } catch (e) { next(e); }
});

// List scenarios with their latest run summary.
walkthroughsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    res.json(await listWalkthroughScenarios());
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to list scenarios" });
  }
});

walkthroughsRouter.post("/", async (req: Request, res: Response) => {
  try {
    const body = walkthroughScenarioValidationSchema.parse(req.body);
    const r = await sessionPool.query(
      `INSERT INTO walkthrough_scenarios
         (slug, title, description, role, feature_area, steps, sort_order, is_active, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       RETURNING ${scenarioCols}`,
      [
        body.slug, body.title, body.description ?? null, body.role, body.featureArea,
        JSON.stringify(body.steps), body.sortOrder, body.isActive, userId(req),
      ],
    );
    res.status(201).json(r.rows[0]);
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ message: describeZodError(err) });
    }
    if (err?.code === "23505") {
      return res.status(409).json({ message: "A scenario with that slug already exists" });
    }
    res.status(500).json({ message: err?.message || "Failed to create scenario" });
  }
});

walkthroughsRouter.patch("/:id", async (req: Request, res: Response) => {
  try {
    const body = walkthroughScenarioValidationSchema.partial().parse(req.body);
    const sets: string[] = [`updated_at = NOW()`];
    const params: any[] = [req.params.id];
    const push = (col: string, val: any, cast = "") => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (body.slug !== undefined) push("slug", body.slug);
    if (body.title !== undefined) push("title", body.title);
    if (body.description !== undefined) push("description", body.description);
    if (body.role !== undefined) push("role", body.role);
    if (body.featureArea !== undefined) push("feature_area", body.featureArea);
    if (body.steps !== undefined) push("steps", JSON.stringify(body.steps), "::jsonb");
    if (body.sortOrder !== undefined) push("sort_order", body.sortOrder);
    if (body.isActive !== undefined) push("is_active", body.isActive);
    const r = await sessionPool.query(
      `UPDATE walkthrough_scenarios SET ${sets.join(", ")} WHERE id = $1 RETURNING ${scenarioCols}`,
      params,
    );
    if (r.rows.length === 0) return res.status(404).json({ message: "Scenario not found" });
    res.json(r.rows[0]);
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ message: describeZodError(err) });
    }
    if (err?.code === "23505") {
      return res.status(409).json({ message: "A scenario with that slug already exists" });
    }
    res.status(500).json({ message: err?.message || "Failed to update scenario" });
  }
});

// Trigger a capture run.
walkthroughsRouter.post("/:id/capture", async (req: Request, res: Response) => {
  try {
    const key = req.get("Idempotency-Key");
    if (!key || !z.string().uuid().safeParse(key).success) return res.status(400).json({ message: "A UUID Idempotency-Key is required for each new capture request." });
    const queued = await queueWalkthroughCapture(req.params.id, userId(req), key);
    const r = await sessionPool.query(`SELECT ${runCols} FROM walkthrough_runs WHERE id = $1`, [queued.runId]);
    res.status(202).json(r.rows[0] ?? { id: queued.runId, status: "queued" });
  } catch (err: any) {
    res.status(err instanceof WalkthroughLifecycleError ? err.status : 500)
      .json({ message: err?.message || "Failed to queue capture" });
  }
});

// Run history for a scenario (newest first).
walkthroughsRouter.get("/:id/runs", async (req: Request, res: Response) => {
  try {
    const r = await sessionPool.query(
      `SELECT ${runCols} FROM walkthrough_runs
        WHERE scenario_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to list runs" });
  }
});

walkthroughsRouter.get("/runs/:runId", async (req: Request, res: Response) => {
  try {
    const r = await sessionPool.query(
      `SELECT ${runCols} FROM walkthrough_runs WHERE id = $1`,
      [req.params.runId],
    );
    if (r.rows.length === 0) return res.status(404).json({ message: "Run not found" });
    res.json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to fetch run" });
  }
});

// Retry: only failed runs; enqueues a fresh run for the same scenario.
walkthroughsRouter.post("/runs/:runId/retry", async (req: Request, res: Response) => {
  try {
    const queued = await retryWalkthroughCapture(req.params.runId, userId(req));
    const nr = await sessionPool.query(`SELECT ${runCols} FROM walkthrough_runs WHERE id = $1`, [queued.runId]);
    res.status(202).json(nr.rows[0] ?? { id: queued.runId, status: "queued" });
  } catch (err: any) {
    res.status(err instanceof WalkthroughLifecycleError ? err.status : 500)
      .json({ message: err?.message || "Failed to retry capture" });
  }
});

// ---------------------------------------------------------------------------
// Task #767: generate KB articles from capture runs
// ---------------------------------------------------------------------------

async function logArticleGeneration(
  req: Request,
  articleId: string,
  action: "create" | "update",
  meta: Record<string, any>,
) {
  const user = req.user as any;
  if (!user) return;
  try {
    await storage.createCmsAuditLog({
      entityType: "article",
      entityId: articleId,
      action,
      actorId: String(user.id),
      actorName: user.name || user.email,
      actorRole: user.role,
      metadata: { ...meta, endpoint: req.originalUrl, method: req.method },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    } as any);
  } catch (err: any) {
    console.warn("[walkthroughs] article audit log failed:", err?.message ?? err);
  }
}

/**
 * Preview: compose a draft article (AI prose + embedded media) for a ready
 * run WITHOUT saving anything. The client shows this in an editable preview.
 * Pass { skipAi: true } to compose deterministic caption-based prose (used by
 * automated checks; the UI always uses AI).
 */
walkthroughsRouter.post("/runs/:runId/article/preview", async (req: Request, res: Response) => {
  try {
    res.json(await previewWalkthroughArticle(req.params.runId, req.body?.skipAi === true));
  } catch (err: any) {
    res.status(err?.status || 502).json({ message: err?.message || "Failed to compose article draft" });
  }
});

/**
 * Save the (possibly user-edited) draft as a CMS article. If an article is
 * already linked to this scenario, it is UPDATED instead — the existing CMS
 * versioning records a new version and keeps history. Always lands as a
 * draft; publish goes through the normal review workflow.
 */
walkthroughsRouter.post("/runs/:runId/article", async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const saved = await saveCanonicalWalkthroughDraft(req.params.runId, body, userId(req)!);
    await logArticleGeneration(req, saved.article.id, saved.action, {
      aiGenerated: body.aiGenerated !== false,
      provenance: "walkthrough-capture",
      walkthroughRunId: saved.run.id,
      walkthroughScenarioId: saved.scenario.id,
      walkthroughScenarioSlug: saved.scenario.slug,
      runVersion: saved.run.version,
      model: body.aiGenerated !== false ? "gemini-2.5-flash" : null,
    });
    res.status(saved.action === "create" ? 201 : 200).json({
      data: saved.article,
      action: saved.action,
    });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ message: describeZodError(err) });
    }
    res.status(err instanceof WalkthroughLifecycleError ? err.status : 500)
      .json({ message: err?.message || "Failed to save article" });
  }
});

/**
 * Prompt-driven backfill: match a free-form request to a known scenario.
 * - Match with a ready capture  → respond mode "compose" (client previews).
 * - Match without ready capture → identify the explicit capture action.
 * - No match                    → respond mode "proposal" with drafted steps
 *                                 for explicit approval (nothing is created).
 *
 * This legacy endpoint is intentionally read-only. Capture always requires a
 * separate POST to /:id/capture.
 */
walkthroughsRouter.post("/backfill", async (req: Request, res: Response) => {
  try {
    const result = await proposeWalkthrough(req.body?.prompt);
    if (result.mode === "compose") {
      return res.json({
        ...result,
        runId: result.latestRun?.id,
      });
    }
    if (result.mode === "matched" && result.latestRun &&
        ["queued", "recording", "transcoding"].includes(result.latestRun.status)) {
      return res.json({
        ...result,
        mode: "capturing",
        runId: result.latestRun.id,
      });
    }
    return res.json(result);
  } catch (err: any) {
    const status = err instanceof WalkthroughLifecycleError ? err.status : 502;
    res.status(status).json({ message: err?.message || "AI matching failed" });
  }
});

/** Approve an AI proposal by creating it. Capture remains a separate action. */
walkthroughsRouter.post("/backfill/approve", async (req: Request, res: Response) => {
  try {
    const body = validateWalkthroughProposal(req.body?.proposal ?? req.body);
    const scenario = await createWalkthroughScenario(body, userId(req));
    res.status(201).json({
      mode: "created",
      scenarioId: scenario.id,
      scenarioTitle: scenario.title,
      scenario,
      nextAction: "queue_capture",
      captureEndpoint: `/api/admin/walkthroughs/${scenario.id}/capture`,
    });
  } catch (err: any) {
    res.status(err instanceof WalkthroughLifecycleError ? err.status : 500)
      .json({ message: err?.message || "Failed to approve proposal" });
  }
});
