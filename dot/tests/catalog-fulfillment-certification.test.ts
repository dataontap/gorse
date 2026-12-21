import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { normalizeBossErrorBody } from "../server/boss-client";
import { deriveBossCapabilities, getBossConfig } from "../server/boss-config";
import { sanitizeCatalogDefinition } from "../server/catalog-readiness";

const stagingConfig = {
  stage: "staging_writes" as const,
  environment: "staging" as const,
  baseUrl: "https://staging.gateway.example.test",
  apiKey: "key",
  apiSecret: "secret",
  brandId: "CATALOG_STAGE",
  timeoutMs: 1_000,
  maxRetries: 0,
  requestsPerSecond: 1,
  allowProductionWrites: false,
};

describe("catalog fulfillment staging-certification boundary", () => {
  it("defaults to a simulated target and never derives production writes without break-glass", () => {
    const defaultConfig = getBossConfig({});
    assert.equal(defaultConfig.stage, "simulation");
    assert.equal(defaultConfig.environment, "staging");
    assert.equal(deriveBossCapabilities(defaultConfig).writes, false);
    assert.equal(deriveBossCapabilities(stagingConfig).writes, true);
    assert.equal(deriveBossCapabilities({
      ...stagingConfig,
      environment: "production",
      baseUrl: "https://catalog.example.test",
    }).writes, false);
  });

  it("redacts credential-bearing certification evidence", () => {
    const secret = "never-print-this-token";
    assert.deepEqual(normalizeBossErrorBody({
      authorization: `Basic ${secret}`, apiKey: secret, nested: { token: secret },
    }), {
      authorization: "[REDACTED]", apiKey: "[REDACTED]", nested: { token: "[REDACTED]" },
    });
    assert.deepEqual(sanitizeCatalogDefinition({
      endpoint: "https://private.example.test", password: secret, nested: { iccid: "8901" },
    }), {
      endpoint: "[REDACTED]", password: "[REDACTED]", nested: { iccid: "[REDACTED]" },
    });
  });

  it("makes staging certification opt-in, staging-only, and unable to claim a live result", () => {
    const script = readFileSync(
      new URL("../scripts/check-catalog-fulfillment-staging.mjs", import.meta.url),
      "utf8",
    );
    assert.match(script, /CATALOG_FULFILLMENT_STAGING_CERTIFY/);
    assert.match(script, /BOSS_ENVIRONMENT !== "staging"/);
    assert.match(script, /staging_readonly/);
    assert.match(script, /BOSS_ALLOW_PRODUCTION_WRITES/);
    assert.match(script, /check-catalog-fulfillment-staging\.ts/);
    assert.doesNotMatch(script, /fetch\(/);
    assert.doesNotMatch(script, /POST\s*["'`]/);
    const verification = readFileSync(
      new URL("../scripts/check-catalog-fulfillment-staging.ts", import.meta.url),
      "utf8",
    );
    assert.match(verification, /getFulfillmentBossServiceOrder/);
    assert.match(verification, /CATALOG_FULFILLMENT_STAGING_APPROVED_GATEWAY_URL/);
    assert.match(verification, /CATALOG_FULFILLMENT_STAGING_APPROVED_EXTERNAL_BRAND_ID/);
    assert.match(verification, /assertApprovedStagingTenant/);
    assert.match(verification, /rollbackVerified: true/);
    assert.match(verification, /local fixture identity is absent or ambiguous/);
    assert.match(verification, /one isolated subscriber/);
    assert.match(verification, /immutable catalog revision pins/);
    assert.match(verification, /base-booster-change-rollback chronology/);
    assert.match(verification, /gateway identity does not match its durable worker correlation/);
    assert.match(verification, /authoritative local assignment/);
    assert.doesNotMatch(verification, /fetch\(/);
    assert.ok(
      verification.lastIndexOf("assertApprovedStagingTenant") <
      verification.indexOf("const local = await Promise.all"),
      "read-only verifier must validate stored tenant before fixture/gateway reads",
    );
  });

  it("keeps BOSS dispatch and local plan-change application under the worker's durable gates", () => {
    const worker = readFileSync(new URL("../server/service-fulfillment-worker.ts", import.meta.url), "utf8");
    const orchestrator = readFileSync(new URL("../server/service-order-orchestrator.ts", import.meta.url), "utf8");
    assert.match(worker, /submitFulfillmentBossServiceOrder/);
    assert.match(worker, /getFulfillmentBossServiceOrder/);
    assert.match(worker, /expectedExternalOperationId/);
    assert.match(orchestrator, /parent\?\.orderKind === "plan_change" && next === "confirmed"/);
    assert.match(orchestrator, /PLAN_CHANGE_PRECONDITION_CHANGED/);
    assert.match(orchestrator, /DIRECT_ADAPTER_UNAVAILABLE/);
  });

  it("places staging writes behind a separate approved-manifest worker runner", () => {
    const guard = readFileSync(
      new URL("../scripts/check-catalog-fulfillment-staging-write.mjs", import.meta.url),
      "utf8",
    );
    const runner = readFileSync(
      new URL("../scripts/check-catalog-fulfillment-staging-write.ts", import.meta.url),
      "utf8",
    );
    assert.match(guard, /CATALOG_FULFILLMENT_STAGING_WRITE_CERTIFY !== "enabled"/);
    assert.match(guard, /BOSS_ENVIRONMENT !== "staging"/);
    assert.match(guard, /BOSS_ROLLOUT_STAGE !== "staging_writes"/);
    assert.match(guard, /BOSS_RECONCILIATION_SCHEDULER !== "enabled"/);
    assert.match(runner, /isolatedSubscriberId/);
    assert.match(runner, /allowlistedSubscriberIds/);
    assert.match(runner, /originalPins/);
    assert.match(runner, /targetPins/);
    assert.match(runner, /boosterPins/);
    assert.match(runner, /boosterPlanId/);
    assert.match(runner, /BOSS_RECONCILIATION_SCHEDULER !== "enabled"/);
    assert.match(runner, /approvedExternalBrandId/);
    assert.match(runner, /assertApprovedStagingTenant/);
    assert.match(runner, /cleanupIntent !== "rollback_to_original"/);
    assert.match(runner, /acknowledgeSubscriptionFulfillment/);
    assert.match(runner, /changeSubscriptionPlan/);
    assert.match(runner, /dispatchFulfillmentOrder/);
    assert.match(runner, /recordManualRequired/);
    assert.match(runner, /markCatalogFulfillmentManualResolution/);
    assert.doesNotMatch(runner, /fetch\(/);
  });
});