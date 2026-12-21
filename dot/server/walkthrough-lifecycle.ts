/**
 * Narrow backend primitives for the walkthrough/canonical-article lifecycle.
 * Used by both the Admin HTTP API and the AI Harness tools. None of these
 * functions publishes an article or unlocks walkthrough media.
 */
import { z } from "zod";
import { sessionPool } from "@shared/db";
import {
  cmsArticleValidationSchema,
  walkthroughScenarioValidationSchema,
  type WalkthroughScenarioInput,
} from "@shared/schema";
import * as storage from "./storage";
import { recorderAvailability, enqueueCaptureRun } from "./walkthrough-jobs";
import {
  composeDraftFromRun,
  type BackfillMatch,
  findLinkedArticle,
  getRunWithScenario,
  linkArticleToRun,
  matchPromptToScenario,
  relockWalkthroughMediaForArticle,
} from "./walkthrough-articles";
import {
  isApprovedWalkthroughRoute,
  roleCanAccessPath,
} from "./walkthrough-route-map";

const scenarioCols = `
  id, slug, title, description, role, feature_area AS "featureArea",
  steps, sort_order AS "sortOrder", is_active AS "isActive",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
`;
const runCols = `
  id, scenario_id AS "scenarioId", version, status, error_message AS "errorMessage",
  superseded, request_key IS NOT DISTINCT FROM 'starter' AS "isStarter", video_asset_id AS "videoAssetId",
  screenshot_asset_ids AS "screenshotAssetIds", cms_asset_ids AS "cmsAssetIds",
  routes, app_version AS "appVersion", demo_email AS "demoEmail",
  requested_by_user_id AS "requestedByUserId",
  started_at::text AS "startedAt", (finished_at AT TIME ZONE 'UTC') AS "finishedAt",
  created_at::text AS "createdAt"
`;

export class WalkthroughLifecycleError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

const ALLOWED_PROPOSAL_STEP_KEYS = new Set(["label", "path", "caption", "dwellMs", "scroll"]);

/** Validate model-authored proposals without permitting scripts or selectors. */
export function validateWalkthroughProposal(raw: unknown): WalkthroughScenarioInput {
  if (!raw || typeof raw !== "object") throw new WalkthroughLifecycleError("Scenario proposal is required.");
  const rawSteps = (raw as any).steps;
  if (!Array.isArray(rawSteps)) throw new WalkthroughLifecycleError("Scenario steps are required.");
  for (const [index, step] of rawSteps.entries()) {
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new WalkthroughLifecycleError(`steps.${index} must be an object.`);
    }
    const forbidden = Object.keys(step).filter((key) => !ALLOWED_PROPOSAL_STEP_KEYS.has(key));
    if (forbidden.length) {
      throw new WalkthroughLifecycleError(
        `steps.${index} contains unsupported interaction fields: ${forbidden.join(", ")}. Scripts and selectors are not allowed.`,
      );
    }
  }
  let parsed: WalkthroughScenarioInput;
  try {
    parsed = walkthroughScenarioValidationSchema.parse(raw);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new WalkthroughLifecycleError(
        error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      );
    }
    throw error;
  }
  for (const [index, step] of parsed.steps.entries()) {
    if (!isApprovedWalkthroughRoute(step.path)) {
      throw new WalkthroughLifecycleError(`steps.${index}.path is not an approved walkthrough route: ${step.path}`);
    }
    if (!roleCanAccessPath(parsed.role, step.path)) {
      throw new WalkthroughLifecycleError(
        `steps.${index}.path ${step.path} is not accessible to the proposed ${parsed.role} role.`,
      );
    }
  }
  return parsed;
}

export async function listWalkthroughScenarios() {
  const [scenarios, latest, ready] = await Promise.all([
    sessionPool.query(`SELECT ${scenarioCols} FROM walkthrough_scenarios ORDER BY sort_order, title`),
    sessionPool.query(`SELECT DISTINCT ON (scenario_id) ${runCols}
      FROM walkthrough_runs ORDER BY scenario_id, version DESC`),
    sessionPool.query(`SELECT DISTINCT ON (scenario_id) ${runCols} FROM walkthrough_runs WHERE status='ready' AND video_asset_id IS NOT NULL ORDER BY scenario_id,version DESC`),
  ]);
  const latestByScenario = new Map(latest.rows.map((run: any) => [run.scenarioId, run]));
  const readyByScenario = new Map(ready.rows.map(run=>[run.scenarioId,run]));
  return scenarios.rows.map((scenario: any) => ({
    ...scenario,
    lastSuccessfulRun: readyByScenario.get(scenario.id) ?? null,
    latestRun: latestByScenario.get(scenario.id) ?? null,
  }));
}

