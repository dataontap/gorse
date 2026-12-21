#!/usr/bin/env tsx

import crypto from "node:crypto";
import { sessionPool } from "@shared/db";
import { getOxioConfig } from "../server/oxio-client";

const BASE = (process.env.CHECK_BASE_URL || "http://localhost:5000")
  .replace(/\/+$/, "");
const OWNER_EMAIL = "demo-owner@oxio.local";
const REDIRECT_URI = "https://example.test/oxio-mcp-callback";
const ALL_SCOPES = [
  "profile:read",
  "invite:create",
  "line:activate",
  "esim:deliver",
  "esim:status",
];

let ownerCookie = "";
let otherOwnerCookie = "";
let keyId = "";
let clientId = "";
let clientSecret = "";
let otherOwnerId = "";
let otherOwnerEmail = "";
let otherSessionId = "";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`  ✓ ${message}`);
}

async function json(response: Response): Promise<any> {
  return response.json().catch(() => ({}));
}

async function login(email: string): Promise<string> {
  const response = await fetch(`${BASE}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  check(response.status === 200, "allowlisted test login succeeds");
  const cookie = (response.headers.get("set-cookie") || "").split(";")[0];
  check(Boolean(cookie), "test login returns a session cookie");
  return cookie;
}

async function createTestSession(userId: string): Promise<string> {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required for protocol checks");
  otherSessionId = crypto.randomBytes(24).toString("hex");
  const expires = new Date(Date.now() + 60 * 60 * 1000);
  await sessionPool.query(
    `INSERT INTO session (sid, sess, expire)
     VALUES ($1, $2::json, $3)`,
    [
      otherSessionId,
      JSON.stringify({
        cookie: {
          originalMaxAge: 60 * 60 * 1000,
          expires: expires.toISOString(),
          httpOnly: true,
          path: "/",
          sameSite: "lax",
          secure: false,
        },
        passport: { user: userId },
      }),
      expires,
    ],
  );
  const signature = crypto
    .createHmac("sha256", secret)
    .update(otherSessionId)
    .digest("base64")
    .replace(/=+$/, "");
  return `connect.sid=${encodeURIComponent(`s:${otherSessionId}.${signature}`)}`;
}

async function ownerRequest(
  path: string,
  init: RequestInit = {},
  cookie = ownerCookie,
): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      cookie,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
}

function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

function oauthBasic(): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

async function authorizeCode(resource: string): Promise<{
  code: string;
  verifier: string;
}> {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const state = crypto.randomBytes(18).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: ALL_SCOPES.join(" "),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    resource,
  });
  const authorizationPath = `/oauth/authorize?${query}`;
  const consent = await fetch(`${BASE}${authorizationPath}`, {
    headers: { cookie: ownerCookie },
    redirect: "manual",
  });
  check(consent.status === 200, "valid OAuth authorization request returns consent");
  const html = await consent.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1];
  check(Boolean(csrf), "consent page includes a session-bound CSRF value");

  const approved = await fetch(`${BASE}${authorizationPath}`, {
    method: "POST",
    headers: {
      cookie: ownerCookie,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ csrf: csrf!, decision: "approve" }),
    redirect: "manual",
  });
  check(approved.status === 302, "Owner approval redirects to the exact callback");
  const location = approved.headers.get("location");
  check(Boolean(location), "approval redirect includes a location");
  const callback = new URL(location!);
  check(
    `${callback.origin}${callback.pathname}` === REDIRECT_URI,
    "authorization code is returned only to the registered redirect URI",
  );
  check(callback.searchParams.get("state") === state, "OAuth state is preserved exactly");
  const code = callback.searchParams.get("code");
  check(Boolean(code), "approval returns a short-lived authorization code");
  return { code: code!, verifier };
}

async function exchangeCode(
  code: string,
  verifier: string,
  resource: string,
): Promise<Response> {
  return fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: {
      authorization: oauthBasic(),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      resource,
    }),
  });
}

async function mcpRequest(
  token: string | null,
  id: number,
  method: string,
  params: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${BASE}/mcp/oxio`, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

function mcpTextBody(responseText: string): Record<string, any> {
  const dataLine = responseText
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:"));
  const envelope = JSON.parse(
    dataLine ? dataLine.slice("data:".length).trim() : responseText,
  );
  const text = envelope?.result?.content?.find(
    (item: any) => item?.type === "text",
  )?.text;
  return text ? JSON.parse(text) : {};
}

async function cleanup(): Promise<void> {
  if (clientId) {
    await sessionPool.query(
      "DELETE FROM mcp_tool_audits WHERE client_id = $1",
      [clientId],
    ).catch(() => ({ rows: [] }));
    await sessionPool.query(
      "DELETE FROM mcp_oauth_clients WHERE id = $1",
      [clientId],
    ).catch(() => ({ rows: [] }));
  }
  if (keyId) {
    await sessionPool.query(
      "DELETE FROM acp_api_keys WHERE id = $1",
      [keyId],
    ).catch(() => ({ rows: [] }));
  }
  if (otherOwnerId) {
    if (otherSessionId) {
      await sessionPool.query(
        "DELETE FROM session WHERE sid = $1",
        [otherSessionId],
      ).catch(() => ({ rows: [] }));
    }
    await sessionPool.query(
      "DELETE FROM users WHERE id = $1",
      [otherOwnerId],
    ).catch(() => ({ rows: [] }));
  }
}

try {
  console.log("[1] OAuth and protected-resource discovery");
  const protectedMetadata = await fetch(
    `${BASE}/.well-known/oauth-protected-resource/mcp/oxio`,
  );
  check(protectedMetadata.status === 200, "protected-resource metadata is public");
  const protectedBody = await json(protectedMetadata);
  const resource = protectedBody.resource as string;
  check(
    typeof resource === "string" && resource.endsWith("/mcp/oxio"),
    "metadata publishes the dedicated MCP resource",
  );
  check(
    Array.isArray(protectedBody.authorization_servers) &&
      protectedBody.authorization_servers.length === 1,
    "metadata publishes one canonical authorization server",
  );

  const asMetadata = await fetch(
    `${BASE}/.well-known/oauth-authorization-server`,
  );
  check(asMetadata.status === 200, "authorization-server metadata is public");
  const asBody = await json(asMetadata);
  check(
    asBody.code_challenge_methods_supported?.includes("S256"),
    "authorization server advertises S256 PKCE",
  );
  check(
    asBody.grant_types_supported?.length === 1 &&
      asBody.grant_types_supported[0] === "authorization_code",
    "authorization server exposes authorization-code grants only",
  );

  console.log("[2] Owner client administration and isolation");
  ownerCookie = await login(OWNER_EMAIL);
  const createKey = await ownerRequest("/api/admin/acp-keys", {
    method: "POST",
    body: JSON.stringify({
      name: `Private MCP protocol check ${Date.now()}`,
    }),
  });
  check(createKey.status === 200, "Owner can create a backing ACP key");
  const key = await json(createKey);
  keyId = key.id;
  check(Boolean(keyId), "backing ACP key has an ID");

  const grant = await ownerRequest(
    `/api/admin/acp-activation/keys/${keyId}/permissions`,
    {
      method: "PATCH",
      body: JSON.stringify({ permissions: ALL_SCOPES }),
    },
  );
  check(grant.status === 200, "Owner can grant the five exact MCP permissions");

  const invalidClient = await ownerRequest("/api/admin/mcp-oauth/clients", {
    method: "POST",
    body: JSON.stringify({
      name: "Invalid paid scope",
      redirectUris: [REDIRECT_URI],
      acpApiKeyId: keyId,
      scopes: ["checkout:create"],
      generateSecret: true,
    }),
  });
  check(invalidClient.status === 400, "paid or unknown scopes are rejected");
  const unsupportedTenantClient = await ownerRequest(
    "/api/admin/mcp-oauth/clients",
    {
      method: "POST",
      body: JSON.stringify({
        name: "Unsupported tenant claim",
        redirectUris: [REDIRECT_URI],
        acpApiKeyId: keyId,
        scopes: ["profile:read"],
        generateSecret: true,
        organizationId: crypto.randomUUID(),
      }),
    },
  );
  check(
    unsupportedTenantClient.status === 400,
    "pilot clients reject unenforced tenant-binding fields",
  );

  const createClient = await ownerRequest("/api/admin/mcp-oauth/clients", {
    method: "POST",
    body: JSON.stringify({
      name: `ChatGPT Enterprise check ${Date.now()}`,
      redirectUris: [REDIRECT_URI],
      acpApiKeyId: keyId,
      scopes: ALL_SCOPES,
      generateSecret: true,
    }),
  });
  check(createClient.status === 201, "Owner can create a confidential OAuth client");
  const created = await json(createClient);
  clientId = created.clientId;
  clientSecret = created.secret;
  check(Boolean(clientId && clientSecret), "client credentials are returned once");

  const storedClient = (await sessionPool.query(
    "SELECT secret_hash FROM mcp_oauth_clients WHERE id = $1",
    [clientId],
  )).rows[0];
  check(
    storedClient?.secret_hash && storedClient.secret_hash !== clientSecret,
    "client secret is Argon2-hashed at rest",
  );

  otherOwnerId = crypto.randomUUID();
  otherOwnerEmail = `mcp-other-owner-${Date.now()}@example.test`;
  await sessionPool.query(
    `INSERT INTO users (id, email, name, role, enabled)
     VALUES ($1,$2,$3,'owner',true)`,
    [otherOwnerId, otherOwnerEmail, "MCP Other Owner Check"],
  );
  otherOwnerCookie = await createTestSession(otherOwnerId);
  const crossOwnerPatch = await ownerRequest(
    `/api/admin/mcp-oauth/clients/${clientId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name: "Cross-owner change" }),
    },
    otherOwnerCookie,
  );
  check(crossOwnerPatch.status === 404, "another Owner cannot update this client");
  const otherClients = await ownerRequest(
    "/api/admin/mcp-oauth/clients",
    {},
    otherOwnerCookie,
  );
  check(
    !(await json(otherClients)).some((client: any) => client.id === clientId),
    "another Owner cannot list this client",
  );

  console.log("[3] PKCE, resource binding, replay protection, and opaque token storage");
  const invalidResourceQuery = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "profile:read",
    state: "state-required",
    code_challenge: pkceChallenge(crypto.randomBytes(32).toString("base64url")),
    code_challenge_method: "S256",
    resource: "https://example.test/wrong-resource",
  });
  const invalidResource = await fetch(
    `${BASE}/oauth/authorize?${invalidResourceQuery}`,
    { headers: { cookie: ownerCookie }, redirect: "manual" },
  );
  check(invalidResource.status === 400, "authorization rejects the wrong resource");

  const issued = await authorizeCode(resource);
  const wrongVerifier = crypto.randomBytes(32).toString("base64url");
  const wrongPkce = await exchangeCode(issued.code, wrongVerifier, resource);
  check(wrongPkce.status === 400, "wrong PKCE verifier is rejected");
  const tokenResponse = await exchangeCode(issued.code, issued.verifier, resource);
  check(tokenResponse.status === 200, "wrong PKCE does not burn the valid code");
  const tokenBody = await json(tokenResponse);
  let accessToken = tokenBody.access_token as string;
  check(
    typeof accessToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(accessToken),
    "server issues a short-lived opaque access token",
  );
  check(tokenBody.expires_in === 900, "access token lifetime is 15 minutes");
  check(!Object.hasOwn(tokenBody, "refresh_token"), "no refresh token is issued");
  const replay = await exchangeCode(issued.code, issued.verifier, resource);
  check(replay.status === 400, "authorization code replay is rejected");

  const storedToken = (await sessionPool.query(
    `SELECT token_hash, token_hash = $2 AS plaintext_match
     FROM mcp_oauth_access_tokens
     WHERE client_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [clientId, accessToken],
  )).rows[0];
  check(
    /^[a-f0-9]{64}$/.test(storedToken?.token_hash) &&
      storedToken.plaintext_match === false,
    "only the SHA-256 token digest is stored",
  );

  console.log("[4] Stateless MCP initialize, list, call, and safe output");
  const unauthorized = await mcpRequest(null, 1, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "oxio-private-check", version: "1" },
  });
  check(unauthorized.status === 401, "MCP rejects a missing bearer token");
  check(
    unauthorized.headers.get("www-authenticate")?.includes(
      "oauth-protected-resource/mcp/oxio",
    ),
    "401 challenge points to protected-resource metadata",
  );

  const initialize = await mcpRequest(accessToken, 2, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "oxio-private-check", version: "1" },
  });
  check(initialize.status === 200, "stateless MCP initialize succeeds");
  check(
    !initialize.headers.get("mcp-session-id"),
    "stateless transport does not issue a process-local session ID",
  );

  const toolsList = await mcpRequest(accessToken, 3, "tools/list", {});
  const toolsText = await toolsList.text();
  check(toolsList.status === 200, "stateless tools/list succeeds independently");
  for (const tool of [
    "list_esim_profiles",
    "request_subscriber_invitation",
    "activate_oxio_line",
    "request_esim_delivery",
    "get_my_esim_status",
  ]) {
    check(toolsText.includes(tool), `tools/list includes ${tool}`);
  }
  for (const forbidden of ["card_number", "cvv", "iccid", "activationCode"]) {
    check(!toolsText.includes(forbidden), `tools/list omits ${forbidden}`);
  }

  await sessionPool.query(
    "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
    [keyId, JSON.stringify(["profile:read"])],
  );
  const profileCall = await mcpRequest(accessToken, 4, "tools/call", {
    name: "list_esim_profiles",
    arguments: {},
  });
  const profileText = await profileCall.text();
  check(
    profileCall.status === 200,
    "profile discovery works with profile:read and no activation grant",
  );
  const profileBody = mcpTextBody(profileText);
  const environment = getOxioConfig().environment;
  const policy = (await sessionPool.query(
    `SELECT enabled, allowed_profile_ids, production_approved_at
     FROM acp_activation_policies
     WHERE environment = $1
     LIMIT 1`,
    [environment],
  )).rows[0];
  const policyAllowed = new Set<string>(
    policy?.enabled === true &&
      (environment !== "production" || Boolean(policy.production_approved_at)) &&
      Array.isArray(policy.allowed_profile_ids)
      ? policy.allowed_profile_ids
      : [],
  );
  const returnedProfileIds = (profileBody.profiles || []).map(
    (profile: any) => profile.id,
  );
  check(
    returnedProfileIds.every((id: string) => policyAllowed.has(id)),
    "profile discovery is a subset of the current policy allowlist",
  );
  check(
    profileText.includes("sensitiveIdentifiersIncluded") &&
      !/(?:\b\d{15,22}\b|LPA:1\$)/i.test(profileText),
    "tool output declares and enforces the sensitive-identifier boundary",
  );
  await sessionPool.query(
    "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
    [keyId, JSON.stringify(ALL_SCOPES)],
  );

  const syntheticDeliveryTarget =
    `mcp-rate-check-${Date.now()}@example.test`;
  const deliveryAttempts = await Promise.all(
    [20, 21, 22, 23].map(async (id) => {
      const response = await mcpRequest(accessToken, id, "tools/call", {
        name: "request_esim_delivery",
        arguments: { email: syntheticDeliveryTarget },
      });
      return response.text();
    }),
  );
  check(
    deliveryAttempts.filter((body) => body.includes("rate_limited")).length === 1,
    "concurrent fourth delivery request is durably target-throttled",
  );

  console.log("[5] live permission, client-grant, principal, and revocation checks");
  await sessionPool.query(
    "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
    [keyId, JSON.stringify(["profile:read"])],
  );
  const deniedTool = await mcpRequest(accessToken, 5, "tools/call", {
    name: "get_my_esim_status",
    arguments: {},
  });
  check(
    (await deniedTool.text()).includes("insufficient_scope"),
    "removing a backing-key permission immediately denies that tool",
  );
  await sessionPool.query(
    "UPDATE acp_api_keys SET permissions = '[]'::jsonb WHERE id = $1",
    [keyId],
  );
  const noPermissions = await mcpRequest(accessToken, 6, "tools/list", {});
  check(
    noPermissions.status === 403,
    "a token with no remaining current permission is denied at the resource",
  );
  await sessionPool.query(
    "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
    [keyId, JSON.stringify(ALL_SCOPES)],
  );

  const tokenRow = (await sessionPool.query(
    `SELECT id, user_id FROM mcp_oauth_access_tokens
     WHERE client_id = $1 AND revoked_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [clientId],
  )).rows[0];
  await sessionPool.query(
    "UPDATE mcp_oauth_access_tokens SET user_id = $2 WHERE id = $1",
    [tokenRow.id, otherOwnerId],
  );
  const rebound = await mcpRequest(accessToken, 7, "tools/list", {});
  check(rebound.status === 401, "tampered cross-user token binding is rejected");
  await sessionPool.query(
    "UPDATE mcp_oauth_access_tokens SET user_id = $2 WHERE id = $1",
    [tokenRow.id, tokenRow.user_id],
  );

  const reduceClient = await ownerRequest(
    `/api/admin/mcp-oauth/clients/${clientId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ scopes: ["profile:read"] }),
    },
  );
  check(reduceClient.status === 204, "Owner can reduce client scopes");
  const oldGrant = await mcpRequest(accessToken, 8, "tools/list", {});
  check(oldGrant.status === 401, "client grant changes revoke active tokens");
  const restoreClient = await ownerRequest(
    `/api/admin/mcp-oauth/clients/${clientId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ scopes: ALL_SCOPES }),
    },
  );
  check(restoreClient.status === 204, "Owner can restore approved client scopes");

  const secondIssue = await authorizeCode(resource);
  const secondTokenResponse = await exchangeCode(
    secondIssue.code,
    secondIssue.verifier,
    resource,
  );
  check(secondTokenResponse.status === 200, "reconnection issues a new token");
  accessToken = (await json(secondTokenResponse)).access_token;
  const revoke = await fetch(`${BASE}/oauth/revoke`, {
    method: "POST",
    headers: {
      authorization: oauthBasic(),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: clientId,
      token: accessToken,
    }),
  });
  check(revoke.status === 200, "OAuth revocation endpoint accepts the client token");
  const revoked = await mcpRequest(accessToken, 9, "tools/list", {});
  check(revoked.status === 401, "revoked access token is rejected");

  const audits = await ownerRequest("/api/admin/mcp-oauth/audits");
  const auditBody = await json(audits);
  check(
    audits.status === 200 &&
      auditBody.some((entry: any) => entry.client_id === clientId),
    "Owner can review redacted MCP tool audit outcomes",
  );
  const auditText = JSON.stringify(auditBody);
  check(
    !auditText.includes(OWNER_EMAIL) &&
      !auditText.includes(otherOwnerEmail) &&
      !auditText.includes(accessToken),
    "MCP audit API omits emails, payloads, and credentials",
  );

  console.log("OXIO private MCP protocol and policy checks passed");
} finally {
  await cleanup();
  await sessionPool.end().catch(() => undefined);
}