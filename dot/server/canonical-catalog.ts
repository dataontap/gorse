import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  catalogAssignmentHistory,
  catalogAssignments,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogMigrationReviews,
  catalogPlanLineage,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  matrixxServiceConfigs,
  plans,
  serviceProfiles,
  templates,
  userSubscriptions,
} from "@shared/schema";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const canonicalDb = transactionDb;
const db = transactionDb;

const TECHNICAL_PLAN_KEYS = [
  "status", "createdAt", "updatedAt",
  "serviceProfileId", "simProfileId",
  "qciPriority", "networkSlice", "networkSliceId", "apnConfig",
  "networkSteeringConfig",
  "ocsEnabled", "ocsSharedWalletEnabled", "ocsSharedWalletId",
  "ocsBalanceThreshold", "ocsBalanceWebhookUrl", "ocsTopUpWebhookUrl",
  "ocsDeductionWebhookUrl", "ocsRatingGroup", "ocsQuotaManagement",
  "ocsReservationUnits",
  "hssEnabled", "hssApnProfileId", "hssApnName", "hssQosProfileId",
  "hssQciValue", "hssArpPriority", "hssArpPreemptionCapability",
  "hssArpPreemptionVulnerability", "hssAmbrUplink", "hssAmbrDownlink",
  "hssNetworkAccess3g", "hssNetworkAccess4g", "hssNetworkAccess5g",
  "hssRoamingRestriction",
] as const;

function commercialPlanSnapshot(plan: typeof plans.$inferSelect) {
  const snapshot = { ...plan } as Record<string, unknown>;
  for (const key of TECHNICAL_PLAN_KEYS) delete snapshot[key];
  return snapshot;
}

function commercialTemplatePlanData(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const snapshot = { ...(value as Record<string, unknown>) };
  for (const key of TECHNICAL_PLAN_KEYS) delete snapshot[key];
  return snapshot;
}

function isOperatorExplicitMapping(mapping: { constraints?: unknown } | null | undefined) {
  const constraints = mapping?.constraints;
  return Boolean(
    constraints &&
    typeof constraints === "object" &&
    !Array.isArray(constraints) &&
    (constraints as Record<string, unknown>).source === "operator_explicit_mapping",
  );
}

function planTechnicalComponents(plan: typeof plans.$inferSelect) {
  const network = {
    qciPriority: plan.qciPriority,
    networkSlice: plan.networkSlice,
    networkSliceId: plan.networkSliceId,
    apnConfig: plan.apnConfig,
    networkSteeringConfig: plan.networkSteeringConfig,
  };
  const ocs = plan.ocsEnabled ? {
    sharedWalletEnabled: plan.ocsSharedWalletEnabled,
    sharedWalletId: plan.ocsSharedWalletId,
    balanceThreshold: plan.ocsBalanceThreshold,
    balanceWebhookUrl: plan.ocsBalanceWebhookUrl,
    topUpWebhookUrl: plan.ocsTopUpWebhookUrl,
    deductionWebhookUrl: plan.ocsDeductionWebhookUrl,
    ratingGroup: plan.ocsRatingGroup,
    quotaManagement: plan.ocsQuotaManagement,
    reservationUnits: plan.ocsReservationUnits,
  } : null;
  const hss = plan.hssEnabled ? {
    apnBindingPresent: Boolean(plan.hssApnProfileId),
    apnName: plan.hssApnName,
    qosProfileId: plan.hssQosProfileId,
    qci: plan.hssQciValue,
    arpPriority: plan.hssArpPriority,
    arpPreemptionCapability: plan.hssArpPreemptionCapability,
    arpPreemptionVulnerability: plan.hssArpPreemptionVulnerability,
    ambrUplink: plan.hssAmbrUplink,
    ambrDownlink: plan.hssAmbrDownlink,
    networkAccess3g: plan.hssNetworkAccess3g,
    networkAccess4g: plan.hssNetworkAccess4g,
    networkAccess5g: plan.hssNetworkAccess5g,
    roamingRestriction: plan.hssRoamingRestriction,
  } : null;
  return { network, ocs, hss };
}

