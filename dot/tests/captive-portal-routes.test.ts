import assert from "node:assert/strict";
import { createServer, request as httpRequest, type Server } from "node:http";
import { describe, it } from "node:test";
import express, { type Express } from "express";

import {
  defaultCaptivePortalPolicy,
  type CaptivePortalContext,
  type CaptivePortalSettings,
} from "../shared/captive-portal";
import {
  CaptivePortalScopeError,
} from "../server/captive-portal-store";
import { createCaptivePortalContextBuilder } from "../server/captive-portal-context";
import {
  createCaptivePortalRouter,
  type CaptivePortalRouteDeps,
} from "../server/routes-captive-portal";

type Actor = {
  id: string;
  role: "admin" | "owner" | "partner" | "user";
  organizationId?: string;
};

type AuditEntry = {
  brandId: string;
  environment: "staging" | "production";
  version: number;
  action: "create" | "update";
  snapshot: unknown;
  changedByUserId: string;
};

const policy = (enabled = false, portalUrl: string | null = null) => ({
  ...defaultCaptivePortalPolicy,
  enabled,
  intent: portalUrl ? "redirect" as const : "stop_data" as const,
  portalUrl,
  allowedHosts: portalUrl ? [new URL(portalUrl).hostname] : [],
  subscriberSections: { ...defaultCaptivePortalPolicy.subscriberSections },
  actions: { ...defaultCaptivePortalPolicy.actions },
  refresh: { ...defaultCaptivePortalPolicy.refresh },
  webhook: { ...defaultCaptivePortalPolicy.webhook },
});

function makeSettings(
  brandId: string,
  environment: "staging" | "production",
  version = 1,
  value = policy(),
): CaptivePortalSettings {
  return {
    ...value,
    id: `${brandId}-${environment}`,
    brandId,
    environment,
    version,
    saved: true,
    updatedAt: new Date(0).toISOString(),
    updatedByUserId: "seed",
  };
}

function makeHarness() {
  const brands = new Map([
    ["brand-a", { id: "brand-a", organizationId: "org-a" }],
    ["brand-b", { id: "brand-b", organizationId: "org-b" }],
  ]);
  const settings = new Map<string, CaptivePortalSettings>();
  const audits = new Map<string, AuditEntry[]>();
  const calls = {
    getSettings: 0,
    saveSettings: 0,
    buildContext: 0,
    eventSideEffects: 0,
  };
  const contextCalls: Array<{ userId: string; environment: string; lineId?: string }> = [];

  const key = (brandId: string, environment: "staging" | "production") =>
    `${brandId}:${environment}`;

  const deps: CaptivePortalRouteDeps = {
    getBrand: async (brandId) => brands.get(brandId),
    getSettings: async (brandId, environment) => {
      calls.getSettings += 1;
      return settings.get(key(brandId, environment))
        ?? makeSettings(brandId, environment);
    },
    listAudit: async (brandId, environment) =>
      [...(audits.get(key(brandId, environment)) ?? [])].sort((a, b) => b.version - a.version),
    saveSettings: async ({ brandId, environment, policy: candidate, actorUserId }) => {
      calls.saveSettings += 1;
      const prior = settings.get(key(brandId, environment));
      const version = (prior?.version ?? 0) + 1;
      const next = makeSettings(
        brandId,
        environment,
        version,
        candidate as ReturnType<typeof policy>,
      );
      settings.set(key(brandId, environment), {
        ...next,
        updatedByUserId: actorUserId,
      });
      const entries = audits.get(key(brandId, environment)) ?? [];
      entries.push({
        brandId,
        environment,
        version,
        action: prior ? "update" : "create",
        snapshot: candidate,
        changedByUserId: actorUserId,
      });
      audits.set(key(brandId, environment), entries);
      return settings.get(key(brandId, environment))!;
    },
    buildContext: async ({ userId, environment, requestedLineId }) => {
      calls.buildContext += 1;
      contextCalls.push({ userId, environment, lineId: requestedLineId });
      if (userId !== "user-a" || (requestedLineId && requestedLineId !== "line-a")) {
        throw new CaptivePortalScopeError(
          "line_not_owned",
          "The requested line is not owned by the authenticated user",
        );
      }
      return {
        brandId: "brand-a",
        environment,
        environmentScope: {
          requested: environment,
          source: "canonical_line_environment",
          canonicalLineEnvironment: environment,
        },
        line: { lineId: "line-a", ownership: "self" },
        configuration: makeSettings("brand-a", environment),
        readiness: {} as CaptivePortalContext["readiness"],
        source: {
          kind: "none",
          status: "blocked",
          code: "missing_authoritative_response_definition",
          freshness: "unknown",
          fetchedAt: null,
        },
        consumption: null,
        actions: {
          top_up: {
            enabledByPolicy: false,
            eligible: "unknown",
            available: false,
            reason: "portal_disabled",
          },
          change_subscription: {
            enabledByPolicy: false,
            eligible: "unknown",
            available: false,
            reason: "portal_disabled",
          },
        },
        history: {
          available: false,
          links: [],
          reason: "history_not_verified",
        },
      } satisfies CaptivePortalContext;
    },
    buildPreview: (input) => ({
      brandId: input.brandId,
      environment: input.environment,
      configuration: input.configuration,
    }),
    canReadPolicy: async (userId, brandId) =>
      userId === "user-a" && brandId === "brand-a",
  };

  return { deps, calls, contextCalls };
}

