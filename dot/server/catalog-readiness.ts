import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  bossCatalogOfferings,
  bossBrandConfigs,
  brands,
  brandServiceProfiles,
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
  contractServiceProfiles,
  plans,
  serviceProfiles,
  wholesaleContracts,
  userActivityLogs,
  type BossEnvironment,
} from "@shared/schema";
import { redactBossValue } from "./boss-service";
import { hasCurrentCatalogFulfillmentEvidence } from "./catalog-fulfillment-integrity";

// Readiness depends on real booleans and timestamps, not neon-http coercions.
const db = transactionDb;

export function sanitizeCatalogDefinition(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeCatalogDefinition(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).slice(0, 100).map(([key, item]) => [
      key, /credential|api.?key|private.?key|access.?key|url|endpoint|secret|token|password|authorization|cookie|iccid|imsi|activation/i.test(key)
        ? "[REDACTED]" : sanitizeCatalogDefinition(item, depth + 1),
    ]),
  );
  return redactBossValue(value);
}

export type CatalogTarget = "boss" | "direct_ocs" | "direct_hss" | "direct_other";
export type ReadinessCode =
  | "COMMERCIAL_INCOMPLETE" | "COMMERCIAL_NOT_PUBLISHED" | "TARGET_SCOPE_MISSING" | "TECHNICAL_MAPPING_MISSING" | "TECHNICAL_NOT_ACTIVE"
  | "TECHNICAL_NOT_SEALED" | "TECHNICAL_SUPERSEDED" | "BRAND_NOT_ALLOWED"
  | "CONTRACT_NOT_ALLOWED" | "TARGET_BINDING_MISSING" | "TARGET_BINDING_INACTIVE"
  | "TARGET_CONTRACT_INCOMPATIBLE" | "TARGET_HEALTH_STALE" | "BOSS_OFFERING_MISSING"
  | "BOSS_OFFERING_INACTIVE" | "BOSS_OFFERING_STALE" | "BOSS_VERSION_MISMATCH"
  | "FULFILLMENT_EVIDENCE_STALE";

export interface ReadinessBlocker {
  code: ReadinessCode;
  dimension: "commercial" | "technical" | "compatibility" | "boss" | "direct_target";
  message: string;
  target?: CatalogTarget;
}

export interface CatalogReadinessResult {
  commercialRevisionId: string;
  technicalRevisionId: string | null;
  brandId: string | null;
  environment: BossEnvironment;
  evaluatedAt: string;
  checks: {
    commercialComplete: boolean;
    technicalValidated: boolean;
    compatible: boolean;
    bossReady: boolean;
    directTargetsReady: boolean;
  };
  orderable: boolean;
  blockers: ReadinessBlocker[];
}

export class CatalogReadinessError extends Error {
  constructor(message: string, public readonly status = 409, public readonly readiness?: CatalogReadinessResult) {
    super(message);
    this.name = "CatalogReadinessError";
  }
}

type PureReadinessInput = {
  commercialRevisionId: string;
  commercialSnapshot: Record<string, unknown>;
  commercialPublished?: boolean;
  publicationCandidate?: boolean;
  technicalRevisionId?: string | null;
  technicalActive?: boolean;
  technicalSealed?: boolean;
  technicalSuperseded?: boolean;
  mappingActive?: boolean;
  brandCompatible?: boolean;
  contractCompatible?: boolean;
  requiredTargets?: CatalogTarget[];
  targetStates?: Partial<Record<CatalogTarget, {
    active: boolean; contractCompatible: boolean; healthy: boolean;
    bossLive?: boolean; bossActive?: boolean; bossVersionCompatible?: boolean;
  }>>;
  fulfillmentEvidenceCurrent?: boolean;
  brandId?: string | null;
  environment: BossEnvironment;
  now?: Date;
};

function commercialFields(snapshot: Record<string, unknown>) {
  const plan = snapshot.planData && typeof snapshot.planData === "object"
    ? snapshot.planData as Record<string, unknown> : snapshot;
  return {
    name: snapshot.name ?? plan.name,
    price: plan.price,
    country: plan.country,
    recurrence: plan.recurrence,
    eligibility: plan.eligibility,
  };
}

