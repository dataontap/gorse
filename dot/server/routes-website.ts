import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { applicationPool as pool } from "@shared/db";
import { websiteDraftSchema, type WebsitePage, type WebsiteAsset, type WebsiteRecord } from "@shared/public-website";
import { ensureWebsiteSchema } from "./website-schema";
import { canManageWebsite, eligibleWebsiteAsset, eligibleWebsiteSource, parseWebsiteDraft, sanitizeWebsiteJson, websiteMimeTypes, validateWebsitePageFields } from "./website-policy";
import { builtinRecord, getWebsiteBuiltin, websiteInventory } from "./website-builtins";
import { websitePublicPath } from "@shared/website-builtins";
import { publicDeveloperSections } from "./website-developer-content";
import { captureWebsiteGit } from "./website-git";
import * as storage from "./storage";
import { getWebsiteHelpSource } from "./routes-help-articles";
import { readAssetFileWithFallback } from "./media-storage";

export const websiteRouter = Router();
const uuid = z.string().uuid();
const versionSchema = z.object({ version: z.number().int().positive() });
const wrap = (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
class WebsiteError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function missing(): never { throw new WebsiteError(404, "Not found"); }
function management(req: Request, res: Response, next: NextFunction) {
  if (!canManageWebsite(req)) return res.status(req.isAuthenticated?.() ? 403 : 401).json({ error: "Unrestricted Admin or Owner access required" });
  next();
}
websiteRouter.use((_req, res, next) => {
  // Revocation and preview separation must survive CDN/browser caches.
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Vary": "Cookie, Authorization" });
  next();
});
websiteRouter.get("/capabilities", (req, res) => res.json({ canManage: canManageWebsite(req) }));
websiteRouter.get("/developer-sections", (_req, res) => res.json(publicDeveloperSections));
websiteRouter.use((_req, _res, next) => { ensureWebsiteSchema().then(() => next(), next); });

async function sourceAllowed(row: any) {
  if (row.source_kind === "manual") return true;
  const source = row.source_kind === "cms"
    ? await storage.getCmsArticle(row.source_id)
    : getWebsiteHelpSource(row.source_id);
  if (!eligibleWebsiteSource(source)) return false;
  if (row.source_kind === "cms") {
    const versions = await storage.getCmsArticleVersions(row.source_id);
    // Changing the current category/tags must not launder a previously
    // restricted source into the public authoring adapter.
    if (versions.some(version => !eligibleWebsiteSource(version))) return false;
  }
  return true;
}
async function assertSource(row: any) {
  if (!(await sourceAllowed(row))) throw new WebsiteError(409, "Source is missing or restricted; it cannot be published on the public website");
}
function record(row: any) {
  return { id: row.id, sourceKind: row.source_kind, sourceId: row.source_id, draft: row.draft,
    version: row.version, liveRevision: row.live_revision, updatedAt: row.updated_at, git: row.draft_git || undefined,
    builtinKey: row.builtin_key || undefined, liveSlug: row.live_slug || undefined,
    ...(row.live_payload ? { livePath: websitePublicPath({ ...row.live_payload, builtinKey: row.builtin_key || undefined }) } : {}) };
}
async function allRecords(client: any = pool): Promise<WebsiteRecord[]> {
  return (await client.query(`SELECT p.*, r.payload AS live_payload FROM website_pages p
    LEFT JOIN website_revisions r ON r.page_id=p.id AND r.revision=p.live_revision
    ORDER BY p.updated_at DESC, p.id`)).rows.map(record);
}
function validateBoundDraft(row: any, draft: any) {
  validateWebsitePageFields(draft, row.builtin_key);
  const builtin = row.builtin_key && getWebsiteBuiltin(row.builtin_key);
  if (builtin && (draft.placement !== builtin.draft.placement || draft.section !== builtin.draft.section ||
      draft.slug !== row.draft.slug)) {
    throw new WebsiteError(400, "The existing page address and placement are fixed");
  }
}
async function getRecord(id: string, client: any = pool, lock = false) {
  if (!uuid.safeParse(id).success) missing();
  const { rows } = await client.query(`SELECT * FROM website_pages WHERE id=$1 ${lock ? "FOR UPDATE" : ""}`, [id]);
  if (!rows[0]) missing();
  return rows[0];
}
async function audit(client: PoolClient, req: Request, row: any, action: string) {
  await client.query("INSERT INTO website_audit(page_id,action,actor_id,version) VALUES($1,$2,$3,$4)",
    [row.id, action, req.user!.id, row.version]);
}
async function mutate(req: Request, action: string, change: (client: PoolClient, row: any) => Promise<void>) {
  const { version } = versionSchema.parse(req.body);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('website-builtins'))");
    const row = await getRecord(req.params.id, client, true);
    if (row.version !== version) throw new WebsiteError(409, "This draft changed. Reload before saving or publishing");
    await assertSource(row);
    await change(client, row);
    const next = await getRecord(row.id, client);
    await audit(client, req, next, action);
    await client.query("COMMIT");
    return record(next);
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
function assetMeta(a: any): WebsiteAsset {
  return { id: a.id, title: a.title, mediaType: a.mediaType, mimeType: a.mimeType,
    expiresAt: new Date(a.expiresAt).toISOString(), thumbnail: !!a.thumbnailKey };
}
async function assetsForDraft(row: any) {
  const assets = [];
  for (const id of row.draft.assetIds) {
    const asset = await storage.getMediaAsset(id);
    if (!eligibleWebsiteAsset(asset)) throw new WebsiteError(409, "An attached asset is expired, not ready or restricted. Remove or replace it; retention is not extended by publishing");
    assets.push(asset!);
  }
  return assets;
}
async function readWebsiteAsset(asset: any, kind: "file" | "thumbnail") {
  const key = kind === "file" ? asset.storageKey : asset.thumbnailKey;
  if (!key) missing();
  const blob = await readAssetFileWithFallback(key);
  if (!blob) throw new WebsiteError(409, "Asset bytes are missing. Regenerate or remove the attachment");
  if (!websiteMimeTypes.has(blob.mimeType) || (kind === "thumbnail" && !blob.mimeType.startsWith("image/"))) {
    throw new WebsiteError(409, "This asset format is not eligible for public delivery");
  }
  return { mimeType: blob.mimeType, buffer: blob.mimeType === "application/json"
    ? sanitizeWebsiteJson(blob.buffer, asset.mediaType) : blob.buffer };
}
function pageProjection(payload: any): WebsitePage {
  // Parse/strip at the anonymous boundary, not only at authoring time.
  const { slug, title, summary, content, placement, section, assetIds, links, downloadText, gitDetails, pageFields } = payload;
  const parsed = websiteDraftSchema.parse({ slug, title, summary, content, placement, section, assetIds, links, downloadText, gitDetails, pageFields });
  return { ...parsed, id: payload.id, revision: payload.revision, publishedAt: payload.publishedAt,
    ...(getWebsiteBuiltin(payload.builtinKey) ? { builtinKey: payload.builtinKey } : {}),
    assets: (payload.assets || []).map((a: any) => ({
      id: a.id, title: a.title, mediaType: a.mediaType, mimeType: a.mimeType,
      expiresAt: a.expiresAt, thumbnail: !!a.thumbnail,
    })),
    ...(payload.git ? { git: {
      source: payload.git.source, from: payload.git.from, to: payload.git.to, generatedAt: payload.git.generatedAt,
      incomplete: !!payload.git.incomplete, status: payload.git.status,
      totalCommits: payload.git.totalCommits, activeDays: payload.git.activeDays,
      days: payload.git.days.map((d: any) => ({ date: d.date, commits: d.commits })),
      contributors: payload.git.contributors.map((c: any) => ({ name: c.name, commits: c.commits })),
    } } : {}),
  };
}
async function livePage(slug: string) {
  const { rows } = await pool.query(`SELECT p.*,r.payload FROM website_pages p
    JOIN website_revisions r ON r.page_id=p.id AND r.revision=p.live_revision WHERE p.live_slug=$1`, [slug]);
  const row = rows[0];
  if (!row || !(await sourceAllowed(row))) missing();
  // Metadata comes from the approved revision; expiry and classification can
  // only REMOVE availability. Later drafts never replace approved bytes.
  const payload = pageProjection({ ...row.payload, builtinKey: row.builtin_key || undefined });
  for (const asset of payload.assets) {
    const current = await storage.getMediaAsset(asset.id);
    if (!eligibleWebsiteAsset(current) || !asset.expiresAt || new Date(asset.expiresAt) <= new Date()) missing();
  }
  return payload;
}
websiteRouter.get("/pages", wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT live_slug FROM website_pages WHERE live_revision IS NOT NULL ORDER BY (builtin_key IS NOT NULL) DESC, updated_at DESC, id");
  const pages = [];
  for (const row of rows) {
    try { pages.push(await livePage(row.live_slug)); }
    catch (error) { if (!(error instanceof WebsiteError && error.status === 404)) throw error; }
  }
  const q = typeof req.query.q === "string" ? req.query.q.toLowerCase().slice(0, 200) : "";
  res.json(pages.filter(p => !q || `${p.title} ${p.summary} ${p.content}`.toLowerCase().includes(q)));
}));
websiteRouter.get("/pages/:slug", wrap(async (req, res) => res.json(await livePage(req.params.slug))));
websiteRouter.get("/pages/:slug/download", wrap(async (req, res) => {
  const page = await livePage(req.params.slug);
  if (!page.downloadText) missing();
  res.set({ "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${page.slug}-reference.txt"` });
  res.send(page.downloadText);
}));
function sendBytes(req: Request, res: Response, blob: { mimeType: string; buffer: Buffer }) {
  res.set({ "Content-Type": blob.mimeType, "Content-Security-Policy": "default-src 'none'; sandbox", "Accept-Ranges": "bytes" });
  if (req.query.download === "1") res.set("Content-Disposition", 'attachment; filename="approved-asset"');
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    const size = blob.buffer.length;
    let start = m?.[1] ? Number(m[1]) : Math.max(0, size - Number(m?.[2]));
    const end = m?.[1] && m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (!m || (!m[1] && !m[2]) || !Number.isSafeInteger(start) || start > end || start < 0) {
      res.set("Content-Range", `bytes */${size}`).status(416).end(); return;
    }
    res.set({ "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) });
    res.status(206).end(blob.buffer.subarray(start, end + 1)); return;
  }
  res.set("Content-Length", String(blob.buffer.length)).end(blob.buffer);
}
websiteRouter.get("/pages/:slug/assets/:assetId/:kind", wrap(async (req, res) => {
  const page = await livePage(req.params.slug);
  if (!page.assets.some(a => a.id === req.params.assetId) || !["file", "thumbnail"].includes(req.params.kind)) missing();
  const { rows } = await pool.query(`SELECT mime_type,content FROM website_asset_revisions
    WHERE page_id=$1 AND revision=$2 AND asset_id=$3 AND kind=$4 AND expires_at>now()`,
  [page.id, page.revision, req.params.assetId, req.params.kind]);
  if (!rows[0]) missing();
  sendBytes(req, res, { mimeType: rows[0].mime_type, buffer: rows[0].content });
}));

// All editorial routes, including preview bytes, have the same role boundary.
websiteRouter.use(management);
websiteRouter.use((_req, res, next) => { res.set("X-Robots-Tag", "noindex, nofollow, noarchive"); next(); });
websiteRouter.get("/manage-assets", wrap(async (_req, res) => {
  const all = await storage.listMediaAssetsAdmin();
  res.json(all.filter(a => eligibleWebsiteAsset(a)).map(assetMeta));
}));
websiteRouter.get("/manage", wrap(async (_req, res) => {
  res.json(await allRecords());
}));
websiteRouter.get("/inventory", wrap(async (_req, res) => {
  res.json(websiteInventory(await allRecords()));
}));
websiteRouter.get("/builtins/:key/preview", wrap(async (req, res) => {
  const builtin = getWebsiteBuiltin(req.params.key);
  if (!builtin) missing();
  const existing = builtinRecord(builtin.key, await allRecords());
  if (existing) {
    const row = await getRecord(existing.id);
    await assertSource(row);
    const assets = await assetsForDraft(row);
    return res.json({ ...row.draft, builtinKey: builtin.key, id: row.id, revision: row.version, assets: assets.map(assetMeta), git: row.draft_git || undefined });
  }
  res.json({ ...builtin.draft, builtinKey: builtin.key, id: `builtin-${builtin.key}`, revision: 0, assets: [] });
}));
websiteRouter.post("/builtins/:key/edit", wrap(async (req, res) => {
  const builtin = getWebsiteBuiltin(req.params.key);
  if (!builtin) missing();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Every canonical section claim/publication shares this transaction-scoped
    // lock, including legacy overrides. GET inventory/preview never writes.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('website-builtins'))");
    const records = await allRecords(client);
    const existing = builtinRecord(builtin.key, records);
    let row;
    let created = false;
    if (existing) {
      row = await getRecord(existing.id, client, true);
      await assertSource(row);
      if (!row.builtin_key) {
        await client.query("UPDATE website_pages SET builtin_key=$2 WHERE id=$1", [row.id, builtin.key]);
        row.builtin_key = builtin.key;
        await audit(client, req, row, "adopt-built-in");
      }
    } else {
      const draft = { ...builtin.draft };
      if (records.some(record => record.draft.slug === draft.slug || record.liveSlug === draft.slug)) {
        draft.slug = `${draft.slug}-${randomUUID()}`;
      }
      row = (await client.query("INSERT INTO website_pages(source_kind,builtin_key,draft,created_by) VALUES('manual',$1,$2,$3) RETURNING *",
        [builtin.key, draft, req.user!.id])).rows[0];
      await audit(client, req, row, "create-built-in-draft");
      created = true;
    }
    await client.query("COMMIT");
    res.status(created ? 201 : 200).json(record(row));
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}));
websiteRouter.post("/manage", wrap(async (req, res) => {
  const draft = parseWebsiteDraft(req.body.draft);
  validateWebsitePageFields(draft);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("INSERT INTO website_pages(source_kind,draft,created_by) VALUES('manual',$1,$2) RETURNING *", [draft, req.user!.id]);
    await audit(client, req, rows[0], "create");
    await client.query("COMMIT");
    res.status(201).json(record(rows[0]));
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}));
websiteRouter.post("/import", wrap(async (req, res) => {
  const { sourceKind, sourceId } = z.object({ sourceKind: z.enum(["cms", "help"]), sourceId: z.string().min(1).max(128) }).parse(req.body);
  const source: any = sourceKind === "cms" ? await storage.getCmsArticle(sourceId) : getWebsiteHelpSource(sourceId);
  if (!(await sourceAllowed({ source_kind: sourceKind, source_id: sourceId }))) throw new WebsiteError(409, "This source is missing, internal-only or owner-only and cannot be imported");
  const text = (v: any) => typeof v === "string" ? v : v?.en || "";
  const slug = (source.slug || text(source.title)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "article";
  const draft = parseWebsiteDraft({
    slug, title: text(source.title), content: text(source.content), summary: text(source.summary),
    placement: sourceKind === "help" ? "support" : "article",
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(`INSERT INTO website_pages(source_kind,source_id,draft,created_by) VALUES($1,$2,$3,$4)
      ON CONFLICT(source_kind,source_id) DO NOTHING RETURNING *`, [sourceKind, sourceId, draft, req.user!.id]);
    const row = result.rows[0] || (await client.query("SELECT * FROM website_pages WHERE source_kind=$1 AND source_id=$2", [sourceKind, sourceId])).rows[0];
    if (result.rows[0]) await audit(client, req, row, "import");
    await client.query("COMMIT");
    res.status(result.rows[0] ? 201 : 200).json(record(row));
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}));
websiteRouter.get("/manage/:id", wrap(async (req, res) => {
  const row = await getRecord(req.params.id);
  await assertSource(row);
  res.json(record(row));
}));
websiteRouter.put("/manage/:id", wrap(async (req, res) => {
  const draft = parseWebsiteDraft(req.body.draft);
  res.json(await mutate(req, "save-draft", async (client, row) => {
    validateBoundDraft(row, draft);
    await client.query(`UPDATE website_pages SET draft=$2,version=version+1,updated_at=now(),
      draft_git=CASE WHEN $3::boolean THEN draft_git ELSE NULL END WHERE id=$1`,
    [row.id, draft, draft.placement === "developer" && draft.section === "code-deployments"]);
  }));
}));
websiteRouter.get("/manage/:id/preview", wrap(async (req, res) => {
  const row = await getRecord(req.params.id);
  await assertSource(row);
  const assets = await assetsForDraft(row);
  res.json({ ...row.draft, builtinKey: row.builtin_key || undefined, id: row.id, revision: row.version, assets: assets.map(assetMeta), git: row.draft_git || undefined });
}));
websiteRouter.get("/manage/:id/assets/:assetId/:kind", wrap(async (req, res) => {
  const row = await getRecord(req.params.id);
  await assertSource(row);
  if (!row.draft.assetIds.includes(req.params.assetId) || !["file", "thumbnail"].includes(req.params.kind)) missing();
  const asset = await storage.getMediaAsset(req.params.assetId);
  if (!eligibleWebsiteAsset(asset)) missing();
  sendBytes(req, res, await readWebsiteAsset(asset, req.params.kind as "file" | "thumbnail"));
}));
websiteRouter.post("/manage/:id/git-capture", wrap(async (req, res) => {
  res.json(await mutate(req, "capture-git-draft", async (client, row) => {
    if (row.draft.placement !== "developer" || row.draft.section !== "code-deployments") throw new WebsiteError(400, "Git activity belongs to Code & Deployments");
    const git = await captureWebsiteGit();
    await client.query("UPDATE website_pages SET draft_git=$2,version=version+1,updated_at=now() WHERE id=$1", [row.id, git]);
  }));
}));
websiteRouter.post("/manage/:id/publish", wrap(async (req, res) => {
  if (req.body.confirm !== true) throw new WebsiteError(400, "Explicit approval of this revision, assets, fields, links and downloads is required");
  res.json(await mutate(req, "publish", async (client, row) => {
    const draft = parseWebsiteDraft(row.draft);
    validateBoundDraft(row, draft);
    const assets = await assetsForDraft(row);
    const payload = { ...draft, id: row.id, revision: row.version, publishedAt: new Date().toISOString(),
      assets: assets.map(assetMeta), ...(row.draft_git ? { git: row.draft_git } : {}) };
    await client.query("INSERT INTO website_revisions(page_id,revision,slug,payload,approved_by) VALUES($1,$2,$3,$4,$5)",
      [row.id, row.version, draft.slug, payload, req.user!.id]);
    for (const asset of assets) {
      for (const kind of (asset.thumbnailKey ? ["file", "thumbnail"] : ["file"]) as ("file" | "thumbnail")[]) {
        const blob = await readWebsiteAsset(asset, kind);
        await client.query(`INSERT INTO website_asset_revisions(page_id,revision,asset_id,kind,mime_type,content,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7)`, [row.id, row.version, asset.id, kind, blob.mimeType, blob.buffer, asset.expiresAt]);
      }
    }
    await client.query("UPDATE website_pages SET live_revision=version,live_slug=$2,version=version+1,updated_at=now() WHERE id=$1", [row.id, draft.slug]);
    // Keep historical text/audit, not indefinitely retained generated bytes.
    await client.query("DELETE FROM website_asset_revisions WHERE page_id=$1 AND revision<>$2", [row.id, row.version]);
    await client.query("DELETE FROM website_asset_revisions WHERE expires_at<=now()");
  }));
}));
websiteRouter.post("/manage/:id/withdraw", wrap(async (req, res) => {
  // Withdrawal remains possible when an upstream source was deleted/restricted.
  const { version } = versionSchema.parse(req.body);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const row = await getRecord(req.params.id, client, true);
    if (row.version !== version) throw new WebsiteError(409, "This draft changed. Reload before withdrawal");
    const { rows } = await client.query("UPDATE website_pages SET live_revision=NULL,live_slug=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *", [row.id]);
    await client.query("DELETE FROM website_asset_revisions WHERE page_id=$1", [row.id]);
    await audit(client, req, rows[0], "withdraw");
    await client.query("COMMIT");
    res.json(record(rows[0]));
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}));
websiteRouter.get("/manage/:id/audit", wrap(async (req, res) => {
  await getRecord(req.params.id);
  const { rows } = await pool.query("SELECT action,version,created_at AS \"createdAt\" FROM website_audit WHERE page_id=$1 ORDER BY id DESC LIMIT 100", [req.params.id]);
  res.json(rows);
}));
websiteRouter.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof WebsiteError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ error: "Invalid website content or version. Check required fields, slug and approved links" });
  if (error?.code === "23505") return res.status(409).json({ error: "Another live page already uses this slug. Choose a unique public URL" });
  if (error?.message?.startsWith("Remove internal") || error?.message === "Choose a Developer section" ||
      /^(A page needs content|Page fields belong|Keep all built-in|Use a public \/website)/.test(error?.message || "")) {
    return res.status(400).json({ error: error.message });
  }
  console.error("[website] Request failed", error?.code || error?.name || "unknown");
  res.status(500).json({ error: "Website request failed. Please try again" });
});