/** Natural-language matching/proposal. Deliberately performs no writes/queueing. */
export async function proposeWalkthrough(promptRaw: unknown) {
  const prompt = String(promptRaw || "").trim();
  if (prompt.length < 5) {
    throw new WalkthroughLifecycleError("Describe what you want documented (at least 5 characters).");
  }
  const match = await matchPromptToScenario(prompt);
  return resolveWalkthroughMatch(match);
}

/**
 * Resolve an already-produced model match using reads only. Kept separate so
 * callers and tests can enforce that matching never creates or queues work.
 */
export async function resolveWalkthroughMatch(match: BackfillMatch) {
  if (match.matchedSlug) {
    const sr = await sessionPool.query<{ id: string; title: string }>(
      `SELECT id, title FROM walkthrough_scenarios WHERE slug = $1 AND is_active = true`,
      [match.matchedSlug],
    );
    const scenario = sr.rows[0];
    if (!scenario) throw new WalkthroughLifecycleError("Matched scenario disappeared.", 409);
    const rr = await sessionPool.query<{ id: string; status: string; version: number }>(
      `SELECT id, status, version FROM walkthrough_runs
       WHERE scenario_id = $1 ORDER BY version DESC LIMIT 1`,
      [scenario.id],
    );
    const latestRun = rr.rows[0] ?? null;
    return {
      mode: latestRun?.status === "ready" ? "compose" : "matched",
      scenarioId: scenario.id,
      scenarioTitle: scenario.title,
      matchedSlug: match.matchedSlug,
      latestRun,
      nextAction: latestRun?.status === "ready" ? "preview_article" : "queue_capture",
      captureEndpoint: `/api/admin/walkthroughs/${scenario.id}/capture`,
    };
  }
  if (match.proposal) {
    return { mode: "proposal", proposal: validateWalkthroughProposal(match.proposal) };
  }
  return { mode: "none", message: "No scenario matched and no valid proposal was produced." };
}

export async function createWalkthroughScenario(raw: unknown, createdByUserId: string | null) {
  const body = validateWalkthroughProposal(raw);
  try {
    const result = await sessionPool.query(
      `INSERT INTO walkthrough_scenarios
       (slug, title, description, role, feature_area, steps, sort_order, is_active, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING ${scenarioCols}`,
      [body.slug, body.title, body.description ?? null, body.role, body.featureArea,
        JSON.stringify(body.steps), body.sortOrder, body.isActive, createdByUserId],
    );
    if (!result.rows[0]) throw new WalkthroughLifecycleError("Failed to create scenario.", 500);
    return result.rows[0];
  } catch (error: any) {
    if (error?.code === "23505") {
      throw new WalkthroughLifecycleError("A scenario with that slug already exists.", 409, "23505");
    }
    throw error;
  }
}

export async function inspectWalkthroughLifecycle(args: { scenarioId?: string; runId?: string }) {
  let scenarioId = String(args.scenarioId || "").trim();
  let run: any = null;
  if (args.runId) {
    const result = await sessionPool.query(`SELECT ${runCols} FROM walkthrough_runs WHERE id = $1`, [args.runId]);
    run = result.rows[0];
    if (!run) throw new WalkthroughLifecycleError("Run not found.", 404);
    scenarioId = run.scenarioId;
  }
  if (!scenarioId) throw new WalkthroughLifecycleError("scenarioId or runId is required.");
  const sr = await sessionPool.query(`SELECT ${scenarioCols} FROM walkthrough_scenarios WHERE id = $1`, [scenarioId]);
  const scenario = sr.rows[0];
  if (!scenario) throw new WalkthroughLifecycleError("Scenario not found.", 404);
  if (!run) {
    const rr = await sessionPool.query(`SELECT ${runCols} FROM walkthrough_runs
      WHERE scenario_id = $1 ORDER BY version DESC LIMIT 1`, [scenarioId]);
    run = rr.rows[0] ?? null;
  }
  const article = await findLinkedArticle(scenarioId);
  return {
    scenario,
    run,
    article,
    captureReadiness: await recorderAvailability(),
    mediaLockedUntilArticlePublished: !article || article.status !== "published",
  };
}

export async function queueWalkthroughCapture(scenarioId: string, userId: string | null, key?: string) {
  const result = await enqueueCaptureRun({ scenarioId, requestedByUserId: userId, key });
  if ("error" in result) throw new WalkthroughLifecycleError(result.error!, Number(result.status));
  return { runId: result.runId, status: result.status };
}