/** Pure, centralized readiness decision. All API and lifecycle gates call this rule. */
export function evaluateCatalogReadiness(input: PureReadinessInput): CatalogReadinessResult {
  const blockers: ReadinessBlocker[] = [];
  const fields = commercialFields(input.commercialSnapshot);
  const complete = typeof fields.name === "string" && fields.name.trim().length > 0 &&
    fields.price !== null && fields.price !== undefined && String(fields.price).trim() !== "" &&
    Number.isFinite(Number(fields.price)) && Number(fields.price) >= 0 &&
    Boolean(fields.recurrence) && Boolean(fields.eligibility) &&
    (Array.isArray(fields.country) ? fields.country.length > 0 : Boolean(fields.country));
  if (!complete) blockers.push({ code: "COMMERCIAL_INCOMPLETE", dimension: "commercial", message: "Required commercial fields are incomplete" });
  if (!input.brandId) blockers.push({ code: "TARGET_SCOPE_MISSING", dimension: "compatibility", message: "Select a verified target brand before publication or ordering" });
  if (complete && input.commercialPublished === false && !input.publicationCandidate) {
    blockers.push({ code: "COMMERCIAL_NOT_PUBLISHED", dimension: "commercial", message: "Commercial revision is not currently published" });
  }
  if (!input.technicalRevisionId || !input.mappingActive) {
    blockers.push({ code: "TECHNICAL_MAPPING_MISSING", dimension: "technical", message: "Exactly one current primary technical mapping is required" });
  }
  if (input.technicalRevisionId && !input.technicalActive) blockers.push({ code: "TECHNICAL_NOT_ACTIVE", dimension: "technical", message: "Technical revision is not active" });
  if (input.technicalRevisionId && !input.technicalSealed) blockers.push({ code: "TECHNICAL_NOT_SEALED", dimension: "technical", message: "Technical definition is not validated and sealed" });
  if (input.technicalSuperseded) blockers.push({ code: "TECHNICAL_SUPERSEDED", dimension: "technical", message: "Technical revision has been superseded" });
  if (input.brandId && !input.brandCompatible) blockers.push({ code: "BRAND_NOT_ALLOWED", dimension: "compatibility", message: "Technical service profile is not allowed for this brand" });
  if (input.brandId && !input.contractCompatible) blockers.push({ code: "CONTRACT_NOT_ALLOWED", dimension: "compatibility", message: "No active wholesale contract permits this technical service profile" });
  for (const target of input.requiredTargets ?? []) {
    const state = input.targetStates?.[target];
    const dimension = target === "boss" ? "boss" : "direct_target";
    if (!state) blockers.push({ code: "TARGET_BINDING_MISSING", dimension, target, message: `Required ${target} binding is missing` });
    else if (!state.active) blockers.push({ code: "TARGET_BINDING_INACTIVE", dimension, target, message: `Required ${target} binding is inactive` });
    else if (!state.contractCompatible) blockers.push({ code: "TARGET_CONTRACT_INCOMPATIBLE", dimension, target, message: `Required ${target} contract version is incompatible` });
    else if (!state.healthy) blockers.push({ code: "TARGET_HEALTH_STALE", dimension, target, message: `Required ${target} integration health is stale or unhealthy` });
    if (target === "boss" && state) {
      if (state.bossLive === false) blockers.push({ code: "BOSS_OFFERING_STALE", dimension, target, message: "BOSS mirror is stale, removed, or unavailable" });
      if (state.bossActive === false) blockers.push({ code: "BOSS_OFFERING_INACTIVE", dimension, target, message: "BOSS offering is inactive" });
      if (state.bossVersionCompatible === false) blockers.push({ code: "BOSS_VERSION_MISMATCH", dimension, target, message: "BOSS offering version no longer matches the binding" });
    }
  }
  if (input.fulfillmentEvidenceCurrent === false) {
    blockers.push({
      code: "FULFILLMENT_EVIDENCE_STALE",
      dimension: "boss",
      message: "Latest fulfillment integrity evidence is stale or has unresolved blocking drift",
    });
  }
  const has = (dimensions: ReadinessBlocker["dimension"][]) => blockers.some((b) => dimensions.includes(b.dimension));
  return {
    commercialRevisionId: input.commercialRevisionId,
    technicalRevisionId: input.technicalRevisionId ?? null,
    brandId: input.brandId ?? null,
    environment: input.environment,
    evaluatedAt: (input.now ?? new Date()).toISOString(),
    checks: {
      commercialComplete: complete,
      technicalValidated: !has(["technical"]),
      compatible: !has(["compatibility"]),
      bossReady: !has(["boss"]),
      directTargetsReady: !has(["direct_target"]),
    },
    orderable: blockers.length === 0,
    blockers,
  };
}

