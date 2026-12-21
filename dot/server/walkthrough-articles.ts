/**
 * Walkthrough → Knowledge Base article composer (Task #767).
 *
 * Turns a completed walkthrough capture run (MP4 video + poster + per-step
 * screenshots) into a structured draft CMS article: embedded video, inline
 * step screenshot figures with captions, and AI-written surrounding prose
 * (intro, numbered steps aligned to captured steps, tips, FAQ) using the same
 * Gemini client the CMS AI endpoints use.
 *
 * Nothing here publishes anything — articles are created as drafts and flow
 * through the normal CMS submit/review/approve/publish workflow. Walkthrough
 * media stays Admin/Owner-only until the linked article is actually
 * published, at which point unlockWalkthroughMediaForArticle() replaces the
 * blanket adminOnly flag with the article's audience: "all" is viewable by
 * any signed-in session, targeted audiences remain hidden from subscriber
 * roles (enforced in routes-media-content).
 */
import { sessionPool } from "@shared/db";
import { walkthroughScenarioValidationSchema } from "@shared/schema";
import { ai } from "./replit_integrations/image/client";
import { isApprovedWalkthroughRoute, roleCanAccessPath } from "./walkthrough-route-map";

const MODEL = "gemini-2.5-flash";

export interface WalkthroughStep {
  label: string;
  path: string;
  caption: string;
}

export interface ScenarioRow {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  role: string;
  feature_area: string;
  steps: WalkthroughStep[];
}

export interface RunRow {
  id: string;
  scenario_id: string;
  version: number;
  status: string;
  superseded: boolean;
  video_asset_id: string | null;
  screenshot_asset_ids: string[] | null;
  app_version: string | null;
  scenario_snapshot?: Pick<ScenarioRow,"steps"|"slug"|"role"> | null;
  created_at: string;
}

export interface ComposedDraft {
  title: string;
  summary: string;
  content: string;
  audienceRole: "engineer" | "retail" | "support" | "all";
  category: string;
  tags: string[];
  market: string;
  aiGenerated: boolean;
  model: string | null;
  scenarioId: string;
  runId: string;
  runVersion: number;
}

export async function getRunWithScenario(runId: string): Promise<{ run: RunRow; scenario: ScenarioRow } | null> {
  const rr = await sessionPool.query<RunRow>(
    `SELECT id, scenario_id, version, status, superseded, video_asset_id,
            screenshot_asset_ids, app_version, scenario_snapshot, created_at::text AS created_at
       FROM walkthrough_runs WHERE id = $1`,
    [runId],
  );
  const run = rr.rows[0];
  if (!run) return null;
  const sr = await sessionPool.query<ScenarioRow>(
    `SELECT id, slug, title, description, role, feature_area, steps
       FROM walkthrough_scenarios WHERE id = $1`,
    [run.scenario_id],
  );
  const scenario = sr.rows[0];
  if (!scenario) return null;
  return { run, scenario: {...scenario, ...(run.scenario_snapshot || {})} };
}

/** Article already linked to this scenario (for regeneration/versioning). */
export async function findLinkedArticle(scenarioId: string): Promise<{ id: string; title: string; status: string; currentVersion: number } | null> {
  const r = await sessionPool.query<{ id: string; title: string; status: string; current_version: number }>(
    `SELECT id, title, status, COALESCE(current_version, 1)::int AS current_version
       FROM cms_articles
      WHERE origin = 'walkthrough' AND source_scenario_id = $1
      ORDER BY updated_at DESC NULLS LAST LIMIT 1`,
    [scenarioId],
  );
  const row = r.rows[0];
  return row ? { id: row.id, title: row.title, status: row.status, currentVersion: row.current_version } : null;
}

/** Stamp walkthrough provenance onto an article row. */
export async function linkArticleToRun(articleId: string, scenarioId: string, runId: string): Promise<void> {
  await sessionPool.query(
    `UPDATE cms_articles
        SET origin = 'walkthrough', source_scenario_id = $2, source_run_id = $3
      WHERE id = $1`,
    [articleId, scenarioId, runId],
  );
}