/** Mirrors a legacy commercial template without guessing technical delivery. */
export async function recordCanonicalLegacyTemplate(
  templateId: number,
  options: { database?: any } = {},
): Promise<void> {
  if (!options.database) {
    return canonicalDb.transaction((tx) =>
      recordCanonicalLegacyTemplate(templateId, { database: tx }));
  }
  const db = options.database;
  await db.execute(sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${"catalog-template:" + templateId}::text, 0)
    )
  `);
  const [template] = await db.select().from(templates)
    .where(eq(templates.id, templateId)).limit(1);
  if (!template) throw new Error("Cannot catalog a missing legacy template");
  const stableKey = `legacy-template:${template.templateUid ?? template.id}`;
  await db.insert(catalogCommercialTemplates).values({
    stableKey, legacyTemplateId: template.id, name: template.name,
    lifecycleStatus: "quarantined", createdByUserId: template.userId,
  }).onConflictDoNothing();
  const [identity] = await db.select().from(catalogCommercialTemplates)
    .where(eq(catalogCommercialTemplates.stableKey, stableKey)).limit(1);
  if (!identity) throw new Error("Legacy template identity write could not be verified");
  const snapshot = {
    legacyTemplateId: template.id, templateUid: template.templateUid,
    name: template.name, description: template.description,
    planData: commercialTemplatePlanData(template.planData),
  };
  const contentHash = hash(snapshot);
  const [existing] = await db.select().from(catalogCommercialTemplateRevisions)
    .where(and(
      eq(catalogCommercialTemplateRevisions.templateId, identity.id),
      eq(catalogCommercialTemplateRevisions.contentHash, contentHash),
    )).limit(1);
  if (!existing) {
    const [latest] = await db.select().from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.templateId, identity.id))
      .orderBy(desc(catalogCommercialTemplateRevisions.revision)).limit(1);
    await db.insert(catalogCommercialTemplateRevisions).values({
      templateId: identity.id, revision: (latest?.revision ?? 0) + 1,
      snapshot, contentHash, lifecycleStatus: "quarantined", orderable: false,
      supersedesRevisionId: latest?.id, createdByUserId: template.userId,
    });
  }
  await db.insert(catalogMigrationReviews).values({
    sourceTable: "templates", sourceId: String(template.id),
    reasonCode: "TECHNICAL_MAPPING_MISSING",
    details: {
      templateUid: template.templateUid,
      name: template.name,
      technicalReferencesPresent: Boolean(template.associatedIds),
    },
    orderable: false,
  }).onConflictDoNothing();
}

/** Captures a legacy MATRIXX service-template revision without trusting it as a deployed external binding. */
export async function recordCanonicalMatrixxRevision(
  configId: string,
  options: { database?: any } = {},
): Promise<any> {
  if (!options.database) {
    return canonicalDb.transaction((tx) =>
      recordCanonicalMatrixxRevision(configId, { database: tx }));
  }
  const db = options.database;
  await db.execute(sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${"catalog-matrixx:" + configId}::text, 0)
    )
  `);
  const [config] = await db.select().from(matrixxServiceConfigs)
    .where(eq(matrixxServiceConfigs.id, configId)).limit(1);
  if (!config) throw new Error("Cannot catalog a missing MATRIXX configuration");
  await recordCanonicalLegacyTemplate(config.templateId, { database: db });
  const locallyDeployed = config.status === "deployed" && Boolean(config.deployedAt);

  const stableKey = `matrixx:${config.id}`;
  await db.insert(catalogTechnicalTemplates).values({
    stableKey,
    name: `${locallyDeployed ? "Deployed" : "Quarantined"} MATRIXX ${config.configName}`,
    lifecycleStatus: locallyDeployed ? "active" : "quarantined",
  }).onConflictDoUpdate({
    target: catalogTechnicalTemplates.stableKey,
    set: {
      name: `${locallyDeployed ? "Deployed" : "Quarantined"} MATRIXX ${config.configName}`,
      lifecycleStatus: locallyDeployed ? "active" : "quarantined",
      updatedAt: new Date(),
    },
  });
  const [technical] = await db.select().from(catalogTechnicalTemplates)
    .where(eq(catalogTechnicalTemplates.stableKey, stableKey)).limit(1);
  if (!technical) throw new Error("MATRIXX technical identity write could not be verified");
  const configuration = {
    configName: config.configName,
    configData: config.configData,
    steps: {
      step1: config.step1Config,
      step2: config.step2Config,
      step3: config.step3Config,
    },
  };
  const snapshot = {
    source: "matrixx_service_configs",
    legacyId: config.id,
    components: { matrixx: configuration },
  };
  const contentHash = hash(snapshot);
  let revisionCreated = false;
  let [revision] = await db.select().from(catalogTechnicalTemplateRevisions)
    .where(and(
      eq(catalogTechnicalTemplateRevisions.templateId, technical.id),
      eq(catalogTechnicalTemplateRevisions.contentHash, contentHash),
    )).limit(1);
  if (!revision) {
    const [latest] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.templateId, technical.id))
      .orderBy(desc(catalogTechnicalTemplateRevisions.revision)).limit(1);
    await db.insert(catalogTechnicalTemplateRevisions).values({
      templateId: technical.id,
      revision: (latest?.revision ?? 0) + 1,
      snapshot,
      contentHash,
      lifecycleStatus: locallyDeployed ? "active" : "quarantined",
      supersedesRevisionId: latest?.id,
    });
    revisionCreated = true;
    [revision] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(and(
        eq(catalogTechnicalTemplateRevisions.templateId, technical.id),
        eq(catalogTechnicalTemplateRevisions.contentHash, contentHash),
      )).limit(1);
  }
  if (!revision) throw new Error("MATRIXX technical revision write could not be verified");
  if (revisionCreated) {
    await db.insert(catalogTechnicalComponents).values({
      technicalRevisionId: revision.id,
      componentKey: "matrixx",
      configuration,
      ownerTarget: "direct_ocs",
      deliveryMode: "unbound",
      externalBindingId: null,
      contentHash: hash(configuration),
    });
    for (const settingKey of ["configData", "step1", "step2", "step3"]) {
      await db.insert(catalogSettingTargets).values({
        technicalRevisionId: revision.id,
        settingKey: `matrixx.${settingKey}`,
        ownerTarget: "direct_ocs",
        deliveryMode: "unbound",
        required: false,
      });
    }
    await db.update(catalogTechnicalTemplateRevisions).set({
      definitionSealedAt: new Date(),
    }).where(eq(catalogTechnicalTemplateRevisions.id, revision.id));
  }

  const configs = await db.select({ id: matrixxServiceConfigs.id })
    .from(matrixxServiceConfigs)
    .where(eq(matrixxServiceConfigs.templateId, config.templateId));
  const [commercial] = await db.select().from(catalogCommercialTemplates)
    .where(eq(catalogCommercialTemplates.legacyTemplateId, config.templateId)).limit(1);
  const [commercialRevision] = commercial
    ? await db.select().from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.templateId, commercial.id))
      .orderBy(desc(catalogCommercialTemplateRevisions.revision)).limit(1)
    : [];
  if (!commercialRevision) throw new Error("MATRIXX commercial revision is missing");

  const activeMappings = await db.select().from(catalogCompatibilityMappings)
    .where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, commercialRevision.id),
      eq(catalogCompatibilityMappings.isPrimary, true),
      inArray(catalogCompatibilityMappings.status, ["active", "blocked", "quarantined"]),
      sql`${catalogCompatibilityMappings.effectiveTo} IS NULL`,
    ));
  if (configs.length === 1) {
    const existing = activeMappings.find((mapping: any) =>
      mapping.technicalRevisionId === revision.id);
    const explicit = activeMappings.find((mapping: any) =>
      isOperatorExplicitMapping(mapping));
    if (!existing && !explicit) {
      for (const mapping of activeMappings) {
        await db.update(catalogCompatibilityMappings).set({
          isPrimary: false,
          status: "deprecated",
          effectiveTo: new Date(),
        }).where(eq(catalogCompatibilityMappings.id, mapping.id));
      }
      const [latestMapping] = await db.select().from(catalogCompatibilityMappings)
        .where(eq(
          catalogCompatibilityMappings.commercialRevisionId,
          commercialRevision.id,
        ))
        .orderBy(desc(catalogCompatibilityMappings.compatibilityVersion)).limit(1);
      await db.insert(catalogCompatibilityMappings).values({
        commercialRevisionId: commercialRevision.id,
        technicalRevisionId: revision.id,
        compatibilityVersion: (latestMapping?.compatibilityVersion ?? 0) + 1,
        mappingKind: "PRIMARY",
        isPrimary: true,
        status: "active",
        constraints: {
          source: "matrixx_service_configs.template_id",
          componentKeys: ["matrixx"],
        },
      });
    }
    await db.execute(sql`
      UPDATE catalog_migration_reviews
         SET status='resolved',orderable=true,
             resolution='One direct MATRIXX template relation was verified'
       WHERE source_table='templates'
         AND source_id=${String(config.templateId)}
         AND reason_code IN ('TECHNICAL_MAPPING_MISSING','TECHNICAL_MAPPING_AMBIGUOUS')
         AND status='pending'
    `);
  } else {
    for (const mapping of activeMappings) {
      if (isOperatorExplicitMapping(mapping)) continue;
      await db.update(catalogCompatibilityMappings).set({
        isPrimary: false,
        status: "quarantined",
        effectiveTo: new Date(),
      }).where(eq(catalogCompatibilityMappings.id, mapping.id));
    }
    await db.insert(catalogMigrationReviews).values({
      sourceTable: "templates",
      sourceId: String(config.templateId),
      reasonCode: "TECHNICAL_MAPPING_AMBIGUOUS",
      details: { matrixxConfigIds: configs.map((row: any) => row.id) },
      orderable: false,
    }).onConflictDoNothing();
  }
  await db.insert(catalogMigrationReviews).values({
    sourceTable: "matrixx_service_configs",
    sourceId: config.id,
    reasonCode: "EXTERNAL_TEMPLATE_UNVERIFIED",
    details: { legacyTemplateId: config.templateId, status: config.status },
    orderable: false,
  }).onConflictDoNothing();
  return revision;
}

