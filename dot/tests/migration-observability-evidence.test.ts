import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readObservabilityEvidenceForMigration } from "../server/migration-observability-evidence";
import { evaluateEvidenceGate } from "../server/migration/engine";
import type { EvidenceSnapshot } from "../shared/observability";

const projectId = randomUUID();
const snapshotId = randomUUID();
const brandId = randomUUID();
const evidenceId = randomUUID();
const sourceId = randomUUID();
const now = new Date().toISOString();

function producerSnapshot(overrides: Partial<EvidenceSnapshot> = {}): EvidenceSnapshot {
  return {
    evidenceVersion: "1.0", evidenceId, createdAt: now,
    scope: { brandId, environment: "staging" },
    canonicalScope: null,
    window: { from: now, to: now }, sourceWatermark: now, baselineEvidenceId: null,
    restrictedConsumerContext: true,
    membershipSnapshot: { snapshotId, sourceId, capturedAt: now, attribution: "verified" },
    metrics: [{
      metricId: "availability", definition: "measured", reducer: "weighted_ratio", value: 99.9, unit: "percent",
      denominator: 100, measurementCount: 100, measuredAt: now, provenance: ["approved-source"],
      completeness: 1, freshnessSeconds: 0, window: { from: now, to: now }, availability: "available", classification: "measured",
    }],
    ...overrides,
  };
}

const query = async () => ({ rows: [{ brand_id: brandId, environment: "staging" }] });
const input = { projectId, snapshotId, observabilityEvidenceId: evidenceId, actorId: "owner" };
const policy = { version: "obs-v1", provider: "observability", scopeReference: `observability:${evidenceId}:snapshot:${snapshotId}`,
  requiredMetrics: [{ metricId: "availability", min: 99, maxAgeSeconds: 60 }] };

test("exact verified producer snapshot conforms to the migration gate", async () => {
  const mapped = await readObservabilityEvidenceForMigration(input, { query, getSnapshot: async () => producerSnapshot() });
  assert.equal(evaluateEvidenceGate(policy, mapped).outcome, "pass");
});

test("mismatched producer scope/reference and missing evidence remain unknown", async () => {
  for (const evidence of [
    producerSnapshot({ scope: { brandId: randomUUID(), environment: "staging" } }),
    producerSnapshot({ membershipSnapshot: { snapshotId: randomUUID(), sourceId, capturedAt: now, attribution: "verified" } }),
    null,
  ]) {
    const mapped = await readObservabilityEvidenceForMigration(input, { query, getSnapshot: async () => evidence });
    assert.equal(evaluateEvidenceGate(policy, mapped).outcome, "unknown");
  }
});