type WalkthroughQuery = {
  query: (text: string, values?: any[]) => Promise<{ rows: any[]; rowCount: number | null }>;
};

/**
 * Fail closed for a canonical walkthrough article: every asset from every run
 * in its scenario becomes Admin/Owner-only again. Keeping this as one UPDATE
 * makes it safe to reuse after any CMS transition away from publication.
 */
async function relockWalkthroughMediaWith(
  queryable: WalkthroughQuery,
  articleId: string,
): Promise<number> {
  const result = await queryable.query(
    `WITH target_scenario AS (
       SELECT source_scenario_id
         FROM cms_articles
        WHERE id = $1 AND origin = 'walkthrough' AND source_scenario_id IS NOT NULL
     ), asset_ids AS (
       SELECT wr.video_asset_id AS id
         FROM walkthrough_runs wr
         JOIN target_scenario target ON target.source_scenario_id = wr.scenario_id
        WHERE wr.video_asset_id IS NOT NULL
       UNION
       SELECT jsonb_array_elements_text(COALESCE(wr.screenshot_asset_ids, '[]'::jsonb)) AS id
         FROM walkthrough_runs wr
         JOIN target_scenario target ON target.source_scenario_id = wr.scenario_id
     )
     UPDATE media_assets
        SET generation_params =
              (COALESCE(generation_params, '{}'::jsonb) - 'walkthroughAudience')
              || '{"adminOnly":true}'::jsonb
      WHERE id IN (SELECT id FROM asset_ids)`,
    [articleId],
  );
  return result.rowCount ?? 0;
}

export async function relockWalkthroughMediaForArticle(articleId: string): Promise<number> {
  return relockWalkthroughMediaWith(sessionPool as unknown as WalkthroughQuery, articleId);
}

async function unlockWalkthroughMediaWith(
  queryable: WalkthroughQuery,
  articleId: string,
  requireCompleteSource = false,
): Promise<number> {
  const ar = await queryable.query(
    `SELECT source_run_id, audience_role, origin, status
       FROM cms_articles
      WHERE id = $1
      FOR UPDATE`,
    [articleId],
  );
  const article = ar.rows[0];
  if (article?.origin !== "walkthrough" || article?.status !== "published") return 0;
  const runId = article.source_run_id;
  if (!runId) {
    if (requireCompleteSource) throw new Error("Walkthrough article has no source run");
    return 0;
  }

  const source = await queryable.query(
    `SELECT video_asset_id, COALESCE(screenshot_asset_ids, '[]'::jsonb) AS screenshot_asset_ids
       FROM walkthrough_runs
      WHERE id = $1`,
    [runId],
  );
  const run = source.rows[0];
  const assetIds = Array.from(new Set([
    run?.video_asset_id,
    ...(Array.isArray(run?.screenshot_asset_ids) ? run.screenshot_asset_ids : []),
  ].filter((id): id is string => typeof id === "string" && id.length > 0)));
  if (requireCompleteSource && (!run || !run.video_asset_id || assetIds.length === 0)) {
    throw new Error("Walkthrough source run has no publishable media");
  }

  // A republish after regeneration must never leave an older source run
  // unlocked. Relock the full scenario first, then expose only this source.
  await relockWalkthroughMediaWith(queryable, articleId);
  const ur = await queryable.query(
    `UPDATE media_assets
        SET generation_params = COALESCE(generation_params, '{}'::jsonb)
              || jsonb_build_object('adminOnly', false, 'walkthroughAudience', $2::text)
      WHERE id = ANY($1::varchar[])`,
    [assetIds, article.audience_role || "all"],
  );
  if (requireCompleteSource && (ur.rowCount ?? 0) !== assetIds.length) {
    throw new Error("Walkthrough source media is incomplete");
  }
  return ur.rowCount ?? 0;
}

/**
 * When a walkthrough article is published, drop the adminOnly flag on its
 * run's media so every signed-in role permitted to read the article can also
 * load the embedded video/screenshots. Media still requires an app session
 * (the /api/media router is requireAuth) — the same bar as other CMS assets.
 */
