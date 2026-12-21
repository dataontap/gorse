import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";
import { transactionDb } from "../shared/db";
import {
  bossBrandConfigs,
  bossCatalogOfferings,
  brands,
  brandServiceProfiles,
  catalogAssignments,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogPlanLineage,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  contractServiceProfiles,
  orders,
  plans,
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  serviceProfiles,
  subscriptionPlanChangeIntents,
  userSubscriptions,
  users,
  wholesaleContracts,
} from "../shared/schema";
import { getCatalogReadiness } from "../server/catalog-readiness";
import {
  applyFulfillmentOperationOutcome,
  resolvePlanFulfillmentPlan,
} from "../server/service-order-orchestrator";
import { canonicalSatelliteTemplates } from "../server/plan-seed";

const globalTemplates = [
  { name: "GLOBAL PAYG", planClass: "Base", recurrence: "PayAsYouGo", price: "10.00", country: ["US"] },
  { name: "Unlimited Smartphone 30GB + Roam Like Home", planClass: "Base", recurrence: "Subscription", price: "55.00", country: ["US"] },
  { name: "North America 45 Plan", planClass: "Base", recurrence: "Subscription", price: "45.00", country: ["US", "CA", "MX"] },
  ...canonicalSatelliteTemplates.map((template) => ({
    name: template.name,
    planClass: template.planData.planClass,
    recurrence: template.planData.recurrence,
    price: template.planData.price,
    country: [...template.planData.country],
  })),
];

const day = 24 * 60 * 60 * 1_000;

/**
 * This uses a rollback-only database transaction, not an in-memory substitute.
 * It does not dispatch BOSS: the worker's POST/poll gateway is intentionally
 * not invoked by deterministic CI.
 */
