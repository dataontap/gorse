import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  normalizeCanonicalOrigin,
  normalizeRedirectUri,
  scopeList,
} from "../server/mcp-oxio-oauth";
import { OXIO_MCP_SCOPES } from "../server/oxio-mcp-tools";
import { sanitizeMcpOutput } from "../server/mcp-output-sanitizer";

function source(path: string): string {
  return readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
}

const OAUTH_SOURCE = source("server/mcp-oxio-oauth.ts");
const TOOL_SOURCE = source("server/oxio-mcp-tools.ts");
const INDEX_SOURCE = source("server/index.ts");
const MIGRATION_SOURCE = source("migrations/0019_oxio_mcp_oauth.sql");
const UI_SOURCE = source("client/src/pages/admin-acp-config.tsx");

describe("private OXIO MCP OAuth contract", () => {
  it("accepts only a pure HTTPS canonical origin", () => {
    assert.equal(
      normalizeCanonicalOrigin("https://connect.oxionetwork.com"),
      "https://connect.oxionetwork.com",
    );
    assert.equal(
      normalizeCanonicalOrigin("https://connect.oxionetwork.com/"),
      "https://connect.oxionetwork.com",
    );
    for (const rejected of [
      "http://connect.oxionetwork.com",
      "https://user:pass@connect.oxionetwork.com",
      "https://connect.oxionetwork.com/mcp",
      "https://connect.oxionetwork.com?tenant=x",
      "https://connect.oxionetwork.com/#fragment",
      "not a url",
      undefined,
    ]) {
      assert.equal(normalizeCanonicalOrigin(rejected), null);
    }
  });

  it("allows only exact HTTPS redirect URIs without credentials or fragments", () => {
    assert.equal(
      normalizeRedirectUri("https://chatgpt.com/connector/oauth/callback?workspace=1"),
      "https://chatgpt.com/connector/oauth/callback?workspace=1",
    );
    for (const rejected of [
      "http://chatgpt.com/callback",
      "https://user:pass@chatgpt.com/callback",
      "https://chatgpt.com/callback#code",
      "/relative/callback",
      "",
      42,
    ]) {
      assert.equal(normalizeRedirectUri(rejected), null);
    }
  });

  it("recognizes only the five narrow pilot scopes", () => {
    assert.deepEqual(OXIO_MCP_SCOPES, [
      "profile:read",
      "invite:create",
      "line:activate",
      "esim:deliver",
      "esim:status",
    ]);
    assert.deepEqual(
      scopeList("profile:read checkout:create esim:status payment:write"),
      ["profile:read", "esim:status"],
    );
  });

  it("uses authorization code + S256 PKCE and resource-bound opaque tokens", () => {
    assert.match(OAUTH_SOURCE, /code_challenge_methods_supported:\s*\["S256"\]/);
    assert.match(OAUTH_SOURCE, /grant_types_supported:\s*\["authorization_code"\]/);
    assert.match(OAUTH_SOURCE, /req\.body\?\.resource !== expectedResource/);
    assert.match(OAUTH_SOURCE, /resource = \$4[\s\S]{0,160}code_challenge = \$5/);
    assert.match(OAUTH_SOURCE, /consumed_at IS NULL/);
    assert.match(OAUTH_SOURCE, /expires_at > now\(\)/);
    assert.match(OAUTH_SOURCE, /crypto\.randomBytes\(32\)\.toString\("base64url"\)/);
    assert.match(OAUTH_SOURCE, /token_hash/);
    assert.equal(OAUTH_SOURCE.includes("jsonwebtoken"), false);
    assert.equal(OAUTH_SOURCE.includes("jwks"), false);
  });

  it("intersects token, client, and backing-key grants on every call", () => {
    assert.match(
      OAUTH_SOURCE,
      /scopeList\(found\.scope\)\.filter\(\(scope\)[\s\S]{0,180}permissions\.includes\(scope\)[\s\S]{0,120}clientScopes\.includes\(scope\)/,
    );
    assert.match(
      OAUTH_SOURCE,
      /t\.user_id = c\.owner_user_id[\s\S]{0,100}c\.owner_user_id = k\.user_id/,
    );
    assert.match(OAUTH_SOURCE, /u\.enabled::int AS enabled/);
    assert.match(OAUTH_SOURCE, /found\.role !== "owner"/);
  });

  it("fails closed on profile discovery and unsupported tenant claims", () => {
    assert.match(
      TOOL_SOURCE,
      /const allowedProfileIds = \(await listPolicySafeProfiles\(true\)\) \|\| \[\]/,
    );
    assert.match(
      TOOL_SOURCE,
      /simProfiles\.id\} = ANY\(\$\{allowedProfileIds\}::varchar\[\]\)/,
    );
    assert.equal(TOOL_SOURCE.includes("allowedProfileIds === null"), false);
    assert.match(OAUTH_SOURCE, /body\.organizationId != null/);
    assert.match(OAUTH_SOURCE, /body\.brandId != null/);
    assert.match(OAUTH_SOURCE, /found\.organization_id \|\|[\s\S]{0,80}found\.brand_id/);
  });

  it("scopes admin audit reads to the signed-in Owner", () => {
    assert.match(
      OAUTH_SOURCE,
      /FROM mcp_tool_audits a JOIN mcp_oauth_clients c[\s\S]{0,160}c\.owner_user_id=\$1/,
    );
    assert.equal(
      /SELECT[\s\S]{0,200}(email|payload|request_body|response_body)[\s\S]{0,200}FROM mcp_tool_audits/i
        .test(OAUTH_SOURCE),
      false,
    );
  });

  it("keeps the internal fixed-user gateway out of the production adapter", () => {
    assert.equal(OAUTH_SOURCE.includes("/mcp/internal-test"), false);
    assert.equal(TOOL_SOURCE.includes("INTERNAL_TEST_MCP_USER_ID"), false);
    assert.equal(TOOL_SOURCE.includes("INTERNAL_TEST_MCP_BEARER_SECRET"), false);
  });
});

