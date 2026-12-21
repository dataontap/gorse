import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildAcpOpenApiSpec, resolveCreatedAcpKey } from "../server/acp-routes";
import {
  ACP_ACCOUNT_URL,
  ACP_ACTIVATION_SUCCESS_MESSAGE,
  hasExactActivationPermission,
  normalizeActivationEmail,
} from "../server/acp-activation";
import {
  ACP_INVITATION_ACK,
  ACP_INVITATION_PERMISSION,
  hasExactInvitationPermission,
  normalizeInvitationEmail,
} from "../server/acp-invitation";
import { sanitizeReturnTo } from "../server/return-to";
import {
  ACP_SAVED_KEY_PLACEHOLDER,
  buildAcpKeySetupGuide,
} from "../shared/acp-key-setup";

function source(path: string): string {
  return readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
}

function optionalSource(path: string): string {
  const absolute = resolve(import.meta.dirname, "..", path);
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : "";
}

const ACP_ROUTES_SRC = source("server/acp-routes.ts");
const ROUTES_SRC = source("server/routes.ts");
const SUBSCRIBER_ROUTES_SRC = source("server/routes-subscriber.ts");
const INDEX_SRC = source("server/index.ts");
const ACP_CONFIG_SRC = source("client/src/pages/admin-acp-config.tsx");
const ACP_ACTIVATION_SRC = source("server/acp-activation.ts");
const ACP_ACTIVATION_ADMIN_SRC = source("server/acp-activation-admin.ts");
const ACP_MIGRATION_SRC = source("migrations/0014_acp_controlled_activation.sql");
const ACP_INVITATION_MIGRATION_SRC = source("migrations/0015_acp_controlled_invitations.sql");
const ACP_INVITATION_SRC = [
  optionalSource("server/acp-invitations.ts"),
  optionalSource("server/acp-invitation.ts"),
  optionalSource("server/acp-activation-admin.ts"),
  ACP_ROUTES_SRC,
  ROUTES_SRC,
].join("\n");
const LOGIN_SRC = source("client/src/pages/login.tsx");

