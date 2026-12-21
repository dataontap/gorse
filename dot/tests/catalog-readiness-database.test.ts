import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { transactionDb } from "../shared/db";
import {
  brands,
  brandServiceProfiles,
  bossBrandConfigs,
  bossCatalogOfferings,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  contractServiceProfiles,
  plans,
  serviceProfiles,
  templates,
  wholesaleContracts,
} from "../shared/schema";
import {
  assertPlanPublishable,
  getCatalogReadiness,
  type CatalogReadinessResult,
} from "../server/catalog-readiness";

const day = 24 * 60 * 60 * 1_000;

function blockerCodes(readiness: CatalogReadinessResult) {
  return readiness.blockers.map((blocker) => blocker.code);
}

function hasBlocker(
  readiness: CatalogReadinessResult,
  code: CatalogReadinessResult["blockers"][number]["code"],
) {
  return blockerCodes(readiness).includes(code);
}

test("Task 835 readiness evaluates real catalog joins inside a rollback-only transaction", {
  timeout: 120_000,
}, async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const fixture = {
    brandId: `task835-db-brand-${suffix}`,
    planId: `task835-db-plan-${suffix}`,
    commercialTemplateId: `task835-db-commercial-template-${suffix}`,
    commercialRevisionId: `task835-db-commercial-revision-${suffix}`,
    technicalTemplateId: `task835-db-technical-template-${suffix}`,
    technicalRevisionId: `task835-db-technical-revision-${suffix}`,
    mappingId: `task835-db-mapping-${suffix}`,
    bossBindingId: `task835-db-boss-binding-${suffix}`,
    bossOfferingId: `task835-db-boss-offering-${suffix}`,
    bossConfigId: `task835-db-boss-config-${suffix}`,
    contractId: `task835-db-contract-${suffix}`,
    contractProfileId: `task835-db-contract-profile-${suffix}`,
    brandProfileId: `task835-db-brand-profile-${suffix}`,
    directCommercialTemplateId: `task835-db-direct-commercial-template-${suffix}`,
    directCommercialRevisionId: `task835-db-direct-commercial-revision-${suffix}`,
    directTechnicalTemplateId: `task835-db-direct-technical-template-${suffix}`,
    directTechnicalRevisionId: `task835-db-direct-technical-revision-${suffix}`,
    directMappingId: `task835-db-direct-mapping-${suffix}`,
    directBindingId: `task835-db-direct-binding-${suffix}`,
    successorRevisionId: `task835-db-successor-revision-${suffix}`,
  };
  const past = new Date(Date.now() - day);
  const future = new Date(Date.now() + day);
  const sentinel = new Error("task835 rollback sentinel");
  let transactionError: unknown;

  try {
    await transactionDb.transaction(async (tx) => {
      const profiles = await tx.select({ id: serviceProfiles.id })
        .from(serviceProfiles)
        .where(eq(serviceProfiles.isActive, true))
        .limit(2);
      const profile = profiles[0];
      const otherProfile = profiles[1];
      assert.ok(profile?.id, "a seeded active service profile is required");
      assert.ok(otherProfile?.id, "two seeded active service profiles are required");

      await tx.insert(brands).values({
        id: fixture.brandId,
        name: `Task 835 database fixture ${suffix}`,
        status: "active",
      });
      await tx.insert(plans).values({
        id: fixture.planId,
        name: "Task 835 database fixture plan",
        eligibility: "Individual",
        country: ["US"],
        planClass: "Base",
        recurrence: "Subscription",
        duration: "CalendarMonth",
        price: "20.00",
        status: "active",
        serviceProfileId: profile.id,
        brandId: fixture.brandId,
      });

      await tx.insert(catalogCommercialTemplates).values({
        id: fixture.commercialTemplateId,
        stableKey: `legacy-plan:${fixture.planId}`,
        name: "Task 835 database fixture commercial",
        lifecycleStatus: "active",
      });
      await tx.insert(catalogCommercialTemplateRevisions).values({
        id: fixture.commercialRevisionId,
        templateId: fixture.commercialTemplateId,
        revision: 1,
        snapshot: {
          name: "Task 835 database fixture commercial",
          planData: {
            name: "Task 835 database fixture commercial",
            price: "20.00",
            country: ["US"],
            recurrence: "Subscription",
            eligibility: "Individual",
          },
        },
        contentHash: `task835-commercial-hash-${suffix}`,
        lifecycleStatus: "active",
        orderable: true,
        effectiveFrom: past,
      });
      await tx.insert(catalogTechnicalTemplates).values({
        id: fixture.technicalTemplateId,
        stableKey: `task835-db-technical:${suffix}`,
        legacyServiceProfileId: profile.id,
        name: "Task 835 database fixture technical",
        lifecycleStatus: "active",
      });
      await tx.insert(catalogTechnicalTemplateRevisions).values({
        id: fixture.technicalRevisionId,
        templateId: fixture.technicalTemplateId,
        revision: 1,
        snapshot: { fixture: "task835", serviceProfileId: profile.id },
        contentHash: `task835-technical-hash-${suffix}`,
        lifecycleStatus: "active",
        effectiveFrom: future,
      });
      await tx.insert(catalogTechnicalComponents).values({
        id: `task835-db-boss-component-${suffix}`,
        technicalRevisionId: fixture.technicalRevisionId,
        componentKey: "boss-offering",
        configuration: { fixture: true },
        ownerTarget: "boss",
        deliveryMode: "boss_characteristic",
        contentHash: `task835-boss-component-hash-${suffix}`,
      });
      await tx.insert(catalogCompatibilityMappings).values({
        id: fixture.mappingId,
        commercialRevisionId: fixture.commercialRevisionId,
        technicalRevisionId: fixture.technicalRevisionId,
        compatibilityVersion: 1,
        mappingKind: "PRIMARY",
        isPrimary: true,
        status: "active",
        effectiveFrom: past,
      });
      await tx.insert(catalogExternalBindings).values({
        id: fixture.bossBindingId,
        technicalRevisionId: fixture.technicalRevisionId,
        brandId: fixture.brandId,
        environment: "staging",
        target: "boss",
        externalTemplateId: `task835-boss-external-${suffix}`,
        externalVersion: "v1",
        status: "active",
        effectiveFrom: past,
        metadata: { source: "fixture" },
      });
      await tx.insert(bossBrandConfigs).values({
        id: fixture.bossConfigId,
        brandId: fixture.brandId,
        environment: "staging",
        rolloutStage: "staging_readonly",
        externalBrandId: `task835-external-brand-${suffix}`,
        catalogSyncEnabled: true,
        config: {},
      });
      await tx.insert(bossCatalogOfferings).values({
        id: fixture.bossOfferingId,
        brandId: fixture.brandId,
        environment: "staging",
        externalOfferingId: `task835-boss-external-${suffix}`,
        code: `task835-boss-code-${suffix}`,
        name: "Task 835 database fixture BOSS offering",
        lifecycleStatus: "active",
        sourceState: "live",
        version: "v1",
        serviceProfileId: profile.id,
        syncedAt: past,
        freshUntil: future,
      });

      // A null brand is not a valid target scope, even though all other
      // catalog rows exist and the mapping is explicit.
      const nullBrand = await getCatalogReadiness(
        fixture.commercialRevisionId,
        null,
        "staging",
        { database: tx },
      );
      assert.equal(nullBrand.orderable, false);
      assert.ok(hasBlocker(nullBrand, "TARGET_SCOPE_MISSING"));

      // A fallback or future mapping must not masquerade as the current
      // PRIMARY mapping.
      await tx.update(catalogCompatibilityMappings).set({
        mappingKind: "FALLBACK",
        isPrimary: false,
      }).where(eq(catalogCompatibilityMappings.id, fixture.mappingId));
      const fallbackMapping = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(fallbackMapping.orderable, false);
      assert.ok(hasBlocker(fallbackMapping, "TECHNICAL_MAPPING_MISSING"));

      await tx.update(catalogCompatibilityMappings).set({
        mappingKind: "PRIMARY",
        isPrimary: true,
        effectiveFrom: future,
      }).where(eq(catalogCompatibilityMappings.id, fixture.mappingId));
      const futureMapping = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(futureMapping.orderable, false);
      assert.ok(hasBlocker(futureMapping, "TECHNICAL_MAPPING_MISSING"));
      await tx.update(catalogCompatibilityMappings).set({ effectiveFrom: past })
        .where(eq(catalogCompatibilityMappings.id, fixture.mappingId));

      for (const constraints of [
        { brandIds: ["task835-wrong-brand"] },
        { environments: ["production"] },
        { brandId: "task835-wrong-brand" },
        { environment: "production" },
      ]) {
        await tx.update(catalogCompatibilityMappings).set({ constraints })
          .where(eq(catalogCompatibilityMappings.id, fixture.mappingId));
        const wrongMappingScope = await getCatalogReadiness(
          fixture.commercialRevisionId,
          fixture.brandId,
          "staging",
          { database: tx },
        );
        assert.equal(wrongMappingScope.orderable, false);
        assert.ok(hasBlocker(wrongMappingScope, "TECHNICAL_MAPPING_MISSING"));
      }
      await tx.update(catalogCompatibilityMappings).set({ constraints: {} })
        .where(eq(catalogCompatibilityMappings.id, fixture.mappingId));

      // The actual brand/profile and contract/profile joins are required; a
      // matching technical profile alone is not enough.
      const noEntitlement = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(noEntitlement.orderable, false);
      assert.ok(hasBlocker(noEntitlement, "BRAND_NOT_ALLOWED"));
      assert.ok(hasBlocker(noEntitlement, "CONTRACT_NOT_ALLOWED"));

      await tx.insert(brandServiceProfiles).values({
        id: fixture.brandProfileId,
        brandId: fixture.brandId,
        serviceProfileId: profile.id,
      });
      const noContract = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(noContract.orderable, false);
      assert.equal(hasBlocker(noContract, "BRAND_NOT_ALLOWED"), false);
      assert.ok(hasBlocker(noContract, "CONTRACT_NOT_ALLOWED"));

      await tx.insert(wholesaleContracts).values({
        id: fixture.contractId,
        brandId: fixture.brandId,
        name: "Task 835 database fixture contract",
        status: "active",
        effectiveDate: future.toISOString(),
        expirationDate: new Date(Date.now() + 2 * day).toISOString(),
      });
      await tx.insert(contractServiceProfiles).values({
        id: fixture.contractProfileId,
        contractId: fixture.contractId,
        serviceProfileId: profile.id,
      });
      const futureContract = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(futureContract.orderable, false);
      assert.ok(hasBlocker(futureContract, "CONTRACT_NOT_ALLOWED"));

      await tx.update(wholesaleContracts).set({
        effectiveDate: past.toISOString(),
        expirationDate: past.toISOString(),
      }).where(eq(wholesaleContracts.id, fixture.contractId));
      const expiredContract = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(expiredContract.orderable, false);
      assert.ok(hasBlocker(expiredContract, "CONTRACT_NOT_ALLOWED"));

      await tx.update(wholesaleContracts).set({
        effectiveDate: new Date(Date.now() - 2 * day).toISOString(),
        expirationDate: new Date(Date.now() + 2 * day).toISOString(),
      }).where(eq(wholesaleContracts.id, fixture.contractId));

      // A future effective technical revision is not active merely because
      // its lifecycle status says active.
      const futureTechnical = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(futureTechnical.orderable, false);
      assert.ok(hasBlocker(futureTechnical, "TECHNICAL_NOT_ACTIVE"));

      await tx.update(catalogTechnicalTemplateRevisions).set({
        effectiveFrom: past,
        definitionSealedAt: past,
      }).where(eq(catalogTechnicalTemplateRevisions.id, fixture.technicalRevisionId));
      const healthy = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(healthy.orderable, true);
      assert.deepEqual(healthy.blockers, []);

      const [legacyTemplate] = await tx.insert(templates).values({
        name: `Task 835 legacy publication fixture ${suffix}`,
        planData: {},
        isGlobal: false,
      }).returning({ id: templates.id });
      assert.ok(legacyTemplate?.id, "legacy publication fixture should be inserted");
      await tx.update(catalogCommercialTemplates).set({
        legacyTemplateId: legacyTemplate.id,
      }).where(eq(catalogCommercialTemplates.id, fixture.commercialTemplateId));

      const noPublicationTarget = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(noPublicationTarget.orderable, false);
      assert.ok(hasBlocker(noPublicationTarget, "COMMERCIAL_NOT_PUBLISHED"));

      const publicationCandidate = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx, publicationCandidate: true },
      );
      assert.equal(publicationCandidate.orderable, true);
      assert.equal(hasBlocker(publicationCandidate, "COMMERCIAL_NOT_PUBLISHED"), false);

      await tx.update(catalogCompatibilityMappings).set({
        constraints: {
          publicationTargets: [{ brandId: fixture.brandId, environment: "staging" }],
        },
      }).where(eq(catalogCompatibilityMappings.id, fixture.mappingId));
      const stagingPublicationTarget = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(stagingPublicationTarget.orderable, true);
      assert.equal(hasBlocker(stagingPublicationTarget, "COMMERCIAL_NOT_PUBLISHED"), false);

      for (const publicationTargets of [
        [{ brandId: fixture.brandId, environment: "production" }],
        [{ brandId: "task835-wrong-brand", environment: "staging" }],
      ]) {
        await tx.update(catalogCompatibilityMappings).set({
          constraints: { publicationTargets },
        }).where(eq(catalogCompatibilityMappings.id, fixture.mappingId));
        const wrongPublicationTarget = await getCatalogReadiness(
          fixture.commercialRevisionId,
          fixture.brandId,
          "staging",
          { database: tx },
        );
        assert.equal(wrongPublicationTarget.orderable, false);
        assert.ok(hasBlocker(wrongPublicationTarget, "COMMERCIAL_NOT_PUBLISHED"));
      }

      // Restore the non-legacy identity and unconstrained mapping before the
      // remaining ordering/readiness cases.
      await tx.update(catalogCommercialTemplates).set({ legacyTemplateId: null })
        .where(eq(catalogCommercialTemplates.id, fixture.commercialTemplateId));
      await tx.update(catalogCompatibilityMappings).set({ constraints: {} })
        .where(eq(catalogCompatibilityMappings.id, fixture.mappingId));

      // This exercises assertPlanPublishable's transactional database option
      // and ensures it evaluates the same uncommitted rows as readiness.
      const publishable = await assertPlanPublishable(
        fixture.planId,
        "staging",
        { database: tx, publicationCandidate: false },
      );
      assert.equal(publishable.orderable, true);
      assert.equal(publishable.commercialRevisionId, fixture.commercialRevisionId);

      await tx.update(bossBrandConfigs).set({ catalogSyncEnabled: false })
        .where(eq(bossBrandConfigs.id, fixture.bossConfigId));
      const syncDisabled = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(syncDisabled.orderable, false);
      assert.ok(hasBlocker(syncDisabled, "BOSS_OFFERING_STALE"));

      await tx.update(bossBrandConfigs).set({
        catalogSyncEnabled: true,
        config: { catalogLastFailureAt: new Date().toISOString() },
      }).where(eq(bossBrandConfigs.id, fixture.bossConfigId));
      const catalogOutage = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(catalogOutage.orderable, true, "transient sync failure preserves a still-fresh last-good mirror");
      await tx.update(bossCatalogOfferings).set({ freshUntil: past })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const expiredDuringOutage = await getCatalogReadiness(
        fixture.commercialRevisionId, fixture.brandId, "staging", { database: tx },
      );
      assert.equal(expiredDuringOutage.orderable, false);
      assert.ok(hasBlocker(expiredDuringOutage, "BOSS_OFFERING_STALE"));
      await tx.update(bossCatalogOfferings).set({ freshUntil: future })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));

      for (const rolloutStage of ["simulation", "killed"] as const) {
        await tx.update(bossBrandConfigs).set({
          config: {},
          rolloutStage,
        }).where(eq(bossBrandConfigs.id, fixture.bossConfigId));
        const inactiveRollout = await getCatalogReadiness(
          fixture.commercialRevisionId,
          fixture.brandId,
          "staging",
          { database: tx },
        );
        assert.equal(inactiveRollout.orderable, false);
        assert.ok(hasBlocker(inactiveRollout, "BOSS_OFFERING_STALE"));
      }
      await tx.update(bossBrandConfigs).set({
        config: {},
        rolloutStage: "staging_readonly",
      }).where(eq(bossBrandConfigs.id, fixture.bossConfigId));

      await tx.update(bossCatalogOfferings).set({ serviceProfileId: otherProfile.id })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const crossProfileOffering = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(crossProfileOffering.orderable, false);
      assert.ok(hasBlocker(crossProfileOffering, "BOSS_OFFERING_INACTIVE"));
      await tx.update(bossCatalogOfferings).set({ serviceProfileId: profile.id })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));

      await tx.update(bossCatalogOfferings).set({ version: null })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const nullVersion = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(nullVersion.orderable, false);
      assert.ok(hasBlocker(nullVersion, "BOSS_VERSION_MISMATCH"));

      await tx.update(bossCatalogOfferings).set({ version: "v2" })
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const mismatchedVersion = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(mismatchedVersion.orderable, false);
      assert.ok(hasBlocker(mismatchedVersion, "BOSS_VERSION_MISMATCH"));

      await tx.update(bossCatalogOfferings).set({
        version: "v1",
        sourceState: "stale",
      }).where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const staleOffering = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(staleOffering.orderable, false);
      assert.ok(hasBlocker(staleOffering, "BOSS_OFFERING_STALE"));

      await tx.delete(bossCatalogOfferings)
        .where(eq(bossCatalogOfferings.id, fixture.bossOfferingId));
      const deletedOffering = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(deletedOffering.orderable, false);
      assert.ok(hasBlocker(deletedOffering, "BOSS_OFFERING_STALE"));
      assert.ok(hasBlocker(deletedOffering, "BOSS_OFFERING_INACTIVE"));
      assert.ok(hasBlocker(deletedOffering, "BOSS_VERSION_MISMATCH"));

      await tx.insert(bossCatalogOfferings).values({
        id: fixture.bossOfferingId,
        brandId: fixture.brandId,
        environment: "staging",
        externalOfferingId: `task835-boss-external-${suffix}`,
        code: `task835-boss-code-${suffix}`,
        name: "Task 835 database fixture BOSS offering",
        lifecycleStatus: "active",
        sourceState: "live",
        version: "v1",
        serviceProfileId: profile.id,
        syncedAt: past,
        freshUntil: future,
      });

      // A direct binding can contain a convincing operator-declared health
      // object, but no verified adapter is configured to turn it into an
      // observation.
      await tx.insert(catalogCommercialTemplates).values({
        id: fixture.directCommercialTemplateId,
        stableKey: `task835-db-direct-commercial:${suffix}`,
        name: "Task 835 direct commercial fixture",
        lifecycleStatus: "active",
      });
      await tx.insert(catalogCommercialTemplateRevisions).values({
        id: fixture.directCommercialRevisionId,
        templateId: fixture.directCommercialTemplateId,
        revision: 1,
        snapshot: {
          name: "Task 835 direct commercial fixture",
          planData: {
            name: "Task 835 direct commercial fixture",
            price: "20.00",
            country: ["US"],
            recurrence: "Subscription",
            eligibility: "Individual",
          },
        },
        contentHash: `task835-direct-commercial-hash-${suffix}`,
        lifecycleStatus: "active",
        orderable: true,
        effectiveFrom: past,
      });
      await tx.insert(catalogTechnicalTemplates).values({
        id: fixture.directTechnicalTemplateId,
        stableKey: `task835-db-direct-technical:${suffix}`,
        legacyServiceProfileId: profile.id,
        name: "Task 835 direct technical fixture",
        lifecycleStatus: "active",
      });
      await tx.insert(catalogTechnicalTemplateRevisions).values({
        id: fixture.directTechnicalRevisionId,
        templateId: fixture.directTechnicalTemplateId,
        revision: 1,
        snapshot: { fixture: "task835-direct", serviceProfileId: profile.id },
        contentHash: `task835-direct-technical-hash-${suffix}`,
        lifecycleStatus: "active",
        effectiveFrom: past,
      });
      await tx.insert(catalogExternalBindings).values({
        id: fixture.directBindingId,
        technicalRevisionId: fixture.directTechnicalRevisionId,
        brandId: fixture.brandId,
        environment: "staging",
        target: "direct_ocs",
        externalTemplateId: `task835-direct-external-${suffix}`,
        externalVersion: "declared-v1",
        status: "active",
        effectiveFrom: past,
        metadata: {
          source: "operator_declaration",
          contractVersion: "declared-v1",
          requiredContractVersion: "declared-v1",
          health: {
            status: "healthy",
            checkedAt: new Date().toISOString(),
            maxAgeSeconds: 3_600,
          },
        },
      });
      await tx.insert(catalogTechnicalComponents).values({
        id: `task835-db-direct-component-${suffix}`,
        technicalRevisionId: fixture.directTechnicalRevisionId,
        componentKey: "direct-ocs",
        configuration: { fixture: true },
        ownerTarget: "direct_ocs",
        deliveryMode: "direct_api",
        externalBindingId: fixture.directBindingId,
        contentHash: `task835-direct-component-hash-${suffix}`,
      });
      await tx.insert(catalogCompatibilityMappings).values({
        id: fixture.directMappingId,
        commercialRevisionId: fixture.directCommercialRevisionId,
        technicalRevisionId: fixture.directTechnicalRevisionId,
        compatibilityVersion: 1,
        mappingKind: "PRIMARY",
        isPrimary: true,
        status: "active",
        effectiveFrom: past,
      });
      await tx.update(catalogTechnicalTemplateRevisions).set({
        definitionSealedAt: past,
      }).where(eq(catalogTechnicalTemplateRevisions.id, fixture.directTechnicalRevisionId));

      const spoofedDirectHealth = await getCatalogReadiness(
        fixture.directCommercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(spoofedDirectHealth.orderable, false);
      assert.ok(hasBlocker(spoofedDirectHealth, "TARGET_CONTRACT_INCOMPATIBLE"));
      assert.equal(spoofedDirectHealth.checks.directTargetsReady, false);

      // A successor blocks the mapped revision even when that successor is
      // itself not yet effective, so an old technical definition cannot order.
      await tx.insert(catalogTechnicalTemplateRevisions).values({
        id: fixture.successorRevisionId,
        templateId: fixture.technicalTemplateId,
        revision: 2,
        snapshot: { fixture: "task835-successor", serviceProfileId: profile.id },
        contentHash: `task835-successor-hash-${suffix}`,
        lifecycleStatus: "active",
        effectiveFrom: future,
        supersedesRevisionId: fixture.technicalRevisionId,
      });
      const superseded = await getCatalogReadiness(
        fixture.commercialRevisionId,
        fixture.brandId,
        "staging",
        { database: tx },
      );
      assert.equal(superseded.orderable, false);
      assert.ok(hasBlocker(superseded, "TECHNICAL_SUPERSEDED"));

      throw sentinel;
    });
  } catch (error) {
    transactionError = error;
  }

  assert.equal(transactionError, sentinel, "all readiness fixtures must roll back via sentinel");
  const residual = await transactionDb.select({ id: brands.id })
    .from(brands)
    .where(eq(brands.id, fixture.brandId))
    .limit(1);
  assert.deepEqual(residual, [], "rollback must leave no fixture brand behind");
});