export async function unlockWalkthroughMediaForArticle(
  articleId: string,
  options?: { requireCompleteSource?: boolean },
): Promise<number> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const updated = await unlockWalkthroughMediaWith(
      client as unknown as WalkthroughQuery,
      articleId,
      options?.requireCompleteSource === true,
    );
    await client.query("COMMIT");
    return updated;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Publish a walkthrough article and synchronize its media in one transaction.
 * Any missing media or database error rolls the article status and media
 * authorization back together, so publication always fails closed.
 */
export async function publishWalkthroughArticleWithMedia(articleId: string, userId: string): Promise<void> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT id, origin, status, current_version
         FROM cms_articles
        WHERE id = $1
        FOR UPDATE`,
      [articleId],
    );
    const article = current.rows[0];
    if (!article || article.origin !== "walkthrough") {
      throw new Error("Walkthrough article not found");
    }
    if (article.status === "published") {
      throw new Error("Article is already published");
    }
    const nextVersion = Number(article.current_version || 1) + 1;
    await client.query(
      `UPDATE cms_articles
          SET status = 'published', published_at = NOW(), published_by = $2,
              updated_by = $2, updated_at = NOW(), current_version = $3
        WHERE id = $1`,
      [articleId, userId, nextVersion],
    );
    await client.query(
      `INSERT INTO cms_article_versions
         (article_id, version_number, title, summary, content, audience_role,
          category, tags, created_by)
       SELECT id, $2, title, summary, content, audience_role, category, tags, $3
         FROM cms_articles
        WHERE id = $1`,
      [articleId, nextVersion, userId],
    );
    await unlockWalkthroughMediaWith(
      client as unknown as WalkthroughQuery,
      articleId,
      true,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// AI prose
// ---------------------------------------------------------------------------

interface AiProse {
  summary: string;
  intro: string;
  steps: { body: string }[];
  tips: string[];
  faq: { q: string; a: string }[];
}

function extractJson(text: string): any {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("AI returned no JSON object");
  return JSON.parse(match[0]);
}

async function generateProse(scenario: ScenarioRow): Promise<AiProse> {
  const stepsList = scenario.steps
    .map((s, i) => `${i + 1}. "${s.label}" (route ${s.path}): ${s.caption}`)
    .join("\n");
  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{
      role: "user",
      parts: [{ text: `You are an expert telecom knowledge base writer for an MVNO (Mobile Virtual Network Operator) admin portal.
You are writing the prose for a Help Center walkthrough article. A screen recording and per-step screenshots already exist; you write ONLY the surrounding text.

Walkthrough: "${scenario.title}"
${scenario.description ? `Description: ${scenario.description}` : ""}
Performed as role: ${scenario.role}
Feature area: ${scenario.feature_area}
Captured steps:
${stepsList}

