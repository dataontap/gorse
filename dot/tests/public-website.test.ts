import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { mock } from "node:test";
import { applicationPool, sessionPool } from "../shared/db";
import { getDatabaseUrl } from "../shared/database-url";
import { websiteRouter } from "../server/routes-website";
import { cmsRouter } from "../server/routes-cms";
import { WEBSITE_DDL } from "../server/website-schema";
import { canManageWebsite, eligibleWebsiteAsset, eligibleWebsiteSource, parseWebsiteDraft, sanitizeWebsiteJson, validateWebsitePageFields } from "../server/website-policy";
import { publicDeveloperSections } from "../server/website-developer-content";
import { websiteSections } from "../shared/public-website";
import { websiteLandingDraft, websiteLandingFields } from "../shared/website-builtins";
import { brandRouteAllowed } from "../server/brand-workspace-access";
import { websiteGitProvider } from "../server/website-git";
import { readFileSync } from "node:fs";

const schema = `website_test_${randomUUID().replace(/-/g, "")}`;
let admin: Pool, pool: Pool, server: any, base: string;
const actor = randomUUID();
const draft = (slug: string) => ({ slug, title: "Synthetic public guide", summary: "Safe test fixture", content: "A reviewed example.", placement: "article", assetIds: [], links: [], downloadText: "" });
async function call(path: string, role = "anonymous", method = "GET", body?: any, headers: Record<string, string> = {}) {
  return fetch(base + path, { method, headers: { "Content-Type": "application/json", "X-Test-Role": role, ...headers }, body: body ? JSON.stringify(body) : undefined });
}
before(async () => {
  admin = new Pool({ connectionString: getDatabaseUrl() });
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = new Pool({ connectionString: getDatabaseUrl(), options: `-c search_path=${schema}`, max: 8 });
  for (const table of ["users", "cms_articles", "cms_article_versions", "cms_audit_log", "media_assets", "media_blobs"]) {
    await pool.query(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
  }
  await pool.query(WEBSITE_DDL);
  await pool.query("INSERT INTO users(id,email,name,role) VALUES($1,$2,'Website test','owner')", [actor, `website-${actor}@example.com`]);
  mock.method(applicationPool, "query", (...args: any[]) => (pool.query as any)(...args));
  mock.method(applicationPool, "connect", (...args: any[]) => (pool.connect as any)(...args));
  mock.method(sessionPool, "query", (...args: any[]) => (pool.query as any)(...args));
  mock.method(websiteGitProvider, "isConfigured", () => false);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.get("X-Test-Role") || "anonymous";
    req.user = role === "anonymous" ? undefined : { id: actor, role: role === "restricted-owner" || role === "owner-preview" ? "owner" : role } as any;
    (req as any).session = role === "owner-preview" ? { viewAsRole: "user" } : {};
    if (role === "restricted-owner") (req as any).brandAccess = { scoped: true };
    req.isAuthenticated = (() => !!req.user) as any;
    next();
  });
  app.use("/api/website", websiteRouter);
  app.use("/api/cms", cmsRouter);
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise<void>(resolve => server.close(resolve));
  mock.restoreAll();
  await pool?.end();
  await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin?.end();
});

