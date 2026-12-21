/**
 * Persistent real-browser coverage for Task #777.
 *
 * Prerequisites: a running non-production app with ENABLE_TEST_LOGIN=1 and a
 * Chromium installation. Fixtures are uniquely tagged and removed in finally.
 * This check never queues a capture and never publishes non-test data.
 *
 * Run: npm run check:e2e-task777
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chromium, type BrowserContext, type Page } from "playwright";
import { sessionPool } from "@shared/db";
import { deleteAssetDir, writeAssetFileAsync } from "../server/media-storage";
import {
  cancelPendingConfirmation,
  executePendingConfirmation,
  executeTool,
  listPendingConfirmations,
} from "../server/ai-tools/registry";

const BASE = process.env.E2E_BASE_URL || "http://localhost:5000";
const tag = `task777-${randomUUID().slice(0, 8)}`;
const ids = {
  draftScenario: randomUUID(),
  publicScenario: randomUUID(),
  deniedScenario: randomUUID(),
  draftRun: randomUUID(),
  publicRun: randomUUID(),
  publicNewRun: randomUUID(),
  deniedRun: randomUUID(),
  draftVideo: randomUUID(),
  publicVideo: randomUUID(),
  publicNewVideo: randomUUID(),
  deniedVideo: randomUUID(),
  draftArticle: randomUUID(),
  publicArticle: randomUUID(),
  deniedArticle: randomUUID(),
  harnessSession: randomUUID(),
};
let ownerId = "";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ✓ ${message}`);
}

async function rowCount(sql: string, params: unknown[] = []) {
  const result = await sessionPool.query<{ n: number }>(sql, params);
  return Number(result.rows[0]?.n || 0);
}

async function cleanup() {
  const testAssets = await sessionPool.query<{ id: string }>(
    `SELECT id
       FROM media_assets
      WHERE id = ANY($1::varchar[])
         OR title LIKE 'task777-%'
         OR description LIKE 'task777-%'
         OR prompt = 'Task 777 local synthetic fixture'`,
    [[ids.draftVideo, ids.publicVideo, ids.publicNewVideo, ids.deniedVideo]],
  ).catch(() => ({ rows: [] as { id: string }[] }));
  await sessionPool.query(
    `DELETE FROM user_activity_logs WHERE user_agent = $1 OR metadata::text LIKE $2`,
    [tag, `%${tag}%`],
  ).catch(() => {});
  await sessionPool.query(`DELETE FROM ai_harness_memory WHERE content LIKE $1`, [`${tag}%`]).catch(() => {});
  await sessionPool.query(`DELETE FROM ai_harness_sessions WHERE title LIKE $1`, [`${tag}%`]).catch(() => {});
  await sessionPool.query(`DELETE FROM cms_articles WHERE id = ANY($1::varchar[]) OR title LIKE $2`, [[ids.draftArticle, ids.publicArticle, ids.deniedArticle], `${tag}%`]).catch(() => {});
  await sessionPool.query(
    `DELETE FROM walkthrough_runs WHERE id = ANY($1::varchar[])
       OR scenario_id IN (SELECT id FROM walkthrough_scenarios WHERE slug LIKE $2)`,
    [[ids.draftRun, ids.publicRun, ids.publicNewRun, ids.deniedRun], `${tag}%`],
  ).catch(() => {});
  await sessionPool.query(
    `DELETE FROM walkthrough_scenarios WHERE id = ANY($1::varchar[]) OR slug LIKE $2`,
    [[ids.draftScenario, ids.publicScenario, ids.deniedScenario], `${tag}%`],
  ).catch(() => {});
  const assetIds = Array.from(new Set([
    ids.draftVideo,
    ids.publicVideo,
    ids.publicNewVideo,
    ids.deniedVideo,
    ...testAssets.rows.map((asset) => asset.id),
  ]));
  await sessionPool.query(`DELETE FROM media_assets WHERE id = ANY($1::varchar[])`, [assetIds]).catch(() => {});
  for (const id of assetIds) deleteAssetDir(id);
}

function fixtureVideo(color: string): Buffer {
  return execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `color=c=${color}:s=160x90:d=0.25`,
    "-an", "-c:v", "libvpx-vp9", "-f", "webm", "pipe:1",
  ], { maxBuffer: 2_000_000 });
}

const thumbnailPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function seed() {
  const user = await sessionPool.query<{ id: string }>(
    `SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1`,
    ["demo-owner@oxio.local"],
  );
  ownerId = user.rows[0]?.id;
  assert(ownerId, "demo owner exists after test login");

  const assets = [
    [ids.draftVideo, "draft", "red", { adminOnly: true, walkthroughAudience: "engineer", walkthroughLifecycle: "draft" }],
    [ids.publicVideo, "published-all", "green", { walkthroughAudience: "all", walkthroughLifecycle: "published" }],
    [ids.publicNewVideo, "newer-unpublished", "blue", { adminOnly: true, walkthroughAudience: "all", walkthroughLifecycle: "unpublished" }],
    [ids.deniedVideo, "published-engineer", "yellow", { walkthroughAudience: "engineer", walkthroughLifecycle: "published" }],
  ] as const;
  for (const [id, label, color, access] of assets) {
    const video = fixtureVideo(color);
    const storageKey = `media/${id}/walkthrough.webm`;
    const thumbnailKey = `media/${id}/thumbnail.png`;
    await sessionPool.query(
      `INSERT INTO media_assets
         (id, title, description, prompt, media_type, provider, storage_key, mime_type,
          thumbnail_key, duration_seconds, size_bytes, status, generation_params,
          is_published, created_by_user_id, published_at, expires_at)
       VALUES ($1, $2, $3, 'Task 777 local synthetic fixture', 'video', 'task777-e2e',
          $4, 'video/webm', $5, 1, $6, 'ready', $7::jsonb, true, $8, NOW(), NOW() + interval '1 day')`,
      [id, `${tag}-${label}`, `${tag} ${label} walkthrough footage`, storageKey, thumbnailKey, video.length, JSON.stringify(access), ownerId],
    );
    await writeAssetFileAsync(id, "walkthrough.webm", video);
    await writeAssetFileAsync(id, "thumbnail.png", thumbnailPng);
  }

  const scenarios = [
    [ids.draftScenario, `${tag}-draft`, `${tag} Admin Draft`, "owner", true],
    [ids.publicScenario, `${tag}-public`, `${tag} Public Guide`, "user", true],
    [ids.deniedScenario, `${tag}-denied`, `${tag} Engineer Guide`, "owner", true],
  ];
  for (const [id, slug, title, role, active] of scenarios) {
    await sessionPool.query(
      `INSERT INTO walkthrough_scenarios
         (id, slug, title, description, role, feature_area, steps, is_active, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, 'task777',
         '[{"label":"Open safe route","path":"/admin","caption":"A route-aware test step."}]'::jsonb,
         $6, $7)`,
      [id, slug, title, `${tag} catalog fixture`, role, active, ownerId],
    );
  }
  for (const [runId, scenarioId, version, videoAssetId] of [
    [ids.draftRun, ids.draftScenario, 1, ids.draftVideo],
    [ids.publicRun, ids.publicScenario, 1, ids.publicVideo],
    [ids.publicNewRun, ids.publicScenario, 2, ids.publicNewVideo],
    [ids.deniedRun, ids.deniedScenario, 1, ids.deniedVideo],
  ]) {
    await sessionPool.query(
      `INSERT INTO walkthrough_runs
         (id, scenario_id, version, status, video_asset_id, screenshot_asset_ids, routes, finished_at, requested_by_user_id)
       VALUES ($1, $2, $3, 'ready', $4, '[]'::jsonb, '["/admin"]'::jsonb, NOW(), $5)`,
      [runId, scenarioId, version, videoAssetId, ownerId],
    );
  }

  const unsafeMarkdown = [
    `@walkthrough-video[${tag} video](${ids.draftVideo})`,
    "## Safe heading",
    "- **Safe list** with [link](https://example.com) and `code`",
    `<img src=x onerror="window.__task777Xss=1"><script>window.__task777Xss=2</script>`,
    `[bad](javascript:window.__task777Xss=3)`,
  ].join("\n");
  const articles = [
    [ids.draftArticle, ids.draftScenario, ids.draftRun, `${tag} Admin Draft`, "engineer", "draft", unsafeMarkdown],
    [ids.publicArticle, ids.publicScenario, ids.publicRun, `${tag} Public Guide`, "all", "published", `@walkthrough-video[${tag} public video](${ids.publicVideo})\n## Public walkthrough\nSafe reader content.`],
    [ids.deniedArticle, ids.deniedScenario, ids.deniedRun, `${tag} Engineer Guide`, "engineer", "published", "Engineer-only content."],
  ];
  for (const [id, scenarioId, runId, title, audience, status, content] of articles) {
    await sessionPool.query(
      `INSERT INTO cms_articles
         (id, title, summary, content, audience_role, category, tags, market, channel, status,
          origin, source_scenario_id, source_run_id, created_by, updated_by, published_at, published_by)
        VALUES ($1, $4, $4, $7, $5, 'Walkthroughs', ARRAY['walkthrough',$8], 'all', 'help_center', $6,
           'walkthrough', $2, $3, $9::varchar, $9::varchar,
          CASE WHEN $6 = 'published' THEN NOW() ELSE NULL END,
           CASE WHEN $6 = 'published' THEN $9::varchar ELSE NULL END)`,
      [id, scenarioId, runId, title, audience, status, content, tag, ownerId],
    );
  }
  await sessionPool.query(
    `INSERT INTO ai_harness_sessions (id, user_id, title, messages) VALUES ($1, $2, $3, '[]')`,
    [ids.harnessSession, ownerId, `${tag}-harness-session`],
  );
}

async function loginCookie() {
  const response = await fetch(`${BASE}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert(response.ok, `dev test login is available (${response.status})`);
  await response.json();
  const value = response.headers.get("set-cookie")?.match(/connect\.sid=([^;]+)/)?.[1];
  assert(value, "dev test login returned a session cookie");
  return decodeURIComponent(value);
}

async function expectText(page: Page, selector: string, text: string) {
  await page.locator(selector).filter({ hasText: text }).waitFor({ state: "visible", timeout: 15_000 });
}

async function mediaStatuses(page: Page, assetId: string) {
  return page.evaluate(async (id) => {
    const cacheBust = `authz=${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const [file, thumbnail] = await Promise.all([
      fetch(`/api/media/${id}/file?${cacheBust}`, { credentials: "include", cache: "no-store" }),
      fetch(`/api/media/${id}/thumbnail?${cacheBust}`, { credentials: "include", cache: "no-store" }),
    ]);
    return { file: file.status, thumbnail: thumbnail.status };
  }, assetId);
}

async function browserChecks(context: BrowserContext) {
  const page = await context.newPage();
  await page.addInitScript(() => { (window as any).__task777Xss = 0; });

  console.log("\nWalkthrough Library UI");
  await page.goto(`${BASE}/help-center?category=walkthroughs`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="walkthrough-catalog"]').waitFor({ timeout: 15_000 });
  await page.getByPlaceholder("Search walkthroughs…").fill(tag);
  const draftCard = page.locator(`[data-testid="walkthrough-card-${ids.draftScenario}"]`);
  const deniedCard = page.locator(`[data-testid="walkthrough-card-${ids.deniedScenario}"]`);
  await draftCard.waitFor({ state: "visible", timeout: 15_000 });
  await deniedCard.waitFor({ state: "visible", timeout: 15_000 });
  assert(await draftCard.isVisible(), "admin sees unpublished walkthrough");
  assert(await deniedCard.isVisible(), "admin sees audience-targeted walkthrough");
  for (const [assetId, label] of [
    [ids.draftVideo, "draft"],
    [ids.publicVideo, "published all-audience"],
    [ids.publicNewVideo, "newer unpublished capture"],
    [ids.deniedVideo, "restricted-audience"],
  ]) {
    const status = await mediaStatuses(page, assetId);
    assert(status.file === 200 && status.thumbnail === 200, `Owner can fetch ${label} file and thumbnail`);
  }
  await page.getByLabel("Feature area").selectOption("task777");
  await page.getByLabel("Lifecycle").selectOption("draft");
  assert(await page.locator(`[data-testid="walkthrough-card-${ids.draftScenario}"]`).isVisible(), "feature and lifecycle filters retain matching entry");
  assert(await page.locator(`[data-testid="walkthrough-card-${ids.publicScenario}"]`).count() === 0, "lifecycle filter hides non-matching entry");
  await page.getByLabel("Lifecycle").selectOption("all");
  await page.locator(`[data-testid="walkthrough-card-${ids.draftScenario}"]`).click();
  await page.locator(`[data-testid="walkthrough-video-${ids.draftVideo}"]`).waitFor();
  await page.locator('[data-testid="walkthrough-steps"]').waitFor();
  await expectText(page, "button", "Launch this step");
  await expectText(page, "button", "Capture / regenerate");
  await expectText(page, "button", "Review / publish in CMS");
  assert((await page.locator('[data-testid="safe-markdown-renderer"] h2').textContent()) === "Safe heading", "safe markdown heading renders");
  assert(await page.locator('[data-testid="safe-markdown-renderer"] code').count() === 1, "safe markdown code renders");
  assert(await page.evaluate(() => (window as any).__task777Xss) === 0, "stored HTML did not execute");
  assert(await page.locator('[data-testid="safe-markdown-renderer"] script').count() === 0, "raw script was not injected into the DOM");
  assert(await page.locator('[data-testid="safe-markdown-renderer"] a[href^="javascript:"]').count() === 0, "unsafe markdown URL was refused");

  console.log("\nRegular-role catalog boundary");
  const switched = await page.evaluate(async () => {
    const r = await fetch("/api/auth/role-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "user" }),
    });
    return r.status;
  });
  assert(switched === 200, "owner session downgraded to regular User view");
  await page.goto(`${BASE}/help-center?category=walkthroughs`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="walkthrough-catalog"]').waitFor({ timeout: 15_000 });
  await page.getByPlaceholder("Search walkthroughs…").fill(tag);
  const publicCard = page.locator(`[data-testid="walkthrough-card-${ids.publicScenario}"]`);
  await publicCard.waitFor({ state: "visible", timeout: 15_000 });
  assert(await publicCard.isVisible(), "regular role sees published all-audience walkthrough");
  assert(await page.locator(`[data-testid="walkthrough-card-${ids.draftScenario}"]`).count() === 0, "regular role cannot see unpublished walkthrough");
  assert(await page.locator(`[data-testid="walkthrough-card-${ids.deniedScenario}"]`).count() === 0, "regular role cannot see disallowed-audience walkthrough");
  const publicMedia = await mediaStatuses(page, ids.publicVideo);
  assert(publicMedia.file === 200 && publicMedia.thumbnail === 200, "regular role can fetch published all-audience source file and thumbnail");
  const draftMedia = await mediaStatuses(page, ids.draftVideo);
  assert(draftMedia.file === 403 && draftMedia.thumbnail === 403, "regular role receives 403 for unpublished walkthrough file and thumbnail");
  const deniedMedia = await mediaStatuses(page, ids.deniedVideo);
  assert(deniedMedia.file === 403 && deniedMedia.thumbnail === 403, "regular role receives 403 for disallowed-audience file and thumbnail");
  const newerMedia = await mediaStatuses(page, ids.publicNewVideo);
  assert(newerMedia.file === 403 && newerMedia.thumbnail === 403, "regular role receives 403 for newer unpublished capture media");
  const cmsBoundary = await page.evaluate(async ({ deniedArticleId, searchTag }) => {
    const [listResponse, detailResponse, roleResponse, searchResponse] = await Promise.all([
      fetch("/api/cms/articles", { credentials: "include", cache: "no-store" }),
      fetch(`/api/cms/articles/${deniedArticleId}`, { credentials: "include", cache: "no-store" }),
      fetch("/api/cms/articles/by-role/engineer", { credentials: "include", cache: "no-store" }),
      fetch(`/api/cms/articles/search?q=${encodeURIComponent(searchTag)}`, { credentials: "include", cache: "no-store" }),
    ]);
    const [listBody, roleBody, searchBody] = await Promise.all([
      listResponse.json(),
      roleResponse.json(),
      searchResponse.json(),
    ]);
    return {
      listStatus: listResponse.status,
      detailStatus: detailResponse.status,
      roleStatus: roleResponse.status,
      searchStatus: searchResponse.status,
      listedIds: (Array.isArray(listBody?.data) ? listBody.data : []).map((article: any) => article.id),
      roleIds: (Array.isArray(roleBody?.data) ? roleBody.data : []).map((article: any) => article.id),
      searchIds: (Array.isArray(searchBody?.data) ? searchBody.data : []).map((article: any) => article.id),
    };
  }, { deniedArticleId: ids.deniedArticle, searchTag: tag });
  assert(
    cmsBoundary.listStatus === 200 && !cmsBoundary.listedIds.includes(ids.deniedArticle),
    "generic CMS list does not enumerate a disallowed walkthrough",
  );
  assert(cmsBoundary.detailStatus === 403, "generic CMS detail rejects a disallowed walkthrough");
  assert(
    cmsBoundary.roleStatus === 200 && !cmsBoundary.roleIds.includes(ids.deniedArticle),
    "generic CMS by-role endpoint cannot be used to request another audience",
  );
  assert(
    cmsBoundary.searchStatus === 200 && !cmsBoundary.searchIds.includes(ids.deniedArticle),
    "generic CMS search does not expose a disallowed walkthrough",
  );
  await publicCard.click();
  await page.locator(`[data-testid="walkthrough-video-${ids.publicVideo}"]`).waitFor({ state: "visible" });
  assert(await page.locator(`[data-testid="walkthrough-video-${ids.publicNewVideo}"]`).count() === 0, "regular detail stays pinned to published source instead of newer unpublished capture");
  const readerCatalogSelection = await page.evaluate(async (scenarioId) => {
    const response = await fetch("/api/help/walkthroughs", { credentials: "include" });
    const body = await response.json();
    const items = Array.isArray(body) ? body : body.items;
    const item = items?.find((candidate: any) => candidate.scenarioId === scenarioId);
    return { status: response.status, videoAssetId: item?.videoAssetId };
  }, ids.publicScenario);
  assert(
    readerCatalogSelection.status === 200 && readerCatalogSelection.videoAssetId === ids.publicVideo,
    "regular catalog API selects the published source capture, not the newer unpublished capture",
  );
  const exitRoleViewStatus = await page.evaluate(async () => {
    const res = await fetch("/api/auth/role-view", {
      method: "DELETE",
      credentials: "include",
    });
    return res.status;
  });
  assert(exitRoleViewStatus === 200, "owner session exits regular User view before opening the Harness");

  console.log("\nOrg AI Harness lifecycle UI");
  await page.route(`**/api/agents/harness/sessions/*/chat`, async (route) => {
    const body = route.request().postDataJSON() as { message?: string };
    const event = body.message?.startsWith("Cancel")
      ? { content: "Cancelled safely; no write was performed." }
      : {
          actionExecuted: {
            action: "harness_walkthrough_create_scenario",
            success: false,
            needsConfirmation: true,
            message: "Confirmation required",
            data: {
              tool: "harness_walkthrough_create_scenario",
              argsHash: "task777hash",
              summary: `Create walkthrough scenario "${tag} Browser Lifecycle" (1 approved route step); do not queue capture.`,
              args: {
                proposal: {
                  slug: `${tag}-browser-lifecycle`,
                  title: `${tag} Browser Lifecycle`,
                  role: "owner",
                  featureArea: "task777",
                  steps: [{ label: "Open admin", path: "/admin", caption: "Review the admin route." }],
                  isActive: true,
                  sortOrder: 0,
                },
              },
            },
          },
        };
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify({ done: true })}\n\n`,
    });
  });
  await page.goto(`${BASE}/admin/ai-harness`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="page-ai-harness"]').waitFor({ timeout: 15_000 });
  await page.locator(`[data-testid="button-select-session-${ids.harnessSession}"]`).click();
  await page.locator('[data-testid="input-harness-agent-collapsed"]').click();
  const harnessInput = page.locator('[data-testid="input-harness-agent-message"]');
  await harnessInput.fill("Propose a walkthrough lifecycle scenario for the admin route");
  await harnessInput.press("Enter");
  const confirmCard = page.locator('[data-testid^="harness-agent-confirm-card-"]');
  await confirmCard.waitFor();
  await expectText(page, '[data-testid^="harness-agent-confirm-card-"]', `Create walkthrough scenario "${tag} Browser Lifecycle`);
  assert(
    await rowCount(`SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = $1`, [`${tag}-browser-lifecycle`]) === 0,
    "structured walkthrough lifecycle summary is visible with no first-turn write",
  );
  await page.locator('[data-testid^="harness-agent-cancel-btn-"]').click();
  await expectText(page, "body", "Cancelled");
  assert(
    await rowCount(`SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = $1`, [`${tag}-browser-lifecycle`]) === 0,
    "walkthrough cancellation preserved no-write state",
  );
  assert(await page.locator('[data-testid="card-security-posture"]').isVisible(), "security posture is visible");
  assert(await page.locator('[data-testid="card-harness-memory"]').isVisible(), "scoped memory is visible");
  assert(await page.locator('[data-testid="card-agent-directory"]').isVisible(), "agent directory is visible");
  const sessionRow = page.locator(`[data-testid="session-${ids.harnessSession}"]`);
  await page.locator(`[data-testid="button-rename-session-${ids.harnessSession}"]`).click();
  await sessionRow.locator('[data-testid="input-rename-session"]').fill(`${tag}-renamed`);
  await sessionRow.locator("button").first().click();
  await expectText(page, `[data-testid="session-${ids.harnessSession}"]`, `${tag}-renamed`);
  assert(true, "harness session rename lifecycle completed");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(`[data-testid="button-delete-session-${ids.harnessSession}"]`).click();
  await sessionRow.waitFor({ state: "detached" });
  assert(true, "harness session delete lifecycle completed");
}

async function directConfirmationBoundary() {
  console.log("\nHarness confirmation API boundary");
  const session: Record<string, unknown> = {};
  const req = {
    session,
    ip: "127.0.0.1",
    headers: { "user-agent": tag },
    get: () => tag,
  } as any;
  const cancelledSlug = `${tag}-direct-cancelled`;
  const confirmedSlug = `${tag}-direct-confirmed`;
  const proposalFor = (slug: string, title: string) => ({
    slug,
    title,
    description: `${tag} confirmation-boundary scenario`,
    role: "owner",
    featureArea: "task777",
    steps: [{ label: "Open admin", path: "/admin", caption: "Review the safe admin route." }],
    sortOrder: 0,
    isActive: false,
  });
  const before = await rowCount(
    `SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = ANY($1::text[])`,
    [[cancelledSlug, confirmedSlug]],
  );
  const cancelledProposal = await executeTool(
    "harness_walkthrough_create_scenario",
    { proposal: proposalFor(cancelledSlug, `${tag} Direct Cancelled`) },
    { req, userId: ownerId, role: "owner", userMessage: "remember this" },
    "harness-agent",
  );
  assert(
    cancelledProposal.needsConfirmation && !!cancelledProposal.data?.argsHash && !!cancelledProposal.data?.summary,
    "walkthrough write returns a structured confirmation proposal",
  );
  const afterProposal = await rowCount(
    `SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = ANY($1::text[])`,
    [[cancelledSlug, confirmedSlug]],
  );
  assert(afterProposal === before, "first invocation does not write");
  const wrong = await executePendingConfirmation(
    "harness_walkthrough_create_scenario",
    cancelledProposal.data.argsHash,
    { req, userId: ownerId, role: "owner" },
    "global",
  );
  assert(!wrong.success, "wrong-surface confirmation is rejected");
  assert(listPendingConfirmations(req, "harness").length === 1, "wrong-surface attempt leaves harness proposal pending");
  assert(
    await rowCount(`SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = $1`, [cancelledSlug]) === 0,
    "wrong-surface confirmation performs no walkthrough write",
  );
  const confirmedProposal = await executeTool(
    "harness_walkthrough_create_scenario",
    { proposal: proposalFor(confirmedSlug, `${tag} Direct Confirmed`) },
    { req, userId: ownerId, role: "owner", userMessage: "create this walkthrough" },
    "harness-agent",
  );
  assert(confirmedProposal.needsConfirmation && !!confirmedProposal.data?.argsHash, "second walkthrough action has an independent pending confirmation");
  assert(
    cancelPendingConfirmation(req, "harness_walkthrough_create_scenario", cancelledProposal.data.argsHash, "harness"),
    "first proposal can be cancelled only on its originating surface",
  );
  assert(listPendingConfirmations(req, "harness").length === 1, "cancelling one walkthrough proposal leaves the other isolated");
  const confirmed = await executePendingConfirmation(
    "harness_walkthrough_create_scenario",
    confirmedProposal.data.argsHash,
    { req, userId: ownerId, role: "owner" },
    "harness",
  );
  assert(confirmed.success, "correct originating-surface confirmation executes the selected walkthrough action");
  assert(
    await rowCount(`SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = $1`, [cancelledSlug]) === 0,
    "cancelled walkthrough proposal remains unwritten",
  );
  assert(
    await rowCount(`SELECT COUNT(*)::int AS n FROM walkthrough_scenarios WHERE slug = $1`, [confirmedSlug]) === 1,
    "confirmed walkthrough proposal creates exactly one scenario and no capture",
  );
  assert(
    await rowCount(
      `SELECT COUNT(*)::int AS n FROM walkthrough_runs r
        JOIN walkthrough_scenarios s ON s.id = r.scenario_id WHERE s.slug = $1`,
      [confirmedSlug],
    ) === 0,
    "scenario creation did not queue a capture run",
  );
}

async function main() {
  let browser;
  try {
    assert(process.env.NODE_ENV !== "production", "refusing to run against a production process");
    assert(process.env.ENABLE_TEST_LOGIN === "1", "development test login must be explicitly enabled");
    await cleanup();
    const cookie = await loginCookie();
    await seed();
    await directConfirmationBoundary();
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      userAgent: tag,
    });
    await context.addCookies([{ name: "connect.sid", value: cookie, url: BASE }]);
    await browserChecks(context);
    console.log("\nTask #777 UI safety and lifecycle check PASSED");
  } finally {
    await browser?.close().catch(() => {});
    await cleanup();
    await sessionPool.end();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("\nTask #777 check FAILED:", error);
    process.exit(1);
  },
);