test("catalog fulfillment resolves every global fixture through durable local outcomes", {
  timeout: 120_000,
}, async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("DATABASE_URL is required for rollback-only catalog fulfillment integration");
    return;
  }
  if (process.env.BOSS_ENVIRONMENT && process.env.BOSS_ENVIRONMENT !== "staging") {
    t.skip("catalog fulfillment fixture is deliberately staging-scoped");
    return;
  }

  const suffix = randomUUID().replaceAll("-", "");
  const past = new Date(Date.now() - day);
  const future = new Date(Date.now() + day);
  const rollback = new Error(`catalog-fulfillment integration rollback ${suffix}`);
  let observedError: unknown;

  try {
    await transactionDb.transaction(async (tx) => {
      const [profile] = await tx.select({ id: serviceProfiles.id })
        .from(serviceProfiles).where(eq(serviceProfiles.isActive, true)).limit(1);
      assert.ok(profile?.id, "an active service profile is required");
      const brandId = `catalog-fulfillment-brand-${suffix}`;
      const userId = randomUUID();
      await tx.insert(users).values({
        id: userId,
        email: `catalog-fulfillment-${suffix}@example.invalid`,
        name: "Catalog fulfillment rollback fixture",
        role: "admin",
      });
      await tx.insert(brands).values({ id: brandId, name: `Catalog fulfillment ${suffix}`, status: "active" });
      await tx.insert(brandServiceProfiles).values({
        id: randomUUID(), brandId, serviceProfileId: profile!.id,
      });
      const contractId = randomUUID();
      await tx.insert(wholesaleContracts).values({
        id: contractId, brandId, name: `Catalog fulfillment ${suffix}`, status: "active",
        effectiveDate: past.toISOString(), expirationDate: future.toISOString(),
      });
      await tx.insert(contractServiceProfiles).values({
        id: randomUUID(), contractId, serviceProfileId: profile!.id,
      });
      await tx.insert(bossBrandConfigs).values({
        id: randomUUID(), brandId, environment: "staging", rolloutStage: "staging_readonly",
        externalBrandId: "CATALOG_FULFILLMENT_FIXTURE", catalogSyncEnabled: true, config: {},
      });

      const fixtureRows: Array<{ planId: string; commercialId: string; technicalId: string; mappingId: string; bindingId: string }> = [];
      for (const [index, template] of globalTemplates.entries()) {
        const planId = randomUUID();
        const commercialTemplateId = randomUUID();
        const commercialId = randomUUID();
        const technicalTemplateId = randomUUID();
        const technicalId = randomUUID();
        const mappingId = randomUUID();
        const bindingId = randomUUID();
        const offeringId = `catalog-fixture-offering-${suffix}-${index}`;
        await tx.insert(plans).values({
          id: planId, name: template.name, eligibility: "Individual", country: template.country,
          planClass: template.planClass, recurrence: template.recurrence, duration: "CalendarMonth",
          price: template.price, status: "active", serviceProfileId: profile!.id, brandId,
        });
        await tx.insert(catalogCommercialTemplates).values({
          id: commercialTemplateId, stableKey: `legacy-plan:${planId}`,
          name: template.name, lifecycleStatus: "active",
        });
        await tx.insert(catalogCommercialTemplateRevisions).values({
          id: commercialId, templateId: commercialTemplateId, revision: 1,
          snapshot: { name: template.name, planData: {
            name: template.name, price: template.price, country: template.country,
            recurrence: template.recurrence, eligibility: "Individual",
          } },
          contentHash: `catalog-fulfillment-commercial-${suffix}-${index}`,
          lifecycleStatus: "active", orderable: true, effectiveFrom: past,
        });
        await tx.insert(catalogTechnicalTemplates).values({
          id: technicalTemplateId, stableKey: `catalog-fulfillment-technical-${suffix}-${index}`,
          legacyServiceProfileId: profile!.id, name: `${template.name} technical`, lifecycleStatus: "active",
        });
        await tx.insert(catalogTechnicalTemplateRevisions).values({
          id: technicalId, templateId: technicalTemplateId, revision: 1,
          snapshot: { serviceProfile: { country: template.country[0] } },
          contentHash: `catalog-fulfillment-technical-${suffix}-${index}`,
          lifecycleStatus: "active", effectiveFrom: past,
        });
        await tx.insert(catalogExternalBindings).values({
          id: bindingId, technicalRevisionId: technicalId, brandId, environment: "staging",
          target: "boss", externalTemplateId: offeringId, externalVersion: "v1",
          status: "active", effectiveFrom: past,
          metadata: { bossIntent: {
            contractVersion: "tmf641-v4.1.0", orderType: "CREATE_LINE", serviceId: "SRV000035",
          } },
        });
        await tx.insert(catalogTechnicalComponents).values({
          id: randomUUID(), technicalRevisionId: technicalId, componentKey: "boss",
          configuration: { characteristics: { planOfferingId: { value: offeringId } } },
          ownerTarget: "boss", deliveryMode: "boss_characteristic", externalBindingId: bindingId,
          contentHash: `catalog-fulfillment-component-${suffix}-${index}`,
        });
        await tx.insert(catalogSettingTargets).values({
          id: randomUUID(), technicalRevisionId: technicalId, settingKey: "boss.planOfferingId",
          ownerTarget: "boss", deliveryMode: "boss_characteristic", required: true,
        });
        await tx.insert(catalogCompatibilityMappings).values({
          id: mappingId, commercialRevisionId: commercialId, technicalRevisionId: technicalId,
          compatibilityVersion: 1, mappingKind: "PRIMARY", isPrimary: true, status: "active",
          effectiveFrom: past,
        });
        await tx.insert(catalogPlanLineage).values({
          planId, commercialRevisionId: commercialId, technicalRevisionId: technicalId,
          compatibilityMappingId: mappingId, rootPlanId: planId, lineageDepth: 0,
        });
        await tx.insert(bossCatalogOfferings).values({
          id: randomUUID(), brandId, environment: "staging", externalOfferingId: offeringId,
          code: `catalog-fixture-${suffix}-${index}`, name: template.name, lifecycleStatus: "active",
          sourceState: "live", version: "v1", serviceProfileId: profile!.id,
          syncedAt: past, freshUntil: future,
        });
        // Immutable child configuration must be present before the database
        // permits sealing the revision.
        await tx.update(catalogTechnicalTemplateRevisions).set({ definitionSealedAt: past })
          .where(eq(catalogTechnicalTemplateRevisions.id, technicalId));
        fixtureRows.push({ planId, commercialId, technicalId, mappingId, bindingId });
      }

      // This is the actual database readiness query and the actual planner for
      // every global fixture, with no mocked repository or outbound adapter.
      for (const row of fixtureRows) {
        const readiness = await getCatalogReadiness(row.commercialId, brandId, "staging", { database: tx });
        assert.equal(readiness.orderable, true, row.planId);
        const plan = await resolvePlanFulfillmentPlan(row.planId, tx);
        assert.equal(plan.operations.length, 1, row.planId);
        assert.equal(plan.operations[0]?.target, "boss", row.planId);
        assert.equal(plan.operations[0]?.bindingId, row.bindingId, row.planId);
      }

      const base = fixtureRows.find((_, index) => globalTemplates[index]!.planClass === "Base")!;
      const booster = fixtureRows.find((_, index) => globalTemplates[index]!.planClass === "Booster")!;
      const [subscription] = await tx.insert(userSubscriptions).values({
        userId, planId: base.planId, status: "active",
      }).returning();
      assert.ok(subscription);
      const [localOrder] = await tx.insert(orders).values({
        orderNumber: `catalog-fulfillment-${suffix}`,
        userId, subscriptionId: subscription!.id, planId: booster.planId,
        orderType: "plan_change", status: "pending", actorId: userId, actorRole: "admin",
        previousPlanId: base.planId, newPlanId: booster.planId, paymentMode: "test",
      }).returning();
      const fulfillmentId = randomUUID();
      const externalOrderId = `catalog-fixture-order-${suffix}`;
      await tx.insert(serviceFulfillmentOrders).values({
        id: fulfillmentId, userId, subscriptionId: subscription!.id, localOrderId: localOrder!.id,
        planId: booster.planId, brandId, environment: "staging", correlationId: randomUUID(),
        idempotencyKey: `catalog-fixture-change-${suffix}`, orderKind: "plan_change", status: "acknowledged",
        commercialRevisionId: booster.commercialId, technicalRevisionId: booster.technicalId,
        compatibilityMappingId: booster.mappingId, intentSnapshot: { fixture: true },
      });
      await tx.insert(serviceFulfillmentOperations).values({
        id: randomUUID(), fulfillmentOrderId: fulfillmentId, operationKey: "boss", target: "boss",
        status: "acknowledged", dependencyKeys: [], settingKeys: ["boss.planOfferingId"],
        externalBindingId: booster.bindingId, idempotencyKey: `catalog-fixture-change-${suffix}:boss`,
        requestSnapshot: {}, externalOperationId: externalOrderId,
      });
      await tx.insert(subscriptionPlanChangeIntents).values({
        id: randomUUID(), subscriptionId: subscription!.id, localOrderId: localOrder!.id,
        fulfillmentOrderId: fulfillmentId, previousPlanId: base.planId, newPlanId: booster.planId,
        requestIntentHash: `catalog-fixture-hash-${suffix}`, actorId: userId, actorRole: "admin",
      });

      // This is the same durable outcome method used by callback and polling
      // paths. Confirmation changes the subscription and canonical assignment
      // in one transaction; a duplicate is a no-op.
      const confirmed = await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: fulfillmentId, operationKey: "boss", status: "confirmed",
        externalOperationId: externalOrderId, expectedExternalOperationId: externalOrderId,
        confirmedSnapshot: { source: "poll", state: "COMPLETED" },
        confirmedResources: { bossOrderId: externalOrderId },
      }, { database: tx });
      assert.equal(confirmed.applied, true);
      const [changedSubscription] = await tx.select().from(userSubscriptions)
        .where(eq(userSubscriptions.id, subscription!.id)).limit(1);
      const [changedIntent] = await tx.select().from(subscriptionPlanChangeIntents)
        .where(eq(subscriptionPlanChangeIntents.fulfillmentOrderId, fulfillmentId)).limit(1);
      const [assignment] = await tx.select().from(catalogAssignments)
        .where(eq(catalogAssignments.subscriptionId, subscription!.id)).limit(1);
      assert.equal(changedSubscription?.planId, booster.planId);
      assert.equal(changedIntent?.status, "confirmed");
      assert.equal(assignment?.planId, booster.planId);
      const duplicate = await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: fulfillmentId, operationKey: "boss", status: "confirmed",
        externalOperationId: externalOrderId, expectedExternalOperationId: externalOrderId,
        confirmedSnapshot: { source: "poll", state: "COMPLETED" },
        confirmedResources: { bossOrderId: externalOrderId },
      }, { database: tx });
      assert.deepEqual(duplicate, { applied: false, replayed: true, reason: "exact_replay", status: "confirmed" });

      // A missed callback is recovered by a later poll outcome. A second order
      // records confirmed work followed by a BOSS failure as partial, without
      // trying an OCS/HSS request.
      const recoveryId = randomUUID();
      await tx.insert(serviceFulfillmentOrders).values({
        id: recoveryId, userId, subscriptionId: subscription!.id, planId: booster.planId,
        brandId, environment: "staging", correlationId: randomUUID(),
        idempotencyKey: `catalog-fixture-recovery-${suffix}`, orderKind: "base_plan", status: "acknowledged",
        commercialRevisionId: booster.commercialId, technicalRevisionId: booster.technicalId,
        compatibilityMappingId: booster.mappingId, intentSnapshot: { fixture: true },
      });
      await tx.insert(serviceFulfillmentOperations).values([
        {
          id: randomUUID(), fulfillmentOrderId: recoveryId, operationKey: "boss", target: "boss",
          status: "acknowledged", dependencyKeys: [], settingKeys: [], externalBindingId: booster.bindingId,
          idempotencyKey: `catalog-fixture-recovery-${suffix}:boss`, requestSnapshot: {},
          externalOperationId: `catalog-fixture-missed-callback-${suffix}`,
        },
        {
          id: randomUUID(), fulfillmentOrderId: recoveryId, operationKey: "oxio", target: "oxio",
          status: "acknowledged", dependencyKeys: [], settingKeys: [], idempotencyKey: `catalog-fixture-recovery-${suffix}:oxio`,
          requestSnapshot: {},
        },
      ]);
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: recoveryId, operationKey: "oxio", status: "confirmed",
        confirmedSnapshot: { source: "local-fixture" },
      }, { database: tx });
      const partial = await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: recoveryId, operationKey: "boss", status: "failed",
        externalOperationId: `catalog-fixture-missed-callback-${suffix}`,
        expectedExternalOperationId: `catalog-fixture-missed-callback-${suffix}`,
        confirmedSnapshot: { source: "poll", state: "HSS_FULFILLMENT_FAILURE" },
        failureCode: "HSS_FULFILLMENT_FAILURE", failureMessage: "fixture failure",
      }, { database: tx });
      assert.equal(partial.status, "partial");
      const [partialParent] = await tx.select().from(serviceFulfillmentOrders)
        .where(eq(serviceFulfillmentOrders.id, recoveryId)).limit(1);
      assert.equal(partialParent?.status, "partial");

      throw rollback;
    });
  } catch (error) {
    observedError = error;
  }
  assert.equal(observedError, rollback, "fixture transaction must roll back");
});