describe("private OXIO MCP output containment", () => {
  it("removes sensitive keys and nested identifier values", () => {
    const value = sanitizeMcpOutput({
      status: "accepted",
      iccid: "8900000000000000001",
      nested: {
        activationCode: "LPA:1$example.test$secret",
        providerId: "provider-123",
        safe: "No identifiers here",
      },
      details: "IMEI=123456789012345",
    }) as Record<string, unknown>;

    assert.equal(Object.hasOwn(value, "iccid"), false);
    assert.deepEqual(value.nested, { safe: "No identifiers here" });
    assert.equal(value.details, "[REDACTED SENSITIVE DATA]");
  });

  it("registers exactly the approved tools and no paid-commerce tools", () => {
    for (const tool of [
      "list_esim_profiles",
      "request_subscriber_invitation",
      "activate_oxio_line",
      "request_esim_delivery",
      "get_my_esim_status",
    ]) {
      assert.equal(TOOL_SOURCE.includes(`"${tool}"`), true, `missing ${tool}`);
    }
    for (const forbidden of [
      "create_checkout",
      "create_payment",
      "refund",
      "tax",
      "shipping",
      "cancel_order",
      "retry_provisioning",
    ]) {
      assert.equal(TOOL_SOURCE.includes(`"${forbidden}"`), false);
    }
  });

  it("does not return eSIM installation material from any tool", () => {
    assert.match(TOOL_SOURCE, /sensitiveIdentifiersIncluded:\s*false/);
    assert.match(TOOL_SOURCE, /deliverExistingEsimToStoredEmail/);
    for (const forbiddenField of [
      "qrCode:",
      "lpa:",
      "iccid:",
      "imsi:",
      "msisdn:",
      "activationCode:",
    ]) {
      assert.equal(TOOL_SOURCE.includes(forbiddenField), false);
    }
  });
});

describe("private OXIO MCP durability and Owner controls", () => {
  it("stores only hashes for codes, tokens, and optional client secrets", () => {
    assert.match(MIGRATION_SOURCE, /code_hash text NOT NULL UNIQUE/);
    assert.match(MIGRATION_SOURCE, /token_hash text NOT NULL UNIQUE/);
    assert.match(MIGRATION_SOURCE, /secret_hash text/);
    for (const forbiddenColumn of [
      "access_token text",
      "authorization_code text",
      "client_secret text",
    ]) {
      assert.equal(MIGRATION_SOURCE.toLowerCase().includes(forbiddenColumn), false);
    }
  });

  it("self-heals all MCP tables/indexes and protects admin response logging", () => {
    for (const table of [
      "mcp_oauth_clients",
      "mcp_oauth_authorization_codes",
      "mcp_oauth_access_tokens",
      "mcp_tool_audits",
    ]) {
      assert.equal(INDEX_SOURCE.includes(`CREATE TABLE IF NOT EXISTS ${table}`), true);
    }
    assert.match(INDEX_SOURCE, /admin\\\/mcp-oauth\(\\\/\.\*\)\?/);
  });

  it("provides Owner controls and one-time credential handling", () => {
    assert.match(UI_SOURCE, /Private MCP for ChatGPT Enterprise/);
    assert.match(UI_SOURCE, /generateSecret:\s*mcpConfidential/);
    assert.match(UI_SOURCE, /secret cannot be recovered/i);
    assert.match(UI_SOURCE, /onEscapeKeyDown=\{\(event\) => event\.preventDefault\(\)\}/);
    assert.match(UI_SOURCE, /esim:deliver/);
    assert.match(UI_SOURCE, /esim:status/);
    assert.equal(UI_SOURCE.includes("localStorage.setItem(\"mcp"), false);
    assert.equal(UI_SOURCE.includes("sessionStorage.setItem(\"mcp"), false);
  });

  it("serializes durable per-client and per-target delivery rate claims", () => {
    assert.match(TOOL_SOURCE, /pg_advisory_xact_lock/);
    assert.match(
      TOOL_SOURCE,
      /target_digest = \$3[\s\S]{0,120}created_at >= now\(\) - interval '1 hour'/,
    );
    assert.match(TOOL_SOURCE, /"request_esim_delivery"[\s\S]{0,1500}\n\s*3,\n\s*\);/);
    assert.match(MIGRATION_SOURCE, /target_digest text/);
    assert.match(MIGRATION_SOURCE, /mcp_tool_audits_target_idx/);
  });
});