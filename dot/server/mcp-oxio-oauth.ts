import crypto from "crypto";
import argon2 from "argon2";
import rateLimit from "express-rate-limit";
import type { Express, Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { sessionPool } from "@shared/db";
import { requireOwner } from "./middleware/auth";
import {
  createOxioMcpServer,
  OXIO_MCP_SCOPES,
  type OxioMcpPrincipal,
  type OxioMcpScope,
} from "./oxio-mcp-tools";

export const OXIO_MCP_PATH = "/mcp/oxio";
const hash = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const random = () => crypto.randomBytes(32).toString("base64url");
/** Accept only an origin, never a deployment URL which can inject a path. */
export function normalizeCanonicalOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}
export function canonicalMcpOrigin(req: Request): string | null {
  const configured = normalizeCanonicalOrigin(process.env.OXIO_MCP_PUBLIC_BASE_URL);
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") return null;
  const host = req.get("host") || "";
  return /^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host) ? `https://${host}` : null;
}
export const oauthResource = (req: Request) => {
  const origin = canonicalMcpOrigin(req);
  return origin ? `${origin}${OXIO_MCP_PATH}` : null;
};
export function scopeList(value: unknown): OxioMcpScope[] {
  const supplied = String(value || "").split(/\s+/).filter(Boolean);
  return supplied.filter((scope): scope is OxioMcpScope =>
    (OXIO_MCP_SCOPES as readonly string[]).includes(scope)
  );
}
function tokenError(res: Response, error: string, status = 400) {
  res.status(status).set("Cache-Control", "no-store").set("Pragma", "no-cache").json({ error });
}
function authorizationUnavailable(res: Response): void {
  if (!res.headersSent) {
    res
      .status(500)
      .set("Cache-Control", "no-store")
      .send("Authorization unavailable");
  }
}
function basic(req: Request) {
  const h = req.header("authorization");
  if (!h?.startsWith("Basic ")) return {};
  try { const [client_id, client_secret] = Buffer.from(h.slice(6), "base64").toString().split(":"); return { client_id, client_secret }; } catch { return {}; }
}
function jsonStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  try { return JSON.parse(String(value)); } catch { return []; }
}
async function loadClient(id: string): Promise<any | undefined> {
  const result = await sessionPool.query(
    `SELECT c.*, c.is_active::int AS client_active, k.user_id AS key_user_id,
      k.permissions AS key_permissions, k.is_active::int AS key_active,
      k.expires_at::text AS key_expires_at
     FROM mcp_oauth_clients c JOIN acp_api_keys k ON k.id=c.acp_api_key_id
     WHERE c.id=$1 LIMIT 1`, [id]);
  return result.rows[0];
}
function validKey(c: any): boolean {
  return !!c && Number(c.client_active) === 1 && Number(c.key_active) === 1 &&
    (!c.key_expires_at || new Date(String(c.key_expires_at)).getTime() > Date.now()) &&
    c.owner_user_id === c.key_user_id;
}
function requestedScopesAuthorized(
  requested: OxioMcpScope[],
  client: any,
): boolean {
  const clientScopes = jsonStrings(client.scopes);
  const permissions = jsonStrings(client.key_permissions);
  return requested.length > 0 && requested.every(s => clientScopes.includes(s) && permissions.includes(s));
}
export function normalizeRedirectUri(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.hash ? value : null;
  } catch { return null; }
}
async function clientAuth(req: Request, client: any) {
  if (!client.secret_hash) return true;
  const supplied = basic(req).client_secret || req.body?.client_secret;
  try { return typeof supplied === "string" && await argon2.verify(client.secret_hash, supplied); } catch { return false; }
}
function htmlConsent(action: string, nonce: string, client: string, scopes: string) {
  return `<!doctype html><meta charset="utf-8"><title>Authorize Dot MCP</title><h1>Authorize Dot MCP</h1><p><b>${escapeHtml(client)}</b> requests: ${escapeHtml(scopes || "no permissions")}</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="csrf" value="${escapeHtml(nonce)}"><button name="decision" value="approve">Authorize</button><button name="decision" value="deny">Deny</button></form>`;
}
function escapeHtml(s: string) { return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)); }

