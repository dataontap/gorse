import assert from "node:assert/strict";
import test from "node:test";
import {
  migrationEvidenceSnapshotSchema,
  type MigrationEvidenceProvider,
} from "../shared/migration";

const fixtureSnapshot = {
  provider: "fixture-observability",
  version: "v1",
  scopeReference: "cohort-snapshot:fixture",
  observedAt: "2026-09-13T00:00:00.000Z",
  metrics: [{
    metricId: "packet_loss_pct",
    value: 0.1,
    unit: "percent",
    denominator: 10000,
    measuredAt: "2026-09-13T00:00:00.000Z",
    provenance: "synthetic-contract-fixture",
    completeness: "complete",
    freshnessSeconds: 15,
    availability: "available",
  }],
};

test("synthetic evidence fixture conforms to the versioned consumer contract", async () => {
  const provider: MigrationEvidenceProvider = {
    name: "fixture-observability",
    version: "v1",
    async getSnapshot(input) {
      assert.deepEqual(input.metricIds, ["packet_loss_pct"]);
      assert.equal(input.scopeReference, "cohort-snapshot:fixture");
      return fixtureSnapshot;
    },
  };
  const snapshot = await provider.getSnapshot({
    scopeReference: "cohort-snapshot:fixture",
    metricIds: ["packet_loss_pct"],
    evaluationWindow: { start: "2026-09-12T23:00:00.000Z", end: "2026-09-13T00:00:00.000Z" },
    baselineReference: "cohort-snapshot:baseline",
  });
  assert.deepEqual(migrationEvidenceSnapshotSchema.parse(snapshot), fixtureSnapshot);
});

test("contract accepts unavailable evidence as an explicit non-success state", () => {
  const unavailable = structuredClone(fixtureSnapshot);
  unavailable.metrics[0].value = null;
  unavailable.metrics[0].availability = "unavailable";
  unavailable.metrics[0].completeness = "unknown";
  assert.equal(migrationEvidenceSnapshotSchema.safeParse(unavailable).success, true);
});

test("contract rejects a snapshot without required provenance", () => {
  const invalid = structuredClone(fixtureSnapshot) as any;
  delete invalid.metrics[0].provenance;
  assert.equal(migrationEvidenceSnapshotSchema.safeParse(invalid).success, false);
});