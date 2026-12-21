import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { transactionDb } from "../shared/db";
import {
  bossBrandConfigs,
  bossCallbackEvents,
  bossReconciliationObservations,
  bossServiceOrders,
  brands,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogFulfillmentIntegrityCheckpoints,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  users,
} from "../shared/schema";
import {
  hasCurrentCatalogFulfillmentEvidence,
  runCatalogFulfillmentIntegrity,
} from "../server/catalog-fulfillment-integrity";
import { getCatalogReadiness } from "../server/catalog-readiness";

test("catalog fulfillment integrity checkpoint is database-scoped by tenant and environment", {
  timeout: 120_000,
}, async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("A database URL is required for checkpoint migration regression coverage");
    return;
  }
  const brandId = `catalog-integrity-checkpoint-${randomUUID().replaceAll("-", "")}`;
  const rollback = new Error("catalog integrity checkpoint rollback");
  let caught: unknown;
  try {
    await transactionDb.transaction(async (tx) => {
      // Keep this migration assertion rollback-only so test databases do not
      // need a prior server boot to exercise the durable checkpoint contract.
      await tx.execute(sql`
        CREATE TABLE IF NOT EXISTS catalog_fulfillment_integrity_checkpoints (
          brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
          environment text NOT NULL CHECK (environment IN ('staging','production')),
          cursor_commercial_revision_id varchar,
          generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
          last_completed_at timestamp,
          updated_at timestamp NOT NULL DEFAULT now(),
          CONSTRAINT catalog_fulfillment_integrity_checkpoint_uniq UNIQUE(brand_id, environment)
        )
      `);
      // Older rollback databases can have the observation table without the
      // canonical uniqueness invariant that the scan's idempotent upsert
      // depends on. Mirror the migration prerequisite in this test boundary.
      await tx.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS boss_reconciliation_observation_key_uniq
        ON boss_reconciliation_observations(brand_id, environment, observation_key)
      `);
      await tx.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS catalog_fulfillment_integrity_checkpoint_key_uniq
        ON catalog_fulfillment_integrity_checkpoints(brand_id, environment)
      `);
      await tx.insert(brands).values({ id: brandId, name: brandId, status: "active" });
      await tx.insert(catalogFulfillmentIntegrityCheckpoints).values([
        { brandId, environment: "staging", generation: 4 },
        { brandId, environment: "production", generation: 9 },
      ]);
      await tx.update(catalogFulfillmentIntegrityCheckpoints).set({
        generation: 5, updatedAt: new Date(),
      }).where(and(
        eq(catalogFulfillmentIntegrityCheckpoints.brandId, brandId),
        eq(catalogFulfillmentIntegrityCheckpoints.environment, "staging"),
      ));
      const rows = await tx.select().from(catalogFulfillmentIntegrityCheckpoints)
        .where(eq(catalogFulfillmentIntegrityCheckpoints.brandId, brandId));
      assert.deepEqual(rows.map((row) => [row.environment, row.generation]).sort(), [
        ["production", 9],
        ["staging", 5],
      ]);

      const candidateBrandId = `catalog-integrity-candidate-${randomUUID().replaceAll("-", "")}`;
      const candidateTemplateId = randomUUID();
      const candidateRevisionId = randomUUID();
      const technicalTemplateId = randomUUID();
      const technicalRevisionId = randomUUID();
      const mappingId = randomUUID();
      await tx.insert(brands).values({ id: candidateBrandId, name: candidateBrandId, status: "active" });
      await tx.insert(bossBrandConfigs).values({
        id: randomUUID(), brandId: candidateBrandId, environment: "staging",
        rolloutStage: "staging_writes", orderSubmissionEnabled: true,
        externalBrandId: `INTEGRITY-${candidateBrandId.slice(-8)}`, config: {},
      });
      await tx.insert(catalogCommercialTemplates).values({
        id: candidateTemplateId, stableKey: `integrity-candidate:${candidateTemplateId}`,
        name: "Integrity prepublication candidate", lifecycleStatus: "quarantined",
      });
      await tx.insert(catalogCommercialTemplateRevisions).values({
        id: candidateRevisionId, templateId: candidateTemplateId, revision: 1,
        snapshot: { name: "Integrity prepublication candidate", price: "10", country: ["US"],
          recurrence: "Subscription", eligibility: "Individual" },
        contentHash: `integrity-candidate-${candidateRevisionId}`,
        lifecycleStatus: "quarantined", orderable: false, effectiveFrom: new Date(Date.now() - 5 * 60_000),
      });
      await tx.insert(catalogTechnicalTemplates).values({
        id: technicalTemplateId, stableKey: `integrity-technical:${technicalTemplateId}`,
        name: "Integrity technical candidate", lifecycleStatus: "active",
      });
      await tx.insert(catalogTechnicalTemplateRevisions).values({
        id: technicalRevisionId, templateId: technicalTemplateId, revision: 1,
        snapshot: { test: "prepublication" }, contentHash: `integrity-technical-${technicalRevisionId}`,
        lifecycleStatus: "active", effectiveFrom: new Date(Date.now() - 5 * 60_000),
        definitionSealedAt: new Date(Date.now() - 5 * 60_000),
      });
      await tx.insert(catalogCompatibilityMappings).values({
        id: mappingId, commercialRevisionId: candidateRevisionId, technicalRevisionId,
        compatibilityVersion: 1, mappingKind: "PRIMARY", isPrimary: true,
        status: "quarantined", effectiveFrom: new Date(Date.now() - 5 * 60_000),
      });
      const prepublicationReadiness = await getCatalogReadiness(
        candidateRevisionId, candidateBrandId, "staging",
        { database: tx, publicationCandidate: true },
      );
      assert.equal(
        prepublicationReadiness.blockers.some((blocker) => blocker.code === "TECHNICAL_MAPPING_MISSING"),
        false,
        "a quarantined candidate mapping is inspected during publication rather than treated as absent",
      );
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        candidateRevisionId, candidateBrandId, "staging", { database: tx, publicationCandidate: true },
      ), false);
      let scan: Awaited<ReturnType<typeof runCatalogFulfillmentIntegrity>>;
      try {
        scan = await runCatalogFulfillmentIntegrity(candidateBrandId, "staging", {
          database: tx, onlyCommercialRevisionIds: [candidateRevisionId], batchSize: 1,
        });
      } catch (error) {
        throw new Error(`integrity scan regression fixture failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      assert.equal(scan.scanned, 1, "quarantined prepublication revisions are scanned");
      assert.equal(scan.checkpoint.complete, false, "targeted scan never claims full coverage");
      const [positiveEvidence] = await tx.select().from(bossReconciliationObservations).where(and(
        eq(bossReconciliationObservations.brandId, candidateBrandId),
        eq(bossReconciliationObservations.environment, "staging"),
        eq(bossReconciliationObservations.driftType, "FULFILLMENT_EVIDENCE_CURRENT"),
      )).limit(1);
      assert.ok(positiveEvidence, "candidate scan records positive immutable mapping membership");
      const positiveDetails = positiveEvidence!.details as Record<string, unknown>;
      await tx.update(catalogFulfillmentIntegrityCheckpoints).set({
        generation: Number(positiveDetails.evidenceGeneration),
        lastCompletedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(
        eq(catalogFulfillmentIntegrityCheckpoints.brandId, candidateBrandId),
        eq(catalogFulfillmentIntegrityCheckpoints.environment, "staging"),
      ));
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        candidateRevisionId, candidateBrandId, "staging", { database: tx, publicationCandidate: true },
      ), true, "matching positive evidence from the completed generation opens the gate");
      await tx.update(bossReconciliationObservations).set({
        lastObservedAt: new Date(Date.now() - 16 * 60_000),
      }).where(eq(bossReconciliationObservations.id, positiveEvidence!.id));
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        candidateRevisionId, candidateBrandId, "staging", { database: tx, publicationCandidate: true },
      ), false, "expired positive membership evidence closes the gate");
      await tx.update(bossReconciliationObservations).set({ lastObservedAt: new Date() })
        .where(eq(bossReconciliationObservations.id, positiveEvidence!.id));
      await tx.update(catalogCompatibilityMappings).set({ compatibilityVersion: 2 })
        .where(eq(catalogCompatibilityMappings.id, mappingId));
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        candidateRevisionId, candidateBrandId, "staging", { database: tx, publicationCandidate: true },
      ), false, "a changed immutable mapping fingerprint invalidates old positive evidence");

      // A two-batch sweep must retain the last completed generation until the
      // next generation completes. Pending membership must not make an
      // otherwise ready catalog flap unavailable between batches.
      const sweepBrandId = `catalog-integrity-sweep-${randomUUID().replaceAll("-", "")}`;
      const sweepRevisionIds = [randomUUID(), randomUUID()];
      const sweepMappingIds = [randomUUID(), randomUUID()];
      await tx.insert(brands).values({ id: sweepBrandId, name: sweepBrandId, status: "active" });
      await tx.insert(bossBrandConfigs).values({
        id: randomUUID(), brandId: sweepBrandId, environment: "staging",
        rolloutStage: "staging_writes", orderSubmissionEnabled: true,
        externalBrandId: `SWEEP-${sweepBrandId.slice(-8)}`, config: {},
      });
      for (const [index, revisionId] of sweepRevisionIds.entries()) {
        const templateId = randomUUID();
        await tx.insert(catalogCommercialTemplates).values({
          id: templateId, stableKey: `integrity-sweep:${templateId}`,
          name: `Integrity sweep ${index}`, lifecycleStatus: "active",
        });
        await tx.insert(catalogCommercialTemplateRevisions).values({
          id: revisionId, templateId, revision: 1,
          snapshot: { name: `Integrity sweep ${index}`, price: "10", country: ["US"],
            recurrence: "Subscription", eligibility: "Individual" },
          contentHash: `integrity-sweep-${revisionId}`,
          lifecycleStatus: "active", orderable: true, effectiveFrom: new Date(Date.now() - 5 * 60_000),
        });
        await tx.insert(catalogCompatibilityMappings).values({
          id: sweepMappingIds[index], commercialRevisionId: revisionId, technicalRevisionId,
          compatibilityVersion: 1, mappingKind: "PRIMARY", isPrimary: true,
          status: "active", effectiveFrom: new Date(Date.now() - 5 * 60_000),
        });
      }
      const completedSweep = await runCatalogFulfillmentIntegrity(sweepBrandId, "staging", {
        database: tx, onlyCommercialRevisionIds: sweepRevisionIds,
        completeTargetedTestScan: true, batchSize: 100,
      });
      assert.equal(completedSweep.checkpoint.generation, 1);
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        sweepRevisionIds[0], sweepBrandId, "staging", { database: tx },
      ), true, "the completed baseline generation opens the evidence gate");
      const partialSweep = await runCatalogFulfillmentIntegrity(sweepBrandId, "staging", {
        database: tx, onlyCommercialRevisionIds: sweepRevisionIds, batchSize: 1,
      });
      assert.equal(partialSweep.checkpoint.complete, false);
      const firstSweepRevisionId = partialSweep.checkpoint.nextCommercialRevisionId!;
      const firstSweepIndex = sweepRevisionIds.indexOf(firstSweepRevisionId);
      const secondSweepRevisionId = sweepRevisionIds.find((id) => id !== firstSweepRevisionId)!;
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        firstSweepRevisionId, sweepBrandId, "staging", { database: tx },
      ), true, "a pending membership generation does not replace completed membership mid-sweep");
      await tx.update(catalogCompatibilityMappings).set({ compatibilityVersion: 2 })
        .where(eq(catalogCompatibilityMappings.id, sweepMappingIds[firstSweepIndex]));
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        firstSweepRevisionId, sweepBrandId, "staging", { database: tx },
      ), false, "a changed mapping fingerprint fails closed during a partial sweep");
      await tx.update(catalogCompatibilityMappings).set({ status: "deprecated" })
        .where(eq(catalogCompatibilityMappings.id, sweepMappingIds[firstSweepIndex]));
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        firstSweepRevisionId, sweepBrandId, "staging", { database: tx },
      ), false, "missing current membership fails closed during a partial sweep");
      await tx.update(catalogCompatibilityMappings).set({ compatibilityVersion: 1, status: "active" })
        .where(eq(catalogCompatibilityMappings.id, sweepMappingIds[firstSweepIndex]));
      const promotedSweep = await runCatalogFulfillmentIntegrity(sweepBrandId, "staging", {
        database: tx, onlyCommercialRevisionIds: sweepRevisionIds,
        completeTargetedTestScan: true, batchSize: 1,
      });
      assert.equal(promotedSweep.checkpoint.generation, 2,
        "the final batch atomically promotes the pending generation");
      assert.equal(await hasCurrentCatalogFulfillmentEvidence(
        secondSweepRevisionId, sweepBrandId, "staging", { database: tx },
      ), true, "membership written in an earlier batch becomes current at final promotion");

      const completeScan = async (revisionIds: readonly string[]) => {
        await tx.update(catalogFulfillmentIntegrityCheckpoints).set({
          cursorCommercialRevisionId: null, updatedAt: new Date(),
        }).where(and(
          eq(catalogFulfillmentIntegrityCheckpoints.brandId, candidateBrandId),
          eq(catalogFulfillmentIntegrityCheckpoints.environment, "staging"),
        ));
        const result = await runCatalogFulfillmentIntegrity(candidateBrandId, "staging", {
          database: tx, batchSize: 100, onlyCommercialRevisionIds: revisionIds,
          completeTargetedTestScan: true,
        });
        assert.equal(result.checkpoint.complete, true, "fixture-owned scan completes its declared scope");
        return result;
      };
      // Produce a revision finding in an exhaustive generation, then retire the
      // revision. Its absence from the next generation must resolve—not strand—
      // the historical finding.
      await tx.update(catalogCompatibilityMappings).set({ status: "deprecated" })
        .where(eq(catalogCompatibilityMappings.id, mappingId));
      await completeScan([candidateRevisionId]);
      const [retiredFinding] = await tx.select().from(bossReconciliationObservations).where(and(
        eq(bossReconciliationObservations.brandId, candidateBrandId),
        eq(bossReconciliationObservations.environment, "staging"),
        eq(bossReconciliationObservations.driftType, "PRIMARY_MAPPING_MISSING"),
        eq(bossReconciliationObservations.internalEntityId, candidateRevisionId),
      )).limit(1);
      assert.equal(retiredFinding?.status, "open", "the initial exhaustive scan records the revision gap");
      await tx.update(catalogCommercialTemplateRevisions).set({ lifecycleStatus: "retired" })
        .where(eq(catalogCommercialTemplateRevisions.id, candidateRevisionId));
      const partialAfterRetirement = await runCatalogFulfillmentIntegrity(candidateBrandId, "staging", {
        database: tx, onlyCommercialRevisionIds: [candidateRevisionId], batchSize: 1,
      });
      assert.equal(partialAfterRetirement.checkpoint.complete, false);
      const [unvisitedRetiredFinding] = await tx.select().from(bossReconciliationObservations)
        .where(eq(bossReconciliationObservations.id, retiredFinding!.id)).limit(1);
      assert.equal(unvisitedRetiredFinding?.status, "open",
        "an incomplete scan never clears an unvisited retired revision finding");
      await completeScan([candidateRevisionId]);
      const [resolvedRetiredFinding] = await tx.select().from(bossReconciliationObservations)
        .where(eq(bossReconciliationObservations.id, retiredFinding!.id)).limit(1);
      assert.equal(resolvedRetiredFinding?.status, "resolved",
        "a completed generation resolves findings for retired revisions while retaining audit history");

      // Cross-catalog callback gaps are independently exhaustive at completion:
      // a later callback clears the old gap without deleting its observation.
      const callbackUserId = randomUUID();
      const callbackOrderId = randomUUID();
      const callbackExternalOrderId = `integrity-callback-${randomUUID()}`;
      await tx.insert(users).values({
        id: callbackUserId, email: `integrity-${callbackUserId}@example.test`,
      });
      await tx.insert(bossServiceOrders).values({
        id: callbackOrderId, brandId: candidateBrandId, environment: "staging",
        userId: callbackUserId, idempotencyKey: `integrity-callback-${callbackOrderId}`,
        status: "pending", externalOrderId: callbackExternalOrderId,
        submittedAt: new Date(Date.now() - 16 * 60_000),
      });
      await completeScan([]);
      const [callbackGap] = await tx.select().from(bossReconciliationObservations).where(and(
        eq(bossReconciliationObservations.brandId, candidateBrandId),
        eq(bossReconciliationObservations.environment, "staging"),
        eq(bossReconciliationObservations.driftType, "BOSS_ORDER_CALLBACK_GAP"),
        eq(bossReconciliationObservations.internalEntityId, callbackOrderId),
      )).limit(1);
      assert.equal(callbackGap?.status, "open", "the exhaustive cross-catalog check records missing callbacks");
      const callbackEventId = randomUUID();
      await tx.insert(bossCallbackEvents).values({
        id: callbackEventId, brandId: candidateBrandId, environment: "staging",
        externalEventId: `integrity-event-${randomUUID()}`, eventType: "order.status",
        externalOrderId: callbackExternalOrderId,
      });
      await completeScan([]);
      const [resolvedCallbackGap] = await tx.select().from(bossReconciliationObservations)
        .where(eq(bossReconciliationObservations.id, callbackGap!.id)).limit(1);
      assert.equal(resolvedCallbackGap?.status, "resolved",
        "a completed cross-catalog rerun resolves recovered callback gaps");
      await tx.delete(bossCallbackEvents).where(eq(bossCallbackEvents.id, callbackEventId));
      await completeScan([]);
      const [reopenedCallbackGap] = await tx.select().from(bossReconciliationObservations)
        .where(eq(bossReconciliationObservations.id, callbackGap!.id)).limit(1);
      assert.equal(reopenedCallbackGap?.status, "open",
        "a recurrent cross-catalog gap reopens the retained resolved observation");
      throw rollback;
    });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, rollback);
});