export async function retireCanonicalMatrixxConfig(
  configId: string,
  templateId: number,
  options: { database?: any } = {},
): Promise<any[]> {
  if (!options.database) {
    return canonicalDb.transaction((tx) =>
      retireCanonicalMatrixxConfig(configId, templateId, { database: tx }));
  }
  const db = options.database;
  const [technical] = await db.select().from(catalogTechnicalTemplates)
    .where(eq(catalogTechnicalTemplates.stableKey, `matrixx:${configId}`)).limit(1);
  if (technical) {
    await db.update(catalogTechnicalTemplates).set({
      lifecycleStatus: "retired",
      updatedAt: new Date(),
    }).where(eq(catalogTechnicalTemplates.id, technical.id));
    const revisions = await db.select({ id: catalogTechnicalTemplateRevisions.id })
      .from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.templateId, technical.id));
    for (const revision of revisions) {
      await db.update(catalogTechnicalTemplateRevisions).set({
        lifecycleStatus: "retired",
        effectiveTo: new Date(),
      }).where(eq(catalogTechnicalTemplateRevisions.id, revision.id));
      await db.update(catalogCompatibilityMappings).set({
        isPrimary: false,
        status: "deprecated",
        effectiveTo: new Date(),
      }).where(eq(catalogCompatibilityMappings.technicalRevisionId, revision.id));
    }
  }
  const remaining = await db.select({ id: matrixxServiceConfigs.id })
    .from(matrixxServiceConfigs)
    .where(eq(matrixxServiceConfigs.templateId, templateId));
  if (remaining.length === 0) {
    await db.insert(catalogMigrationReviews).values({
      sourceTable: "templates",
      sourceId: String(templateId),
      reasonCode: "TECHNICAL_MAPPING_MISSING",
      details: { removedMatrixxConfigId: configId },
      orderable: false,
    }).onConflictDoNothing();
  }
  return remaining;
}

/**
 * Reconciles global/published legacy templates using only strong local foreign
 * keys. Display names, prices and descriptive similarity are never candidates.
 */