function metadataObject(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

function effectiveNow(from: Date | null | undefined, to: Date | null | undefined, now: Date) {
  return !!from && Number.isFinite(from.getTime()) && from <= now && (!to || to > now);
}

export function mappingScopeCompatible(
  constraints: unknown, brandId: string | null, environment: BossEnvironment,
) {
  const rules = metadataObject(constraints);
  for (const [key, actual] of [["brandIds", brandId], ["environments", environment]] as const) {
    if (rules[key] !== undefined &&
      (!Array.isArray(rules[key]) || rules[key].length === 0 || !rules[key].includes(actual))) return false;
  }
  if (rules.brandId !== undefined && rules.brandId !== brandId) return false;
  if (rules.environment !== undefined && rules.environment !== environment) return false;
  return true;
}

// No direct OCS/HSS adapter or trusted health feed is configured in this
// application. Operator declarations must never masquerade as observations.
export function directTargetObservation() {
  return { status: "unavailable", checkedAt: null, maxAgeSeconds: null, reason: "No verified direct-target health adapter is configured" };
}

function publicBinding<T extends typeof catalogExternalBindings.$inferSelect>(binding: T) {
  const metadata = metadataObject(binding.metadata);
  const health = binding.target === "boss" ? metadataObject(metadata.health) : directTargetObservation();
  return {
    id: binding.id,
    technicalRevisionId: binding.technicalRevisionId,
    brandId: binding.brandId,
    environment: binding.environment,
    target: binding.target,
    externalTemplateId: binding.externalTemplateId,
    externalVersion: binding.externalVersion,
    status: binding.status,
    effectiveFrom: binding.effectiveFrom,
    effectiveTo: binding.effectiveTo,
    metadata: {
      source: typeof metadata.source === "string" ? metadata.source : null,
      contractVersion: typeof metadata.contractVersion === "string" ? metadata.contractVersion : null,
      requiredContractVersion: typeof metadata.requiredContractVersion === "string" ? metadata.requiredContractVersion : null,
      health: {
        status: typeof health.status === "string" ? health.status : "unknown",
        checkedAt: typeof health.checkedAt === "string" ? health.checkedAt : null,
        maxAgeSeconds: typeof health.maxAgeSeconds === "number" ? health.maxAgeSeconds : null,
      },
    },
    createdAt: binding.createdAt,
  };
}

export async function getCatalogReadiness(
  commercialRevisionId: string,
  brandId: string | null,
  environment: BossEnvironment,
   options: { publicationCandidate?: boolean; database?: any } = {},
): Promise<CatalogReadinessResult> {
  const db = options.database ?? transactionDb;
  const now = new Date();
  const [commercial] = await db.select().from(catalogCommercialTemplateRevisions)
    .where(eq(catalogCommercialTemplateRevisions.id, commercialRevisionId)).limit(1);
  if (!commercial) throw new CatalogReadinessError("Commercial revision not found", 404);
  const [commercialIdentity] = await db.select({
    lifecycleStatus: catalogCommercialTemplates.lifecycleStatus,
    legacyTemplateId: catalogCommercialTemplates.legacyTemplateId,
  }).from(catalogCommercialTemplates)
    .where(eq(catalogCommercialTemplates.id, commercial.templateId))
    .limit(1);
  const [mapping] = await db.select().from(catalogCompatibilityMappings).where(and(
    eq(catalogCompatibilityMappings.commercialRevisionId, commercial.id),
    eq(catalogCompatibilityMappings.isPrimary, true),
    eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
    options.publicationCandidate
      ? inArray(catalogCompatibilityMappings.status, ["active", "blocked", "quarantined"])
      : eq(catalogCompatibilityMappings.status, "active"),
    sql`${catalogCompatibilityMappings.effectiveFrom} <= NOW()`,
    sql`(${catalogCompatibilityMappings.effectiveTo} IS NULL OR ${catalogCompatibilityMappings.effectiveTo} > NOW())`,
  )).orderBy(desc(catalogCompatibilityMappings.compatibilityVersion)).limit(1);
  const [technical] = mapping
    ? await db.select().from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.id, mapping.technicalRevisionId)).limit(1)
    : [];
  const [technicalIdentity] = technical
    ? await db.select().from(catalogTechnicalTemplates)
      .where(eq(catalogTechnicalTemplates.id, technical.templateId)).limit(1)
    : [];
  const successors = technical
    ? await db.select({ id: catalogTechnicalTemplateRevisions.id }).from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.supersedesRevisionId, technical.id)).limit(1)
    : [];
  const [targets, targetComponents] = technical
    ? await Promise.all([
      db.select({ ownerTarget: catalogSettingTargets.ownerTarget }).from(catalogSettingTargets)
        .where(and(
          eq(catalogSettingTargets.technicalRevisionId, technical.id),
          eq(catalogSettingTargets.required, true),
        )),
      db.select({ ownerTarget: catalogTechnicalComponents.ownerTarget }).from(catalogTechnicalComponents)
        .where(eq(catalogTechnicalComponents.technicalRevisionId, technical.id)),
    ])
    : [[], []];
  const requiredTargets = [...new Set([...targets, ...targetComponents].map((target: any) => target.ownerTarget)
    .filter((target): target is CatalogTarget => ["boss", "direct_ocs", "direct_hss", "direct_other"].includes(target)))];
  const bindings = technical && brandId
    ? await db.select().from(catalogExternalBindings).where(and(
      eq(catalogExternalBindings.technicalRevisionId, technical.id),
      eq(catalogExternalBindings.brandId, brandId),
      eq(catalogExternalBindings.environment, environment),
      inArray(catalogExternalBindings.target, requiredTargets.length ? requiredTargets : ["boss", "direct_ocs", "direct_hss", "direct_other"]),
      isNull(catalogExternalBindings.effectiveTo),
    ))
    : [];
  const targetStates: PureReadinessInput["targetStates"] = {};
  for (const target of requiredTargets) {
    const candidates = bindings.filter((item: any) => item.target === target);
    const binding = candidates.length === 1 ? candidates[0] : undefined;
    if (!binding) continue;
    const metadata = metadataObject(binding.metadata);
    const state: NonNullable<PureReadinessInput["targetStates"]>[CatalogTarget] = {
      active: binding.status === "active" && effectiveNow(binding.effectiveFrom, binding.effectiveTo, now),
      contractCompatible: target === "boss",
      healthy: target === "boss",
    };
    if (target === "boss") {
      const [config] = await db.select().from(bossBrandConfigs).where(and(
        eq(bossBrandConfigs.brandId, brandId!),
        eq(bossBrandConfigs.environment, environment),
      )).limit(1);
      const integrationActive = !!config?.catalogSyncEnabled && !!config.externalBrandId &&
        !["simulation", "killed"].includes(config.rolloutStage);
      const [offering] = await db.select().from(bossCatalogOfferings).where(and(
        eq(bossCatalogOfferings.brandId, brandId!),
        eq(bossCatalogOfferings.environment, environment),
        eq(bossCatalogOfferings.externalOfferingId, binding.externalTemplateId),
      )).limit(1);
      state.bossLive = integrationActive && !!offering && offering.sourceState === "live" &&
        !!offering.freshUntil && offering.freshUntil > now;
      state.bossActive = !!offering && offering.lifecycleStatus === "active" &&
        offering.serviceProfileId === technicalIdentity?.legacyServiceProfileId;
      state.bossVersionCompatible = !!offering &&
        !!binding.externalVersion && binding.externalVersion === offering.version;
    }
    targetStates[target] = state;
  }
  let brandCompatible = false;
  let contractCompatible = false;
  if (brandId && technicalIdentity?.legacyServiceProfileId) {
    const [brandRows, contractRows] = await Promise.all([
      db.select({ id: brandServiceProfiles.id }).from(brandServiceProfiles)
        .innerJoin(brands, eq(brandServiceProfiles.brandId, brands.id))
        .innerJoin(serviceProfiles, eq(brandServiceProfiles.serviceProfileId, serviceProfiles.id))
        .where(and(
        eq(brandServiceProfiles.brandId, brandId),
        eq(brands.status, "active"),
        eq(serviceProfiles.isActive, true),
        eq(brandServiceProfiles.serviceProfileId, technicalIdentity.legacyServiceProfileId),
      )).limit(1),
      db.select({ id: contractServiceProfiles.id, effectiveDate: wholesaleContracts.effectiveDate, expirationDate: wholesaleContracts.expirationDate }).from(contractServiceProfiles)
        .innerJoin(wholesaleContracts, eq(contractServiceProfiles.contractId, wholesaleContracts.id))
        .where(and(
          eq(wholesaleContracts.brandId, brandId),
          eq(wholesaleContracts.status, "active"),
          eq(contractServiceProfiles.serviceProfileId, technicalIdentity.legacyServiceProfileId),
        )),
    ]);
    brandCompatible = brandRows.length === 1;
    contractCompatible = contractRows.some((contract: any) => {
      const start = contract.effectiveDate ? new Date(contract.effectiveDate) : null;
      const end = contract.expirationDate ? new Date(contract.expirationDate) : null;
      return !!start && Number.isFinite(start.getTime()) && start <= now &&
        (!end || (Number.isFinite(end.getTime()) && end > now));
    });
  }
  const fulfillmentEvidenceCurrent = await hasCurrentCatalogFulfillmentEvidence(
    commercial.id, brandId, environment, {
      database: db,
      publicationCandidate: options.publicationCandidate,
    },
  );
  return evaluateCatalogReadiness({
    commercialRevisionId: commercial.id,
    commercialSnapshot: metadataObject(commercial.snapshot),
    commercialPublished: commercialIdentity?.lifecycleStatus === "active" &&
      commercial.lifecycleStatus === "active" && commercial.orderable &&
      effectiveNow(commercial.effectiveFrom, commercial.effectiveTo, now) &&
      (!commercialIdentity.legacyTemplateId || Array.isArray(metadataObject(mapping?.constraints).publicationTargets) &&
        metadataObject(mapping?.constraints).publicationTargets.some((target: any) =>
          target.brandId === brandId && target.environment === environment)),
    publicationCandidate: options.publicationCandidate === true,
    technicalRevisionId: technical?.id,
    technicalActive: technical?.lifecycleStatus === "active" && technicalIdentity?.lifecycleStatus === "active" &&
      effectiveNow(technical.effectiveFrom, technical.effectiveTo, now) && targetComponents.length > 0,
    technicalSealed: Boolean(technical?.definitionSealedAt),
    technicalSuperseded: successors.length > 0,
    mappingActive: Boolean(mapping) && mappingScopeCompatible(mapping?.constraints, brandId, environment),
    brandCompatible: brandCompatible &&
      (!metadataObject(commercial.snapshot).brandId || metadataObject(commercial.snapshot).brandId === brandId),
    contractCompatible, requiredTargets, targetStates,
    brandId, environment, fulfillmentEvidenceCurrent,
  });
}

