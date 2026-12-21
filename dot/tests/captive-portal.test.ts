import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  captivePortalPolicySchema,
  defaultCaptivePortalPolicy,
  getCaptivePortalReadiness,
  isSafeCaptivePortalUrl,
} from "../shared/captive-portal";
import {
  CaptivePortalStoredPolicyError,
  createCaptivePortalRevision,
  settingsFromRow,
} from "../server/captive-portal-store";

describe("captive portal shared policy", () => {
  it("uses an independently scoped disabled default for each environment", () => {
    const staging = {
      ...defaultCaptivePortalPolicy,
      brandId: "brand-a",
      environment: "staging",
      version: 1,
    };
    const production = {
      ...defaultCaptivePortalPolicy,
      brandId: "brand-a",
      environment: "production",
      version: 1,
    };
    assert.equal(staging.enabled, false);
    assert.equal(production.enabled, false);
    assert.equal(staging.environment, "staging");
    assert.equal(production.environment, "production");
    assert.equal(staging.version, 1);
    assert.deepEqual(staging.subscriberSections, production.subscriberSections);
  });

  it("rejects unsafe portal destinations and credentials", () => {
    assert.equal(isSafeCaptivePortalUrl("https://portal.example.test/login"), true);
    assert.equal(isSafeCaptivePortalUrl("http://portal.example.test/login"), false);
    assert.equal(isSafeCaptivePortalUrl("https://user:secret@portal.example.test"), false);
    assert.equal(isSafeCaptivePortalUrl("https://localhost/login"), false);
    assert.equal(isSafeCaptivePortalUrl("https://192.168.1.10/login"), false);
    assert.equal(isSafeCaptivePortalUrl("https://portal.example.test/#token"), false);
  });

  it("bounds refresh policy and requires a redirect URL", () => {
    const missingRedirect = captivePortalPolicySchema.safeParse({
      ...defaultCaptivePortalPolicy,
      intent: "redirect",
    });
    assert.equal(missingRedirect.success, false);

    const invalidStaleWindow = captivePortalPolicySchema.safeParse({
      ...defaultCaptivePortalPolicy,
      refresh: { intervalSeconds: 900, staleAfterSeconds: 60 },
    });
    assert.equal(invalidStaleWindow.success, false);

    const wrongApproval = captivePortalPolicySchema.safeParse({
      ...defaultCaptivePortalPolicy,
      intent: "redirect",
      portalUrl: "https://portal.example.test/usage",
      allowedHosts: ["other.example.test"],
    });
    assert.equal(wrongApproval.success, false);
  });
});

describe("captive portal readiness", () => {
  it("explicitly blocks V3, webhook receiver, and carrier enforcement", () => {
    for (const environment of ["staging", "production"] as const) {
      const readiness = getCaptivePortalReadiness(environment);
      assert.equal(readiness.overall, "blocked");
      assert.equal(readiness.v3Consumption.status, "blocked");
      assert.equal(readiness.v3Consumption.code, "missing_authoritative_response_definition");
      assert.equal(readiness.webhookRefresh.status, "blocked");
      assert.equal(readiness.webhookRefresh.code, "missing_receiver_auth_definition");
      assert.equal(readiness.carrierEnforcement.status, "blocked");
      assert.equal(readiness.carrierEnforcement.code, "no_supported_carrier_enforcement_api");
    }
  });
});

describe("captive portal revision seam", () => {
  it("binds persisted row and audit snapshot to one monotonically increasing revision", () => {
    const first = createCaptivePortalRevision({
      brandId: "brand-a",
      environment: "staging",
      policy: {
        ...defaultCaptivePortalPolicy,
        enabled: true,
        intent: "redirect",
        portalUrl: "https://portal.example.test",
      },
      actorUserId: "admin-a",
    });
    const second = createCaptivePortalRevision({
      brandId: "brand-a",
      environment: "staging",
      policy: { ...defaultCaptivePortalPolicy },
      actorUserId: "admin-a",
      previousVersion: first.version,
    });

    assert.equal(first.version, 1);
    assert.equal(first.action, "create");
    assert.equal(first.policy.allowedHosts[0], "portal.example.test");
    assert.equal(second.version, 2);
    assert.equal(second.action, "update");
    assert.equal(second.policy.enabled, false);
    assert.equal(second.brandId, first.brandId);
    assert.equal(second.environment, first.environment);
  });

  it("surfaces malformed persisted policy rows instead of silently disabling them", () => {
    assert.throws(
      () => settingsFromRow({
        id: "stored-row",
        brandId: "brand-a",
        environment: "production",
        enabled: true,
        intent: "unknown-intent",
        portalUrl: null,
        allowedHosts: [],
        subscriberSections: defaultCaptivePortalPolicy.subscriberSections,
        actions: defaultCaptivePortalPolicy.actions,
        refreshIntervalSeconds: 300,
        staleAfterSeconds: 900,
        webhookPreferences: defaultCaptivePortalPolicy.webhook,
        version: 4,
        updatedByUserId: "admin-a",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any),
      (error: unknown) =>
        error instanceof CaptivePortalStoredPolicyError
        && error.code === "stored_captive_portal_policy_invalid",
    );
  });
});