export async function reconcileCanonicalGlobalTemplates(): Promise<{
  scanned: number; deterministicallyMapped: number; pendingReview: number;
}> {
  const candidates = await db.select({ id: templates.id }).from(templates)
    .where(eq(templates.isGlobal, true));
  let deterministicallyMapped = 0;
  for (const candidate of candidates) {
    await recordCanonicalLegacyTemplate(candidate.id);
    const configs = await db.select({ id: matrixxServiceConfigs.id })
      .from(matrixxServiceConfigs)
      .where(eq(matrixxServiceConfigs.templateId, candidate.id));
    if (configs.length === 1) {
      await recordCanonicalMatrixxRevision(configs[0].id);
      deterministicallyMapped++;
    } else if (configs.length > 1) {
      for (const config of configs) await recordCanonicalMatrixxRevision(config.id);
    }
  }
  const candidateIds = candidates.map((candidate) => String(candidate.id));
  const pending = candidateIds.length
    ? await db.select({ id: catalogMigrationReviews.id })
      .from(catalogMigrationReviews).where(and(
        eq(catalogMigrationReviews.sourceTable, "templates"),
        eq(catalogMigrationReviews.status, "pending"),
        inArray(catalogMigrationReviews.sourceId, candidateIds),
      ))
    : [];
  return {
    scanned: candidates.length,
    deterministicallyMapped,
    pendingReview: pending.length,
  };
}

/**
 * Dual-writes a legacy plan into the canonical catalog. Legacy plan APIs remain
 * authoritative compatibility paths, while canonical consumers get immutable
 * revisions and explicit technical compatibility.
 */