export async function assertPlanPublishable(
  planId: string,
  environment: BossEnvironment,
  options: { database?: any; publicationCandidate?: boolean } = {},
) {
  const db = options.database ?? transactionDb;
  if (options.database) {
    // Hold authoritative policy rows stable through the caller's activation or
    // publication transaction. External synchronization cannot invalidate the
    // decision between this check and the local order/state write.
    await db.execute(sql`LOCK TABLE catalog_commercial_templates,
      catalog_commercial_template_revisions, catalog_technical_templates,
      catalog_technical_template_revisions, catalog_compatibility_mappings,
      catalog_external_bindings, boss_catalog_offerings, boss_brand_configs, brand_service_profiles,
      contract_service_profiles, wholesale_contracts, brands, service_profiles IN SHARE MODE`);
  }
  const [plan] = await db.select().from(plans).where(eq(plans.id, planId)).limit(1);
  if (!plan) throw new CatalogReadinessError("Plan not found", 404);
  const [commercial] = await db.select({ id: catalogCommercialTemplateRevisions.id })
    .from(catalogCommercialTemplates)
    .innerJoin(catalogCommercialTemplateRevisions,
      eq(catalogCommercialTemplateRevisions.templateId, catalogCommercialTemplates.id))
    .where(eq(catalogCommercialTemplates.stableKey, `legacy-plan:${plan.id}`))
    .orderBy(desc(catalogCommercialTemplateRevisions.revision)).limit(1);
  if (!commercial) throw new CatalogReadinessError("Plan has no canonical commercial revision");
  const readiness = await getCatalogReadiness(
    commercial.id,
    plan.brandId ?? null,
    environment,
    { publicationCandidate: options.publicationCandidate ?? plan.status !== "active", database: db },
  );
  if (!readiness.orderable) throw new CatalogReadinessError("Catalog readiness gate blocked publication", 409, readiness);
  return readiness;
}

