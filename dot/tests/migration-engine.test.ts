import test from "node:test";
import assert from "node:assert/strict";
import {
  assertLiveWritesDisabled,
  determineEligibility,
  evaluateEvidenceGate,
} from "../server/migration/engine";
import { migrationRouteInternals } from "../server/routes-migration";

const policy = {
  version: "gate-v1",
  requiredMetrics: [{ metricId: "packet_loss", max: 1, maxAgeSeconds: 300 }],
} as const;
const evidence = {
  provider: "fixture", version: "v1", scopeReference: "snapshot:fixture",
  observedAt: "2026-01-01T00:00:00.000Z",
  metrics: [{
    metricId: "packet_loss", value: 0.2, unit: "percent", denominator: 100,
    measuredAt: "2026-01-01T00:00:00.000Z", provenance: "fixture",
    completeness: "complete", freshnessSeconds: 30, availability: "available",
  }],
} as const;

test("migration evidence gate fails closed for absent and stale evidence", () => {
  assert.equal(evaluateEvidenceGate(policy, null).outcome, "unknown");
  assert.equal(evaluateEvidenceGate(policy, evidence, new Date("2026-01-01T00:10:00.000Z")).outcome, "unknown");
  assert.equal(evaluateEvidenceGate(policy, evidence, new Date("2026-01-01T00:01:00.000Z")).outcome, "pass");
});

test("eligibility preserves unknown expiry and blocks suspended service", () => {
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active" }, observedAt: "2026-01-01T00:00:00.000Z",
    recordState: "accepted", at: new Date("2026-01-01T00:00:01.000Z"),
  }).state, "unknown");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active", expiryAt: "2099-01-01T00:00:00.000Z", geography: "west", osVersion: "17.4" },
    provenance: { deviceVerified: true },
    observedAt: "2026-01-01T00:00:00.000Z",
    filters: [{ attribute: "geography", type: "string", operator: "equals", value: "east" }],
    recordState: "accepted",
  }).state, "blocked");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active", expiryAt: "2099-01-01T00:00:00.000Z", osVersion: "17.4" },
    provenance: { deviceVerified: false },
    observedAt: "2026-01-01T00:00:00.000Z",
    filters: [{ attribute: "osVersion", type: "string", operator: "equals", value: "17.4" }],
    recordState: "accepted",
  }).state, "unknown");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active", expiryAt: "2025-01-01T00:00:00.000Z" },
    observedAt: "2026-01-01T00:00:00.000Z", recordState: "accepted",
    at: new Date("2026-01-01T00:00:01.000Z"),
  }).state, "blocked");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active", expiryAt: "2026-02-30T00:00:00.000Z" },
    observedAt: "2026-01-01T00:00:00.000Z",
    recordState: "accepted",
  }).state, "unknown");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "suspended", expiryAt: "2027-01-01T00:00:00.000Z" },
    observedAt: "2026-01-01T00:00:00.000Z", recordState: "accepted",
  }).state, "blocked");
  assert.equal(determineEligibility({
    attributes: { accountStatus: "active", expiryAt: "not-a-date" },
    observedAt: "not-a-date", recordState: "accepted",
  }).state, "unknown");
  assert.equal(determineEligibility({
    attributes: { expiryAt: "2027-01-01T00:00:00.000Z" },
    observedAt: "2026-01-01T00:00:00.000Z", recordState: "accepted",
  }).state, "unknown");
});

test("migration cohort API contract accepts only documented typed filter attributes", () => {
  const fixture = {
    name: "Contract fixture",
    rules: {
      filters: [
        { attribute: "geography", type: "string", operator: "in", value: ["mx"] },
        { attribute: "osVersion", type: "string", operator: "equals", value: "17.4" },
      ],
    },
    groupingPolicy: { wholeAccountRequired: false, multiLineBoundary: "line" },
  };
  assert.doesNotThrow(() => migrationRouteInternals.cohortSchema.parse(fixture));
  assert.throws(() => migrationRouteInternals.cohortSchema.parse({
    ...fixture,
    rules: { filters: [{ attribute: "region", type: "string", operator: "equals", value: "mx" }] },
  }));
  assert.doesNotThrow(() => migrationRouteInternals.previewQuerySchema.parse({
    sourceWatermark: "11111111-1111-4111-8111-111111111111",
  }));
});

test("live migration is an explicit production-safe hard stop", () => {
  assert.throws(() => assertLiveWritesDisabled("live"), { code: "LIVE_WRITES_DISABLED" });
  assert.doesNotThrow(() => assertLiveWritesDisabled("dry_run"));
});

test("future evidence and mismatched approved scope fail closed", () => {
  assert.equal(evaluateEvidenceGate({ ...policy, scopeReference: "snapshot:other" }, evidence,
    new Date("2026-01-01T00:01:00.000Z")).outcome, "unknown");
  const future = structuredClone(evidence);
  future.metrics[0].measuredAt = "2026-01-01T01:00:00.000Z";
  assert.equal(evaluateEvidenceGate(policy, future, new Date("2026-01-01T00:01:00.000Z")).outcome, "unknown");
});