export async function retryWalkthroughCapture(runId: string, userId: string | null) {
  const result = await sessionPool.query<{ scenario_id: string; status: string }>(
    `SELECT scenario_id, status FROM walkthrough_runs WHERE id = $1`, [runId],
  );
  const run = result.rows[0];
  if (!run) throw new WalkthroughLifecycleError("Run not found.", 404);
  if (run.status !== "failed") throw new WalkthroughLifecycleError("Only failed runs can be retried.");
  return queueWalkthroughCapture(run.scenario_id, userId, `retry:${runId}`);
}

export async function previewWalkthroughArticle(runId: string, skipAi = false) {
  const draft = await composeDraftFromRun(runId, { skipAi });
  return { draft, linkedArticle: await findLinkedArticle(draft.scenarioId) };
}

export async function saveCanonicalWalkthroughDraft(runId: string, raw: any, userId: string) {
  const found = await getRunWithScenario(runId);
  if (!found) throw new WalkthroughLifecycleError("Run not found.", 404);
  const { run, scenario } = found;
  if (run.status !== "ready") {
    throw new WalkthroughLifecycleError(`Run is not ready (status: ${run.status}).`, 409);
  }
  const tags = Array.from(new Set([...(Array.isArray(raw?.tags) ? raw.tags.map(String) : []), "walkthrough"]));
  const validated = cmsArticleValidationSchema.parse({
    title: raw?.title || scenario.title,
    summary: raw?.summary || undefined,
    content: raw?.content,
    audienceRole: raw?.audienceRole || "support",
    category: raw?.category || "Walkthroughs",
    tags,
    market: raw?.market || "all",
    channel: "help_center",
    status: "draft",
  });
  const linked = await findLinkedArticle(scenario.id);
  // If this is regeneration of a published canonical article, lock all of its
  // scenario media before changing the article back to draft.
  if (linked) await relockWalkthroughMediaForArticle(linked.id);
  let article: any;
  let action: "create" | "update";
  if (linked) {
    article = await storage.updateCmsArticle(linked.id, validated, userId);
    action = "update";
    if (!article) {
      article = await storage.getCmsArticle(linked.id);
      if (article) {
        await storage.createCmsArticleVersion({
          articleId: article.id,
          versionNumber: article.currentVersion || 1,
          title: article.title,
          summary: article.summary,
          content: article.content,
          audienceRole: article.audienceRole,
          category: article.category,
          tags: article.tags,
          createdBy: userId,
        });
      }
    }
  } else {
    article = await storage.createCmsArticle(validated, userId);
    action = "create";
    if (!article) {
      const result = await sessionPool.query<{ id: string }>(
        `SELECT id FROM cms_articles WHERE created_by = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1`,
        [userId, validated.title],
      );
      if (result.rows[0]) {
        article = await storage.getCmsArticle(result.rows[0].id);
        if (article) {
          await storage.createCmsArticleVersion({
            articleId: article.id,
            versionNumber: 1,
            title: article.title,
            summary: article.summary,
            content: article.content,
            audienceRole: article.audienceRole,
            category: article.category,
            tags: article.tags,
            createdBy: userId,
            changeSummary: "Initial version",
          });
        }
      }
    }
  }
  if (!article) throw new WalkthroughLifecycleError(`Failed to ${action} canonical draft.`, 500);
  try {
    await linkArticleToRun(article.id, scenario.id, run.id);
  } catch (error: any) {
    if (error?.code !== "23505" || action !== "create") throw error;
    await sessionPool.query(`DELETE FROM cms_articles WHERE id = $1 AND origin IS NULL`, [article.id]);
    const canonical = await findLinkedArticle(scenario.id);
    if (!canonical) throw error;
    await relockWalkthroughMediaForArticle(canonical.id);
    article = await storage.updateCmsArticle(canonical.id, validated, userId) || await storage.getCmsArticle(canonical.id);
    if (!article) throw error;
    action = "update";
    await linkArticleToRun(canonical.id, scenario.id, run.id);
  }
  // linkArticleToRun can change the source run. Re-apply the scenario-wide
  // fail-closed state after linking so no previous source remains exposed.
  await relockWalkthroughMediaForArticle(article.id);
  return {
    article: { ...article, status: "draft", origin: "walkthrough", sourceScenarioId: scenario.id, sourceRunId: run.id },
    action,
    scenario,
    run,
  };
}