export async function assertLegacyTemplatePublishable(
  templateId: number,
  brandId: string | null,
  environment: BossEnvironment,
  options: { database?: any } = {},
) {
  const db = options.database ?? transactionDb;
  const [commercial] = await db.select({ id: catalogCommercialTemplateRevisions.id })
    .from(catalogCommercialTemplates)
    .innerJoin(catalogCommercialTemplateRevisions,
      eq(catalogCommercialTemplateRevisions.templateId, catalogCommercialTemplates.id))
    .where(eq(catalogCommercialTemplates.legacyTemplateId, templateId))
    .orderBy(desc(catalogCommercialTemplateRevisions.revision))
    .limit(1);
  if (!commercial) throw new CatalogReadinessError("Template has no canonical commercial revision");
  const readiness = await getCatalogReadiness(
    commercial.id,
    brandId,
    environment,
    { publicationCandidate: true, database: db },
  );
  if (!readiness.orderable) {
    throw new CatalogReadinessError("Catalog readiness gate blocked template publication", 409, readiness);
  }
  return readiness;
}

export async function recordLegacyTemplatePublicationState(
  templateId: number,
  published: boolean,
  options: { database?: any; brandId?: string; environment?: BossEnvironment; actorId?: string } = {},
 ): Promise<void> {
  if (!options.database) return transactionDb.transaction((tx) =>
    recordLegacyTemplatePublicationState(templateId, published, { ...options, database: tx }));
  const tx = options.database;
    const [commercial] = await tx.select({ id: catalogCommercialTemplates.id })
      .from(catalogCommercialTemplates)
      .where(eq(catalogCommercialTemplates.legacyTemplateId, templateId))
      .limit(1);
    if (!commercial) throw new CatalogReadinessError("Template has no canonical commercial record");
    const [revision] = await tx.select({ id: catalogCommercialTemplateRevisions.id })
      .from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.templateId, commercial.id))
      .orderBy(desc(catalogCommercialTemplateRevisions.revision))
      .limit(1);
    if (!revision) throw new CatalogReadinessError("Template has no canonical commercial revision");
    if (published && (!options.brandId || !options.environment)) throw new CatalogReadinessError("Publication requires a persisted brand/environment target");
    await tx.update(catalogCommercialTemplates).set({
      lifecycleStatus: published ? "active" : "quarantined",
      updatedAt: new Date(),
    }).where(eq(catalogCommercialTemplates.id, commercial.id));
    await tx.update(catalogCommercialTemplateRevisions).set({
      lifecycleStatus: published ? "active" : "quarantined",
      orderable: published,
      effectiveFrom: new Date(),
      effectiveTo: sql`NULL`,
    }).where(eq(catalogCommercialTemplateRevisions.id, revision.id));
    await tx.update(catalogCompatibilityMappings).set({
      status: published ? "active" : "blocked",
      constraints: published
        ? sql`jsonb_set(${catalogCompatibilityMappings.constraints}, '{publicationTargets}',
            COALESCE(${catalogCompatibilityMappings.constraints}->'publicationTargets','[]'::jsonb)
            || ${JSON.stringify([{ brandId: options.brandId, environment: options.environment }])}::jsonb)`
        : sql`${catalogCompatibilityMappings.constraints} - 'publicationTargets'`,
    }).where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, revision.id),
      eq(catalogCompatibilityMappings.isPrimary, true),
      isNull(catalogCompatibilityMappings.effectiveTo),
    ));
    if (options.actorId) await tx.insert(userActivityLogs).values({
      userId: options.actorId, action: published ? "catalog_template_published" : "catalog_template_unpublished",
      actionCategory: "catalog", entityType: "catalog_commercial_revision", entityId: revision.id,
      metadata: { brandId: options.brandId ?? null, environment: options.environment ?? null },
    });
}

export async function listCatalogReadiness(brandId: string | null, environment: BossEnvironment) {
  const revisions = await db.select({
    id: catalogCommercialTemplateRevisions.id,
    templateId: catalogCommercialTemplateRevisions.templateId,
    revision: catalogCommercialTemplateRevisions.revision,
    name: catalogCommercialTemplates.name,
    legacyTemplateId: catalogCommercialTemplates.legacyTemplateId,
    lifecycleStatus: catalogCommercialTemplateRevisions.lifecycleStatus,
  }).from(catalogCommercialTemplateRevisions)
    .innerJoin(catalogCommercialTemplates, eq(catalogCommercialTemplateRevisions.templateId, catalogCommercialTemplates.id))
    .where(and(
      isNull(catalogCommercialTemplateRevisions.effectiveTo),
      sql`NOT EXISTS (SELECT 1 FROM catalog_commercial_template_revisions newer
        WHERE newer.template_id = ${catalogCommercialTemplateRevisions.templateId}
          AND newer.revision > ${catalogCommercialTemplateRevisions.revision})`,
      brandId ? sql`COALESCE(${catalogCommercialTemplateRevisions.snapshot}->>'brandId',
        ${catalogCommercialTemplateRevisions.snapshot}->>'brand_id', ${brandId}) = ${brandId}` : undefined,
    ));
  // Bound the number of simultaneous database evaluations.
  const items = [];
  for (let i = 0; i < revisions.length; i += 4) {
    items.push(...await Promise.all(revisions.slice(i, i + 4).map(async (revision) => ({
      ...revision,
      readiness: await getCatalogReadiness(revision.id, brandId, environment),
      publicationReadiness: await getCatalogReadiness(revision.id, brandId, environment, { publicationCandidate: true }),
    }))));
  }
  const { getRuntimeCatalogEnvironment } = await import("./storage");
  return { generatedAt: new Date().toISOString(), brandId, environment, runtimeEnvironment: getRuntimeCatalogEnvironment(), items };
}