export async function recordCanonicalPlanRevision(
  planId: string,
  options: { database?: any; readinessVerified?: boolean } = {},
): Promise<{
  commercialRevision: typeof catalogCommercialTemplateRevisions.$inferSelect;
  technicalRevision: typeof catalogTechnicalTemplateRevisions.$inferSelect;
  mapping: typeof catalogCompatibilityMappings.$inferSelect;
} | null> {
  if (!options.database) {
    return canonicalDb.transaction((tx) =>
      recordCanonicalPlanRevision(planId, {
        database: tx,
        readinessVerified: options.readinessVerified,
      }));
  }
  const db = options.database;
  await db.execute(sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${"catalog-plan:" + planId}::text, 0))
  `);
  const [plan] = await db.select().from(plans).where(eq(plans.id, planId)).limit(1);
  if (!plan) throw new Error("Cannot catalog a missing plan");
  const [profile] = await db.select().from(serviceProfiles)
    .where(eq(serviceProfiles.id, plan.serviceProfileId)).limit(1);
  if (!profile) {
    await db.insert(catalogMigrationReviews).values({
      sourceTable: "plans", sourceId: plan.id, reasonCode: "SERVICE_PROFILE_MISSING",
      details: { name: plan.name }, orderable: false,
    }).onConflictDoNothing();
    return null;
  }
  await db.execute(sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${"catalog-technical:" + profile.id}::text, 0))
  `);

  const ancestryResult: any = await db.execute(sql`
    WITH RECURSIVE chain(id,parent_id,path,depth,cycle) AS (
      SELECT p.id,p.parent_plan_id,ARRAY[p.id]::varchar[],0,false
        FROM plans p WHERE p.id=${plan.id}
      UNION ALL
      SELECT parent.id,parent.parent_plan_id,chain.path||parent.id,
             chain.depth+1,parent.id=ANY(chain.path)
        FROM chain
        JOIN plans parent ON parent.id=chain.parent_id
       WHERE NOT chain.cycle
    )
    SELECT id,parent_id,depth,cycle::int AS cycle
      FROM chain ORDER BY depth
  `);
  const ancestry = Array.isArray(ancestryResult)
    ? ancestryResult
    : ancestryResult.rows ?? [];
  const lastAncestor = ancestry.at(-1);
  const hasCycle = ancestry.some((row: any) => Number(row.cycle) === 1);
  const hasMissingParent = Boolean(
    !hasCycle && lastAncestor && lastAncestor.parent_id,
  );
  const lineageValid = !hasCycle && !hasMissingParent;
  const rootPlanId = lineageValid && lastAncestor?.id
    ? String(lastAncestor.id)
    : plan.id;
  const lineageDepth = lineageValid
    ? Math.max(0, ...ancestry.map((row: any) => Number(row.depth)))
    : 0;
  if (!lineageValid) {
    await db.insert(catalogMigrationReviews).values({
      sourceTable: "plans",
      sourceId: plan.id,
      reasonCode: hasCycle ? "PARENT_PLAN_CYCLE" : "PARENT_PLAN_MISSING",
      details: {
        parentPlanId: plan.parentPlanId,
        observedPath: ancestry.map((row: any) => row.id),
      },
      orderable: false,
    }).onConflictDoNothing();
  }
  // Direct delivery is publishable only when the lifecycle caller has run the
  // centralized environment-specific binding/contract/health gate. Ordinary
  // reconciliation remains fail-closed and queues the legacy row for review.
  const unresolvedDirectTarget = Boolean(plan.ocsEnabled || plan.hssEnabled) &&
    options.readinessVerified !== true;
  if (unresolvedDirectTarget) {
    await db.insert(catalogMigrationReviews).values({
      sourceTable: "plans",
      sourceId: plan.id,
      reasonCode: "DIRECT_TARGET_BINDING_UNVERIFIED",
      details: { ocsEnabled: plan.ocsEnabled, hssEnabled: plan.hssEnabled },
      orderable: false,
    }).onConflictDoNothing();
  } else {
    await db.execute(sql`
      UPDATE catalog_migration_reviews
         SET status='resolved',
             orderable=true,
             resolution='No unresolved direct-target delivery remains'
       WHERE source_table='plans'
         AND source_id=${plan.id}
         AND reason_code='DIRECT_TARGET_BINDING_UNVERIFIED'
         AND status='pending'
    `);
  }
  if (lineageValid) {
    await db.execute(sql`
      UPDATE catalog_migration_reviews
         SET status='resolved',
             orderable=true,
             resolution='Canonical lineage was verified during reconciliation'
       WHERE source_table='plans'
         AND source_id=${plan.id}
         AND reason_code IN ('PARENT_PLAN_MISSING','PARENT_PLAN_CYCLE')
         AND status='pending'
    `);
  }
  await db.execute(sql`
    UPDATE catalog_migration_reviews
       SET status='resolved',
           orderable=true,
           resolution='Service profile was verified during reconciliation'
     WHERE source_table='plans'
       AND source_id=${plan.id}
       AND reason_code='SERVICE_PROFILE_MISSING'
       AND status='pending'
  `);
  const publishable = plan.status === "active" && profile.isActive !== false &&
    lineageValid && !unresolvedDirectTarget;
  const commercialLifecycle = publishable ? "active" :
    plan.status === "active" ? "quarantined" : "draft";

  const stableKey = `legacy-plan:${plan.id}`;
  await db.insert(catalogCommercialTemplates).values({
    stableKey, name: plan.name,
    lifecycleStatus: commercialLifecycle,
    createdByUserId: plan.userId,
  }).onConflictDoUpdate({
    target: catalogCommercialTemplates.stableKey,
    set: { name: plan.name, lifecycleStatus: commercialLifecycle, updatedAt: new Date() },
  });
  const [commercial] = await db.select().from(catalogCommercialTemplates)
    .where(eq(catalogCommercialTemplates.stableKey, stableKey)).limit(1);
  if (!commercial) throw new Error("Commercial catalog identity write could not be verified");

  const technicalKey = `service-profile:${profile.id}`;
  await db.insert(catalogTechnicalTemplates).values({
    stableKey: technicalKey, legacyServiceProfileId: profile.id, name: profile.name,
    lifecycleStatus: profile.isActive ? "active" : "retired",
  }).onConflictDoNothing();
  const [technical] = await db.select().from(catalogTechnicalTemplates)
    .where(eq(catalogTechnicalTemplates.stableKey, technicalKey)).limit(1);
  if (!technical) throw new Error("Technical catalog identity write could not be verified");
  const profileSnapshot = {
    legacyServiceProfileId: profile.id, code: profile.code, name: profile.name,
    country: profile.country, category: profile.category,
    enabledServices: profile.enabledServices, optionalServices: profile.optionalServices,
    connectivity: profile.connectivity, simType: profile.simType,
  };
  const components = planTechnicalComponents(plan);
  const technicalSnapshot = {
    serviceProfile: profileSnapshot,
    simProfileId: plan.simProfileId,
    components,
  };
  const technicalHash = hash(technicalSnapshot);
  let technicalRevisionCreated = false;
  let [technicalRevision] = await db.select().from(catalogTechnicalTemplateRevisions)
    .where(and(
      eq(catalogTechnicalTemplateRevisions.templateId, technical.id),
      eq(catalogTechnicalTemplateRevisions.contentHash, technicalHash),
    )).limit(1);
  if (!technicalRevision) {
    const [latest] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.templateId, technical.id))
      .orderBy(desc(catalogTechnicalTemplateRevisions.revision)).limit(1);
    await db.insert(catalogTechnicalTemplateRevisions).values({
      templateId: technical.id, revision: (latest?.revision ?? 0) + 1,
      snapshot: technicalSnapshot, contentHash: technicalHash,
      lifecycleStatus: profile.isActive ? "active" : "retired",
      supersedesRevisionId: latest?.id,
    });
    technicalRevisionCreated = true;
    [technicalRevision] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(and(
        eq(catalogTechnicalTemplateRevisions.templateId, technical.id),
        eq(catalogTechnicalTemplateRevisions.contentHash, technicalHash),
      )).limit(1);
  }
  if (!technicalRevision) throw new Error("Technical revision write could not be verified");

  if (plan.brandId && plan.hssEnabled && plan.hssApnProfileId) {
    await db.insert(catalogExternalBindings).values({
      technicalRevisionId: technicalRevision.id,
      brandId: plan.brandId,
      environment: "legacy_unknown",
      target: "direct_hss",
      externalTemplateId: plan.hssApnProfileId,
      status: "quarantined",
      metadata: { source: "plans.hss_apn_profile_id", legacyPlanId: plan.id },
    }).onConflictDoNothing();
  }
  const componentDefinitions = [
    {
      key: "service_profile",
      configuration: profileSnapshot,
      ownerTarget: "technical_catalog",
      deliveryMode: "internal_snapshot",
      externalBindingId: null,
    },
    ...(plan.simProfileId ? [{
      key: "sim_profile",
      configuration: { simProfileId: plan.simProfileId },
      ownerTarget: "technical_catalog",
      deliveryMode: "internal_snapshot",
      externalBindingId: null,
    }] : []),
    {
      key: "network",
      configuration: components.network,
      ownerTarget: "technical_catalog",
      deliveryMode: "internal_snapshot",
      externalBindingId: null,
    },
    ...(components.ocs ? [{
      key: "ocs",
      configuration: components.ocs,
      ownerTarget: "direct_ocs",
      deliveryMode: "unbound",
      externalBindingId: null,
    }] : []),
    ...(components.hss ? [{
      key: "hss",
      configuration: components.hss,
      ownerTarget: "direct_hss",
      deliveryMode: "unbound",
      externalBindingId: null,
    }] : []),
  ];
  if (technicalRevisionCreated) {
    for (const component of componentDefinitions) {
      await db.insert(catalogTechnicalComponents).values({
        technicalRevisionId: technicalRevision.id,
        componentKey: component.key,
        configuration: component.configuration,
        ownerTarget: component.ownerTarget,
        deliveryMode: component.deliveryMode,
        externalBindingId: component.externalBindingId,
        contentHash: hash(component.configuration),
      });
      for (const settingKey of Object.keys(component.configuration)) {
        await db.insert(catalogSettingTargets).values({
          technicalRevisionId: technicalRevision.id,
          settingKey: `${component.key}.${settingKey}`,
          ownerTarget: component.ownerTarget,
          deliveryMode: component.deliveryMode,
          required: component.key === "service_profile" ||
            component.ownerTarget === "direct_ocs" ||
            component.ownerTarget === "direct_hss",
        });
      }
    }
    await db.update(catalogTechnicalTemplateRevisions).set({
      definitionSealedAt: new Date(),
    }).where(eq(catalogTechnicalTemplateRevisions.id, technicalRevision.id));
  }

  const commercialSnapshot = commercialPlanSnapshot(plan);
  const commercialHash = hash(commercialSnapshot);
  let commercialRevisionCreated = false;
  let [commercialRevision] = await db.select().from(catalogCommercialTemplateRevisions)
    .where(and(
      eq(catalogCommercialTemplateRevisions.templateId, commercial.id),
      eq(catalogCommercialTemplateRevisions.contentHash, commercialHash),
    )).limit(1);
  if (!commercialRevision) {
    const [latest] = await db.select().from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.templateId, commercial.id))
      .orderBy(desc(catalogCommercialTemplateRevisions.revision)).limit(1);
    await db.insert(catalogCommercialTemplateRevisions).values({
      templateId: commercial.id, revision: (latest?.revision ?? 0) + 1,
      snapshot: commercialSnapshot, contentHash: commercialHash,
      lifecycleStatus: commercialLifecycle,
      orderable: publishable,
      supersedesRevisionId: latest?.id, createdByUserId: plan.userId,
    });
    commercialRevisionCreated = true;
    [commercialRevision] = await db.select().from(catalogCommercialTemplateRevisions)
      .where(and(
        eq(catalogCommercialTemplateRevisions.templateId, commercial.id),
        eq(catalogCommercialTemplateRevisions.contentHash, commercialHash),
      )).limit(1);
  } else if (
    commercialRevision.lifecycleStatus !== commercialLifecycle ||
    commercialRevision.orderable !== publishable
  ) {
    await db.update(catalogCommercialTemplateRevisions).set({
      lifecycleStatus: commercialLifecycle,
      orderable: publishable,
      effectiveFrom: new Date(),
      effectiveTo: sql`NULL`,
    }).where(eq(catalogCommercialTemplateRevisions.id, commercialRevision.id));
    [commercialRevision] = await db.select().from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.id, commercialRevision.id)).limit(1);
  }
  if (!commercialRevision) throw new Error("Commercial revision write could not be verified");

  const mappingStatus = publishable ? "active" :
    plan.status === "active" ? "quarantined" : "blocked";
  // Preserve only an explicit operator mapping or a row with unknown
  // provenance. Known inferred mappings must be reconciled when technical
  // plan fields change, even when the commercial hash is unchanged.
  let [mapping] = !commercialRevisionCreated
    ? await db.select().from(catalogCompatibilityMappings).where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, commercialRevision.id),
      eq(catalogCompatibilityMappings.isPrimary, true),
      eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
      sql`${catalogCompatibilityMappings.effectiveTo} IS NULL`,
      sql`(
        ${catalogCompatibilityMappings.constraints}->>'source' = 'operator_explicit_mapping'
        OR ${catalogCompatibilityMappings.constraints}->>'source' IS NULL
        OR (
          ${catalogCompatibilityMappings.technicalRevisionId} = ${technicalRevision.id}
          AND ${catalogCompatibilityMappings.status} = ${mappingStatus}
        )
      )`,
    )).orderBy(
      sql`CASE WHEN ${catalogCompatibilityMappings.status} = 'active' THEN 0 ELSE 1 END`,
      desc(catalogCompatibilityMappings.compatibilityVersion),
    ).limit(1)
    : [];
  if (!mapping) {
    await db.execute(sql`
      UPDATE catalog_compatibility_mappings
         SET is_primary=false,
             status=CASE WHEN status='active' THEN 'deprecated' ELSE status END,
             effective_to=now()
       WHERE commercial_revision_id=${commercialRevision.id}
         AND is_primary=true
    `);
    const [latestMapping] = await db.select().from(catalogCompatibilityMappings)
      .where(eq(
        catalogCompatibilityMappings.commercialRevisionId,
        commercialRevision.id,
      ))
      .orderBy(desc(catalogCompatibilityMappings.compatibilityVersion)).limit(1);
    await db.insert(catalogCompatibilityMappings).values({
      commercialRevisionId: commercialRevision.id,
      technicalRevisionId: technicalRevision.id,
      compatibilityVersion: (latestMapping?.compatibilityVersion ?? 0) + 1,
      mappingKind: "PRIMARY",
      isPrimary: true,
      status: mappingStatus,
      constraints: {
        source: "plans.service_profile_id",
        componentKeys: componentDefinitions.map((component) => component.key),
      },
    });
    [mapping] = await db.select().from(catalogCompatibilityMappings).where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, commercialRevision.id),
      eq(catalogCompatibilityMappings.technicalRevisionId, technicalRevision.id),
      eq(catalogCompatibilityMappings.isPrimary, true),
      eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
      eq(catalogCompatibilityMappings.status, mappingStatus),
      sql`${catalogCompatibilityMappings.effectiveTo} IS NULL`,
    )).orderBy(
      desc(catalogCompatibilityMappings.compatibilityVersion),
    ).limit(1);
  }
  if (!mapping) throw new Error("Compatibility mapping write could not be verified");
  // A preserved operator mapping can point at a different technical
  // revision. Return and persist the revision referenced by that mapping so
  // callers cannot observe a lineage/mapping technical-id mismatch.
  if (mapping.technicalRevisionId !== technicalRevision.id) {
    [technicalRevision] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.id, mapping.technicalRevisionId))
      .limit(1);
    if (!technicalRevision) {
      throw new Error("Compatibility mapping references a missing technical revision");
    }
  }
  if (commercialRevision.orderable && commercialRevision.lifecycleStatus === "active") {
    await db.execute(sql`SELECT catalog_assert_publishable_revision(${commercialRevision.id})`);
  }

  if (!lineageValid) {
    await db.execute(sql`
      WITH RECURSIVE affected(id) AS (
        SELECT ${plan.id}::varchar
        UNION
        SELECT child.id
          FROM plans child
          JOIN affected parent ON child.parent_plan_id=parent.id
      )
      DELETE FROM catalog_plan_lineage
       WHERE plan_id IN (SELECT id FROM affected)
    `);
    return { commercialRevision, technicalRevision, mapping };
  }
  await db.insert(catalogPlanLineage).values({
    planId: plan.id, commercialRevisionId: commercialRevision.id,
    technicalRevisionId: mapping.technicalRevisionId, compatibilityMappingId: mapping.id,
    parentPlanId: plan.parentPlanId, rootPlanId, lineageDepth,
    forkReason: plan.versionNotes,
  }).onConflictDoUpdate({
    target: catalogPlanLineage.planId,
    set: {
      commercialRevisionId: commercialRevision.id,
      technicalRevisionId: mapping.technicalRevisionId,
      compatibilityMappingId: mapping.id,
      parentPlanId: plan.parentPlanId,
      rootPlanId,
      lineageDepth,
      forkReason: plan.versionNotes,
    },
  });
  await db.execute(sql`
    WITH RECURSIVE descendants(id,depth) AS (
      SELECT child.id,1
        FROM plans child
       WHERE child.parent_plan_id=${plan.id}
      UNION ALL
      SELECT child.id,parent.depth+1
        FROM plans child
        JOIN descendants parent ON child.parent_plan_id=parent.id
    )
    UPDATE catalog_plan_lineage lineage
       SET root_plan_id=${rootPlanId},
           lineage_depth=${lineageDepth}+descendants.depth
      FROM descendants
     WHERE lineage.plan_id=descendants.id
  `);
  return { commercialRevision, technicalRevision, mapping };
}