describe("ACP ChatGPT Actions contract", () => {
  it("publishes a dedicated HTTPS, Bearer-authenticated controlled document", () => {
    const spec = buildAcpOpenApiSpec("https://api.example.test");
    assert.equal(spec.openapi, "3.1.0");
    assert.deepEqual(spec.servers, [{ url: "https://api.example.test" }]);
    assert.deepEqual(
      Object.keys(spec.paths).sort(),
      ["/api/acp/profiles", "/api/acp/activate", "/api/acp/invitations"].sort(),
    );
    assert.equal(spec.components.securitySchemes.bearerAuth.type, "http");
    assert.equal(spec.components.securitySchemes.bearerAuth.scheme, "bearer");
    assert.equal(Object.hasOwn(spec.paths, "/api/acp/order/esim"), false);
    assert.equal(Object.hasOwn(spec.paths, "/api/acp/order/physical"), false);
    assert.equal(spec.servers[0].url.startsWith("https://"), true);
  });

  it("publishes one generic invitation acknowledgement with no sensitive or enumerating fields", () => {
    const spec: any = buildAcpOpenApiSpec("https://api.example.test");
    const operation = spec.paths["/api/acp/invitations"]?.post;
    assert.ok(operation, "POST /api/acp/invitations must be in the controlled Actions document");
    assert.deepEqual(operation.security, [{ bearerAuth: [] }]);

    const requestRef = operation.requestBody?.content?.["application/json"]?.schema?.$ref;
    assert.match(requestRef || "", /^#\/components\/schemas\//);
    const requestSchema = spec.components.schemas[requestRef.split("/").at(-1)];
    assert.equal(requestSchema.additionalProperties, false);
    assert.equal(requestSchema.properties.email.format, "email");
    assert.equal(requestSchema.required.includes("email"), true);

    const responseSchemas = Object.values(operation.responses)
      .map((response: any) => response?.content?.["application/json"]?.schema)
      .filter(Boolean);
    assert.ok(responseSchemas.length > 0);
    const serialized = JSON.stringify(responseSchemas.map((schema: any) => {
      if (!schema.$ref) return schema;
      return spec.components.schemas[schema.$ref.split("/").at(-1)];
    })).toLowerCase();
    for (const forbidden of [
      "email", "token", "inviteid", "userid", "exists", "existing", "created",
      "delivery", "provider", "error", "reason", "pending",
    ]) {
      assert.equal(serialized.includes(forbidden), false, `${forbidden} must not be in the ACP acknowledgement`);
    }
  });

  it("documents the dedicated idempotent activation action with a safe success", () => {
    const spec: any = buildAcpOpenApiSpec("https://api.example.test");
    const operation = spec.paths["/api/acp/activate"].post;
    assert.equal(operation.operationId, "activateOxioLine");
    assert.equal(operation.parameters[0].name, "Idempotency-Key");
    assert.equal(operation.parameters[0].required, true);
    assert.equal(spec.components.schemas.ActivationSuccess.properties.manageUrl.const, ACP_ACCOUNT_URL);
    assert.equal(
      spec.components.schemas.ActivationSuccess.properties.message.const,
      ACP_ACTIVATION_SUCCESS_MESSAGE,
    );
    const successText = JSON.stringify(spec.components.schemas.ActivationSuccess);
    for (const forbidden of ["lineId", "subscriptionId", "checkoutId", "iccid", "activationCode", "credential"]) {
      assert.equal(successText.includes(forbidden), false);
    }
  });

  it("documents responses without activation, customer, payment, or shipping fields", () => {
    const specText = JSON.stringify(buildAcpOpenApiSpec("https://api.example.test")).toLowerCase();
    for (const forbidden of [
      "activationcode",
      "iccid",
      "imsi",
      "shippingname",
      "shippingaddress",
      "shippingphone",
      "paymentintent",
      "totalamount",
      "orderid",
    ]) {
      assert.equal(specText.includes(forbidden), false, `${forbidden} must not appear in the Actions contract`);
    }
  });

  it("requires a key-specific permission and never lets read grant ordering access", () => {
    assert.match(ACP_ROUTES_SRC, /requireAcpPermission\("profile:read"\)/);
    assert.match(ACP_ROUTES_SRC, /requireAcpPermission\("order:list"\)/);
    assert.match(ACP_ROUTES_SRC, /requireAcpPermission\("order:status"\)/);
    assert.match(ACP_ROUTES_SRC, /requireAcpPermission\("order:esim"\)/);
    assert.match(ACP_ROUTES_SRC, /requireAcpPermission\("order:physical"\)/);
    assert.match(
      ACP_ROUTES_SRC,
      /\(isReadOperation\(permission\) && permissions\.includes\("read"\)\)/,
      "the broad read permission must be limited to safe GET operations",
    );
    assert.match(ROUTES_SRC, /permissions: \["profile:read"\] as string\[\]/);
  });

  it("never implies line activation from broad permissions", () => {
    for (const permissions of [["read"], ["order"], ["*"], ["profile:read"], ["order:esim"]]) {
      assert.equal(hasExactActivationPermission(permissions), false);
    }
    assert.equal(hasExactActivationPermission(["read", "line:activate"]), true);
    assert.match(ACP_ROUTES_SRC, /router\.post\("\/activate", authenticateAcpKey/);
  });

  it("scopes an order lookup to the key that created it and returns no sensitive detail", () => {
    const detailRoute = ACP_ROUTES_SRC.slice(
      ACP_ROUTES_SRC.indexOf('router.get("/order/:orderNumber"'),
      ACP_ROUTES_SRC.indexOf('// List user orders'),
    );
    assert.match(detailRoute, /eq\(esimOrders\.apiUserId, req\.acpApiKey!\.id\)/);
    assert.match(detailRoute, /eq\(physicalSimOrders\.acpApiKeyId, req\.acpApiKey!\.id\)/);
    for (const forbidden of ["activationCode", "iccid", "imsi", "shipping:", "payment:", "totalAmount", "orderId"]) {
      assert.equal(detailRoute.includes(forbidden), false, `${forbidden} must not be returned by order status`);
    }
  });

  it("uses combined pagination for legacy key-owned order reads", () => {
    const listRoute = ACP_ROUTES_SRC.slice(ACP_ROUTES_SRC.indexOf('router.get("/orders"'));
    assert.match(listRoute, /\.limit\(fetchedRows\)/);
    assert.match(listRoute, /\.offset\(0\)/);
    assert.match(listRoute, /\.slice\(offset, offset \+ limit\)/);
  });

  it("keeps ACP request and response audit bodies redacted", () => {
    assert.match(ACP_ROUTES_SRC, /requestBody: \{ redacted: true \}/);
    assert.match(ACP_ROUTES_SRC, /responseBody: \{ redacted: true \}/);
    assert.equal(
      INDEX_SRC.includes("admin\\/acp-keys") ||
        INDEX_SRC.includes("admin\\/acp-(?:keys|invitations)"),
      true,
    );
    assert.equal(INDEX_SRC.includes("|acp(\\/.*)?"), true);
  });
});


describe("ACP invitation safety", () => {
  it("requires one explicit invite permission; wildcard, read, order and activation never imply it", () => {
    assert.equal(ACP_INVITATION_PERMISSION, "invite:create");
    for (const permissions of [["*"], ["read"], ["order"], ["line:activate"]]) {
      assert.equal(hasExactInvitationPermission(permissions), false);
    }
    assert.equal(hasExactInvitationPermission(["read", "invite:create"]), true);
    assert.match(ACP_INVITATION_SRC, /ACP_[A-Z_]*INVIT[A-Z_]*_PERMISSION\s*=\s*["']invite:create["']/);
    assert.match(ACP_INVITATION_SRC, /hasExact[A-Za-z]*Invit[A-Za-z]*Permission/);
    const exactGate = ACP_INVITATION_SRC.slice(
      ACP_INVITATION_SRC.search(/function hasExact[A-Za-z]*Invit[A-Za-z]*Permission/),
      ACP_INVITATION_SRC.search(/function hasExact[A-Za-z]*Invit[A-Za-z]*Permission/) + 800,
    );
    assert.match(exactGate, /permissions\.includes\(/);
    for (const broad of ['"*"', '"read"', '"order"', '"line:activate"']) {
      assert.equal(exactGate.includes(broad), false, `${broad} must not grant invitation permission`);
    }
    assert.match(ACP_INVITATION_SRC, /(?:router|app)\.post\(["']\/(?:api\/)?acp\/invitations["']/);
  });

  it("normalizes invitee email and deliberately makes new, existing and pending cases indistinguishable", () => {
    assert.equal(normalizeInvitationEmail("  Person@Example.COM  "), "person@example.com");
    assert.deepEqual(Object.keys(ACP_INVITATION_ACK).sort(), ["message", "status", "success"]);
    assert.match(ACP_INVITATION_SRC, /\.trim\(\)\.normalize\(["']NFKC["']\)\.toLocaleLowerCase\(["']en-US["']\)/);
    assert.match(ACP_INVITATION_SRC, /lower\(btrim\(/);
    assert.match(ACP_INVITATION_SRC, /status\s*=\s*['"]pending['"]/);
    assert.match(ACP_INVITATION_SRC, /ON CONFLICT|23505|already|existing/i);
    assert.match(ACP_INVITATION_SRC, /ACP_[A-Z_]*(?:INVIT|ACK)[A-Z_]*/);
  });

  it("keeps delivery outcome admin-only and redacts invite tokens from ACP responses and logs", () => {
    assert.match(ACP_INVITATION_SRC, /\/api\/admin\/acp-invitations|["']\/acp-invitations["']/);
    for (const outcome of ["sent", "failed", "throttled"]) {
      assert.match(ACP_INVITATION_SRC, new RegExp(`["']${outcome}["']`));
    }
    assert.match(ACP_INVITATION_SRC, /requireAdmin/);
    assert.match(ACP_INVITATION_SRC, /redact|digest|hash/i);

    const routeStart = ACP_INVITATION_SRC.search(/(?:router|app)\.post\(["']\/(?:api\/)?acp\/invitations["']/);
    assert.notEqual(routeStart, -1);
    const route = ACP_INVITATION_SRC.slice(routeStart, routeStart + 5000);
    assert.doesNotMatch(route, /res\.(?:status\([^)]*\)\.)?json\([^)]*\btoken\b/);
    assert.doesNotMatch(route, /console\.(?:log|error|warn)\([^)]*\btoken\b/);
    assert.doesNotMatch(ACP_CONFIG_SRC, /const\s*\[\s*(?:inviteToken|invitationToken)|data\.(?:inviteToken|invitationToken)/);
    const adminProjection = ACP_INVITATION_SRC.slice(
      ACP_INVITATION_SRC.indexOf("listInvitationAudits"),
      ACP_INVITATION_SRC.indexOf("listInvitationAudits") + 1800,
    );
    assert.doesNotMatch(adminProjection, /targetDigest:|token:|email:/);
  });

  it("acceptance defaults to /me, sanitizes returnTo, and continues into the existing subscriber flow", () => {
    assert.equal(sanitizeReturnTo("/me?tab=esim"), "/me?tab=esim");
    for (const unsafe of [
      "https://attacker.invalid/steal",
      "//attacker.invalid",
      "/\\attacker.invalid",
      "/api/auth/user",
      "/login?returnTo=/me",
      "/me\r\nLocation: https://attacker.invalid",
    ]) {
      assert.equal(sanitizeReturnTo(unsafe), null);
    }
    assert.match(LOGIN_SRC, /InviteAcceptForm/);
    assert.match(LOGIN_SRC, /sanitizeReturnTo/);
    assert.match(LOGIN_SRC, /window\.location\.href\s*=\s*[^;]*\/me|target\s*\|\|\s*["']\/me["']/);
    assert.match(ROUTES_SRC, /sanitizeReturnTo/);
    const acceptRoute = ROUTES_SRC.slice(
      ROUTES_SRC.indexOf('app.post("/api/invites/accept"'),
      ROUTES_SRC.indexOf("// Owner: list demo access requests"),
    );
    assert.match(acceptRoute, /returnTo/);
    assert.match(acceptRoute, /["']\/me["']/);
    assert.match(SUBSCRIBER_ROUTES_SRC, /\/me\/subscriptions/);
    assert.match(SUBSCRIBER_ROUTES_SRC, /\/esim-activation/);
  });
});

describe("ACP controlled activation safety", () => {
  it("normalizes email exactly and uses generic ineligible responses", () => {
    assert.equal(normalizeActivationEmail("  Person@Example.COM  "), "person@example.com");
    assert.match(ACP_ACTIVATION_SRC, /lower\(btrim\(\$\{users\.email\}\)\)/);
    assert.match(ACP_ACTIVATION_SRC, /matches\.length === 1/);
    assert.match(ACP_ACTIVATION_SRC, /ACP_GENERIC_INELIGIBLE/);
  });

  it("uses only canonical checkout, subscription and line services", () => {
    assert.match(ACP_ACTIVATION_SRC, /createFreeEsimCheckout/);
    assert.match(ACP_ACTIVATION_SRC, /getFreeEsimPilotPlan/);
    assert.match(ACP_ACTIVATION_SRC, /createOrGetSubscription/);
    assert.match(ACP_ACTIVATION_SRC, /provisionOxioLine/);
    assert.doesNotMatch(ACP_ACTIVATION_SRC, /\bcreateLine\s*\(/);
  });

  it("persists durable idempotency and redacted per-attempt outcomes", () => {
    assert.match(ACP_MIGRATION_SRC, /UNIQUE \(acp_api_key_id, request_key\)/);
    assert.match(ACP_MIGRATION_SRC, /'completed','denied','throttled','duplicate','upstream_failure'/);
    for (const forbiddenColumn of ["email ", "request_body", "response_body", "line_id", "activation_code", "iccid"]) {
      assert.equal(ACP_MIGRATION_SRC.toLowerCase().includes(forbiddenColumn), false);
    }
  });

  it("provides admin policy, permission, audit, stats and attribution routes", () => {
    for (const route of [
      'router.get("/policy"',
      'router.put("/policy/:environment"',
      'router.patch("/keys/:keyId/permissions"',
      'router.get("/audits"',
      'router.get("/stats"',
      'router.get("/attribution"',
    ]) {
      assert.equal(ACP_ACTIVATION_ADMIN_SRC.includes(route), true, route);
    }
    assert.match(ROUTES_SRC, /"\/api\/admin\/acp-activation", requireAdmin/);
  });

  it("uses cast-safe policy and subscriber gates rather than neon-decoded booleans/timestamps", () => {
    assert.match(ACP_ACTIVATION_SRC, /CASE WHEN \$\{acpActivationPolicies\.enabled\} = true THEN 1 ELSE 0 END/);
    assert.match(ACP_ACTIVATION_SRC, /\$\{acpActivationPolicies\.productionApprovedAt\}::text/);
    assert.match(ACP_ACTIVATION_SRC, /policy\?\.enabled !== 1/);
    assert.match(ACP_ACTIVATION_SRC, /CASE WHEN \$\{users\.enabled\} = true THEN 1 ELSE 0 END/);
    assert.match(ACP_ACTIVATION_SRC, /target\.enabled === 1/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /CASE WHEN \$\{acpActivationPolicies\.enabled\} = true THEN 1 ELSE 0 END/);
  });

  it("keeps audit and attribution APIs subscriber-identifier-free", () => {
    const auditProjection = ACP_ACTIVATION_SRC.slice(
      ACP_ACTIVATION_SRC.indexOf("export async function listActivationAudits"),
    );
    assert.match(auditProjection, /keyPrefix: acpApiKeys\.keyPrefix/);
    assert.doesNotMatch(auditProjection, /targetUserId:/);
    const attribution = ACP_ACTIVATION_ADMIN_SRC.slice(ACP_ACTIVATION_ADMIN_SRC.indexOf('router.get("/attribution"'));
    assert.match(attribution, /keyPrefix: acpApiKeys\.keyPrefix/);
    // The join necessarily references the private FK, but its projection/API
    // response must not expose subscriber or account identifiers.
    assert.doesNotMatch(attribution, /targetUserId:|keyName:|profileId:|acpApiKeyId:/);
  });

  it("covers controlled activation tables at production startup and attributes key changes", () => {
    const indexSource = source("server/index.ts");
    for (const table of ["acp_activation_policies", "acp_activation_requests", "acp_activation_audits"]) {
      assert.equal(indexSource.includes(`"${table}"`), true);
    }
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /logConfigActivity\(/);
    assert.match(ACP_ACTIVATION_SRC, /actorUserId: input\.actorUserId/);
    assert.match(source("server/subscription-create.ts"), /actorUserId: string = userId/);
    assert.match(ROUTES_SRC, /\.set\(\{\s*isActive: false,\s*permissions: \[\]/);
    assert.match(ROUTES_SRC, /"delete",\s*"acp_api_key"/);
  });

  it("enforces brand scope as a commerce boundary, not carrier metadata", () => {
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /A brand-scoped policy requires an organization/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /brand\.organizationId !== value\.organizationId/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /getProfileIdsAllowedByBrandContracts/);
    assert.match(ACP_ACTIVATION_SRC, /resolveOxioBrandId\(\)/);
    assert.doesNotMatch(ACP_ACTIVATION_SRC, /resolveOxioBrandId\(policy\.brandId\)/);
    assert.match(ACP_ACTIVATION_SRC, /configuredBrand\.brandId !== policy\.brandId/);
  });

  it("normalizes cleared invitation scopes to null in both the editor and API", () => {
    assert.match(ACP_CONFIG_SRC, /organizationId: policy\.organizationId\?\.trim\(\) \|\| null/);
    assert.match(ACP_CONFIG_SRC, /brandId: policy\.brandId\?\.trim\(\) \|\| null/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /typeof value === "string" && value\.trim\(\) === "" \? null : value/);
  });

  it("serializes durable cap claims before carrier fulfillment and excludes duplicate calls", () => {
    assert.match(ACP_ACTIVATION_SRC, /sessionPool\.connect\(\)/);
    assert.match(ACP_ACTIVATION_SRC, /pg_advisory_lock/);
    assert.match(ACP_ACTIVATION_SRC, /pg_advisory_unlock/);
    const locked = ACP_ACTIVATION_SRC.slice(ACP_ACTIVATION_SRC.indexOf("async function activateForAcpLocked"));
    assert.ok(locked.indexOf("acpActivationRequests).values") < locked.indexOf("count(*) FILTER"));
    assert.ok(locked.indexOf("count(*) FILTER") < locked.indexOf("provisionOxioLine"));
    assert.match(source("server/acp-activation-orchestrator.ts"), /d\.audit\("duplicate"/);
  });

  it("refuses a catalog plan with any payable price and returns stable policy DTO booleans", () => {
    assert.match(ACP_ACTIVATION_SRC, /Number\(plan\.price\) === 0/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /enabled: row\.enabled === 1/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /productionApproved: Boolean\(row\.productionApprovedAt\)/);
    assert.match(ACP_ACTIVATION_ADMIN_SRC, /logConfigActivity\(\s*\n\s*actorId, "update", "acp_activation_policy"/);
  });

  it("uses one activation-eligible plan resolver for both discovery and mutation", () => {
    assert.match(ACP_ACTIVATION_SRC, /export async function resolveActivationEligiblePlans/);
    assert.match(ACP_ACTIVATION_SRC, /await resolveActivationEligiblePlans\(policy\)\)\.map/);
    assert.match(ACP_ACTIVATION_SRC, /await resolveActivationEligiblePlans\(policyRow\)/);
    assert.match(ACP_ACTIVATION_SRC, /candidates\.length !== 1/);
    assert.match(ACP_ACTIVATION_SRC, /getFreeEsimPilotPlan\(candidate\.planId\)/);
  });
});

describe("ACP key issuance and one-time setup handoff", () => {
  it("uses the same 8-character prefix for storage and Bearer lookup", () => {
    assert.match(ROUTES_SRC, /const keyPrefix = apiKey\.substring\(0, 8\)/);
    assert.match(ACP_ROUTES_SRC, /const prefix = apiKey\.substring\(0, 8\)/);
    assert.match(ROUTES_SRC, /eq\(acpApiKeys\.keyHash, keyHash\)/);
    assert.match(ROUTES_SRC, /resolveCreatedAcpKey\(insertedKeys/);
  });

  it("recovers the created key record when the database returns an empty RETURNING array", async () => {
    let lookupCalls = 0;
    const recovered = await resolveCreatedAcpKey([], async () => {
      lookupCalls++;
      return { id: "recovered-key", keyPrefix: "acp_abcd" };
    });
    assert.deepEqual(recovered, { id: "recovered-key", keyPrefix: "acp_abcd" });
    assert.equal(lookupCalls, 1);

    await assert.rejects(
      () => resolveCreatedAcpKey([], async () => undefined),
      /not available after creation/,
    );
  });

  it("checks active and expiration state after verifying the secret", () => {
    assert.match(ACP_ROUTES_SRC, /argon2\.verify\(candidate\.keyHash, apiKey\)/);
    assert.match(ACP_ROUTES_SRC, /CASE WHEN \$\{acpApiKeys\.isActive\} = true THEN 1 ELSE 0 END/);
    assert.match(ACP_ROUTES_SRC, /api_key_expired/);
    assert.match(ACP_ROUTES_SRC, /process\.env\.NODE_ENV === "production" && !req\.secure/);
    assert.match(ACP_ROUTES_SRC, /return `https:\/\/\$\{req\.get\("host"\)\}`/);
  });

  it("offers copyable current-origin setup values and clears every raw-secret state on close", () => {
    assert.equal(
      ACP_CONFIG_SRC.includes('window.location.origin.replace(/^http:\\/\\//, "https://")'),
      true,
    );
    assert.match(ACP_CONFIG_SRC, /Copy API key/);
    assert.match(ACP_CONFIG_SRC, /Copy OpenAPI import URL/);
    assert.match(ACP_CONFIG_SRC, /Copy ChatGPT Actions setup package/);
    assert.match(ACP_CONFIG_SRC, /setGeneratedKey\(null\)/);
    assert.match(ACP_CONFIG_SRC, /setSetupPackage\(null\)/);
    assert.match(ACP_CONFIG_SRC, /Schema could not be fetched:/);
    assert.doesNotMatch(ACP_CONFIG_SRC, /visibleKeys|toggleKeyVisibility|EyeOff/);
  });
});

describe("ACP existing-key details", () => {
  it("builds setup instructions only for the key's exact current grants", () => {
    const base = {
      name: "Enterprise assistant",
      keyPrefix: "acp_abcd",
      openApiUrl: "https://api.example.test/api/acp/openapi.json",
    };
    const readOnly = buildAcpKeySetupGuide({ ...base, permissions: ["profile:read"] });
    assert.match(readOnly, /listSimProfiles/);
    assert.doesNotMatch(readOnly, /createOxioInvitation|activateOxioLine/);

    const invitation = buildAcpKeySetupGuide({ ...base, permissions: ["invite:create"] });
    assert.match(invitation, /createOxioInvitation/);
    assert.doesNotMatch(invitation, /listSimProfiles|activateOxioLine/);

    const activation = buildAcpKeySetupGuide({ ...base, permissions: ["line:activate"] });
    assert.match(activation, /activateOxioLine/);
    assert.doesNotMatch(activation, /listSimProfiles|createOxioInvitation/);
  });

  it("uses a saved-key placeholder and never accepts or emits raw key material", () => {
    const guide = buildAcpKeySetupGuide({
      name: "Safe key",
      keyPrefix: "acp_abcd",
      permissions: ["profile:read", "invite:create", "line:activate"],
      openApiUrl: "https://api.example.test/api/acp/openapi.json",
    });
    assert.match(guide, new RegExp(ACP_SAVED_KEY_PLACEHOLDER.replace(/[<>]/g, "\\$&")));
    assert.match(guide, /cannot be recovered/i);
    assert.match(guide, /revoke this key first/i);
    assert.doesNotMatch(guide, /acp_[a-f0-9]{64}/);
  });

  it("serves details through an Owner-only, no-store route with a safe projection", () => {
    const routeStart = ROUTES_SRC.indexOf('app.get("/api/admin/acp-keys/:id/details"');
    const routeEnd = ROUTES_SRC.indexOf('app.post("/api/admin/acp-keys"', routeStart);
    assert.notEqual(routeStart, -1);
    const route = ROUTES_SRC.slice(routeStart, routeEnd);
    assert.match(route, /requireOwner/);
    assert.match(route, /Cache-Control", "no-store"/);
    assert.match(route, /buildAcpKeySetupGuide/);
    assert.match(route, /permissions: acpApiKeys\.permissions/);
    assert.match(route, /expiresAt:/);
    assert.match(route, /lastUsedAt:/);
    assert.doesNotMatch(route, /keyHash: acpApiKeys\.keyHash|apiKey[,}:]/);
  });

  it("renders responsive details, copy/download controls, and lost-secret guidance", () => {
    assert.match(ACP_CONFIG_SRC, /View details/);
    assert.match(ACP_CONFIG_SRC, /sm:grid-cols-2/);
    assert.match(ACP_CONFIG_SRC, /Copy schema/);
    assert.match(ACP_CONFIG_SRC, /Download schema/);
    assert.match(ACP_CONFIG_SRC, /Copy instructions/);
    assert.match(ACP_CONFIG_SRC, /Download instructions/);
    assert.match(ACP_CONFIG_SRC, /original API key cannot be recovered/i);
    assert.match(ACP_CONFIG_SRC, /revoke this key before creating a replacement/i);
  });
});