export async function setCompatibilityMapping(input: {
  commercialRevisionId: string; technicalRevisionId: string; actorId: string;
  constraints?: Record<string, unknown>; reason?: string;
}) {
  if (input.constraints && "publicationTargets" in input.constraints) {
    throw new CatalogReadinessError("Publication targets may only be set through the publication gate", 400);
  }
  return transactionDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"catalog-compat:" + input.commercialRevisionId}::text,0))`);
    const [commercial] = await tx.select({ id: catalogCommercialTemplateRevisions.id }).from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.id, input.commercialRevisionId)).limit(1);
    const [technical] = await tx.select({
      id: catalogTechnicalTemplateRevisions.id,
      lifecycleStatus: catalogTechnicalTemplateRevisions.lifecycleStatus,
      definitionSealedAt: catalogTechnicalTemplateRevisions.definitionSealedAt,
      effectiveTo: catalogTechnicalTemplateRevisions.effectiveTo,
    }).from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.id, input.technicalRevisionId)).limit(1);
    if (!commercial || !technical) throw new CatalogReadinessError("Commercial or technical revision not found", 404);
    if (technical.lifecycleStatus !== "active" || technical.effectiveTo || !technical.definitionSealedAt) {
      throw new CatalogReadinessError("Technical revision must be active, current, and validated before mapping");
    }
    const [successor] = await tx.select({ id: catalogTechnicalTemplateRevisions.id })
      .from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.supersedesRevisionId, technical.id))
      .limit(1);
    if (successor) throw new CatalogReadinessError("Superseded technical revisions cannot receive new mappings");
    await tx.update(catalogCompatibilityMappings).set({
      isPrimary: false, status: "deprecated", effectiveTo: new Date(),
    }).where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, input.commercialRevisionId),
      eq(catalogCompatibilityMappings.isPrimary, true),
      isNull(catalogCompatibilityMappings.effectiveTo),
    ));
    const [latest] = await tx.select({ version: catalogCompatibilityMappings.compatibilityVersion })
      .from(catalogCompatibilityMappings)
      .where(eq(catalogCompatibilityMappings.commercialRevisionId, input.commercialRevisionId))
      .orderBy(desc(catalogCompatibilityMappings.compatibilityVersion)).limit(1);
    await tx.insert(catalogCompatibilityMappings).values({
      commercialRevisionId: input.commercialRevisionId,
      technicalRevisionId: input.technicalRevisionId,
      compatibilityVersion: (latest?.version ?? 0) + 1,
      mappingKind: "PRIMARY", isPrimary: true, status: "active",
      constraints: input.constraints ?? {}, reviewedByUserId: input.actorId,
    });
    const [created] = await tx.select().from(catalogCompatibilityMappings).where(and(
      eq(catalogCompatibilityMappings.commercialRevisionId, input.commercialRevisionId),
      eq(catalogCompatibilityMappings.isPrimary, true),
      eq(catalogCompatibilityMappings.status, "active"),
    )).limit(1);
    if (!created) throw new CatalogReadinessError("Mapping write could not be verified", 503);
    // Plan consumers pin lineage, not a latest-row guess. Move that pointer
    // with the explicit mapping so ordering and the matrix see the same chain.
    await tx.update(catalogPlanLineage).set({
      technicalRevisionId: input.technicalRevisionId,
      compatibilityMappingId: created.id,
    }).where(eq(catalogPlanLineage.commercialRevisionId, input.commercialRevisionId));
    await tx.insert(userActivityLogs).values({
      userId: input.actorId, action: "catalog_mapping_committed", actionCategory: "catalog",
      entityType: "catalog_compatibility_mapping", entityId: created.id,
      description: input.reason ?? "Explicit technical mapping",
      metadata: { commercialRevisionId: input.commercialRevisionId, technicalRevisionId: input.technicalRevisionId, version: created.compatibilityVersion },
    });
    return created;
  });
}

export async function setExternalBinding(input: {
  technicalRevisionId: string; brandId: string; environment: BossEnvironment;
  target: CatalogTarget; externalTemplateId: string; externalVersion?: string;
  contractVersion?: string;
  actorId: string; reason: string;
}) {
  return transactionDb.transaction(async (tx) => {
    const key = `${input.brandId}:${input.environment}:${input.target}:${input.externalTemplateId}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"catalog-binding:" + key}::text,0))`);
    const [revision] = await tx.select({
      id: catalogTechnicalTemplateRevisions.id,
      lifecycleStatus: catalogTechnicalTemplateRevisions.lifecycleStatus,
      definitionSealedAt: catalogTechnicalTemplateRevisions.definitionSealedAt,
      effectiveTo: catalogTechnicalTemplateRevisions.effectiveTo,
    })
      .from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.id, input.technicalRevisionId)).limit(1);
    if (!revision) throw new CatalogReadinessError("Technical revision not found", 404);
    if (revision.lifecycleStatus !== "active" || revision.effectiveTo || !revision.definitionSealedAt) {
      throw new CatalogReadinessError("Bindings require an active, current, validated technical revision");
    }
    const [successor] = await tx.select({ id: catalogTechnicalTemplateRevisions.id })
      .from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.supersedesRevisionId, revision.id))
      .limit(1);
    if (successor) throw new CatalogReadinessError("Superseded technical revisions cannot receive new bindings");
    const [ownedTarget] = await tx.select({ id: catalogTechnicalComponents.id })
      .from(catalogTechnicalComponents).where(and(
        eq(catalogTechnicalComponents.technicalRevisionId, input.technicalRevisionId),
        eq(catalogTechnicalComponents.ownerTarget, input.target),
      )).limit(1);
    if (!ownedTarget) throw new CatalogReadinessError("Target does not own a component of this technical revision");
    if (input.target === "boss") {
      const [technicalIdentity] = await tx.select({
        serviceProfileId: catalogTechnicalTemplates.legacyServiceProfileId,
      }).from(catalogTechnicalTemplateRevisions)
        .innerJoin(catalogTechnicalTemplates,
          eq(catalogTechnicalTemplateRevisions.templateId, catalogTechnicalTemplates.id))
        .where(eq(catalogTechnicalTemplateRevisions.id, input.technicalRevisionId))
        .limit(1);
      const [offering] = await tx.select().from(bossCatalogOfferings).where(and(
        eq(bossCatalogOfferings.brandId, input.brandId),
        eq(bossCatalogOfferings.environment, input.environment),
        eq(bossCatalogOfferings.externalOfferingId, input.externalTemplateId),
      )).limit(1);
      if (!offering) {
        throw new CatalogReadinessError("BOSS offering is not owned by this brand/environment", 409);
      }
      if (offering.sourceState !== "live" || offering.lifecycleStatus !== "active" ||
        (!offering.freshUntil || offering.freshUntil <= new Date())) {
        throw new CatalogReadinessError("BOSS offering must be live, fresh, and active", 409);
      }
      if (!offering.serviceProfileId || !technicalIdentity?.serviceProfileId ||
        offering.serviceProfileId !== technicalIdentity.serviceProfileId) {
        throw new CatalogReadinessError("BOSS offering is not mapped to this technical service profile", 409);
      }
      if (!offering.version || input.externalVersion !== offering.version) {
        throw new CatalogReadinessError("BOSS offering version does not match the mirrored version", 409);
      }
    } else {
      if (!input.contractVersion?.trim()) throw new CatalogReadinessError("Declare the requested direct contract version", 400);
    }
    const [conflict] = await tx.select({ id: catalogExternalBindings.id })
      .from(catalogExternalBindings).where(and(
        eq(catalogExternalBindings.brandId, input.brandId),
        eq(catalogExternalBindings.environment, input.environment),
        eq(catalogExternalBindings.target, input.target),
        eq(catalogExternalBindings.externalTemplateId, input.externalTemplateId),
        eq(catalogExternalBindings.status, "active"),
        isNull(catalogExternalBindings.effectiveTo),
        sql`${catalogExternalBindings.technicalRevisionId} <> ${input.technicalRevisionId}`,
        sql`NOT EXISTS (
          SELECT 1
            FROM catalog_technical_template_revisions successor
           WHERE successor.supersedes_revision_id = ${catalogExternalBindings.technicalRevisionId}
        )`,
      )).limit(1);
    if (conflict) throw new CatalogReadinessError("External target is already owned by another active technical revision");
    const metadata = {
      contractVersion: input.contractVersion ?? null,
      requiredContractVersion: null,
      health: input.target === "boss" ? null : directTargetObservation(),
      source: "operator_declaration",
    };
    const status = input.target === "boss" ? "active" : "unverified";
    await tx.insert(catalogExternalBindings).values({
      technicalRevisionId: input.technicalRevisionId, brandId: input.brandId,
      environment: input.environment, target: input.target,
      externalTemplateId: input.externalTemplateId, externalVersion: input.externalVersion,
      status, metadata,
    }).onConflictDoUpdate({
      target: [
        catalogExternalBindings.technicalRevisionId, catalogExternalBindings.brandId,
        catalogExternalBindings.environment, catalogExternalBindings.target,
        catalogExternalBindings.externalTemplateId,
      ],
      set: { externalVersion: input.externalVersion, status, effectiveTo: sql`NULL`, metadata },
    });
    const [binding] = await tx.select().from(catalogExternalBindings).where(and(
      eq(catalogExternalBindings.technicalRevisionId, input.technicalRevisionId),
      eq(catalogExternalBindings.brandId, input.brandId),
      eq(catalogExternalBindings.environment, input.environment),
      eq(catalogExternalBindings.target, input.target),
      eq(catalogExternalBindings.externalTemplateId, input.externalTemplateId),
    )).limit(1);
    if (!binding) throw new CatalogReadinessError("Binding write could not be verified", 503);
    await tx.insert(userActivityLogs).values({
      userId: input.actorId, action: "catalog_binding_committed", actionCategory: "catalog",
      brandId: input.brandId, entityType: "catalog_external_binding", entityId: binding.id,
      description: input.reason,
      metadata: { technicalRevisionId: input.technicalRevisionId, environment: input.environment, target: input.target,
        externalTemplateId: input.externalTemplateId, externalVersion: input.externalVersion ?? null, status,
        declaredContractVersion: input.contractVersion ?? null },
    });
    return publicBinding(binding);
  });
}

export async function retireExternalBinding(id: string, actorId: string, reason: string) {
  return transactionDb.transaction(async (tx) => {
    const [binding] = await tx.update(catalogExternalBindings).set({
      status: "retired", effectiveTo: new Date(),
    }).where(eq(catalogExternalBindings.id, id)).returning();
    if (!binding) throw new CatalogReadinessError("Binding not found", 404);
    await tx.insert(userActivityLogs).values({
      userId: actorId, action: "catalog_binding_retired", actionCategory: "catalog",
      entityType: "catalog_external_binding", entityId: id, brandId: binding.brandId,
      description: reason, metadata: { target: binding.target, environment: binding.environment },
    });
    return publicBinding(binding);
  });
}

export async function getCatalogChain(technicalRevisionId?: string) {
  const technicalWhere = technicalRevisionId
    ? eq(catalogTechnicalTemplateRevisions.id, technicalRevisionId) : undefined;
  const [technical, components, settings, bindings] = await Promise.all([
    db.select({
      id: catalogTechnicalTemplateRevisions.id, revision: catalogTechnicalTemplateRevisions.revision,
      lifecycleStatus: catalogTechnicalTemplateRevisions.lifecycleStatus,
      definitionSealedAt: catalogTechnicalTemplateRevisions.definitionSealedAt,
      effectiveFrom: catalogTechnicalTemplateRevisions.effectiveFrom,
      effectiveTo: catalogTechnicalTemplateRevisions.effectiveTo,
      supersedesRevisionId: catalogTechnicalTemplateRevisions.supersedesRevisionId,
      isSuperseded: sql<boolean>`EXISTS (SELECT 1 FROM catalog_technical_template_revisions successor
        WHERE successor.supersedes_revision_id = ${catalogTechnicalTemplateRevisions.id})`,
      templateId: catalogTechnicalTemplateRevisions.templateId,
      legacyServiceProfileId: catalogTechnicalTemplates.legacyServiceProfileId,
      name: catalogTechnicalTemplates.name,
    }).from(catalogTechnicalTemplateRevisions)
      .innerJoin(catalogTechnicalTemplates, eq(catalogTechnicalTemplateRevisions.templateId, catalogTechnicalTemplates.id))
      .where(technicalWhere),
    db.select().from(catalogTechnicalComponents).where(technicalRevisionId
      ? eq(catalogTechnicalComponents.technicalRevisionId, technicalRevisionId) : undefined),
    db.select().from(catalogSettingTargets).where(technicalRevisionId
      ? eq(catalogSettingTargets.technicalRevisionId, technicalRevisionId) : undefined),
    db.select().from(catalogExternalBindings).where(technicalRevisionId
      ? eq(catalogExternalBindings.technicalRevisionId, technicalRevisionId) : undefined),
  ]);
  const mappings = await db.select().from(catalogCompatibilityMappings)
    .where(technicalRevisionId ? eq(catalogCompatibilityMappings.technicalRevisionId, technicalRevisionId) : undefined)
    .orderBy(desc(catalogCompatibilityMappings.createdAt));
  return {
    technical,
    components: components.map(({ configuration, ...component }) => ({
      ...component, sanitizedConfiguration: sanitizeCatalogDefinition(configuration),
    })),
    settings, mappings: mappings.map((mapping) => ({ ...mapping, constraints: sanitizeCatalogDefinition(mapping.constraints) })),
    bindings: bindings.map(publicBinding),
  };
}

export async function listMappingHistory(commercialRevisionId?: string) {
  const mappings = await db.select().from(catalogCompatibilityMappings)
    .where(commercialRevisionId ? eq(catalogCompatibilityMappings.commercialRevisionId, commercialRevisionId) : undefined)
    .orderBy(desc(catalogCompatibilityMappings.createdAt));
  const technicalIds = [...new Set(mappings.map((mapping) => mapping.technicalRevisionId))];
  const bindings = technicalIds.length
    ? await db.select().from(catalogExternalBindings)
      .where(inArray(catalogExternalBindings.technicalRevisionId, technicalIds))
      .orderBy(desc(catalogExternalBindings.createdAt))
    : [];
  return { mappings: mappings.map((mapping) => ({ ...mapping, constraints: sanitizeCatalogDefinition(mapping.constraints) })), bindings: bindings.map(publicBinding) };
}

export async function listMigrationReviews(status = "pending") {
  return db.select().from(catalogMigrationReviews)
    .where(eq(catalogMigrationReviews.status, status))
    .orderBy(desc(catalogMigrationReviews.createdAt));
}

export async function resolveMigrationReview(id: string, actorId: string, status: "approved" | "rejected" | "resolved", resolution: string) {
  await db.update(catalogMigrationReviews).set({
    status, reviewedByUserId: actorId, reviewedAt: new Date(), resolution,
    // Review disposition is evidence only. It never bypasses readiness.
    orderable: false,
  }).where(eq(catalogMigrationReviews.id, id));
  const [review] = await db.select().from(catalogMigrationReviews)
    .where(eq(catalogMigrationReviews.id, id)).limit(1);
  if (!review) throw new CatalogReadinessError("Review item not found", 404);
  return review;
}