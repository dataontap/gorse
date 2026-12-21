import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { transactionDb } from "../shared/db";
import {
  bossBrandConfigs,
  bossCatalogOfferings,
  bossReconciliationObservations,
  brands,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  users,
} from "../shared/schema";
import { runCatalogFulfillmentIntegrity } from "../server/catalog-fulfillment-integrity";
import { repollCatalogFulfillmentOrder } from "../server/catalog-fulfillment-remediation";

/**
 * Regression for admin re-poll: the same evidence builder used by the worker
 * must be persisted before the integrity scanner inspects the child. This is
 * rollback-only and injects the BOSS read response, so it performs no live
 * carrier I/O.
 */
test("re-poll persists BOSS confirmation evidence before integrity inspection", {
  timeout: 120_000,
}, async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("A database URL is required for rollback-only re-poll coverage");
    return;
  }

  const suffix = randomUUID().replaceAll("-", "");
  const brandId = `catalog-repoll-${suffix}`;
  const userId = randomUUID();
  const commercialTemplateId = randomUUID();
  const commercialRevisionId = randomUUID();
  const technicalTemplateId = randomUUID();
  const technicalRevisionId = randomUUID();
  const mappingId = randomUUID();
  const bindingId = randomUUID();
  const fulfillmentId = randomUUID();
  const operationId = randomUUID();
  const externalOrderId = `repoll-boss-order-${suffix}`;
  const offeringId = `repoll-offering-${suffix}`;
  const past = new Date(Date.now() - 60_000);
  const future = new Date(Date.now() + 60_000);
  const rollback = new Error(`catalog fulfillment re-poll rollback ${suffix}`);
  let caught: unknown;

  try {
    await transactionDb.transaction(async (tx) => {
      // Rollback databases created before the integrity migration may lack
      // these two scan prerequisites. Create them inside this rollback-only
      // transaction, matching the database integrity fixture.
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
      await tx.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS boss_reconciliation_observation_key_uniq
        ON boss_reconciliation_observations(brand_id, environment, observation_key)
      `);
      await tx.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS catalog_fulfillment_integrity_checkpoint_key_uniq
        ON catalog_fulfillment_integrity_checkpoints(brand_id, environment)
      `);

      await tx.insert(users).values({
        id: userId, email: `repoll-${suffix}@example.invalid`,
        name: "Catalog fulfillment re-poll fixture", role: "admin",
      });
      await tx.insert(brands).values({ id: brandId, name: brandId, status: "active" });
      await tx.insert(bossBrandConfigs).values({
        id: randomUUID(), brandId, environment: "staging", rolloutStage: "staging_readonly",
        externalBrandId: `REPOLL-${suffix.slice(-8)}`, catalogSyncEnabled: true, config: {},
      });
      await tx.insert(catalogCommercialTemplates).values({
        id: commercialTemplateId, stableKey: `repoll-commercial-${suffix}`,
        name: "Re-poll confirmation fixture", lifecycleStatus: "active",
      });
      await tx.insert(catalogCommercialTemplateRevisions).values({
        id: commercialRevisionId, templateId: commercialTemplateId, revision: 1,
        snapshot: { name: "Re-poll confirmation fixture" },
        contentHash: `repoll-commercial-${suffix}`, lifecycleStatus: "active",
        orderable: true, effectiveFrom: past,
      });
      await tx.insert(catalogTechnicalTemplates).values({
        id: technicalTemplateId, stableKey: `repoll-technical-${suffix}`,
        name: "Re-poll confirmation technical", lifecycleStatus: "active",
      });
      await tx.insert(catalogTechnicalTemplateRevisions).values({
        id: technicalRevisionId, templateId: technicalTemplateId, revision: 1,
        snapshot: { fixture: "repoll" }, contentHash: `repoll-technical-${suffix}`,
        lifecycleStatus: "active", effectiveFrom: past,
      });
      await tx.insert(catalogExternalBindings).values({
        id: bindingId, technicalRevisionId, brandId, environment: "staging",
        target: "boss", externalTemplateId: offeringId, externalVersion: "v1",
        status: "active", effectiveFrom: past,
      });
      await tx.insert(catalogTechnicalComponents).values({
        id: randomUUID(), technicalRevisionId, componentKey: "boss",
        configuration: { characteristics: { planOfferingId: { value: offeringId } } },
        ownerTarget: "boss", deliveryMode: "boss_characteristic", externalBindingId: bindingId,
        contentHash: `repoll-component-${suffix}`,
      });
      await tx.insert(catalogSettingTargets).values({
        id: randomUUID(), technicalRevisionId, settingKey: "boss.planOfferingId",
        ownerTarget: "boss", deliveryMode: "boss_characteristic", required: true,
      });
      await tx.insert(catalogCompatibilityMappings).values({
        id: mappingId, commercialRevisionId, technicalRevisionId, compatibilityVersion: 1,
        mappingKind: "PRIMARY", isPrimary: true, status: "active", effectiveFrom: past,
      });
      await tx.insert(bossCatalogOfferings).values({
        id: randomUUID(), brandId, environment: "staging", externalOfferingId: offeringId,
        code: `repoll-${suffix}`, name: "Re-poll confirmation fixture",
        lifecycleStatus: "active", sourceState: "live", version: "v1",
        syncedAt: past, freshUntil: future,
      });
      await tx.update(catalogTechnicalTemplateRevisions).set({ definitionSealedAt: past })
        .where(eq(catalogTechnicalTemplateRevisions.id, technicalRevisionId));

      await tx.insert(serviceFulfillmentOrders).values({
        id: fulfillmentId, userId, brandId, environment: "staging",
        correlationId: randomUUID(), idempotencyKey: `repoll-parent-${suffix}`,
        orderKind: "base_plan", status: "acknowledged",
        commercialRevisionId, technicalRevisionId, compatibilityMappingId: mappingId,
        intentSnapshot: { fixture: "repoll" },
      });
      await tx.insert(serviceFulfillmentOperations).values({
        id: operationId, fulfillmentOrderId: fulfillmentId, operationKey: "boss",
        target: "boss", status: "acknowledged", dependencyKeys: [],
        settingKeys: ["boss.planOfferingId"], externalBindingId: bindingId,
        idempotencyKey: `repoll-child-${suffix}`,
        requestSnapshot: { externalTemplateId: offeringId },
        externalOperationId: externalOrderId,
      });

      const result = await repollCatalogFulfillmentOrder(
        fulfillmentId,
        { brandId, environment: "staging" },
        {
          database: tx,
          getBossOrder: async () => ({
            id: externalOrderId,
            state: "COMPLETED",
            completionDate: new Date().toISOString(),
            serviceOrderItem: [{
              id: "boss-item-1", state: "completed", service: { id: "BOSS_SERVICE" },
            }],
          }) as any,
        },
      );
      assert.equal(result.polled, true);
      const [persistedChild] = await tx.select().from(serviceFulfillmentOperations)
        .where(eq(serviceFulfillmentOperations.id, operationId)).limit(1);
      assert.equal(persistedChild?.status, "confirmed");
      assert.equal((persistedChild?.confirmedSnapshot as Record<string, unknown>).bossOrderId, externalOrderId);
      assert.equal((persistedChild?.confirmedSnapshot as Record<string, unknown>).state, "COMPLETED");
      assert.ok((persistedChild?.confirmedSnapshot as Record<string, unknown>).items);

      await runCatalogFulfillmentIntegrity(brandId, "staging", {
        database: tx, onlyCommercialRevisionIds: [commercialRevisionId], batchSize: 1,
      });
      const evidenceGap = await tx.select().from(bossReconciliationObservations).where(and(
        eq(bossReconciliationObservations.brandId, brandId),
        eq(bossReconciliationObservations.environment, "staging"),
        eq(bossReconciliationObservations.internalEntityId, operationId),
        eq(bossReconciliationObservations.driftType, "FULFILLMENT_CONFIRMATION_EVIDENCE_GAP"),
      )).limit(1);
      assert.equal(evidenceGap.length, 0,
        "the scanner must find the confirmation evidence persisted by re-poll");

      throw rollback;
    });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, rollback, "fixture transaction must roll back");
});