Return STRICT JSON (no markdown fences, no other text) with exactly this shape:
{
  "summary": "one-sentence article summary (max 200 chars)",
  "intro": "2-3 sentence introduction paragraph in Markdown",
  "steps": [ { "body": "2-4 sentence Markdown explanation for step 1, expanding on its caption — what the reader sees and does on that screen" } /* exactly ${scenario.steps.length} entries, in the captured order */ ],
  "tips": [ "1-2 helpful one-sentence tips" ],
  "faq": [ { "q": "question", "a": "short answer" } /* 2-3 entries */ ]
}
Write clear, professional help-center language. Do not invent UI elements beyond what the captions describe.` }],
    }],
    config: { maxOutputTokens: 4096 },
  });
  const parsed = extractJson(response.text || "");
  if (!parsed || typeof parsed.intro !== "string" || !Array.isArray(parsed.steps)) {
    throw new Error("AI prose response missing required fields");
  }
  return {
    summary: String(parsed.summary || "").slice(0, 480),
    intro: parsed.intro,
    steps: parsed.steps.map((s: any) => ({ body: String(s?.body || "") })),
    tips: Array.isArray(parsed.tips) ? parsed.tips.map(String) : [],
    faq: Array.isArray(parsed.faq) ? parsed.faq.map((f: any) => ({ q: String(f?.q || ""), a: String(f?.a || "") })) : [],
  };
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function audienceForRole(role: string): ComposedDraft["audienceRole"] {
  // Subscriber-facing walkthroughs are useful to everyone; staff-console
  // walkthroughs target the support/ops audience. Editable in the preview.
  return role === "user" || role === "tester" ? "all" : "support";
}

function titleCase(s: string): string {
  return s.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Compose the draft article body. Media references use the authenticated
 * media endpoints; the video uses a dedicated `@walkthrough-video[...]()`
 * line that the Help Center / Support markdown renderers turn into a
 * <video> player with poster.
 */
export async function composeDraftFromRun(runId: string, opts?: { skipAi?: boolean }): Promise<ComposedDraft> {
  const found = await getRunWithScenario(runId);
  if (!found) throw Object.assign(new Error("Run not found"), { status: 404 });
  const { run, scenario } = found;
  if (run.status !== "ready") {
    throw Object.assign(new Error(`Run is not ready (status: ${run.status})`), { status: 409 });
  }
  if (!run.video_asset_id) {
    throw Object.assign(new Error("Run has no video asset"), { status: 409 });
  }

  const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
  const screenshotIds = Array.isArray(run.screenshot_asset_ids) ? run.screenshot_asset_ids : [];

  let prose: AiProse | null = null;
  let aiGenerated = false;
  if (!opts?.skipAi) {
    // Explicit failure: the caller surfaces AI errors instead of silently
    // shipping caption-only prose. skipAi exists for automated checks.
    prose = await generateProse(scenario);
    aiGenerated = true;
  }

  const lines: string[] = [];
  lines.push(prose?.intro || scenario.description || `This walkthrough shows "${scenario.title}" step by step.`);
  lines.push("");
  lines.push("## Watch the walkthrough");
  lines.push("");
  lines.push(`@walkthrough-video[${scenario.title} (v${run.version})](${run.video_asset_id})`);
  lines.push("");
  lines.push("## Step-by-step");
  lines.push("");
  steps.forEach((step, i) => {
    lines.push(`### ${i + 1}. ${step.label}`);
    lines.push("");
    lines.push(prose?.steps?.[i]?.body || step.caption);
    lines.push("");
    const sid = screenshotIds[i];
    if (sid) {
      lines.push(`![Step ${i + 1}: ${step.caption.replace(/[\[\]]/g, "")}](/api/media/${sid}/file)`);
      lines.push("");
    }
  });
  const tips = prose?.tips?.filter(Boolean) ?? [];
  if (tips.length > 0) {
    for (const tip of tips) lines.push(`> **Tip:** ${tip}`, "");
  }
  const faq = prose?.faq?.filter((f) => f.q && f.a) ?? [];
  if (faq.length > 0) {
    lines.push("## Frequently Asked Questions", "");
    for (const f of faq) {
      lines.push(`### ${f.q}`, "", f.a, "");
    }
  }
  lines.push("---");
  lines.push(`*Captured automatically from the app (walkthrough v${run.version}${run.app_version ? `, app ${run.app_version}` : ""}).*`);

  return {
    title: scenario.title,
    summary: (prose?.summary || scenario.description || `Walkthrough: ${scenario.title}`).slice(0, 480),
    content: lines.join("\n"),
    audienceRole: audienceForRole(scenario.role),
    category: titleCase(scenario.feature_area || "general"),
    tags: Array.from(new Set(["walkthrough", scenario.slug, scenario.feature_area].filter(Boolean))),
    market: "all",
    aiGenerated,
    model: aiGenerated ? MODEL : null,
    scenarioId: scenario.id,
    runId: run.id,
    runVersion: run.version,
  };
}

// ---------------------------------------------------------------------------
// Prompt-driven backfill: match a free-form request to a scenario, or draft
// new scenario steps for approval.
// ---------------------------------------------------------------------------

export interface BackfillMatch {
  matchedSlug: string | null;
  proposal: {
    slug: string;
    title: string;
    description: string;
    role: "owner" | "admin" | "user" | "tester";
    featureArea: string;
    steps: { label: string; path: string; caption: string; dwellMs?: number; scroll?: number }[];
  } | null;
}

