import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionPool } from "../shared/db";
import { evidenceSnapshotSchema, type EvidenceSnapshot } from "../shared/observability";
import { buildEvidenceSnapshot } from "../server/observability";

// A fixture consumer, deliberately outside the producer: policy decisions do
// not belong to Observability. Missing/stale/demo measurements never pass.
function fixtureGate(snapshot: EvidenceSnapshot, criticalMetrics: string[]) {
  return criticalMetrics.every((id) => {
    const metric = snapshot.metrics.find((item) => item.metricId === id);
    return metric?.classification === "measured" &&
      metric.availability === "available" && metric.value !== null &&
      metric.denominator !== null && metric.denominator > 0 &&
      metric.completeness === 1;
  }) ? "pass" : "unknown";
}

test("versioned producer exports unavailable evidence with zero migration services or rows", async () => {
  const original = sessionPool.query;
  const statements: string[] = [];
  sessionPool.query = (async (sql: string) => {
    statements.push(sql);
    return { rows: [], rowCount: 0 };
  }) as typeof sessionPool.query;
  try {
    const snapshot = await buildEvidenceSnapshot({
      scope: {},
      filters: [],
      metricIds: ["availability", "attach_success_rate"],
      window: { from: new Date("2026-01-01"), to: new Date("2026-01-02") },
    }, { actorUserId: "11111111-1111-4111-8111-111111111111" });
    const exported = evidenceSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    assert.equal(exported.evidenceVersion, "1.0");
    assert.equal(exported.metrics.length, 2);
    assert.ok(exported.metrics.every((metric) => metric.value === null && metric.availability === "unavailable"));
    assert.equal(fixtureGate(exported, ["availability", "attach_success_rate"]), "unknown");
    assert.ok(statements.some((sql) => sql.includes("observability_evidence_snapshots")));
    assert.ok(statements.every((sql) => !/\b(migration_projects|migration_cohorts|migration_members|migration_jobs)\b/i.test(sql)));
  } finally {
    sessionPool.query = original;
  }
});

test("fixture policy refuses demo, stale, missing critical metrics and incomplete coverage", () => {
  const measured = {
    metricId: "availability", value: 99.9, unit: "percent", denominator: 1000,
    definition: "Observed available service intervals divided by measured intervals.",
    reducer: "weighted_ratio",
    window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
    measurementCount: 1, measuredAt: "2026-01-01T00:00:00.000Z",
    provenance: ["synthetic-conformance-fixture"], completeness: 1,
    freshnessSeconds: 1, availability: "available", classification: "measured",
  };
  const snapshot = evidenceSnapshotSchema.parse({
    evidenceVersion: "1.0", evidenceId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-01-01T00:00:01.000Z", scope: {},
    window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
    sourceWatermark: "2026-01-01T00:00:00.000Z", metrics: [measured],
    baselineEvidenceId: null, restrictedConsumerContext: false,
  });
  assert.equal(fixtureGate(snapshot, ["availability"]), "pass");
  assert.equal(fixtureGate(snapshot, ["availability", "attach_success_rate"]), "unknown");
  for (const change of [
    { classification: "demo" }, { availability: "stale" },
    { completeness: 0.99 }, { denominator: null }, { value: null },
  ]) {
    const altered = evidenceSnapshotSchema.parse({ ...snapshot, metrics: [{ ...measured, ...change }] });
    assert.equal(fixtureGate(altered, ["availability"]), "unknown");
  }
});