import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  approvedStagingGateway,
  assertApprovedStagingTenant,
  assertFulfillmentSubscriptionOwnership,
  assertWorkerDispatchAccepted,
  assertFixturePlanClasses,
  workerPollStepDecision,
  dispatchOrAwaitWorkerKick,
  manualResolutionMarkerAction,
  canonicalFixtureAcknowledgement,
  workerPollTerminalOutcome,
} from "../server/catalog-fulfillment-staging-guards";

test("staging write guard accepts only an exact recognizable staging tenant", () => {
  assert.equal(approvedStagingGateway("https://sandbox.boss.example/"), "https://sandbox.boss.example");
  assert.throws(() => approvedStagingGateway("https://api.mtel.com"), /staging or sandbox/);
  assert.throws(() => approvedStagingGateway("https://gateway.oxio.com"), /staging or sandbox/);
  assert.throws(() => assertApprovedStagingTenant({
    manifestGatewayUrl: "https://staging.boss.example",
    storedGatewayUrl: "https://sandbox.boss.example",
    manifestExternalBrandId: "tenant-a",
    storedExternalBrandId: "tenant-a",
  }), /does not match/);
});

test("terminal poll outcome always addresses its supplied durable fulfillment id", () => {
  const outcome = workerPollTerminalOutcome({
    fulfillmentId: "fulfillment-a", operationKey: "boss", status: "failed",
    expectedExternalOperationId: "external-a", externalOperationId: "external-a", state: "FAILED",
  });
  assert.equal(outcome.fulfillmentOrderId, "fulfillment-a");
  assert.equal(outcome.expectedExternalOperationId, "external-a");
  assert.equal(outcome.failureCode, "BOSS_STAGING_TERMINAL");
  assert.deepEqual(outcome.confirmedSnapshot, {
    bossOrderId: "external-a", state: "FAILED", completionDate: null, items: [],
  });
});

test("base and booster acknowledge the subscription owner rather than the audit actor", () => {
  const acknowledgement = canonicalFixtureAcknowledgement({
    subscriptionOwnerId: "subscriber-owner", subscriptionId: 42, planId: "base-plan",
    orderKind: "base_plan", idempotencyKey: "approved-base-key", requestIntentHash: "hash",
  });
  assert.equal(acknowledgement.userId, "subscriber-owner");
  assert.notEqual(acknowledgement.userId, "audit-actor");
  assert.doesNotThrow(() => assertFulfillmentSubscriptionOwnership({
    subscriptionOwnerId: "subscriber-owner",
    parentUserIds: ["subscriber-owner", "subscriber-owner", "subscriber-owner", "subscriber-owner"],
  }));
  assert.throws(() => assertFulfillmentSubscriptionOwnership({
    subscriptionOwnerId: "subscriber-owner",
    parentUserIds: ["subscriber-owner", "audit-actor"],
  }), /subscription owner/);
});

test("staging write harness rejects disabled worker dispatch instead of polling it", () => {
  assert.doesNotThrow(() => assertWorkerDispatchAccepted({ dispatched: true }));
  assert.throws(
    () => assertWorkerDispatchAccepted({ dispatched: false, reason: "not_dispatchable" }),
    /not_dispatchable/,
  );
});

test("staging write harness requires separate Base and Booster fixture plans", () => {
  assert.doesNotThrow(() => assertFixturePlanClasses({
    originalPlanClass: "Base", targetPlanClass: "Base", boosterPlanClass: "Booster",
  }));
  assert.throws(() => assertFixturePlanClasses({
    originalPlanClass: "Base", targetPlanClass: "Booster", boosterPlanClass: "Booster",
  }), /Base original\/target/);
});

test("plan-change auto-kick is never explicitly dispatched and waits for worker ownership", async () => {
  let calls = 0;
  await dispatchOrAwaitWorkerKick({
    autoKick: true,
    dispatch: async () => { calls++; return { dispatched: true }; },
  });
  assert.equal(calls, 0);
  await dispatchOrAwaitWorkerKick({
    autoKick: false,
    dispatch: async () => { calls++; return { dispatched: true }; },
  });
  assert.equal(calls, 1);
  assert.equal(workerPollStepDecision({
    parentStatus: "acknowledged", operationStatus: "acknowledged", externalOperationId: null,
  }), "await_external_id");
  assert.equal(workerPollStepDecision({
    parentStatus: "confirmed", operationStatus: "confirmed", externalOperationId: "boss-order",
  }), "complete");
  assert.equal(manualResolutionMarkerAction("confirmed", "confirmed"), "skip_confirmed");
  assert.equal(manualResolutionMarkerAction("failed", "failed"), "marker_failure");
  assert.equal(manualResolutionMarkerAction("cancelled", "cancelled"), "marker_failure");
  assert.equal(manualResolutionMarkerAction("in_progress", "in_progress"), "mark_manual_required");
});

test("staging-write runner has an esbuild-validated import graph", () => {
  const output = "/tmp/catalog-fulfillment-staging-write-test.cjs";
  const esbuild = "node_modules/.bin/esbuild";
  assert.equal(existsSync(esbuild), true, "esbuild must be available to validate the opt-in runner");
  try {
    const result = spawnSync(esbuild, [
      "scripts/check-catalog-fulfillment-staging-write.ts",
      "--bundle", "--platform=node", "--packages=external",
      `--outfile=${output}`, "--log-level=error",
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(output, { force: true });
  }
});