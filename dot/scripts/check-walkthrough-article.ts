/**
 * Walkthrough → KB article composer regression checks (Task #767).
 *
 * [1] Composer structure: composeDraftFromRun (skipAi, deterministic) must
 *     embed the run's video via the @walkthrough-video syntax, include a
 *     screenshot figure per step, and prefill audience/category/tags/market
 *     from the scenario (subscriber-facing role "user" maps to audience
 *     "all"; the "walkthrough" tag is always present).
 * [2] Article linking: findLinkedArticle/linkArticleToRun round-trip, so
 *     regeneration versions the same article instead of duplicating it, and
 *     unlockWalkthroughMediaForArticle is a safe no-op for non-walkthrough
 *     articles.
 * [3] Non-ready runs are refused (fail closed — no article from a failed or
 *     in-flight capture).
 */
import pg from "pg";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.DATABASE_URL;
let failures = 0;
const ok = (msg: string) => console.log(`  \u2713 ${msg}`);
const bad = (msg: string, detail?: string) => {
  failures++;
  console.log(`  \u2717 ${msg}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond: boolean, msg: string, detail?: string) => (cond ? ok(msg) : bad(msg, detail));

async function main() {
  console.log("walkthrough-article-check");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const q = (text: string, params?: unknown[]) => pool.query(text, params);
  const slug = `article-check-${randomUUID().slice(0, 8)}`;
  let scenarioId: string | undefined;
  let approvedScenarioId: string | undefined;
  let readyRunId: string | undefined;
  let articleId: string | undefined;

  const {
    composeDraftFromRun,
    findLinkedArticle,
    linkArticleToRun,
    publishWalkthroughArticleWithMedia,
    relockWalkthroughMediaForArticle,
    unlockWalkthroughMediaForArticle,
  } = await import("../server/walkthrough-articles");
  const {
    createWalkthroughScenario,
    resolveWalkthroughMatch,
    saveCanonicalWalkthroughDraft,
    validateWalkthroughProposal,
  } = await import("../server/walkthrough-lifecycle");

  try {
    await q(`SELECT pg_advisory_lock(662002)`);
    ok("acquired cross-check advisory lock (662002)");

    const sr = await q(
      `INSERT INTO walkthrough_scenarios (slug, title, description, role, feature_area, steps, is_active)
       VALUES ($1, 'Article check fixture', 'Fixture for composer checks', 'user', 'plans',
               '[{"label":"Open plans","path":"/me/plans","caption":"Shows the plan list."},
                 {"label":"Pick a plan","path":"/me/plans","caption":"Choose a plan to customize."}]'::jsonb,
               true)
       RETURNING id`,
      [slug],
    );
    scenarioId = sr.rows[0].id;

    const mkAsset = async (title: string): Promise<string> => {
      const r = await q(
        `INSERT INTO media_assets (title, prompt, media_type, provider, status)
         VALUES ($1, 'article-check fixture', 'video', 'walkthrough-check', 'ready')
         RETURNING id`,
        [title],
      );
      return r.rows[0].id;
    };
    const videoAssetId = await mkAsset(`${slug}-video`);
    const shot1 = await mkAsset(`${slug}-shot1`);
    const shot2 = await mkAsset(`${slug}-shot2`);
    const rr = await q(
      `INSERT INTO walkthrough_runs (scenario_id, version, status, superseded, video_asset_id, screenshot_asset_ids, app_version)
       VALUES ($1, 1, 'ready', true, $2, $3::jsonb, 'check')
       RETURNING id`,
      [scenarioId, videoAssetId, JSON.stringify([shot1, shot2])],
    );
    readyRunId = rr.rows[0].id;
    ok("inserted fixture scenario + ready run");

    const runCountBeforeMatch = await q(
      `SELECT count(*)::int AS count FROM walkthrough_runs WHERE scenario_id = $1`,
      [scenarioId],
    );
    const resolved = await resolveWalkthroughMatch({ matchedSlug: slug, proposal: null });
    const runCountAfterMatch = await q(
      `SELECT count(*)::int AS count FROM walkthrough_runs WHERE scenario_id = $1`,
      [scenarioId],
    );
    assert(resolved.mode === "compose", "matched backfill resolves to compose for a ready run");
    assert(
      runCountAfterMatch.rows[0].count === runCountBeforeMatch.rows[0].count,
      "matched backfill resolution performs no capture write",
    );

    const creator = await q(`SELECT id FROM users LIMIT 1`);
    const approved = await createWalkthroughScenario({
      slug: `${slug}-approved`,
      title: "Approved proposal fixture",
      description: "Confirms scenario creation is separate from capture.",
      role: "user",
      featureArea: "plans",
      steps: [{ label: "Plans", path: "/me/plans", caption: "Review available plans." }],
    }, creator.rows[0].id);
    approvedScenarioId = approved.id;
    const approvedRuns = await q(
      `SELECT count(*)::int AS count FROM walkthrough_runs WHERE scenario_id = $1`,
      [approvedScenarioId],
    );
    assert(approvedRuns.rows[0].count === 0, "proposal approval creates a scenario without queueing capture");
    let selectorRejected = false;
    try {
      validateWalkthroughProposal({
        slug: `${slug}-unsafe`,
        title: "Unsafe proposal",
        role: "user",
        featureArea: "plans",
        steps: [{
          label: "Plans",
          path: "/me/plans",
          caption: "Unsafe selector.",
          hoverSelectors: ["body"],
        }],
      });
    } catch {
      selectorRejected = true;
    }
    assert(selectorRejected, "proposal approval rejects selector-bearing steps");

    console.log("\n[1] composer structure (deterministic, skipAi)");
    const draft = await composeDraftFromRun(readyRunId!, { skipAi: true });
    assert(draft.content.includes(`@walkthrough-video[Article check fixture (v1)](${videoAssetId})`), "video embedded via @walkthrough-video syntax");
    assert(draft.content.includes(`![Step 1: Shows the plan list.](/api/media/${shot1}/file)`), "step 1 screenshot figure present");
    assert(draft.content.includes(`![Step 2: Choose a plan to customize.](/api/media/${shot2}/file)`), "step 2 screenshot figure present");
    assert(draft.content.includes("### 1. Open plans") && draft.content.includes("### 2. Pick a plan"), "numbered step headings align to captured steps");
    assert(draft.audienceRole === "all", 'subscriber-facing role "user" maps to audience "all"', draft.audienceRole);
    assert(draft.category === "Plans", "category derived from feature area", draft.category);
    assert(draft.tags.includes("walkthrough") && draft.tags.includes(slug), 'tags include "walkthrough" + scenario slug', JSON.stringify(draft.tags));
    assert(draft.market === "all" && draft.aiGenerated === false && draft.model === null, "market prefilled; skipAi is honestly reported as non-AI");

    console.log("\n[2] article linking + regeneration target");
    assert((await findLinkedArticle(scenarioId!)) === null, "no linked article before generation");
    const ar = await q(
      `INSERT INTO cms_articles (title, content, audience_role, category, status, created_by, updated_by)
       SELECT 'Article check fixture', 'x', 'all', 'Plans', 'draft', id, id FROM users LIMIT 1
       RETURNING id`,
    );
    articleId = ar.rows[0].id;
    assert(
      (await unlockWalkthroughMediaForArticle(articleId!)) === 0,
      "unlock is a no-op for a non-walkthrough article",
    );
    await linkArticleToRun(articleId!, scenarioId!, readyRunId!);
    const linked = await findLinkedArticle(scenarioId!);
    assert(linked?.id === articleId, "linked article found after linkArticleToRun (regeneration targets it)", JSON.stringify(linked));

    const owner = await q(`SELECT created_by, current_version FROM cms_articles WHERE id = $1`, [articleId]);
    const beforeVersion = Number(owner.rows[0].current_version || 1);
    const regenerated = await saveCanonicalWalkthroughDraft(
      readyRunId!,
      { ...draft, aiGenerated: false },
      owner.rows[0].created_by,
    );
    assert(
      regenerated.action === "update" && regenerated.article.id === articleId,
      "canonical regeneration updates the linked article instead of duplicating it",
    );
    const versioned = await q(
      `SELECT current_version, status, source_run_id FROM cms_articles WHERE id = $1`,
      [articleId],
    );
    assert(
      Number(versioned.rows[0].current_version) > beforeVersion &&
        versioned.rows[0].status === "draft" &&
        versioned.rows[0].source_run_id === readyRunId,
      "canonical regeneration versions the article and records draft/current source",
      JSON.stringify(versioned.rows[0]),
    );

    // Only ONE walkthrough article per scenario (partial unique index) —
    // concurrent generates cannot both link.
    let dupRejected = false;
    const dup = await q(
      `INSERT INTO cms_articles (title, content, audience_role, category, status, created_by, updated_by)
       SELECT 'dup fixture', 'x', 'all', 'Plans', 'draft', id, id FROM users LIMIT 1 RETURNING id`,
    );
    try {
      await linkArticleToRun(dup.rows[0].id, scenarioId!, readyRunId!);
    } catch (err: any) {
      dupRejected = err?.code === "23505";
    }
    await q(`DELETE FROM cms_articles WHERE id = $1`, [dup.rows[0].id]);
    assert(dupRejected, "second walkthrough article for the same scenario is rejected (23505)");

    // Unlock is publication-only; merely linking a draft cannot expose media.
    assert(
      (await unlockWalkthroughMediaForArticle(articleId!)) === 0,
      "linked draft cannot unlock walkthrough media",
    );
    await q(`UPDATE cms_articles SET status = 'published' WHERE id = $1`, [articleId]);

    // Publish-time unlock stamps the article's audience onto the media so
    // routes-media-content can gate targeted audiences from subscriber roles.
    const unlocked = await unlockWalkthroughMediaForArticle(articleId!);
    assert(unlocked === 3, "unlock touches video + both screenshots for linked article", String(unlocked));
    const gp = await q(
      `SELECT generation_params->>'adminOnly' AS admin_only, generation_params->>'walkthroughAudience' AS aud
         FROM media_assets WHERE id = $1`,
      [videoAssetId],
    );
    assert(
      gp.rows[0]?.admin_only === "false" && gp.rows[0]?.aud === "all",
      "unlock drops adminOnly and stamps the article audience",
      JSON.stringify(gp.rows[0]),
    );

    // A live all -> targeted edit must replace the broad stamp before the
    // edit can be considered synchronized.
    await q(`UPDATE cms_articles SET audience_role = 'support' WHERE id = $1`, [articleId]);
    await unlockWalkthroughMediaForArticle(articleId!);
    const targetedGp = await q(
      `SELECT generation_params->>'adminOnly' AS admin_only,
              generation_params->>'walkthroughAudience' AS aud
         FROM media_assets
        WHERE id = $1`,
      [videoAssetId],
    );
    assert(
      targetedGp.rows[0]?.admin_only === "false" && targetedGp.rows[0]?.aud === "support",
      "published all -> targeted edit replaces broad media authorization",
      JSON.stringify(targetedGp.rows[0]),
    );

    const relocked = await relockWalkthroughMediaForArticle(articleId!);
    assert(relocked === 3, "relock touches every asset in the linked scenario", String(relocked));
    const lockedGp = await q(
      `SELECT generation_params->>'adminOnly' AS admin_only,
              generation_params ? 'walkthroughAudience' AS has_audience
         FROM media_assets WHERE id = $1`,
      [videoAssetId],
    );
    assert(
      lockedGp.rows[0]?.admin_only === "true" && lockedGp.rows[0]?.has_audience === false,
      "relock restores adminOnly and clears stale audience",
      JSON.stringify(lockedGp.rows[0]),
    );

    // Publication and strict media synchronization share a transaction.
    // A dangling source asset forces synchronization to fail and publication
    // must roll back to the prior non-published state.
    await q(`UPDATE cms_articles SET status = 'draft' WHERE id = $1`, [articleId]);
    const missingAssetId = randomUUID();
    await q(
      `UPDATE walkthrough_runs SET screenshot_asset_ids = $2::jsonb WHERE id = $1`,
      [readyRunId, JSON.stringify([shot1, shot2, missingAssetId])],
    );
    let failedClosed = false;
    try {
      await publishWalkthroughArticleWithMedia(articleId!, owner.rows[0].created_by);
    } catch {
      const state = await q(`SELECT status FROM cms_articles WHERE id = $1`, [articleId]);
      const media = await q(
        `SELECT generation_params->>'adminOnly' AS admin_only
           FROM media_assets WHERE id = $1`,
        [videoAssetId],
      );
      failedClosed =
        state.rows[0]?.status === "draft" &&
        media.rows[0]?.admin_only === "true";
    }
    assert(
      failedClosed,
      "failed publication media synchronization rolls article back non-published",
    );
    await q(
      `UPDATE walkthrough_runs SET screenshot_asset_ids = $2::jsonb WHERE id = $1`,
      [readyRunId, JSON.stringify([shot1, shot2])],
    );

    console.log("\n[3] non-ready runs are refused");
    const fr = await q(
      `INSERT INTO walkthrough_runs (scenario_id, version, status, superseded) VALUES ($1, 2, 'failed', true) RETURNING id`,
      [scenarioId],
    );
    let refused = false;
    try {
      await composeDraftFromRun(fr.rows[0].id, { skipAi: true });
    } catch (err: any) {
      refused = err?.status === 409;
    }
    assert(refused, "composing from a failed run is rejected with 409");
  } finally {
    try {
      if (articleId) await q(`DELETE FROM cms_articles WHERE id = $1`, [articleId]);
      if (approvedScenarioId) {
        await q(`DELETE FROM walkthrough_scenarios WHERE id = $1`, [approvedScenarioId]);
      }
      if (scenarioId) {
        await q(`DELETE FROM walkthrough_runs WHERE scenario_id = $1`, [scenarioId]);
        await q(`DELETE FROM walkthrough_scenarios WHERE id = $1`, [scenarioId]);
      }
      await q(`DELETE FROM media_assets WHERE provider = 'walkthrough-check' AND title LIKE $1`, [`${slug}%`]);
      await q(`SELECT pg_advisory_unlock(662002)`);
    } catch (err: any) {
      bad("cleanup failed", err?.message);
    }
    await pool.end();
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("check crashed:", err);
  process.exit(1);
});