export function setupOxioMcpOAuth(app: Express): void {
  const oauthLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).set("Cache-Control", "no-store").json({ error: "temporarily_unavailable" }) });
  const mcpLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).set("Cache-Control", "no-store").json({ error: "temporarily_unavailable" }) });
  app.use("/api/admin/mcp-oauth", (_req, res, next) => {
    res.set("Cache-Control", "no-store").set("Pragma", "no-cache");
    next();
  });
  app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp/oxio"], (req, res) => {
    const origin=canonicalMcpOrigin(req); if(!origin)return res.status(503).set("Cache-Control","no-store").json({error:"not_configured"});
    res.set("Cache-Control","no-store").json({ resource: oauthResource(req), authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: OXIO_MCP_SCOPES });
  });
  app.get("/.well-known/oauth-authorization-server", (req, res) => {
    const origin=canonicalMcpOrigin(req); if(!origin)return res.status(503).set("Cache-Control","no-store").json({error:"not_configured"});
    res.set("Cache-Control","no-store").json({
    issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`, revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"], scopes_supported: OXIO_MCP_SCOPES,
  });});
  const authorize = async (req: Request, res: Response) => {
    if (!canonicalMcpOrigin(req)) return res.status(503).set("Cache-Control","no-store").send("Authorization unavailable");
    const saved = (req.session as any).mcpOauth;
    if (req.method === "POST" && !saved?.request) return res.status(400).send("Invalid consent request");
    const q: any = req.method === "POST" ? saved.request : { ...req.query };
    const client = await loadClient(String(q.client_id || ""));
    const redirect = String(q.redirect_uri || "");
    const resource = String(q.resource || "");
    const scopes = scopeList(q.scope);
    if (!validKey(client) || !jsonStrings(client.redirect_uris).includes(redirect) || !normalizeRedirectUri(redirect) ||
      q.response_type !== "code" || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || "")) ||
      resource !== oauthResource(req) || !String(q.state || "") || scopes.length !== String(q.scope || "").split(/\s+/).filter(Boolean).length || new Set(scopes).size !== scopes.length ||
      !requestedScopesAuthorized(scopes, client)) return res.status(400).send("Invalid authorization request");
    const user: any = req.user;
    if (!req.isAuthenticated() || !user) return res.redirect(`/login?returnTo=${encodeURIComponent(req.originalUrl)}`);
    const owner = (await sessionPool.query(`SELECT id, role, enabled::int AS enabled FROM users WHERE id=$1 LIMIT 1`, [user.id])).rows[0];
    if (!owner || owner.role !== "owner" || Number(owner.enabled) !== 1 || owner.id !== client.owner_user_id) return res.status(403).send("Authorization denied");
    const session: any = req.session;
    if (req.method === "GET") {
      const csrf = random(); session.mcpOauth = { csrf, request: q }; return res.type("html").set("Cache-Control", "no-store").send(htmlConsent(req.originalUrl, csrf, client.name, scopes.join(" ")));
    }
    const postedCsrf = String(req.body?.csrf || "");
    if (!session.mcpOauth || postedCsrf.length !== String(session.mcpOauth.csrf).length ||
      !crypto.timingSafeEqual(Buffer.from(session.mcpOauth.csrf), Buffer.from(postedCsrf))) return res.status(400).send("Invalid consent request");
    const destination = new URL(redirect);
    delete session.mcpOauth;
    if (req.body?.decision !== "approve") {
      destination.searchParams.set("error", "access_denied");
      destination.searchParams.set("state", String(q.state));
      return res.redirect(destination.toString());
    }
    const code = random();
    await sessionPool.query(`INSERT INTO mcp_oauth_authorization_codes (id,code_hash,client_id,user_id,resource,redirect_uri,scope,code_challenge,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '5 minutes')`, [crypto.randomUUID(),hash(code),client.id,owner.id,resource,redirect,scopes.join(" "),q.code_challenge]);
    destination.searchParams.set("code", code); destination.searchParams.set("state", String(q.state));
    return res.redirect(destination.toString());
  };
  app.get("/oauth/authorize", oauthLimiter, (req, res) => {
    void authorize(req, res).catch(() => authorizationUnavailable(res));
  });
  app.post("/oauth/authorize", oauthLimiter, (req, res) => {
    void authorize(req, res).catch(() => authorizationUnavailable(res));
  });
  app.post("/oauth/token", oauthLimiter, async (req, res) => {
    const expectedResource = oauthResource(req);
    if (!expectedResource) return tokenError(res, "temporarily_unavailable", 503);
    const clientId = basic(req).client_id || req.body?.client_id;
    const client = await loadClient(String(clientId || ""));
    if (req.body?.grant_type !== "authorization_code") {
      return tokenError(res, "unsupported_grant_type");
    }
    if (!validKey(client) || !await clientAuth(req, client)) {
      res.set("WWW-Authenticate",'Basic realm="oauth-token"');
      return tokenError(res, "invalid_client", 401);
    }
    const code = String(req.body?.code || "");
    const verifier = String(req.body?.code_verifier || "");
    const redirect = String(req.body?.redirect_uri || "");
    if (
      !code ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(verifier) ||
      !normalizeRedirectUri(redirect) ||
      req.body?.resource !== expectedResource
    ) {
      return tokenError(res, "invalid_grant");
    }
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const connection = await sessionPool.connect();
    try {
      await connection.query("BEGIN");
      // PKCE is in the atomic consume predicate: an incorrect verifier leaves
      // the code usable, while concurrent replay can succeed only once.
      const consumed = await connection.query(
        `UPDATE mcp_oauth_authorization_codes
         SET consumed_at = now()
         WHERE code_hash = $1
           AND client_id = $2
           AND redirect_uri = $3
           AND resource = $4
           AND code_challenge = $5
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING user_id, resource, scope`,
        [hash(code), client.id, redirect, expectedResource, challenge],
      );
      const row = consumed.rows[0];
      if (
        !row ||
        !requestedScopesAuthorized(scopeList(row.scope), client)
      ) {
        await connection.query("ROLLBACK");
        return tokenError(res, "invalid_grant");
      }

      const access = random();
      await connection.query(
        `INSERT INTO mcp_oauth_access_tokens
           (id, token_hash, client_id, user_id, resource, scope, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,now() + interval '15 minutes')`,
        [
          crypto.randomUUID(),
          hash(access),
          client.id,
          row.user_id,
          row.resource,
          row.scope,
        ],
      );
      await connection.query("COMMIT");
      res
        .set("Cache-Control", "no-store")
        .set("Pragma", "no-cache")
        .json({
          access_token: access,
          token_type: "Bearer",
          expires_in: 900,
          scope: row.scope,
        });
    } catch {
      await connection.query("ROLLBACK").catch(() => undefined);
      return tokenError(res, "temporarily_unavailable", 503);
    } finally {
      connection.release();
    }
  });
  app.post("/oauth/revoke", oauthLimiter, async (req, res) => {
    const client = await loadClient(String(
      basic(req).client_id || req.body?.client_id || "",
    ));
    if (!validKey(client) || !await clientAuth(req, client)) {
      res.set("WWW-Authenticate", 'Basic realm="oauth-revoke"');
      return tokenError(res, "invalid_client", 401);
    }
    await sessionPool.query(
      `UPDATE mcp_oauth_access_tokens
       SET revoked_at = now()
       WHERE token_hash = $1 AND client_id = $2`,
      [hash(String(req.body?.token || "")), client.id],
    );
    res
      .status(200)
      .set("Cache-Control", "no-store")
      .set("Pragma", "no-cache")
      .end();
  });
  app.post(OXIO_MCP_PATH, mcpLimiter, async (req,res) => {
    const origin = canonicalMcpOrigin(req);
    if (!origin) {
      return res
        .status(503)
        .set("Cache-Control", "no-store")
        .set("Pragma", "no-cache")
        .json({ error: "not_configured" });
    }
    const raw = req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const fail = (error: string, status: number) =>
      res
        .status(status)
        .set("Cache-Control", "no-store")
        .set("Pragma", "no-cache")
        .set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/oxio", error="${error}"`,
        )
        .json({ error });
    if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) {
      return fail("invalid_token", 401);
    }
    const found: any = (await sessionPool.query(
      `SELECT t.*, t.expires_at::text AS expires_at_text,
         c.acp_api_key_id, c.organization_id, c.brand_id,
         c.scopes AS client_scopes, c.is_active::int AS client_active,
         k.permissions, k.rate_limit, k.is_active::int AS key_active,
         k.expires_at::text AS key_expires_at,
         u.email, u.enabled::int AS enabled, u.role
       FROM mcp_oauth_access_tokens t
       JOIN mcp_oauth_clients c ON c.id = t.client_id
       JOIN acp_api_keys k ON k.id = c.acp_api_key_id
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1
         AND t.user_id = c.owner_user_id
         AND c.owner_user_id = k.user_id
       LIMIT 1`,
      [hash(raw)],
    )).rows[0];
    if (
      !found ||
      found.revoked_at ||
      new Date(found.expires_at_text).getTime() <= Date.now() ||
      found.resource !== oauthResource(req) ||
      Number(found.client_active) !== 1 ||
      Number(found.key_active) !== 1 ||
      (found.key_expires_at &&
        new Date(found.key_expires_at).getTime() <= Date.now()) ||
      Number(found.enabled) !== 1 ||
      found.role !== "owner" ||
      found.organization_id ||
      found.brand_id
    ) {
      return fail("invalid_token", 401);
    }
    const permissions = jsonStrings(found.permissions);
    // A token never outlives an ACP permission change: both grants must agree.
    const clientScopes = jsonStrings(found.client_scopes);
    const allowed = scopeList(found.scope).filter((scope) =>
      permissions.includes(scope) && clientScopes.includes(scope)
    );
    if (!allowed.length) return fail("insufficient_scope", 403);
    await sessionPool.query(
      `UPDATE mcp_oauth_access_tokens SET last_used_at = now() WHERE id = $1`,
      [found.id],
    );
    const principal: OxioMcpPrincipal = {
      tokenId: found.id,
      clientId: found.client_id,
      userId: found.user_id,
      email: found.email,
      acpApiKeyId: found.acp_api_key_id,
      permissions,
      allowedScopes: allowed,
      hourlyRateLimit: Math.min(
        Math.max(Number(found.rate_limit) || 100, 1),
        1_000,
      ),
    };
    const server = createOxioMcpServer(principal, req);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.set("Cache-Control", "no-store").set("Pragma", "no-cache");
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ error: "mcp_unavailable" });
      }
    } finally {
      await server.close().catch(() => undefined);
      await transport.close?.().catch(() => undefined);
    }
  });
  app.all([OXIO_MCP_PATH], (req,res) => res.status(405).set("Allow","POST").end());
  app.get("/api/admin/mcp-oauth/status", requireOwner, (req,res) => {
    const origin=canonicalMcpOrigin(req);
    res.set("Cache-Control","no-store").set("Pragma","no-cache").json({
      configured: !!origin, endpoint: origin ? `${origin}${OXIO_MCP_PATH}` : null,
      protectedResourceMetadata: origin ? `${origin}/.well-known/oauth-protected-resource/mcp/oxio` : null,
      authorizationServerMetadata: origin ? `${origin}/.well-known/oauth-authorization-server` : null,
      transport:"streamable-http-stateless", authStrategy:"oauth2.1-authorization-code-pkce", supportedScopes:OXIO_MCP_SCOPES,
    });
  });
  // Owner-only management deliberately returns hashes/configuration only. A
  // client secret is generated at creation and is never recoverable afterwards.
  app.get("/api/admin/mcp-oauth/clients", requireOwner, async (req,res) => {
    const owner = (req.user as any).id;
    const rows = (await sessionPool.query(
      `SELECT c.id, c.name, c.redirect_uris, c.scopes, c.acp_api_key_id,
         k.name AS acp_key_name, k.key_prefix AS acp_key_prefix,
         c.is_active::int AS is_active,
         c.created_at::text AS created_at,
         count(t.id) FILTER (
           WHERE t.revoked_at IS NULL AND t.expires_at > now()
         )::int AS active_token_count
       FROM mcp_oauth_clients c
       JOIN acp_api_keys k ON k.id = c.acp_api_key_id
       LEFT JOIN mcp_oauth_access_tokens t ON t.client_id = c.id
       WHERE c.owner_user_id = $1
       GROUP BY c.id, k.name, k.key_prefix
       ORDER BY c.created_at DESC`,
      [owner],
    )).rows;
    res.json(rows);
  });
  app.post("/api/admin/mcp-oauth/clients", requireOwner, async (req,res) => {
    const owner = (req.user as any).id;
    const body = req.body || {};
    const redirects = body.redirectUris;
    const scopes = body.scopes;
    const hasDuplicateRedirects =
      Array.isArray(redirects) && new Set(redirects).size !== redirects.length;
    const hasDuplicateScopes =
      Array.isArray(scopes) && new Set(scopes).size !== scopes.length;
    if (
      typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 120 ||
      !Array.isArray(redirects) ||
      !redirects.length ||
      redirects.length > 10 ||
      hasDuplicateRedirects ||
      redirects.some((uri: unknown) => !normalizeRedirectUri(uri)) ||
      !Array.isArray(scopes) ||
      !scopes.length ||
      hasDuplicateScopes ||
      scopes.some((scope: unknown) =>
        typeof scope !== "string" ||
        !(OXIO_MCP_SCOPES as readonly string[]).includes(scope)
      ) ||
      typeof body.acpApiKeyId !== "string" ||
      body.organizationId != null ||
      body.brandId != null
    ) {
      return res.status(400).json({ error: "invalid_client_configuration" });
    }
    const key: any = (await sessionPool.query(
      `SELECT user_id, permissions, is_active::int AS is_active,
         expires_at::text AS expires_at
       FROM acp_api_keys
       WHERE id = $1
       LIMIT 1`,
      [body.acpApiKeyId],
    )).rows[0];
    if (
      !key ||
      key.user_id !== owner ||
      Number(key.is_active) !== 1 ||
      (key.expires_at && new Date(key.expires_at) <= new Date()) ||
      !scopes.every((scope: string) =>
        jsonStrings(key.permissions).includes(scope)
      )
    ) {
      return res.status(400).json({ error: "invalid_backing_key" });
    }
    const id = `mcp_${crypto.randomBytes(18).toString("base64url")}`;
    const secret = body.generateSecret === true ? random() : undefined;
    const secretHash = secret ? await argon2.hash(secret) : null;
    await sessionPool.query(
      `INSERT INTO mcp_oauth_clients
         (id, owner_user_id, acp_api_key_id, name, redirect_uris, scopes,
          organization_id, brand_id, secret_hash)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9)`,
      [
        id,
        owner,
        body.acpApiKeyId,
        body.name.trim(),
        JSON.stringify(redirects),
        JSON.stringify(scopes),
        null,
        null,
        secretHash,
      ],
    );
    res.status(201).json({
      id,
      clientId: id,
      redirectUris: redirects,
      scopes,
      secret,
    });
  });
  app.patch("/api/admin/mcp-oauth/clients/:id", requireOwner, async (req,res) => {
    const owner = (req.user as any).id;
    const current = await loadClient(req.params.id);
    const body = req.body || {};
    if (!current || current.owner_user_id !== owner) {
      return res.status(404).json({ error: "not_found" });
    }
    if (
      body.name !== undefined &&
      (typeof body.name !== "string" ||
        !body.name.trim() ||
        body.name.trim().length > 120)
    ) {
      return res.status(400).json({ error: "invalid_name" });
    }
    if (
      body.isActive !== undefined &&
      typeof body.isActive !== "boolean"
    ) {
      return res.status(400).json({ error: "invalid_status" });
    }
    if (
      body.redirectUris &&
      (!Array.isArray(body.redirectUris) ||
        !body.redirectUris.length ||
        body.redirectUris.length > 10 ||
        new Set(body.redirectUris).size !== body.redirectUris.length ||
        body.redirectUris.some((uri: unknown) => !normalizeRedirectUri(uri)))
    ) {
      return res.status(400).json({ error: "invalid_redirect_uris" });
    }
    if (
      body.scopes &&
      (!Array.isArray(body.scopes) ||
        !body.scopes.length ||
        new Set(body.scopes).size !== body.scopes.length ||
        body.scopes.some((scope: unknown) =>
          typeof scope !== "string" ||
          !(OXIO_MCP_SCOPES as readonly string[]).includes(scope)
        ))
    ) {
      return res.status(400).json({ error: "invalid_scopes" });
    }
    if (
      body.scopes &&
      !body.scopes.every((scope: string) =>
        jsonStrings(current.key_permissions).includes(scope)
      )
    ) {
      return res.status(400).json({ error: "scopes_not_granted_by_key" });
    }
    const nextRedirects = body.redirectUris || jsonStrings(current.redirect_uris);
    const nextScopes = body.scopes || jsonStrings(current.scopes);
    const nextName =
      typeof body.name === "string" ? body.name.trim() : current.name;
    const nextActive =
      typeof body.isActive === "boolean"
        ? body.isActive
        : Number(current.client_active) === 1;
    const grantsChanged =
      JSON.stringify([...nextRedirects].sort()) !==
        JSON.stringify([...jsonStrings(current.redirect_uris)].sort()) ||
      JSON.stringify([...nextScopes].sort()) !==
        JSON.stringify([...jsonStrings(current.scopes)].sort());

    const connection = await sessionPool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query(
        `UPDATE mcp_oauth_clients
         SET name = $1, redirect_uris = $2::jsonb, scopes = $3::jsonb,
           is_active = $4, updated_at = now()
         WHERE id = $5 AND owner_user_id = $6`,
        [
          nextName,
          JSON.stringify(nextRedirects),
          JSON.stringify(nextScopes),
          nextActive,
          current.id,
          owner,
        ],
      );
      if (!nextActive || grantsChanged) {
        await connection.query(
          `UPDATE mcp_oauth_access_tokens
           SET revoked_at = now()
           WHERE client_id = $1 AND revoked_at IS NULL`,
          [current.id],
        );
        await connection.query(
          `UPDATE mcp_oauth_authorization_codes
           SET consumed_at = now()
           WHERE client_id = $1 AND consumed_at IS NULL`,
          [current.id],
        );
      }
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
    res.status(204).end();
  });
  app.post("/api/admin/mcp-oauth/clients/:id/revoke", requireOwner, async (req,res) => {
    const owner = (req.user as any).id;
    const current = await loadClient(req.params.id);
    if (!current || current.owner_user_id !== owner) {
      return res.status(404).json({ error: "not_found" });
    }
    const connection = await sessionPool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query(
        `UPDATE mcp_oauth_clients
         SET is_active = false, updated_at = now()
         WHERE id = $1 AND owner_user_id = $2`,
        [current.id, owner],
      );
      await connection.query(
        `UPDATE mcp_oauth_access_tokens
         SET revoked_at = now()
         WHERE client_id = $1 AND revoked_at IS NULL`,
        [current.id],
      );
      await connection.query(
        `UPDATE mcp_oauth_authorization_codes
         SET consumed_at = now()
         WHERE client_id = $1 AND consumed_at IS NULL`,
        [current.id],
      );
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
    res.status(204).end();
  });
  app.get("/api/admin/mcp-oauth/audits", requireOwner, async (req,res) => {
    const rows = (await sessionPool.query(`SELECT c.name AS client_name,a.client_id,a.tool,a.outcome,a.status_code,a.latency_ms,
      a.created_at::text AS created_at
      FROM mcp_tool_audits a JOIN mcp_oauth_clients c ON c.id=a.client_id WHERE c.owner_user_id=$1
      ORDER BY a.created_at DESC LIMIT 200`,[(req.user as any).id])).rows;
    res.set("Cache-Control","no-store").json(rows);
  });
}