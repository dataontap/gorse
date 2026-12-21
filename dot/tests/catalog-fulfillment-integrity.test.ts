import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogFulfillmentObservationKey,
  evaluateCatalogRolloutGates,
  hasRequestedConfirmedDrift,
  isActionableFulfillmentObservation,
} from "../server/catalog-fulfillment-integrity";
import { runBossReconciliationPass } from "../server/boss-reconciliation-scheduler";

describe("catalog fulfillment integrity contracts", () => {
  it("keeps positive scan membership out of actionable drift", () => {
    assert.equal(isActionableFulfillmentObservation({ driftType: "FULFILLMENT_EVIDENCE_CURRENT" }), false);
    assert.equal(isActionableFulfillmentObservation({ driftType: "FULFILLMENT_EVIDENCE_STALE" }), true);
    assert.equal(isActionableFulfillmentObservation({ driftType: "BOSS_OFFERING_UNAVAILABLE" }), true);
  });
  it("uses stable tenant-scoped observation identities", () => {
    const first = catalogFulfillmentObservationKey(
      "brand-a", "staging", "BOSS_OFFERING_UNAVAILABLE",
      "catalog_external_binding", "binding-a",
    );
    assert.equal(first, catalogFulfillmentObservationKey(
      "brand-a", "staging", "BOSS_OFFERING_UNAVAILABLE",
      "catalog_external_binding", "binding-a",
    ));
    assert.notEqual(first, catalogFulfillmentObservationKey(
      "brand-a", "production", "BOSS_OFFERING_UNAVAILABLE",
      "catalog_external_binding", "binding-a",
    ));
  });

  it("fails write-capable rollout gates closed without measured evidence", () => {
    const gate = evaluateCatalogRolloutGates({
      stage: "cutover",
      mappingCoveragePercent: 100,
      catalogFreshnessSeconds: 60,
      orderSuccessPercent: null,
      callbackLagP95Ms: null,
      duplicateRatePercent: null,
      unresolvedCritical: 0,
      rollbackReady: false,
    });
    assert.equal(gate.eligible, false);
    assert.deepEqual(gate.blockers, [
      "ORDER_SUCCESS_BELOW_99_PERCENT",
      "CALLBACK_LAG_P95_TOO_HIGH",
      "ROLLBACK_NOT_READY",
    ]);
  });

  it("requires complete mapping and current evidence outside simulation", () => {
    const gate = evaluateCatalogRolloutGates({
      stage: "shadow",
      mappingCoveragePercent: 99.9,
      catalogFreshnessSeconds: 901,
      orderSuccessPercent: null,
      callbackLagP95Ms: null,
      duplicateRatePercent: null,
      unresolvedCritical: 1,
      rollbackReady: true,
    });
    assert.equal(gate.eligible, false);
    assert.deepEqual(gate.blockers, [
      "MAPPING_COVERAGE_BELOW_100",
      "CATALOG_EVIDENCE_STALE",
      "UNRESOLVED_CRITICAL_OBSERVATIONS",
    ]);
  });

  it("does not invent requested-versus-confirmed drift from carrier envelopes", () => {
    assert.equal(hasRequestedConfirmedDrift(
      { planOfferingId: "offer-a", requestedAt: "x" },
      { bossOrderId: "external-a", state: "completed" },
    ), false);
    assert.equal(hasRequestedConfirmedDrift(
      { planOfferingId: "offer-a" },
      { planOfferingId: "offer-b" },
    ), true);
  });

  it("schedules tenant-isolated integrity scans and existing fenced recovery", async () => {
    const calls: string[] = [];
    await runBossReconciliationPass({
      expireInventoryHolds: async () => { calls.push("holds"); },
      listCatalogSyncConfigs: async () => [],
      syncBossCatalog: async () => undefined,
      listSchedulableBossConfigs: async () => [{ brandId: "brand-reconciled", environment: "staging" }],
      listWriteEnabledBossConfigs: async () => [{ brandId: "brand-a", environment: "staging" }],
      reconcileBossOrders: async (brandId) => { calls.push(`boss:${brandId}`); },
      runCatalogFulfillmentIntegrity: async (brandId, environment) => {
        calls.push(`integrity:${brandId}:${environment}`);
        return {} as any;
      },
      runServiceFulfillmentRecoveryPass: async () => { calls.push("recovery"); return 0; },
    });
    assert.deepEqual(calls, [
      "holds",
      "boss:brand-reconciled",
      "integrity:brand-reconciled:staging",
      "integrity:brand-a:staging",
      "recovery",
    ]);
  });
});