function appFor(actor: Actor, deps: CaptivePortalRouteDeps): Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = actor as unknown as typeof req.user;
    req.session = {} as typeof req.session;
    req.isAuthenticated = () => true;
    next();
  });
  app.use("/api", createCaptivePortalRouter(deps));
  return app;
}

async function request(
  app: Express,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: any }> {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");

  try {
    return await new Promise((resolve, reject) => {
      const req = httpRequest({
        port: address.port,
        method,
        path,
        headers: body === undefined
          ? {}
          : { "content-type": "application/json" },
      }, (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : null });
          } catch (error) {
            reject(error);
          }
        });
      });
      req.on("error", reject);
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("captive portal route authorization and persistence seams", () => {
  it("isolates partner brand scope and environment policy rows", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "partner-a", role: "partner", organizationId: "org-a" }, harness.deps);

    const staging = await request(
      app,
      "GET",
      "/api/admin/brands/brand-a/captive-portal?environment=staging",
    );
    assert.equal(staging.status, 200);
    assert.equal(staging.json.configuration.environment, "staging");

    const production = await request(
      app,
      "GET",
      "/api/admin/brands/brand-a/captive-portal?environment=production",
    );
    assert.equal(production.status, 200);
    assert.equal(production.json.configuration.environment, "production");

    const foreign = await request(
      app,
      "GET",
      "/api/admin/brands/brand-b/captive-portal?environment=staging",
    );
    assert.equal(foreign.status, 403);
    assert.equal(foreign.json.code, "brand_outside_organization_scope");

    const attemptedWrite = await request(
      app,
      "PUT",
      "/api/admin/brands/brand-a/captive-portal",
      { environment: "staging", policy: policy(true, "https://portal.example.test") },
    );
    assert.equal(attemptedWrite.status, 403);
    assert.equal(harness.calls.saveSettings, 0);
  });

  it("round-trips versioned configuration and append-only audit revisions", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "admin-a", role: "admin" }, harness.deps);
    const first = await request(
      app,
      "PUT",
      "/api/admin/brands/brand-a/captive-portal",
      { environment: "staging", policy: policy(true, "https://portal.example.test") },
    );
    const second = await request(
      app,
      "PUT",
      "/api/admin/brands/brand-a/captive-portal",
      { environment: "staging", policy: policy(false) },
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.json.configuration.version, 1);
    assert.equal(second.json.configuration.version, 2);
    assert.equal(second.json.configuration.enabled, false);

    const roundTrip = await request(
      app,
      "GET",
      "/api/admin/brands/brand-a/captive-portal?environment=staging",
    );
    assert.equal(roundTrip.status, 200);
    assert.equal(roundTrip.json.configuration.version, 2);
    assert.equal(roundTrip.json.configuration.environment, "staging");

    const audit = await request(
      app,
      "GET",
      "/api/admin/brands/brand-a/captive-portal/audit?environment=staging",
    );
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.json.entries.map((entry: AuditEntry) => entry.version), [2, 1]);
    assert.equal(audit.json.entries[0].action, "update");
    assert.equal(audit.json.entries[1].action, "create");
    assert.equal(audit.json.entries[0].changedByUserId, "admin-a");
    assert.equal(audit.json.entries[1].snapshot.enabled, true);
    assert.equal(harness.calls.saveSettings, 2);
  });

  it("rejects cross-user line requests while permitting the canonical self line", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "user-a", role: "user" }, harness.deps);
    const own = await request(
      app,
      "GET",
      "/api/v1/me/captive-portal/context/line-a?environment=production",
    );
    assert.equal(own.status, 200);
    assert.equal(own.json.line.ownership, "self");

    const foreignLine = await request(
      app,
      "GET",
      "/api/v1/me/captive-portal/context/line-b?environment=production",
    );
    assert.equal(foreignLine.status, 403);
    assert.equal(foreignLine.json.code, "line_not_owned");

    const otherUser = appFor({ id: "user-b", role: "user" }, harness.deps);
    const otherUserLine = await request(
      otherUser,
      "GET",
      "/api/v1/me/captive-portal/context/line-a?environment=production",
    );
    assert.equal(otherUserLine.status, 403);
    assert.equal(otherUserLine.json.code, "line_not_owned");
  });

  it("allows plan users to read only an owned/accessible selected brand policy", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "user-a", role: "user" }, harness.deps);
    const allowed = await request(
      app,
      "GET",
      "/api/v1/me/captive-portal/policy?brandId=brand-a&environment=production",
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.json.configuration.enabled, false);
    assert.equal(allowed.json.readiness.environment, "production");
    assert.equal(allowed.json.configuration.id, undefined);
    assert.equal(allowed.json.configuration.updatedByUserId, undefined);
    assert.equal(allowed.json.configuration.allowedHosts, undefined);
    assert.equal(allowed.json.configuration.webhook, undefined);

    const denied = await request(
      app,
      "GET",
      "/api/v1/me/captive-portal/policy?brandId=brand-b&environment=production",
    );
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, "brand_policy_not_owned");
  });

  it("requires canonical environment binding and keeps disabled refresh unavailable", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "user-a", role: "user" }, harness.deps);
    const refresh = await request(
      app,
      "GET",
      "/api/v1/me/captive-portal/refresh?environment=production&lineId=line-a",
    );
    assert.equal(refresh.status, 200);
    assert.equal(refresh.json.environment, "production");
    assert.equal(refresh.json.environmentScope.source, "canonical_line_environment");
    assert.equal(refresh.json.environmentScope.canonicalLineEnvironment, "production");
    assert.equal(refresh.json.source.status, "blocked");
    assert.equal(refresh.json.consumption, null);
    assert.equal(refresh.json.actions.top_up.available, false);
    assert.equal(refresh.json.actions.top_up.reason, "portal_disabled");
    assert.equal(harness.calls.saveSettings, 0);
    assert.deepEqual(harness.contextCalls.at(-1), {
      userId: "user-a",
      environment: "production",
      lineId: "line-a",
    });
  });

  it("exposes only verified local history coverage and never fabricates consumption", async () => {
    const disabledBuilder = createCaptivePortalContextBuilder({
      resolveLine: async () => ({
        userId: "user-a",
        lineId: "line-a",
        brandId: "brand-a",
        environment: "production",
        subscriptionId: 1,
        planId: "plan-a",
      }),
      getSettings: async () => makeSettings("brand-a", "production"),
    });
    const disabled = await disabledBuilder({
      userId: "user-a",
      environment: "production",
    });
    assert.equal(disabled.source.status, "blocked");
    assert.equal(disabled.consumption, null);
    assert.equal(disabled.history.available, false);
    assert.equal(disabled.history.reason, "history_not_verified");

    const enabledValue = makeSettings(
      "brand-a",
      "production",
      1,
      {
        ...policy(true, "https://portal.example.test"),
        subscriberSections: {
          ...defaultCaptivePortalPolicy.subscriberSections,
          history: true,
        },
        actions: {
          ...defaultCaptivePortalPolicy.actions,
          top_up: true,
        },
      },
    );
    const enabledBuilder = createCaptivePortalContextBuilder({
      resolveLine: async () => ({
        userId: "user-a",
        lineId: "line-a",
        brandId: "brand-a",
        environment: "production",
        subscriptionId: 1,
        planId: "plan-a",
      }),
      getSettings: async () => enabledValue,
    });
    const enabled = await enabledBuilder({
      userId: "user-a",
      environment: "production",
    });
    assert.equal(enabled.history.available, true);
    assert.equal(enabled.history.links[0].source, "local");
    assert.equal(
      enabled.history.links[0].coverage,
      "local_user_verified_line_scope_unverified",
    );
    assert.equal(enabled.consumption, null);
    assert.equal(enabled.actions.top_up.available, false);
    assert.equal(enabled.actions.top_up.reason, "provider_contract_incomplete");
  });

  it("keeps repeated spoofed webhook events inert when receiver contract is blocked", async () => {
    const harness = makeHarness();
    const app = appFor({ id: "admin-a", role: "admin" }, harness.deps);
    const spoofedEvent = {
      eventType: "USAGE_TRIGGER_HIT",
      userId: "user-a",
      lineId: "line-a",
      purchase: { topUp: true },
      replay: "same-event",
    };
    const first = await request(
      app,
      "POST",
      "/api/captive-portal/events?environment=production",
      spoofedEvent,
    );
    const replay = await request(
      app,
      "POST",
      "/api/captive-portal/events?environment=production",
      spoofedEvent,
    );
    assert.equal(first.status, 503);
    assert.equal(replay.status, 503);
    assert.equal(first.json.code, "missing_receiver_auth_definition");
    assert.equal(replay.json.code, "missing_receiver_auth_definition");
    assert.equal(harness.calls.saveSettings, 0);
    assert.equal(harness.calls.buildContext, 0);
    assert.equal(harness.calls.eventSideEffects, 0);
  });
});