test("all twelve developer adapters are informative, isolated from private datasets", async () => {
  assert.deepEqual(publicDeveloperSections.map(s => s.slug), [...websiteSections]);
  const result = await call("/api/website/developer-sections");
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.length, 12);
  for (const section of data) assert.ok(section.content.length > 100);
  assert.ok(data.find((s: any) => s.slug === "launch-checks").content.includes("do not certify"));
});
test("restricted workspace exception permits public reads only", () => {
  for (const path of ["/api/website/pages", "/api/website/pages/example", "/api/website/pages/example/download", `/api/website/pages/example/assets/${randomUUID()}/file`, "/api/website/developer-sections", "/api/website/capabilities"]) {
    assert.equal(brandRouteAllowed("GET", path), true);
    assert.equal(brandRouteAllowed("POST", path), false);
  }
  for (const path of ["/api/website/manage", "/api/website/import", "/api/website/manage-assets", "/api/website/manage/id/preview", "/api/website/pages/x/versions"]) {
    assert.equal(brandRouteAllowed("GET", path), false);
  }
});
test("anonymous and effective-role restrictions cover every editorial path", async () => {
  for (const role of ["anonymous", "user", "partner", "agent", "brandadmin", "restricted-owner", "owner-preview"]) {
    const cap = await (await call("/api/website/capabilities", role)).json();
    assert.equal(cap.canManage, false);
    for (const [path, method, body] of [
      ["/manage", "GET"], ["/manage-assets", "GET"], ["/manage", "POST", { draft: draft("denied") }],
      ["/inventory", "GET"], ["/builtins/home/preview", "GET"], ["/builtins/home/edit", "POST", {}],
      ["/import", "POST", { sourceKind: "help", sourceId: "ha-1" }],
      [`/manage/${randomUUID()}/preview`, "GET"], [`/manage/${randomUUID()}/assets/${randomUUID()}/file`, "GET"],
      [`/manage/${randomUUID()}`, "PUT", { draft: draft("denied"), version: 1 }],
      [`/manage/${randomUUID()}/publish`, "POST", { version: 1, confirm: true }],
      [`/manage/${randomUUID()}/withdraw`, "POST", { version: 1 }],
      [`/manage/${randomUUID()}/audit`, "GET"], [`/manage/${randomUUID()}/git-capture`, "POST", { version: 1 }],
    ] as any[]) {
      assert.equal((await call("/api/website" + path, role, method, body)).status, role === "anonymous" ? 401 : 403, `${role} ${path}`);
    }
  }
});
test("inventory and built-in previews enumerate all routes without creating records", async () => {
  const count = async () => Number((await pool.query("SELECT count(*) FROM website_pages")).rows[0].count);
  const beforeCount = await count();
  const result = await call("/api/website/inventory", "owner");
  assert.equal(result.status, 200);
  const inventory = await result.json();
  const builtins = inventory.filter((entry: any) => entry.builtinKey);
  assert.equal(builtins.length, 15);
  assert.deepEqual(builtins.slice(0, 3).map((entry: any) => entry.publicPath), ["/website", "/website/articles", "/website/support"]);
  for (const entry of builtins) {
    assert.ok(entry.title && entry.publicPath);
    const response = await call(`/api/website/builtins/${entry.builtinKey}/preview`, "admin");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("x-robots-tag")!, /noindex/);
    const preview = await response.json();
    assert.equal(preview.builtinKey, entry.builtinKey);
    if (entry.builtinKey.startsWith("developer-")) {
      const original = publicDeveloperSections.find(section => section.slug === preview.section)!;
      assert.equal(preview.title, original.title);
      assert.equal(preview.content, original.content);
    } else {
      assert.deepEqual(preview.pageFields, websiteLandingDraft(entry.builtinKey).pageFields);
    }
  }
  assert.equal(await count(), beforeCount);
  assert.equal((await call("/api/website/builtins/not-real/preview", "owner")).status, 404);
});
test("built-in initialization is concurrent-safe; draft edits, preview and publication retain one identity", async () => {
  const responses = await Promise.all(Array.from({ length: 4 }, () => call("/api/website/builtins/home/edit", "owner", "POST", {})));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 200, 200, 201]);
  const records = await Promise.all(responses.map(response => response.json()));
  assert.equal(new Set(records.map(record => record.id)).size, 1);
  let record = records[0];
  assert.equal(record.builtinKey, "home");
  assert.deepEqual(record.draft, websiteLandingDraft("home"));
  const root = `/api/website/manage/${record.id}`;
  assert.ok(!(await (await call("/api/website/pages")).json()).some((page: any) => page.builtinKey === "home"));
  const edited = { ...record.draft, title: "Edited synthetic homepage", pageFields: { ...record.draft.pageFields, headerTagline: "PRIVATE TEST NETWORK", ctaTitle: "An unpublished closing heading", pathsSummary: "" } };
  let response = await call(root, "admin", "PUT", { version: record.version, draft: edited });
  assert.equal(response.status, 200, await response.clone().text());
  record = await response.json();
  assert.equal((await call(root, "admin", "PUT", { version: 1, draft: edited })).status, 409);
  const preview = await (await call("/api/website/builtins/home/preview", "owner")).json();
  assert.equal(preview.id, record.id);
  assert.equal(preview.pageFields.ctaTitle, edited.pageFields.ctaTitle);
  assert.equal(preview.pageFields.pathsSummary, "");
  assert.equal(preview.pageFields.headerTagline, "PRIVATE TEST NETWORK");
  assert.equal((await call("/api/website/pages/" + record.draft.slug)).status, 404);
  assert.equal((await call(root + "/publish", "owner", "POST", { version: record.version })).status, 400);
  record = await (await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).json();
  const live = await (await call("/api/website/pages/" + record.draft.slug)).json();
  assert.equal(live.builtinKey, "home");
  assert.equal(live.pageFields.ctaTitle, edited.pageFields.ctaTitle);
  assert.equal(live.pageFields.pathsSummary, "");
  assert.equal(live.pageFields.headerTagline, "PRIVATE TEST NETWORK");
  assert.ok(!("sourceKind" in live) && !("sourceId" in live) && !("createdBy" in live));
  const again = await (await call("/api/website/builtins/home/edit", "admin", "POST", {})).json();
  assert.equal(again.id, record.id);
  const newerDraft = { ...record.draft, pageFields: { ...record.draft.pageFields, ctaTitle: "Another private heading" } };
  record = await (await call(root, "owner", "PUT", { version: record.version, draft: newerDraft })).json();
  assert.equal((await (await call("/api/website/pages/" + record.draft.slug)).json()).pageFields.ctaTitle, edited.pageFields.ctaTitle);
  record = await (await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).json();
  assert.equal((await (await call("/api/website/pages/" + record.draft.slug)).json()).pageFields.ctaTitle, newerDraft.pageFields.ctaTitle);
  const inventory = await (await call("/api/website/inventory", "owner")).json();
  assert.equal(inventory.filter((entry: any) => entry.builtinKey === "home").length, 1);
  assert.equal(inventory.find((entry: any) => entry.builtinKey === "home").record.id, record.id);
  assert.equal(Number((await pool.query("SELECT count(*) FROM website_pages WHERE builtin_key='home'")).rows[0].count), 1);
  assert.equal((await call(root + "/withdraw", "owner", "POST", { version: record.version })).status, 200);
  assert.ok(!(await (await call("/api/website/pages")).json()).some((page: any) => page.builtinKey === "home"));
});
test("header tagline is editable while older homepage revisions stay valid", () => {
  const home = websiteLandingDraft("home");
  assert.equal(home.pageFields?.headerTagline, "PRIVATE NETWORK DEMO");
  assert.doesNotThrow(() => validateWebsitePageFields(home, "home"));
  const legacy = { ...home, pageFields: { ...home.pageFields } };
  delete legacy.pageFields.headerTagline;
  assert.doesNotThrow(() => validateWebsitePageFields(legacy, "home"));
  delete legacy.pageFields.primaryLabel;
  assert.throws(() => validateWebsitePageFields(legacy, "home"), /Keep all built-in/);
  assert.throws(() => validateWebsitePageFields({ ...home, pageFields: { ...home.pageFields, headerTagline: 42 as any } }, "home"), /Keep all built-in/);
});
test("built-in bindings lock routes and validate every field and public destination", async () => {
  const record = await (await call("/api/website/builtins/support/edit", "owner", "POST", {})).json();
  const root = `/api/website/manage/${record.id}`;
  for (const changed of [
    { ...record.draft, slug: "hijacked" },
    { ...record.draft, placement: "article" },
    { ...record.draft, section: "about" },
    { ...record.draft, pageFields: {} },
    { ...record.draft, pageFields: { ...record.draft.pageFields, arbitrary: "field" } },
    { ...record.draft, pageFields: { ...record.draft.pageFields, ctaTitle: "<script>bad()</script>" } },
    { ...record.draft, pageFields: undefined },
  ]) assert.equal((await call(root, "owner", "PUT", { version: record.version, draft: changed })).status, 400);
  const home = await (await call("/api/website/builtins/home/edit", "owner", "POST", {})).json();
  for (const url of ["//evil.example.com", "javascript:alert(1)", "/admin/developers", "/website/manage", "/website/preview/id", "/website/../admin", "/website?redirect=evil", "/website/%2f%2fevil", "https://example.com"]) {
    assert.equal((await call(`/api/website/manage/${home.id}`, "owner", "PUT", {
      version: home.version, draft: { ...home.draft, pageFields: { ...home.draft.pageFields, primaryUrl: url } },
    })).status, 400, url);
  }
  assert.equal((await call("/api/website/manage", "owner", "POST", { draft: { ...draft("field-injection"), pageFields: { ctaTitle: "Fake landing" } } })).status, 400);
  assert.equal((await call("/api/website/manage", "owner", "POST", { draft: { ...draft("blank"), content: "" } })).status, 400);
  assert.equal((await call("/api/website/builtins/not-real/edit", "owner", "POST", {})).status, 404);
  assert.equal(websiteLandingFields.home.filter(field => field.kind === "url").length, 10);
  // Optional (later-added) destinations may be omitted, but are still validated when present.
  assert.equal((await call(`/api/website/manage/${home.id}`, "owner", "PUT", {
    version: home.version, draft: { ...home.draft, pageFields: { ...home.draft.pageFields, articlesEmptyUrl: "//evil.example.com" } },
  })).status, 400);
});
test("developer edits adopt an existing reviewed override instead of creating a duplicate", async () => {
  let existing = await (await call("/api/website/manage", "admin", "POST", { draft: { ...draft("existing-guide"), title: "Existing guide text", placement: "developer", section: "guide" } })).json();
  existing = await (await call(`/api/website/manage/${existing.id}/publish`, "owner", "POST", { version: existing.version, confirm: true })).json();
  const inventory = await (await call("/api/website/inventory", "admin")).json();
  assert.equal(inventory.filter((entry: any) => entry.record?.id === existing.id).length, 1);
  assert.equal(inventory.find((entry: any) => entry.builtinKey === "developer-guide").record.id, existing.id);
  const adoptedResponse = await call("/api/website/builtins/developer-guide/edit", "owner", "POST", {});
  assert.equal(adoptedResponse.status, 200);
  const adopted = await adoptedResponse.json();
  assert.equal(adopted.id, existing.id);
  assert.equal(adopted.version, existing.version);
  assert.equal(adopted.liveRevision, existing.liveRevision);
  assert.deepEqual(adopted.draft, existing.draft);
  assert.equal(adopted.builtinKey, "developer-guide");
  assert.equal((await (await call("/api/website/pages/existing-guide")).json()).content, existing.draft.content);
  assert.equal(Number((await pool.query("SELECT count(*) FROM website_pages WHERE draft->>'section'='guide'")).rows[0].count), 1);
  const about = await (await call("/api/website/builtins/developer-about/edit", "admin", "POST", {})).json();
  assert.equal(about.draft.content, publicDeveloperSections[0].content);
});
test("existing article URLs survive built-in slug collisions and unrelated draft moves", async () => {
  let article = await (await call("/api/website/manage", "owner", "POST", { draft: draft("website-knowledge") })).json();
  const root = `/api/website/manage/${article.id}`;
  article = await (await call(root + "/publish", "owner", "POST", { version: article.version, confirm: true })).json();
  const builtin = await (await call("/api/website/builtins/knowledge/edit", "owner", "POST", {})).json();
  assert.notEqual(builtin.draft.slug, article.draft.slug);
  assert.equal((await call(`/api/website/manage/${builtin.id}/publish`, "owner", "POST", { version: builtin.version, confirm: true })).status, 200);
  assert.equal((await (await call("/api/website/pages/website-knowledge")).json()).id, article.id);
  article = await (await call(root, "owner", "PUT", { version: article.version, draft: { ...article.draft, slug: "private-new-slug", placement: "developer", section: "tests" } })).json();
  const inventory = await (await call("/api/website/inventory", "owner")).json();
  assert.equal(inventory.find((entry: any) => entry.record?.id === article.id).publicPath, "/website/articles/website-knowledge");
  assert.equal(inventory.find((entry: any) => entry.builtinKey === "knowledge").publicPath, "/website/articles");
  assert.equal((await call("/api/website/pages/private-new-slug")).status, 404);
});
test("create, preview, publish, isolate edits, optimistic conflict, update and withdraw", async () => {
  const created = await call("/api/website/manage", "admin", "POST", { draft: draft("revision-isolation") });
  assert.equal(created.status, 201);
  let record = await created.json();
  const root = `/api/website/manage/${record.id}`;
  assert.equal((await call("/api/website/pages/revision-isolation")).status, 404);
  const preview = await call(root + "/preview", "owner");
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("cache-control")!, /no-store/);
  assert.match(preview.headers.get("x-robots-tag")!, /noindex/);
  assert.equal((await call(root + "/publish", "owner", "POST", { version: record.version })).status, 400);
  record = await (await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).json();
  assert.ok(record.liveRevision);
  const approved = await (await call("/api/website/pages/revision-isolation")).json();
  assert.equal(approved.content, "A reviewed example.");
  assert.ok(!("createdBy" in approved) && !("sourceId" in approved) && !("draft" in approved));
  const edited = { ...record.draft, content: "A second unpublished revision.", downloadText: "A reviewed download." };
  const oldVersion = record.version;
  record = await (await call(root, "admin", "PUT", { version: oldVersion, draft: edited })).json();
  assert.equal((await call(root, "admin", "PUT", { version: oldVersion, draft: edited })).status, 409);
  assert.equal((await (await call("/api/website/pages/revision-isolation")).json()).content, approved.content);
  assert.equal((await call("/api/website/pages/revision-isolation/download")).status, 404);
  record = await (await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).json();
  assert.equal(await (await call("/api/website/pages/revision-isolation/download")).text(), "A reviewed download.");
  const audit = await (await call(root + "/audit", "admin")).json();
  assert.deepEqual(audit.map((a: any) => a.action), ["publish", "save-draft", "publish", "create"]);
  assert.equal((await call(root + "/withdraw", "owner", "POST", { version: record.version })).status, 200);
  assert.equal((await call("/api/website/pages/revision-isolation")).status, 404);
  assert.equal((await call("/api/website/pages/revision-isolation/download")).status, 404);
});
test("CMS string creation works; import does not publish existing content and rejects restricted sources", async () => {
  const created = await call("/api/cms/articles", "owner", "POST", { title: "CMS synthetic guide", content: "Safe CMS example", summary: "Example", audienceRole: "all", category: "General" });
  assert.equal(created.status, 201, await created.clone().text());
  const article = (await created.json()).data;
  assert.equal(typeof article.title, "string");
  const imported = await call("/api/website/import", "admin", "POST", { sourceKind: "cms", sourceId: article.id });
  assert.equal(imported.status, 201);
  const record = await imported.json();
  assert.equal(record.liveRevision, null);
  assert.equal((await call("/api/website/pages/" + record.draft.slug)).status, 404);
  assert.equal((await (await call("/api/website/import", "admin", "POST", { sourceKind: "cms", sourceId: article.id })).json()).id, record.id);
  await pool.query("UPDATE cms_articles SET category='boss' WHERE id=$1", [article.id]);
  assert.equal((await call(`/api/website/manage/${record.id}/preview`, "owner")).status, 409);
  assert.equal((await call(`/api/website/manage/${record.id}/publish`, "owner", "POST", { version: record.version, confirm: true })).status, 409);
  assert.equal((await call("/api/website/import", "owner", "POST", { sourceKind: "cms", sourceId: article.id })).status, 409);
  const help = await call("/api/website/import", "admin", "POST", { sourceKind: "help", sourceId: "ha-1" });
  assert.equal(help.status, 201);
});
test("approved media snapshots, direct URLs, ranges, expiry and withdrawal share the policy", async () => {
  const id = randomUUID();
  const bytes = Buffer.from('{"slides":[{"title":"Safe slide","bullets":["Reviewed example"],"prompt":"PRIVATE"}],"generationParams":{"secret":"PRIVATE"}}');
  await pool.query(`INSERT INTO media_assets(id,title,prompt,media_type,provider,storage_key,mime_type,status,created_by_user_id,expires_at)
    VALUES($1,'Synthetic slides','PRIVATE GENERATION PROMPT','presentation','fixture',$2,'application/json','ready',$3,now()+interval '1 day')`, [id, `media/${id}/slides.json`, actor]);
  await pool.query("INSERT INTO media_blobs(asset_id,kind,mime_type,size_bytes,content) VALUES($1,'file','application/json',$2,$3)", [id, bytes.length, bytes]);
  let record = await (await call("/api/website/manage", "owner", "POST", { draft: { ...draft("media-fixture"), assetIds: [id] } })).json();
  const root = `/api/website/manage/${record.id}`;
  assert.equal((await call(root + `/assets/${id}/file`)).status, 401);
  const preview = await call(root + `/assets/${id}/file`, "owner");
  assert.equal(preview.status, 200);
  assert.ok(!(await preview.text()).includes("PRIVATE"));
  record = await (await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).json();
  const url = `/api/website/pages/media-fixture/assets/${id}/file`;
  const live = await call(url);
  assert.equal(live.status, 200);
  assert.ok(!(await live.clone().text()).includes("PRIVATE"));
  assert.match(live.headers.get("cache-control")!, /no-store/);
  const range = await call(url, "anonymous", "GET", undefined, { Range: "bytes=0-9" });
  assert.equal(range.status, 206);
  assert.equal((await range.text()).length, 10);
  assert.equal((await call(url, "anonymous", "GET", undefined, { Range: "bytes=999999-" })).status, 416);
  await pool.query("UPDATE media_blobs SET content=$2 WHERE asset_id=$1", [id, Buffer.from('{"slides":[{"title":"Unapproved edit","bullets":[]}]}')]);
  assert.ok(!(await (await call(url)).text()).includes("Unapproved"));
  assert.equal((await call(`/api/website/pages/media-fixture/assets/${randomUUID()}/file`)).status, 404);
  await pool.query("UPDATE media_assets SET expires_at=now()-interval '1 second' WHERE id=$1", [id]);
  assert.equal((await call(url)).status, 404);
  assert.equal((await call("/api/website/pages/media-fixture")).status, 404);
  assert.equal((await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).status, 409);
  assert.equal((await call(root + "/withdraw", "owner", "POST", { version: record.version })).status, 200);
  assert.equal(Number((await pool.query("SELECT count(*) FROM website_asset_revisions WHERE page_id=$1", [record.id])).rows[0].count), 0);
});
test("Git capture stays draft-only and every public projection omits private identities", async () => {
  let record = await (await call("/api/website/manage", "owner", "POST", { draft: { ...draft("git-fixture"), placement: "developer", section: "code-deployments" } })).json();
  const root = `/api/website/manage/${record.id}`;
  record = await (await call(root + "/git-capture", "owner", "POST", { version: record.version })).json();
  assert.ok(record.git);
  assert.equal((await call("/api/website/pages/git-fixture")).status, 404);
  assert.equal((await call(root + "/publish", "owner", "POST", { version: record.version, confirm: true })).status, 200);
  const page = await (await call("/api/website/pages/git-fixture")).json();
  const json = JSON.stringify(page.git);
  assert.ok(!/@|email|author|repoUrl|subject|sha|branch|prompt|mapping/i.test(json));
  if (page.git.status === "available") {
    assert.equal(page.git.days.length, 84);
    assert.equal(page.git.days.reduce((sum: number, d: any) => sum + d.commits, 0), page.git.totalCommits);
    assert.equal(page.git.contributors.reduce((sum: number, c: any) => sum + c.commits, 0), page.git.totalCommits);
  }
});
test("unsafe HTML/URLs, owner material and internal recordings fail closed", () => {
  for (const content of ["<script>alert(1)</script>", "@walkthrough-video[X](id)", "/uploads/cms/private.png", "javascript:alert(1)", "/api/media/id/file"]) {
    assert.throws(() => parseWebsiteDraft({ ...draft("unsafe"), content }));
  }
  for (const url of ["javascript:alert(1)", "http://example.com", "https://user:password@example.com", "https://example.com?token=secret"]) {
    assert.throws(() => parseWebsiteDraft({ ...draft("unsafe"), links: [{ label: "Unsafe", url }] }));
  }
  for (const source of [{ origin: "boss-private" }, { category: "boss" }, { origin: "walkthrough" }, { tags: ["boss-private"] }]) assert.equal(eligibleWebsiteSource(source), false);
  for (const generationParams of [{ ownerOnly: true }, { adminOnly: true }, { walkthroughAudience: "all" }]) {
    assert.equal(eligibleWebsiteAsset({ status: "ready", storageKey: "media/a/x.png", mediaType: "image", generationParams, expiresAt: new Date(Date.now() + 1000), createdByUserId: actor }), false);
  }
  assert.throws(() => sanitizeWebsiteJson(Buffer.from('{"secret":"no"}'), "presentation"));
});
test("public developer renderer cannot fetch private portal feeds or execute raw markup", () => {
  for (const path of ["client/src/pages/website.tsx", "client/src/components/website-renderer.tsx", "client/src/hooks/use-website.ts"]) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, /\/api\/(?:admin|git-activity|help|media|cms)\//);
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|<iframe|swagger-ui/);
  }
});