export async function matchPromptToScenario(prompt: string): Promise<BackfillMatch> {
  const sr = await sessionPool.query<{ slug: string; title: string; description: string | null; feature_area: string; steps: WalkthroughStep[] }>(
    `SELECT slug, title, description, feature_area, steps FROM walkthrough_scenarios WHERE is_active = true ORDER BY sort_order`,
  );
  const catalog = sr.rows
    .map((s) => `- slug "${s.slug}": ${s.title} — ${s.description || ""} (area: ${s.feature_area}; steps: ${(s.steps || []).map((x) => x.label).join(" → ")})`)
    .join("\n");

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{
      role: "user",
      parts: [{ text: `You manage a catalog of UI walkthrough capture scenarios for an MVNO admin portal.
An Owner/Admin asked for documentation: "${prompt.replace(/"/g, "'")}"

Existing scenarios:
${catalog || "(none)"}

Decide: does one existing scenario clearly cover this request?
Known app routes you may use for new steps: /, /admin, /admin/users, /admin/line-management, /admin/service-templates, /admin/business-planning, /admin/brand-management, /activity-dashboard, /me/plans, /help-center, /admin/cms.

Return STRICT JSON only:
{
  "matchedSlug": "<slug of the matching scenario, or null>",
  "proposal": null OR {
    "slug": "kebab-case-new-slug",
    "title": "short title",
    "description": "one sentence",
    "role": "owner" | "admin" | "user",
    "featureArea": "short area like general/activation/plans/brand/subscriber",
    "steps": [ { "label": "short label", "path": "/route", "caption": "one sentence describing what this screen shows", "dwellMs": 7000 } /* 1-6 steps */ ]
  }
}
Set proposal ONLY when matchedSlug is null. Steps must use known routes.` }],
    }],
    config: { maxOutputTokens: 2048 },
  });
  const parsed = extractJson(response.text || "");
  const matchedSlug = typeof parsed.matchedSlug === "string" && parsed.matchedSlug ? parsed.matchedSlug : null;
  if (matchedSlug && !sr.rows.some((s) => s.slug === matchedSlug)) {
    throw new Error(`AI selected an unknown walkthrough scenario slug: ${matchedSlug}`);
  }
  if (matchedSlug) return { matchedSlug, proposal: null };
  if (!parsed.proposal) return { matchedSlug: null, proposal: null };

  // Model output is untrusted. Keep proposals declarative and validate them
  // against the same scenario schema plus the reviewed route mapping. Browser
  // scripts and arbitrary selectors are never accepted from AI output.
  const rawSteps = parsed.proposal?.steps;
  const allowedStepKeys = new Set(["label", "path", "caption", "dwellMs", "scroll"]);
  if (!Array.isArray(rawSteps)) throw new Error("AI proposal is missing steps");
  for (const [index, step] of rawSteps.entries()) {
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new Error(`AI proposal step ${index + 1} is invalid`);
    }
    const unsupported = Object.keys(step).filter((key) => !allowedStepKeys.has(key));
    if (unsupported.length) {
      throw new Error(`AI proposal step ${index + 1} contains unsupported interactions: ${unsupported.join(", ")}`);
    }
  }
  const proposal = walkthroughScenarioValidationSchema.parse(parsed.proposal);
  for (const [index, step] of proposal.steps.entries()) {
    if (!isApprovedWalkthroughRoute(step.path)) {
      throw new Error(`AI proposal step ${index + 1} uses an unapproved route: ${step.path}`);
    }
    if (!roleCanAccessPath(proposal.role, step.path)) {
      throw new Error(`AI proposal step ${index + 1} route is not accessible to role ${proposal.role}`);
    }
  }
  return {
    matchedSlug: null,
    proposal: {
      slug: proposal.slug,
      title: proposal.title,
      description: proposal.description || "",
      role: proposal.role,
      featureArea: proposal.featureArea,
      steps: proposal.steps.map(({ label, path, caption, dwellMs, scroll }) => ({
        label, path, caption, dwellMs, scroll,
      })),
    },
  };
}