/** Creates or revises the assignment for one subscription/service instance. */
export async function assignCanonicalSubscription(
  subscriptionId: number,
  options: {
    /** Use the enclosing subscription/order/fulfillment transaction. */
    database?: any;
    originatingOrderId?: number;
    externalServiceId?: string;
  } = {},
): Promise<typeof catalogAssignments.$inferSelect | null> {
  if (!options.database) {
    return canonicalDb.transaction((tx) => assignCanonicalSubscription(subscriptionId, {
      ...options,
      database: tx,
    }));
  }
  const tx = options.database;
    await tx.execute(sql`
      SELECT id FROM user_subscriptions
       WHERE id=${subscriptionId}
       FOR UPDATE
    `);
    const [subscription] = await tx.select().from(userSubscriptions)
      .where(eq(userSubscriptions.id, subscriptionId)).limit(1);
    if (!subscription) throw new Error("Cannot assign a missing subscription");
    const serviceInstanceKey = `subscription:${subscription.id}`;
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"catalog-assignment:" + serviceInstanceKey}::text, 0)
      )
    `);
    const [existing] = await tx.select().from(catalogAssignments)
      .where(eq(catalogAssignments.serviceInstanceKey, serviceInstanceKey)).limit(1);
    // Mutable legacy plan edits never move a subscribed instance. Only a
    // changed pinned plan id or newly supplied service linkage revises it.
    const pinnedPlanId = existing && typeof existing.snapshot === "object" &&
      existing.snapshot !== null && "planId" in existing.snapshot
      ? String((existing.snapshot as Record<string, unknown>).planId)
      : null;
    const sameOrder = options.originatingOrderId === undefined ||
      existing?.originatingOrderId === options.originatingOrderId;
    const sameExternalService = options.externalServiceId === undefined ||
      existing?.externalServiceId === options.externalServiceId;
    if (existing && pinnedPlanId === String(subscription.planId) &&
        sameOrder && sameExternalService) return existing;

    const samePinnedPlan = pinnedPlanId === String(subscription.planId);
    let commercialRevisionId: string;
    let technicalRevisionId: string;
    let compatibilityMappingId: string;
    if (samePinnedPlan && existing) {
      commercialRevisionId = existing.commercialRevisionId;
      technicalRevisionId = existing.technicalRevisionId;
      compatibilityMappingId = existing.compatibilityMappingId;
    } else {
      // A plan lineage is an operator/publisher decision, not a cache of the
      // service-profile inference. Reuse it exactly when present and only
      // infer a new canonical revision for genuinely unlined plans.
      const [lineage] = await tx.select().from(catalogPlanLineage)
        .where(eq(catalogPlanLineage.planId, subscription.planId)).limit(1);
      const { getRuntimeCatalogEnvironment } = await import("./storage");
      const { assertPlanPublishable } = await import("./catalog-readiness");
      if (lineage) {
        let readiness: Awaited<ReturnType<typeof assertPlanPublishable>>;
        try {
          readiness = await assertPlanPublishable(
            subscription.planId,
            getRuntimeCatalogEnvironment(),
            { database: tx, publicationCandidate: false },
          );
        } catch {
          await tx.insert(catalogMigrationReviews).values({
            sourceTable: "user_subscriptions", sourceId: String(subscription.id),
            reasonCode: "CANONICAL_COMPATIBILITY_MISSING",
            details: { planId: subscription.planId, readiness: "blocked" }, orderable: false,
          }).onConflictDoNothing();
          return null;
        }
        const [lineageMapping] = await tx.select().from(catalogCompatibilityMappings)
          .where(and(
            eq(catalogCompatibilityMappings.id, lineage.compatibilityMappingId),
            eq(catalogCompatibilityMappings.commercialRevisionId, lineage.commercialRevisionId),
            eq(catalogCompatibilityMappings.technicalRevisionId, lineage.technicalRevisionId),
            eq(catalogCompatibilityMappings.isPrimary, true),
            eq(catalogCompatibilityMappings.status, "active"),
            sql`${catalogCompatibilityMappings.effectiveTo} IS NULL`,
          )).limit(1);
        if (!lineageMapping ||
            readiness.commercialRevisionId !== lineage.commercialRevisionId ||
            readiness.technicalRevisionId !== lineage.technicalRevisionId) {
          await tx.insert(catalogMigrationReviews).values({
            sourceTable: "user_subscriptions", sourceId: String(subscription.id),
            reasonCode: "CANONICAL_COMPATIBILITY_MISSING",
            details: { planId: subscription.planId, readiness: "lineage_mismatch" }, orderable: false,
          }).onConflictDoNothing();
          return null;
        }
        commercialRevisionId = lineage.commercialRevisionId;
        technicalRevisionId = lineage.technicalRevisionId;
        compatibilityMappingId = lineage.compatibilityMappingId;
      } else {
        const resolved = await recordCanonicalPlanRevision(subscription.planId, { database: tx });
        if (!resolved || resolved.mapping.status !== "active") {
          await tx.insert(catalogMigrationReviews).values({
            sourceTable: "user_subscriptions", sourceId: String(subscription.id),
            reasonCode: "CANONICAL_COMPATIBILITY_MISSING",
            details: { planId: subscription.planId }, orderable: false,
          }).onConflictDoNothing();
          return null;
        }
        try {
          const readiness = await assertPlanPublishable(
            subscription.planId,
            getRuntimeCatalogEnvironment(),
            { database: tx, publicationCandidate: false },
          );
          if (readiness.commercialRevisionId !== resolved.commercialRevision.id ||
              readiness.technicalRevisionId !== resolved.technicalRevision.id) {
            throw new Error("Canonical readiness resolved to a different revision");
          }
        } catch {
          await tx.insert(catalogMigrationReviews).values({
            sourceTable: "user_subscriptions", sourceId: String(subscription.id),
            reasonCode: "CANONICAL_COMPATIBILITY_MISSING",
            details: { planId: subscription.planId, readiness: "blocked" }, orderable: false,
          }).onConflictDoNothing();
          return null;
        }
        commercialRevisionId = resolved.commercialRevision.id;
        technicalRevisionId = resolved.technicalRevision.id;
        compatibilityMappingId = resolved.mapping.id;
      }
    }
    const originatingOrderId = options.originatingOrderId ??
      existing?.originatingOrderId ?? null;
    const externalServiceId = options.externalServiceId ??
      existing?.externalServiceId ?? subscription.externalSubscriptionId ?? null;
    const lineKey = existing?.lineKey ?? subscription.externalSubscriptionId ??
      subscription.iccid ?? subscription.msisdn ?? null;
    const snapshot = {
      subscriptionId: subscription.id,
      planId: subscription.planId,
      userId: subscription.userId,
      originatingOrderId,
      externalServiceId,
      lineKey,
      commercialRevisionId,
      technicalRevisionId,
      compatibilityMappingId,
    };
    const revision = (existing?.revision ?? 0) + 1;
    if (existing) {
      const update: Record<string, unknown> = {
        subscriptionId,
        userId: subscription.userId,
        planId: subscription.planId,
        lineKey,
        commercialRevisionId,
        technicalRevisionId,
        compatibilityMappingId,
        revision,
        snapshot,
        effectiveFrom: new Date(),
        updatedAt: new Date(),
      };
      if (options.originatingOrderId !== undefined) {
        update.originatingOrderId = options.originatingOrderId;
      }
      if (options.externalServiceId !== undefined) {
        update.externalServiceId = options.externalServiceId;
      }
      await tx.update(catalogAssignments).set(update)
        .where(eq(catalogAssignments.id, existing.id));
    } else {
      await tx.insert(catalogAssignments).values({
        id: randomUUID(), subscriptionId, serviceInstanceKey,
        userId: subscription.userId, planId: subscription.planId, serviceKind: "primary",
        lineKey,
        originatingOrderId: options.originatingOrderId,
        externalServiceId,
        commercialRevisionId,
        technicalRevisionId,
        compatibilityMappingId, revision, snapshot,
      });
    }
    const [assignment] = await tx.select().from(catalogAssignments)
      .where(eq(catalogAssignments.serviceInstanceKey, serviceInstanceKey)).limit(1);
    if (!assignment) throw new Error("Canonical assignment write could not be verified");
    await tx.insert(catalogAssignmentHistory).values({
      assignmentId: assignment.id, revision,
      action: existing && pinnedPlanId === String(subscription.planId) ? "linked" :
        existing ? "reassigned" : "assigned",
      snapshot,
    });
    return assignment;
}