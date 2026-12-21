/**
 * Catalog-to-fulfillment evidence scanner.
 *
 * This module is intentionally observation-only. It reads the pinned catalog
 * and durable fulfillment records, records redacted evidence, and never calls
 * an undocumented OCS/HSS endpoint or manufactures a historical relationship.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  bossBrandConfigs,
  bossCallbackEvents,
  bossCatalogOfferings,
  bossReconciliationObservations,
  bossReconciliationRuns,
  bossServiceOrders,
  catalogAssignments,
  catalogAssignmentHistory,
  catalogCommercialTemplateRevisions,
  catalogCommercialTemplates,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogFulfillmentIntegrityCheckpoints,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  plans,
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  userActivityLogs,
  type BossEnvironment,
} from "@shared/schema";
import { redactBossValue } from "./boss-service";

export type CatalogFulfillmentSeverity = "info" | "warning" | "error" | "critical";
export type CatalogFulfillmentObservationCode =
  | "FULFILLMENT_EVIDENCE_CURRENT"
  | "FULFILLMENT_EVIDENCE_STALE"
  | "PRIMARY_MAPPING_MISSING"
  | "PRIMARY_MAPPING_AMBIGUOUS"
  | "MAPPING_SCOPE_MISMATCH"
  | "TECHNICAL_REVISION_UNAVAILABLE"
  | "TECHNICAL_REVISION_SUPERSEDED"
  | "TARGET_BINDING_MISSING"
  | "TARGET_BINDING_UNVERIFIED"
  | "BOSS_CONFIG_UNAVAILABLE"
  | "BOSS_OFFERING_UNAVAILABLE"
  | "BOSS_OFFERING_VERSION_MISMATCH"
  | "DIRECT_TARGET_CONTRACT_UNVERIFIED"
  | "ASSIGNMENT_LINEAGE_MISSING"
  | "ASSIGNMENT_SNAPSHOT_MISMATCH"
  | "FULFILLMENT_PARENT_UNCORRELATED"
  | "FULFILLMENT_CHILD_MISSING"
  | "FULFILLMENT_CHILD_FAILED"
  | "FULFILLMENT_PARTIAL_OR_AMBIGUOUS"
  | "FULFILLMENT_CONFIRMATION_EVIDENCE_GAP"
  | "BOSS_ORDER_CALLBACK_GAP"
  | "REQUESTED_CONFIRMED_DRIFT";

export interface CatalogFulfillmentObservation {
  key: string;
  code: CatalogFulfillmentObservationCode;
  severity: CatalogFulfillmentSeverity;
  entityType: string;
  internalEntityId: string | null;
  externalEntityId?: string | null;
  details: Record<string, unknown>;
  internalSnapshot?: Record<string, unknown>;
  externalSnapshot?: Record<string, unknown>;
}

export interface CatalogFulfillmentIntegrityRun {
  runId: string;
  brandId: string;
  environment: BossEnvironment;
  scanned: number;
  observations: number;
  unresolved: number;
  checkpoint: {
    complete: boolean; templatesProcessed: number; batchSize: number;
    generation?: number; nextCommercialRevisionId?: string | null;
  };
}

export interface CatalogFulfillmentTemplateDiagnostic {
  commercialRevisionId: string;
  technicalRevisionId: string | null;
  name: string;
  readiness: "ready" | "blocked" | "unknown";
  blockers: CatalogFulfillmentObservationCode[];
  fulfillment: {
    acknowledged: number;
    confirmed: number;
    partial: number;
    failed: number;
    inProgress: number;
    operations: Record<string, { acknowledged: number; confirmed: number; partial: number; failed: number; inProgress: number }>;
  };
}

export interface CatalogRolloutGate {
  stage: string;
  eligible: boolean;
  measurements: {
    mappingCoveragePercent: number | null;
    catalogFreshnessSeconds: number | null;
    orderSuccessPercent: number | null;
    callbackLagP95Ms: number | null;
    duplicateRatePercent: number | null;
    unresolvedCritical: number;
    rollbackReady: boolean;
  };
  blockers: string[];
}

export interface CatalogFulfillmentDiagnostics {
  generatedAt: string;
  metricsWindowStartedAt: string;
  brandId: string | null;
  environment: BossEnvironment;
  readiness: "ready" | "blocked" | "unknown";
  rollout: CatalogRolloutGate[];
  templates: CatalogFulfillmentTemplateDiagnostic[];
  observations: Array<{
    id: string;
    key: string;
    code: string;
    severity: string;
    status: string;
    entityType: string;
    internalEntityId: string | null;
    lastObservedAt: string;
    details: unknown;
  }>;
  lineageCoverage: {
    assignments: number;
    evidenced: number;
    coverageGaps: number;
    historicalEvidenceOnly: true;
  };
}

const ACTIVE_FULFILLMENT = ["acknowledged", "in_progress"] as const;
const TERMINAL_UNCONFIRMED = ["partial", "failed", "remediation_required"] as const;
const MAX_TEMPLATE_BATCH = 100;
const INTEGRITY_EVIDENCE_MAX_AGE_MS = 15 * 60_000;

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function hasVerifiedRollbackEvidence(value: unknown): boolean {
  const evidence = jsonObject(jsonObject(value).rollbackEvidence);
  const verifiedAt = typeof evidence.verifiedAt === "string" ? new Date(evidence.verifiedAt) : null;
  return Boolean(
    verifiedAt && Number.isFinite(verifiedAt.getTime()) &&
    typeof evidence.runbookId === "string" && evidence.runbookId.trim() &&
    typeof evidence.killSwitchTestedAt === "string" &&
    Number.isFinite(new Date(evidence.killSwitchTestedAt).getTime()),
  );
}

function scopeCompatible(constraints: unknown, brandId: string, environment: BossEnvironment): boolean {
  const rules = jsonObject(constraints);
  if (rules.brandId !== undefined && rules.brandId !== brandId) return false;
  if (rules.environment !== undefined && rules.environment !== environment) return false;
  if (rules.brandIds !== undefined &&
    (!Array.isArray(rules.brandIds) || !rules.brandIds.includes(brandId))) return false;
  if (rules.environments !== undefined &&
    (!Array.isArray(rules.environments) || !rules.environments.includes(environment))) return false;
  return true;
}

function unavailableDirectTarget() {
  return {
    status: "unavailable",
    checkedAt: null,
    maxAgeSeconds: null,
    reason: "No verified direct-target health adapter is configured",
  };
}

function sameSnapshotReference(snapshot: unknown, field: string, actual: string | null): boolean {
  const value = jsonObject(snapshot)[field];
  return typeof value === "string" && value === actual;
}

/**
 * Compare only fields that both durable snapshots explicitly claim. A response
 * envelope containing extra carrier fields is not evidence of service drift.
 */
export function hasRequestedConfirmedDrift(requested: unknown, confirmed: unknown): boolean {
  const request = jsonObject(requested);
  const result = jsonObject(confirmed);
  const comparable = [
    "serviceProfileId", "externalTemplateId", "planOfferingId",
    "commercialRevisionId", "technicalRevisionId", "compatibilityMappingId",
  ];
  return comparable.some((field) =>
    request[field] !== undefined && result[field] !== undefined &&
    JSON.stringify(request[field]) !== JSON.stringify(result[field]));
}

/** Stable across scheduler runs; it deliberately excludes mutable timestamps. */
export function catalogFulfillmentObservationKey(
  brandId: string,
  environment: BossEnvironment,
  code: CatalogFulfillmentObservationCode,
  entityType: string,
  internalEntityId: string | null,
  discriminator = "",
): string {
  return createHash("sha256")
    .update(["catalog-fulfillment-v1", brandId, environment, code, entityType, internalEntityId ?? "", discriminator].join("\u0000"))
    .digest("hex");
}

function mappingEvidenceDigest(mapping: {
  id: string; commercialRevisionId: string; technicalRevisionId: string; compatibilityVersion: number;
}, snapshots: { commercialContentHash: string; technicalContentHash: string }): string {
  return createHash("sha256").update(JSON.stringify({
    commercialRevisionId: mapping.commercialRevisionId,
    technicalRevisionId: mapping.technicalRevisionId,
    compatibilityMappingId: mapping.id,
    compatibilityVersion: mapping.compatibilityVersion,
    commercialContentHash: snapshots.commercialContentHash,
    technicalContentHash: snapshots.technicalContentHash,
  })).digest("hex");
}

async function currentMappingEvidenceDigest(
  database: any, commercialRevisionId: string, brandId: string, environment: BossEnvironment,
  publicationCandidate = false,
): Promise<string | null> {
  const mappings = await database.select().from(catalogCompatibilityMappings).where(and(
    eq(catalogCompatibilityMappings.commercialRevisionId, commercialRevisionId),
    eq(catalogCompatibilityMappings.isPrimary, true),
    eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
    publicationCandidate
      ? inArray(catalogCompatibilityMappings.status, ["active", "blocked", "quarantined"])
      : eq(catalogCompatibilityMappings.status, "active"),
    sql`${catalogCompatibilityMappings.effectiveFrom} <= NOW()`,
    sql`(${catalogCompatibilityMappings.effectiveTo} IS NULL OR ${catalogCompatibilityMappings.effectiveTo} > NOW())`,
  )).orderBy(desc(catalogCompatibilityMappings.compatibilityVersion));
  if (mappings.length !== 1 || !scopeCompatible(mappings[0].constraints, brandId, environment)) return null;
  const [commercialRows, technicalRows] = await Promise.all([
    database.select({ contentHash: catalogCommercialTemplateRevisions.contentHash })
      .from(catalogCommercialTemplateRevisions)
      .where(eq(catalogCommercialTemplateRevisions.id, mappings[0].commercialRevisionId)).limit(1),
    database.select({ contentHash: catalogTechnicalTemplateRevisions.contentHash })
      .from(catalogTechnicalTemplateRevisions)
      .where(eq(catalogTechnicalTemplateRevisions.id, mappings[0].technicalRevisionId)).limit(1),
  ]);
  const commercial = commercialRows[0];
  const technical = technicalRows[0];
  return commercial?.contentHash && technical?.contentHash
    ? mappingEvidenceDigest(mappings[0], {
      commercialContentHash: commercial.contentHash,
      technicalContentHash: technical.contentHash,
    })
    : null;
}

function observation(
  brandId: string,
  environment: BossEnvironment,
  code: CatalogFulfillmentObservationCode,
  severity: CatalogFulfillmentSeverity,
  entityType: string,
  internalEntityId: string | null,
  details: Record<string, unknown> = {},
  discriminator = "",
): CatalogFulfillmentObservation {
  return {
    key: catalogFulfillmentObservationKey(brandId, environment, code, entityType, internalEntityId, discriminator),
    code,
    severity,
    entityType,
    internalEntityId,
    details,
  };
}

export function evaluateCatalogRolloutGates(input: {
  stage: string;
  mappingCoveragePercent: number | null;
  catalogFreshnessSeconds: number | null;
  orderSuccessPercent: number | null;
  callbackLagP95Ms: number | null;
  duplicateRatePercent: number | null;
  unresolvedCritical: number;
  rollbackReady: boolean;
}): CatalogRolloutGate {
  const {
    stage, mappingCoveragePercent, catalogFreshnessSeconds, orderSuccessPercent,
    callbackLagP95Ms, duplicateRatePercent, unresolvedCritical, rollbackReady,
  } = input;
  const blockers: string[] = [];
  // Simulation does not prove an upstream dependency, but remains safe because
  // it cannot open customer writes. All write-capable stages must be measured.
  if (stage !== "simulation") {
    if (mappingCoveragePercent !== 100) blockers.push("MAPPING_COVERAGE_BELOW_100");
    if (catalogFreshnessSeconds === null || catalogFreshnessSeconds > 15 * 60) blockers.push("CATALOG_EVIDENCE_STALE");
    if (unresolvedCritical > 0) blockers.push("UNRESOLVED_CRITICAL_OBSERVATIONS");
  }
  if (["staging_writes", "beta", "cutover"].includes(stage)) {
    if (orderSuccessPercent === null || orderSuccessPercent < 99) blockers.push("ORDER_SUCCESS_BELOW_99_PERCENT");
    if (callbackLagP95Ms === null || callbackLagP95Ms > 5 * 60_000) blockers.push("CALLBACK_LAG_P95_TOO_HIGH");
    if (duplicateRatePercent !== null && duplicateRatePercent > 1) blockers.push("DUPLICATE_RATE_TOO_HIGH");
    if (!rollbackReady) blockers.push("ROLLBACK_NOT_READY");
  }
  return {
    stage, eligible: blockers.length === 0,
    measurements: {
      mappingCoveragePercent, catalogFreshnessSeconds, orderSuccessPercent,
      callbackLagP95Ms, duplicateRatePercent, unresolvedCritical, rollbackReady,
    },
    blockers,
  };
}

async function upsertObservation(
  database: any,
  runId: string,
  brandId: string,
  environment: BossEnvironment,
  item: CatalogFulfillmentObservation,
) {
  const now = new Date();
  await database.insert(bossReconciliationObservations).values({
    brandId,
    environment,
    runId,
    source: "catalog_fulfillment_integrity",
    observationKey: item.key,
    entityType: item.entityType,
    internalEntityId: item.internalEntityId,
    externalEntityId: item.externalEntityId ?? null,
    observationType: "reconciliation",
    driftType: item.code,
    severity: item.severity,
    status: "open",
    internalSnapshot: redactBossValue(item.internalSnapshot ?? {}),
    externalSnapshot: redactBossValue(item.externalSnapshot ?? {}),
    details: redactBossValue(item.details),
    firstObservedAt: now,
    lastObservedAt: now,
  }).onConflictDoUpdate({
    target: [
      bossReconciliationObservations.brandId,
      bossReconciliationObservations.environment,
      bossReconciliationObservations.observationKey,
    ],
    // An acknowledgement is an operator record, not a readiness override.
    // A resolved observation that recurs is reopened; acknowledgement remains
    // visible for a currently recurring finding.
    set: {
      runId,
      severity: item.severity,
      externalEntityId: item.externalEntityId ?? null,
      internalSnapshot: redactBossValue(item.internalSnapshot ?? {}),
      externalSnapshot: redactBossValue(item.externalSnapshot ?? {}),
      details: redactBossValue(item.details),
      lastObservedAt: now,
      status: sql`CASE WHEN ${bossReconciliationObservations.status} = 'acknowledged'
        THEN 'acknowledged' ELSE 'open' END`,
      resolvedAt: sql`NULL`,
      updatedAt: now,
    },
  });
}

async function resolveClearedTemplateObservations(
  database: any,
  brandId: string,
  environment: BossEnvironment,
  commercialRevisionId: string,
  activeKeys: ReadonlySet<string>,
) {
  const existing = await database.select({
    id: bossReconciliationObservations.id,
    observationKey: bossReconciliationObservations.observationKey,
    driftType: bossReconciliationObservations.driftType,
  }).from(bossReconciliationObservations).where(and(
    eq(bossReconciliationObservations.brandId, brandId),
    eq(bossReconciliationObservations.environment, environment),
    eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
    inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
    or(
      eq(bossReconciliationObservations.internalEntityId, commercialRevisionId),
      sql`${bossReconciliationObservations.details}->>'commercialRevisionId' = ${commercialRevisionId}`,
    ),
  ));
  // Membership evidence is promoted by checkpoint generation, not by an
  // individual template batch. Retaining completed membership through partial
  // batches prevents a healthy catalog from flapping unavailable mid-sweep.
  const cleared = existing.filter((item: any) =>
    item.driftType !== "FULFILLMENT_EVIDENCE_CURRENT" && !activeKeys.has(item.observationKey),
  ).map((item: any) => item.id);
  if (cleared.length) await database.update(bossReconciliationObservations).set({
    status: "resolved", resolvedAt: new Date(), updatedAt: new Date(),
  }).where(inArray(bossReconciliationObservations.id, cleared));
}

type IntegrityObservationScope = "template" | "cross_catalog";

function belongsToIntegrityScope(item: {
  driftType: string; entityType: string; details: unknown;
}, scope: IntegrityObservationScope): boolean {
  const details = jsonObject(item.details);
  if (details.integrityScope === scope) return true;
  // Safely migrate observations written before generation scope stamping. A
  // completed scan has visited the full relevant scope, so the legacy shape is
  // sufficient to identify the two independently exhaustive categories.
  if (scope === "cross_catalog") return item.driftType === "BOSS_ORDER_CALLBACK_GAP";
  return typeof details.commercialRevisionId === "string" ||
    item.entityType === "catalog_commercial_revision";
}

/**
 * A completed generation is the only point at which absence is meaningful.
 * Partial/failed batches must never clear a finding from a revision they have
 * not visited. Both scopes are exhaustive at completion: the cursor has
 * traversed all eligible revisions and the cross-catalog inspector reruns all
 * outstanding BOSS callback candidates.
 */
async function resolveStaleCompletedGenerationObservations(
  database: any,
  brandId: string,
  environment: BossEnvironment,
  generation: number,
  scope: IntegrityObservationScope,
) {
  const existing = await database.select({
    id: bossReconciliationObservations.id,
    driftType: bossReconciliationObservations.driftType,
    entityType: bossReconciliationObservations.entityType,
    details: bossReconciliationObservations.details,
  }).from(bossReconciliationObservations).where(and(
    eq(bossReconciliationObservations.brandId, brandId),
    eq(bossReconciliationObservations.environment, environment),
    eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
    inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
  ));
  const staleIds = existing.filter((item: any) =>
    belongsToIntegrityScope(item, scope) &&
    Number(jsonObject(item.details).evidenceGeneration) !== generation,
  ).map((item: any) => item.id);
  if (staleIds.length) await database.update(bossReconciliationObservations).set({
    status: "resolved", resolvedAt: new Date(), updatedAt: new Date(),
  }).where(inArray(bossReconciliationObservations.id, staleIds));
}

async function inspectTemplate(
  database: any,
  runId: string,
  brandId: string,
  environment: BossEnvironment,
  commercial: any,
  publicationCandidate = false,
): Promise<CatalogFulfillmentObservation[]> {
  const now = new Date();
  const findings: CatalogFulfillmentObservation[] = [];
  const annotate = () => findings.map((finding) => ({
    ...finding,
    details: { ...finding.details, commercialRevisionId: commercial.id },
  }));
  const mappings = await database.select().from(catalogCompatibilityMappings).where(and(
    eq(catalogCompatibilityMappings.commercialRevisionId, commercial.id),
    eq(catalogCompatibilityMappings.isPrimary, true),
    eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
    publicationCandidate
      ? inArray(catalogCompatibilityMappings.status, ["active", "blocked", "quarantined"])
      : eq(catalogCompatibilityMappings.status, "active"),
    sql`${catalogCompatibilityMappings.effectiveFrom} <= NOW()`,
    sql`(${catalogCompatibilityMappings.effectiveTo} IS NULL OR ${catalogCompatibilityMappings.effectiveTo} > NOW())`,
  )).orderBy(desc(catalogCompatibilityMappings.compatibilityVersion));
  if (mappings.length !== 1) {
    findings.push(observation(brandId, environment, mappings.length ? "PRIMARY_MAPPING_AMBIGUOUS" : "PRIMARY_MAPPING_MISSING",
      "critical", "catalog_commercial_revision", commercial.id, { mappingCount: mappings.length }));
    return annotate();
  }
  const mapping = mappings[0];
  if (!scopeCompatible(mapping.constraints, brandId, environment)) {
    findings.push(observation(brandId, environment, "MAPPING_SCOPE_MISMATCH", "critical",
      "catalog_compatibility_mapping", mapping.id, { commercialRevisionId: commercial.id }));
  }
  const [technical] = await database.select().from(catalogTechnicalTemplateRevisions)
    .where(eq(catalogTechnicalTemplateRevisions.id, mapping.technicalRevisionId)).limit(1);
  const successors = technical ? await database.select({ id: catalogTechnicalTemplateRevisions.id })
    .from(catalogTechnicalTemplateRevisions)
    .where(eq(catalogTechnicalTemplateRevisions.supersedesRevisionId, technical.id)).limit(1) : [];
  if (!technical || technical.lifecycleStatus !== "active" || !technical.definitionSealedAt ||
      technical.effectiveFrom > now || (technical.effectiveTo && technical.effectiveTo <= now)) {
    findings.push(observation(brandId, environment, "TECHNICAL_REVISION_UNAVAILABLE", "critical",
      "catalog_commercial_revision", commercial.id, { technicalRevisionId: mapping.technicalRevisionId }));
    return annotate();
  }
  if (successors.length) findings.push(observation(brandId, environment, "TECHNICAL_REVISION_SUPERSEDED", "error",
    "catalog_technical_revision", technical.id, { commercialRevisionId: commercial.id }));

  const [components, settings, bindings, configRows] = await Promise.all([
    database.select().from(catalogTechnicalComponents)
      .where(eq(catalogTechnicalComponents.technicalRevisionId, technical.id)),
    database.select().from(catalogSettingTargets).where(and(
      eq(catalogSettingTargets.technicalRevisionId, technical.id),
      eq(catalogSettingTargets.required, true),
    )),
    database.select().from(catalogExternalBindings).where(and(
      eq(catalogExternalBindings.technicalRevisionId, technical.id),
      eq(catalogExternalBindings.brandId, brandId),
      eq(catalogExternalBindings.environment, environment),
      isNull(catalogExternalBindings.effectiveTo),
    )),
    database.select().from(bossBrandConfigs).where(and(
      eq(bossBrandConfigs.brandId, brandId), eq(bossBrandConfigs.environment, environment),
    )).limit(1),
  ]);
  const config = configRows[0];
  const targets = [...new Set([...components, ...settings]
    .filter((row: any) => row.ownerTarget !== "technical_catalog")
    .map((row: any) => row.ownerTarget as string).concat(bindings.map((row: any) => row.target as string)))];
  for (const target of targets) {
    const targetBindings = bindings.filter((binding: any) => binding.target === target);
    if (targetBindings.length !== 1) {
      findings.push(observation(brandId, environment, "TARGET_BINDING_MISSING", "critical",
        "catalog_technical_revision", technical.id, { target, bindingCount: targetBindings.length }));
      continue;
    }
    const binding = targetBindings[0];
    if (target !== "boss") {
      // There is no verified direct adapter contract in this application.
      findings.push(observation(brandId, environment, binding.status === "active"
        ? "DIRECT_TARGET_CONTRACT_UNVERIFIED" : "TARGET_BINDING_UNVERIFIED", "critical",
      "catalog_external_binding", binding.id, {
        target, bindingStatus: binding.status, directTarget: unavailableDirectTarget(),
      }));
      continue;
    }
    if (!config || !config.externalBrandId || !config.catalogSyncEnabled ||
        ["simulation", "killed"].includes(config.rolloutStage)) {
      findings.push(observation(brandId, environment, "BOSS_CONFIG_UNAVAILABLE", "critical",
        "catalog_external_binding", binding.id, { rolloutStage: config?.rolloutStage ?? null }));
      continue;
    }
    const [offering] = await database.select().from(bossCatalogOfferings).where(and(
      eq(bossCatalogOfferings.brandId, brandId),
      eq(bossCatalogOfferings.environment, environment),
      eq(bossCatalogOfferings.externalOfferingId, binding.externalTemplateId),
    )).limit(1);
    if (binding.status !== "active" || !offering || offering.sourceState !== "live" ||
      offering.lifecycleStatus !== "active" || !offering.freshUntil || offering.freshUntil <= now) {
      findings.push(observation(brandId, environment, "BOSS_OFFERING_UNAVAILABLE", "critical",
        "catalog_external_binding", binding.id, { bindingStatus: binding.status, offeringFound: !!offering }));
    } else if (!binding.externalVersion || binding.externalVersion !== offering.version) {
      findings.push(observation(brandId, environment, "BOSS_OFFERING_VERSION_MISMATCH", "error",
        "catalog_external_binding", binding.id, {
          expectedVersion: binding.externalVersion ?? null, observedVersion: offering.version ?? null,
        }));
    }
  }

  const scopedPlans = await database.select({ id: plans.id }).from(plans)
    .where(eq(plans.brandId, brandId));
  const scopedPlanIds = scopedPlans.map((plan: any) => plan.id);
  const assignments = scopedPlanIds.length ? await database.select().from(catalogAssignments).where(and(
    eq(catalogAssignments.commercialRevisionId, commercial.id),
    inArray(catalogAssignments.planId, scopedPlanIds),
    inArray(catalogAssignments.status, ["active", "suspended"]),
  )) : [];
  for (const assignment of assignments) {
    if (!assignment.technicalRevisionId || !assignment.compatibilityMappingId) {
      findings.push(observation(brandId, environment, "ASSIGNMENT_LINEAGE_MISSING", "critical",
        "catalog_assignment", assignment.id, { serviceInstanceKey: assignment.serviceInstanceKey }));
    } else if (!sameSnapshotReference(assignment.snapshot, "commercialRevisionId", assignment.commercialRevisionId) ||
      !sameSnapshotReference(assignment.snapshot, "technicalRevisionId", assignment.technicalRevisionId) ||
      !sameSnapshotReference(assignment.snapshot, "compatibilityMappingId", assignment.compatibilityMappingId)) {
      findings.push(observation(brandId, environment, "ASSIGNMENT_SNAPSHOT_MISMATCH", "error",
        "catalog_assignment", assignment.id, { serviceInstanceKey: assignment.serviceInstanceKey }));
    }
    const historyRows = await database.select().from(catalogAssignmentHistory).where(and(
        eq(catalogAssignmentHistory.assignmentId, assignment.id),
        eq(catalogAssignmentHistory.revision, assignment.revision),
      )).limit(1);
    const history = historyRows[0];
    // The mutable plan-lineage row intentionally points to the plan's current
    // catalog choice and may move after a remap. Historical service evidence
    // is proved only by the assignment's immutable snapshot and its matching
    // assignment-history revision.
    if (!history ||
      !sameSnapshotReference(history.snapshot, "commercialRevisionId", assignment.commercialRevisionId) ||
      !sameSnapshotReference(history.snapshot, "technicalRevisionId", assignment.technicalRevisionId) ||
      !sameSnapshotReference(history.snapshot, "compatibilityMappingId", assignment.compatibilityMappingId)) {
      findings.push(observation(brandId, environment, "ASSIGNMENT_LINEAGE_MISSING", "error",
        "catalog_assignment", assignment.id, {
          reason: "Canonical assignment lacks matching immutable history",
        }));
    }
  }

  const parents = await database.select().from(serviceFulfillmentOrders).where(and(
    eq(serviceFulfillmentOrders.brandId, brandId),
    eq(serviceFulfillmentOrders.environment, environment),
    eq(serviceFulfillmentOrders.commercialRevisionId, commercial.id),
  ));
  for (const parent of parents) {
    if (!parent.correlationId || !parent.idempotencyKey) {
      findings.push(observation(brandId, environment, "FULFILLMENT_PARENT_UNCORRELATED", "critical",
        "service_fulfillment_order", parent.id));
    }
    const children = await database.select().from(serviceFulfillmentOperations)
      .where(eq(serviceFulfillmentOperations.fulfillmentOrderId, parent.id));
    if (!children.length) findings.push(observation(brandId, environment, "FULFILLMENT_CHILD_MISSING", "critical",
      "service_fulfillment_order", parent.id));
    for (const child of children) {
      if (child.target === "boss" && child.status === "confirmed") {
        const request = jsonObject(child.requestSnapshot);
        const confirmed = jsonObject(child.confirmedSnapshot);
        // Both snapshots and the immutable external identity are required to
        // call a BOSS child confirmed. Missing fields are a gap, never a
        // successful outcome inferred from the parent.
        if (!child.externalOperationId || !child.idempotencyKey ||
          !child.externalBindingId ||
          typeof request.externalTemplateId !== "string" ||
          typeof confirmed.bossOrderId !== "string" ||
          typeof confirmed.state !== "string" ||
          confirmed.bossOrderId !== child.externalOperationId ||
          !child.completedAt) {
          findings.push(observation(brandId, environment, "FULFILLMENT_CONFIRMATION_EVIDENCE_GAP", "critical",
            "service_fulfillment_operation", child.id, {
              parentId: parent.id,
              hasExternalOperationId: Boolean(child.externalOperationId),
              hasPinnedRequest: Object.keys(request).length > 0,
              hasConfirmedSnapshot: typeof confirmed.bossOrderId === "string" && typeof confirmed.state === "string",
              externalIdentityMatches: confirmed.bossOrderId === child.externalOperationId,
              hasConfirmedAt: Boolean(child.completedAt),
            }));
        }
      }
      if ((TERMINAL_UNCONFIRMED as readonly string[]).includes(child.status)) {
        findings.push(observation(brandId, environment,
          child.status === "partial" || child.status === "remediation_required"
            ? "FULFILLMENT_PARTIAL_OR_AMBIGUOUS" : "FULFILLMENT_CHILD_FAILED",
          child.status === "failed" ? "error" : "critical",
          "service_fulfillment_operation", child.id, { parentId: parent.id, target: child.target, status: child.status }));
      }
      if (child.status === "confirmed" &&
        hasRequestedConfirmedDrift(child.requestSnapshot, child.confirmedSnapshot)) {
        findings.push(observation(brandId, environment, "REQUESTED_CONFIRMED_DRIFT", "error",
          "service_fulfillment_operation", child.id, { parentId: parent.id, target: child.target }));
      }
    }
  }
  // Keep this parameter deliberately used to make the run/template relation
  // visible to static auditing without putting volatile run data in keys.
  void runId;
  return annotate();
}

async function inspectLegacyAssignmentAndBossOrders(
  database: any,
  brandId: string,
  environment: BossEnvironment,
): Promise<CatalogFulfillmentObservation[]> {
  const findings: CatalogFulfillmentObservation[] = [];
  const cutoff = new Date(Date.now() - INTEGRITY_EVIDENCE_MAX_AGE_MS);
  const [bossOrders] = await Promise.all([
    database.select().from(bossServiceOrders).where(and(
      eq(bossServiceOrders.brandId, brandId),
      eq(bossServiceOrders.environment, environment),
      inArray(bossServiceOrders.status, ["pending", "in_progress"]),
    )),
  ]);
  for (const order of bossOrders) {
    if ((order.submittedAt ?? order.createdAt) > cutoff) continue;
    const callbacks = await database.select({ id: bossCallbackEvents.id }).from(bossCallbackEvents).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      order.externalOrderId
        ? eq(bossCallbackEvents.externalOrderId, order.externalOrderId)
        : order.correlationId
          ? eq(bossCallbackEvents.correlationId, order.correlationId)
          : eq(bossCallbackEvents.orderId, order.id),
    )).limit(1);
    if (!callbacks.length) findings.push(observation(brandId, environment, "BOSS_ORDER_CALLBACK_GAP", "error",
      "boss_service_order", order.id, {
        status: order.status,
        submittedAt: (order.submittedAt ?? order.createdAt).toISOString(),
        hasExternalOrderId: Boolean(order.externalOrderId),
      }));
  }
  return findings;
}

/**
 * Scans one durable batch of currently published global catalog revisions for
 * one tenant target. The transaction-scoped advisory lock and every read/write
 * share the same transaction connection, which is safe with transaction
 * pooling. A checkpoint advances only after the batch commits.
 */
export async function runCatalogFulfillmentIntegrity(
  brandId: string,
  environment: BossEnvironment,
  options: {
    batchSize?: number; database?: any;
    /** Rollback-only DB test seam; never available to production callers. */
    onlyCommercialRevisionIds?: readonly string[];
    /** Allows the rollback-only targeted seam to exercise completion handling. */
    completeTargetedTestScan?: boolean;
  } = {},
): Promise<CatalogFulfillmentIntegrityRun> {
  if ((options.onlyCommercialRevisionIds || options.completeTargetedTestScan) && !options.database) {
    throw new Error("Targeted integrity scans are restricted to rollback-only database tests");
  }
  if (options.completeTargetedTestScan && !options.onlyCommercialRevisionIds) {
    throw new Error("Completed targeted integrity scans require an explicit rollback-only revision scope");
  }
  const batchSize = Math.min(Math.max(options.batchSize ?? 25, 1), MAX_TEMPLATE_BATCH);
  const lockKey = `catalog-fulfillment-integrity:${brandId}:${environment}`;
  const scan = async (tx: any): Promise<CatalogFulfillmentIntegrityRun> => {
    const lock: any = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}::text,0)) AS locked`,
    );
    if (lock.rows?.[0]?.locked !== true) {
      return { runId: "", brandId, environment, scanned: 0, observations: 0, unresolved: 0,
        checkpoint: { complete: false, templatesProcessed: 0, batchSize } };
    }
    const runId = randomUUID();
    await tx.insert(bossReconciliationRuns).values({
      id: runId, brandId, environment, source: "catalog_fulfillment_integrity", status: "running", startedAt: new Date(),
    });
    let scanned = 0;
    let count = 0;
    try {
      const [checkpoint] = await tx.select().from(catalogFulfillmentIntegrityCheckpoints).where(and(
        eq(catalogFulfillmentIntegrityCheckpoints.brandId, brandId),
        eq(catalogFulfillmentIntegrityCheckpoints.environment, environment),
      )).for("update").limit(1);
      if (!checkpoint) {
        await tx.insert(catalogFulfillmentIntegrityCheckpoints).values({ brandId, environment });
      }
      const cursor = checkpoint?.cursorCommercialRevisionId ?? null;
      const generation = (checkpoint?.generation ?? 0) + 1;
      const published = await tx.select({
        id: catalogCommercialTemplateRevisions.id,
        name: catalogCommercialTemplates.name,
        lifecycleStatus: catalogCommercialTemplateRevisions.lifecycleStatus,
        orderable: catalogCommercialTemplateRevisions.orderable,
      }).from(catalogCommercialTemplateRevisions)
        .innerJoin(catalogCommercialTemplates,
          eq(catalogCommercialTemplates.id, catalogCommercialTemplateRevisions.templateId))
        .where(and(
          inArray(catalogCommercialTemplates.lifecycleStatus, ["active", "quarantined"]),
          inArray(catalogCommercialTemplateRevisions.lifecycleStatus, ["active", "quarantined"]),
          sql`${catalogCommercialTemplateRevisions.effectiveFrom} <= NOW()`,
          sql`(${catalogCommercialTemplateRevisions.effectiveTo} IS NULL OR ${catalogCommercialTemplateRevisions.effectiveTo} > NOW())`,
          cursor ? sql`${catalogCommercialTemplateRevisions.id} > ${cursor}` : undefined,
          options.onlyCommercialRevisionIds
            ? inArray(catalogCommercialTemplateRevisions.id, [...options.onlyCommercialRevisionIds])
            : undefined,
        )).orderBy(asc(catalogCommercialTemplateRevisions.id)).limit(batchSize + 1);
      const batch = published.slice(0, batchSize);
      // A targeted test seam cannot claim full production coverage unless its
      // explicit rollback-only completion mode is used to exercise stale
      // observation handling against a fixture-owned scope.
      const complete = options.onlyCommercialRevisionIds
        ? options.completeTargetedTestScan === true && published.length <= batchSize
        : published.length <= batchSize;
      for (const commercial of batch) {
        scanned += 1;
        const publicationCandidate = commercial.lifecycleStatus !== "active" || !commercial.orderable;
        const digest = await currentMappingEvidenceDigest(
          tx, commercial.id, brandId, environment, publicationCandidate,
        );
        const findings = (await inspectTemplate(
          tx, runId, brandId, environment, commercial, publicationCandidate,
        )).map((finding) => ({
          ...finding,
          details: {
            ...finding.details, evidenceDigest: digest, evidenceGeneration: generation,
            integrityScope: "template" as const,
          },
        }));
        for (const finding of findings) await upsertObservation(tx, runId, brandId, environment, finding);
        // Positive membership evidence is persisted even when there are no
        // findings; absence of an error is never treated as a successful scan.
        const positiveEvidence = digest ? observation(
          brandId, environment, "FULFILLMENT_EVIDENCE_CURRENT", "info",
          "catalog_commercial_revision", commercial.id,
          {
            commercialRevisionId: commercial.id, evidenceDigest: digest, evidenceGeneration: generation,
            integrityScope: "template",
          },
          // Membership is generation-specific. During a partial sweep this
          // writes pending evidence alongside (rather than overwriting) the
          // last completed generation's membership. The checkpoint promotion
          // below atomically makes the pending generation authoritative.
          `${generation}:${digest}`,
        ) : null;
        if (positiveEvidence) await upsertObservation(tx, runId, brandId, environment, positiveEvidence);
        await resolveClearedTemplateObservations(
          tx, brandId, environment, commercial.id,
          new Set([...findings.map((finding) => finding.key), positiveEvidence?.key].filter(Boolean) as string[]),
        );
        count += findings.length;
      }
      if (complete) {
        const crossCatalogFindings = (await inspectLegacyAssignmentAndBossOrders(tx, brandId, environment))
          .map((finding) => ({
            ...finding,
            details: {
              ...finding.details, evidenceGeneration: generation,
              integrityScope: "cross_catalog" as const,
            },
          }));
        for (const finding of crossCatalogFindings) await upsertObservation(tx, runId, brandId, environment, finding);
        count += crossCatalogFindings.length;
        await resolveStaleCompletedGenerationObservations(
          tx, brandId, environment, generation, "template",
        );
        await resolveStaleCompletedGenerationObservations(
          tx, brandId, environment, generation, "cross_catalog",
        );
      }
      await tx.insert(catalogFulfillmentIntegrityCheckpoints).values({
        brandId, environment,
        cursorCommercialRevisionId: complete ? null : batch[batch.length - 1]?.id ?? null,
        generation: complete ? generation : checkpoint?.generation ?? 0,
        lastCompletedAt: complete ? new Date() : checkpoint?.lastCompletedAt ?? null,
        updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: [catalogFulfillmentIntegrityCheckpoints.brandId, catalogFulfillmentIntegrityCheckpoints.environment],
        set: {
          cursorCommercialRevisionId: complete ? null : batch[batch.length - 1]?.id ?? null,
          generation: complete ? generation : checkpoint?.generation ?? 0,
          lastCompletedAt: complete ? new Date() : checkpoint?.lastCompletedAt ?? null,
          updatedAt: new Date(),
        },
      });
      const unresolvedRows = await tx.select({ id: bossReconciliationObservations.id })
        .from(bossReconciliationObservations).where(and(
          eq(bossReconciliationObservations.brandId, brandId),
          eq(bossReconciliationObservations.environment, environment),
          inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
          eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
          inArray(bossReconciliationObservations.severity, ["error", "critical"]),
        ));
      await tx.update(bossReconciliationRuns).set({
        status: complete ? "completed" : "partial", scannedCount: scanned, driftCount: count, completedAt: new Date(), updatedAt: new Date(),
      }).where(eq(bossReconciliationRuns.id, runId));
      return { runId, brandId, environment, scanned, observations: count, unresolved: unresolvedRows.length,
        checkpoint: {
          complete, templatesProcessed: scanned, batchSize,
          generation: complete ? generation : checkpoint?.generation ?? 0,
          nextCommercialRevisionId: complete ? null : batch[batch.length - 1]?.id ?? null,
        } };
    } catch (error) {
      // A statement error marks this transaction aborted. Preserve the
      // original diagnostic rather than masking it with a failed update.
      await tx.update(bossReconciliationRuns).set({
        status: "failed", scannedCount: scanned, driftCount: count,
        error: error instanceof Error ? error.message.slice(0, 500) : "catalog integrity scan failed",
        completedAt: new Date(), updatedAt: new Date(),
      }).where(eq(bossReconciliationRuns.id, runId)).catch(() => undefined);
      throw error;
    }
  };
  return options.database ? scan(options.database) : transactionDb.transaction(scan);
}

export async function acknowledgeCatalogFulfillmentObservation(id: string, actorId: string, note: string) {
  const [current] = await transactionDb.select().from(bossReconciliationObservations)
    .where(eq(bossReconciliationObservations.id, id)).limit(1);
  if (!current || current.source !== "catalog_fulfillment_integrity") throw new Error("Catalog fulfillment observation not found");
  if (!isActionableFulfillmentObservation(current)) throw new Error("Positive fulfillment evidence cannot be acknowledged as drift");
  const details = { ...jsonObject(current.details), acknowledgement: { actorId, note: note.slice(0, 1000), at: new Date().toISOString() } };
  const [updated] = await transactionDb.update(bossReconciliationObservations).set({
    status: "acknowledged", details, updatedAt: new Date(),
  }).where(eq(bossReconciliationObservations.id, id)).returning();
  await transactionDb.insert(userActivityLogs).values({
    userId: actorId, action: "catalog_fulfillment_observation_acknowledged", actionCategory: "catalog",
    entityType: "boss_reconciliation_observation", entityId: id, brandId: current.brandId,
    description: note.slice(0, 1000), metadata: { environment: current.environment, observationKey: current.observationKey },
  });
  return updated;
}

/** Readiness evidence gate used by customer-facing catalog publication/order paths. */
export async function hasCurrentCatalogFulfillmentEvidence(
  commercialRevisionId: string,
  brandId: string | null,
  environment: BossEnvironment,
  options: { database?: any; publicationCandidate?: boolean } = {},
): Promise<boolean> {
  if (!brandId) return false;
  const database = options.database ?? transactionDb;
  const [config] = await database.select({
    rolloutStage: bossBrandConfigs.rolloutStage,
    orderSubmissionEnabled: bossBrandConfigs.orderSubmissionEnabled,
  }).from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.brandId, brandId),
    eq(bossBrandConfigs.environment, environment),
  )).limit(1);
  // A non-write rollout cannot make customer service available. Its catalog
  // readiness remains governed by its existing target checks; no absent scan
  // is misrepresented as a live-production health failure.
  if (!config || !config.orderSubmissionEnabled ||
    !["staging_writes", "beta", "cutover"].includes(config.rolloutStage)) return true;
  const [checkpoint] = await database.select().from(catalogFulfillmentIntegrityCheckpoints).where(and(
    eq(catalogFulfillmentIntegrityCheckpoints.brandId, brandId),
    eq(catalogFulfillmentIntegrityCheckpoints.environment, environment),
  )).limit(1);
  if (!checkpoint?.lastCompletedAt ||
    Date.now() - checkpoint.lastCompletedAt.getTime() > INTEGRITY_EVIDENCE_MAX_AGE_MS) return false;
  const digest = await currentMappingEvidenceDigest(
    database, commercialRevisionId, brandId, environment, options.publicationCandidate === true,
  );
  if (!digest) return false;
  const [membership] = await database.select({
    lastObservedAt: bossReconciliationObservations.lastObservedAt,
    details: bossReconciliationObservations.details,
  }).from(bossReconciliationObservations).where(and(
    eq(bossReconciliationObservations.brandId, brandId),
    eq(bossReconciliationObservations.environment, environment),
    eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
    eq(bossReconciliationObservations.driftType, "FULFILLMENT_EVIDENCE_CURRENT"),
    eq(bossReconciliationObservations.internalEntityId, commercialRevisionId),
    inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
    sql`${bossReconciliationObservations.details}->>'evidenceGeneration' = ${String(checkpoint.generation)}`,
  )).orderBy(desc(bossReconciliationObservations.lastObservedAt)).limit(1);
  if (!membership || Date.now() - membership.lastObservedAt.getTime() > INTEGRITY_EVIDENCE_MAX_AGE_MS ||
    jsonObject(membership.details).evidenceDigest !== digest ||
    jsonObject(membership.details).evidenceGeneration !== checkpoint.generation) return false;
  const blocking = await database.select({ id: bossReconciliationObservations.id })
    .from(bossReconciliationObservations).where(and(
      eq(bossReconciliationObservations.brandId, brandId),
      eq(bossReconciliationObservations.environment, environment),
      eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
      or(
        eq(bossReconciliationObservations.internalEntityId, commercialRevisionId),
        sql`${bossReconciliationObservations.details}->>'commercialRevisionId' = ${commercialRevisionId}`,
      ),
      sql`${bossReconciliationObservations.details}->>'evidenceDigest' = ${digest}`,
      inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
      inArray(bossReconciliationObservations.severity, ["critical", "error"]),
    )).limit(1);
  return blocking.length === 0;
}

export function isActionableFulfillmentObservation(observation: { driftType: string }): boolean {
  return observation.driftType !== "FULFILLMENT_EVIDENCE_CURRENT";
}

export async function getCatalogFulfillmentDiagnostics(
  brandId?: string,
  environment: BossEnvironment = "staging",
): Promise<CatalogFulfillmentDiagnostics> {
  const metricsSince = new Date(Date.now() - INTEGRITY_EVIDENCE_MAX_AGE_MS);
  const configs = await transactionDb.select().from(bossBrandConfigs)
    .where(and(
      brandId ? eq(bossBrandConfigs.brandId, brandId) : undefined,
      eq(bossBrandConfigs.environment, environment),
    ));
  const observations = await transactionDb.select().from(bossReconciliationObservations).where(and(
    brandId ? eq(bossReconciliationObservations.brandId, brandId) : undefined,
    eq(bossReconciliationObservations.environment, environment),
    eq(bossReconciliationObservations.source, "catalog_fulfillment_integrity"),
    inArray(bossReconciliationObservations.status, ["open", "acknowledged"]),
  )).orderBy(desc(bossReconciliationObservations.lastObservedAt)).limit(500);
  const revisions = await transactionDb.select({
    id: catalogCommercialTemplateRevisions.id,
    name: catalogCommercialTemplates.name,
    lifecycleStatus: catalogCommercialTemplateRevisions.lifecycleStatus,
    orderable: catalogCommercialTemplateRevisions.orderable,
  }).from(catalogCommercialTemplateRevisions)
    .innerJoin(catalogCommercialTemplates, eq(catalogCommercialTemplates.id, catalogCommercialTemplateRevisions.templateId))
    .where(and(
      inArray(catalogCommercialTemplates.lifecycleStatus, ["active", "quarantined"]),
      inArray(catalogCommercialTemplateRevisions.lifecycleStatus, ["active", "quarantined"]),
    ));
  const parents = await transactionDb.select().from(serviceFulfillmentOrders)
    .where(and(
      brandId ? eq(serviceFulfillmentOrders.brandId, brandId) : undefined,
      eq(serviceFulfillmentOrders.environment, environment),
      sql`${serviceFulfillmentOrders.createdAt} >= ${metricsSince}`,
    ));
  const parentIds = parents.map((parent) => parent.id);
  const [operations, assignments, callbacks] = await Promise.all([
    parentIds.length
      ? transactionDb.select().from(serviceFulfillmentOperations)
        .where(inArray(serviceFulfillmentOperations.fulfillmentOrderId, parentIds))
      : Promise.resolve([]),
    brandId
      ? transactionDb.select().from(catalogAssignments).innerJoin(plans, eq(catalogAssignments.planId, plans.id))
        .where(eq(plans.brandId, brandId))
      : Promise.resolve([]),
    transactionDb.select({ occurredAt: bossCallbackEvents.occurredAt, receivedAt: bossCallbackEvents.receivedAt,
      duplicateCount: bossCallbackEvents.duplicateCount }).from(bossCallbackEvents)
      .where(and(
        brandId ? eq(bossCallbackEvents.brandId, brandId) : undefined,
        eq(bossCallbackEvents.environment, environment),
        sql`${bossCallbackEvents.receivedAt} >= ${metricsSince}`,
      )),
  ]);
  const [coverageCheckpoint] = brandId ? await transactionDb.select().from(catalogFulfillmentIntegrityCheckpoints)
    .where(and(
      eq(catalogFulfillmentIntegrityCheckpoints.brandId, brandId),
      eq(catalogFulfillmentIntegrityCheckpoints.environment, environment),
    )).limit(1) : [undefined];
  const templateRows: CatalogFulfillmentTemplateDiagnostic[] = await Promise.all(revisions.map(async (revision) => {
    const matchingObservations = observations.filter((item) =>
      item.internalEntityId === revision.id ||
      jsonObject(item.details).commercialRevisionId === revision.id,
    );
    const expectedDigest = brandId
      ? await currentMappingEvidenceDigest(
        transactionDb, revision.id, brandId, environment,
        revision.lifecycleStatus !== "active" || !revision.orderable,
      )
      : null;
    const membership = matchingObservations.find((item) =>
      item.driftType === "FULFILLMENT_EVIDENCE_CURRENT" &&
      jsonObject(item.details).evidenceDigest === expectedDigest &&
      jsonObject(item.details).evidenceGeneration === coverageCheckpoint?.generation,
    );
    const evidenceCurrent = Boolean(
      membership && coverageCheckpoint?.lastCompletedAt &&
      Date.now() - coverageCheckpoint.lastCompletedAt.getTime() <= INTEGRITY_EVIDENCE_MAX_AGE_MS,
    );
    const matchingParents = parents.filter((parent) => parent.commercialRevisionId === revision.id);
    const parentIds = new Set(matchingParents.map((parent) => parent.id));
    const childRows = operations.filter((item) => parentIds.has(item.fulfillmentOrderId));
    const tally = (rows: any[]) => ({
      acknowledged: rows.filter((r) => r.status === "acknowledged").length,
      confirmed: rows.filter((r) => r.status === "confirmed").length,
      partial: rows.filter((r) => r.status === "partial" || r.status === "remediation_required").length,
      failed: rows.filter((r) => r.status === "failed" || r.status === "cancelled").length,
      inProgress: rows.filter((r) => r.status === "in_progress").length,
    });
    const byTarget: CatalogFulfillmentTemplateDiagnostic["fulfillment"]["operations"] = {};
    for (const target of new Set(childRows.map((row) => row.target))) byTarget[target] = tally(childRows.filter((row) => row.target === target));
    return {
      commercialRevisionId: revision.id,
      technicalRevisionId: matchingParents[0]?.technicalRevisionId ?? null,
      name: revision.name,
      readiness: !evidenceCurrent || matchingObservations.some((item) => ["critical", "error"].includes(item.severity))
        ? "blocked" : "ready",
      blockers: [...new Set([
        ...matchingObservations.filter((item) => item.driftType !== "FULFILLMENT_EVIDENCE_CURRENT")
          .map((item) => item.driftType as CatalogFulfillmentObservationCode),
        ...(!evidenceCurrent ? ["FULFILLMENT_EVIDENCE_STALE" as CatalogFulfillmentObservationCode] : []),
      ])],
      fulfillment: { ...tally(matchingParents), operations: byTarget },
    };
  }));
  const lag = callbacks.filter((row) => row.occurredAt)
    .map((row) => Math.max(0, row.receivedAt.getTime() - row.occurredAt!.getTime())).sort((a, b) => a - b);
  const p95 = lag.length ? lag[Math.floor((lag.length - 1) * .95)] : null;
  const totalDuplicates = callbacks.reduce((sum, row) => sum + row.duplicateCount, 0);
  const scopedAssignments = assignments.map((row: any) => row.catalog_assignments ?? row);
  const assignmentIds = scopedAssignments.map((row: any) => row.id);
  const [histories] = await Promise.all([
    assignmentIds.length ? transactionDb.select().from(catalogAssignmentHistory)
      .where(inArray(catalogAssignmentHistory.assignmentId, assignmentIds)) : Promise.resolve([]),
  ]);
  const evidenced = scopedAssignments.filter((row: any) => {
    const history = histories.find((candidate: any) =>
      candidate.assignmentId === row.id && candidate.revision === row.revision);
    return sameSnapshotReference(row.snapshot, "commercialRevisionId", row.commercialRevisionId) &&
    sameSnapshotReference(row.snapshot, "technicalRevisionId", row.technicalRevisionId) &&
    sameSnapshotReference(row.snapshot, "compatibilityMappingId", row.compatibilityMappingId) &&
    Boolean(history) &&
    sameSnapshotReference(history!.snapshot, "commercialRevisionId", row.commercialRevisionId) &&
    sameSnapshotReference(history!.snapshot, "technicalRevisionId", row.technicalRevisionId) &&
    sameSnapshotReference(history!.snapshot, "compatibilityMappingId", row.compatibilityMappingId);
  }).length;
  const totalTerminal = parents.filter((parent) => !ACTIVE_FULFILLMENT.includes(parent.status as any)).length;
  const confirmed = parents.filter((parent) => parent.status === "confirmed").length;
  const freshness = configs.reduce<number | null>((latest, row) =>
    row.lastCatalogSyncAt && (!latest || row.lastCatalogSyncAt.getTime() > latest) ? row.lastCatalogSyncAt.getTime() : latest, null);
  const publishedRevisionIds = new Set(revisions
    .filter((revision) => revision.lifecycleStatus === "active" && revision.orderable)
    .map((revision) => revision.id));
  const coverage = publishedRevisionIds.size
    ? Math.round((templateRows.filter((row) =>
      publishedRevisionIds.has(row.commercialRevisionId) && row.readiness === "ready",
    ).length / publishedRevisionIds.size) * 10000) / 100 : null;
  const gates = configs.map((config) => evaluateCatalogRolloutGates({
    stage: config.rolloutStage,
    mappingCoveragePercent: coverage,
    catalogFreshnessSeconds: freshness === null ? null : Math.max(0, Math.floor((Date.now() - freshness) / 1000)),
    orderSuccessPercent: totalTerminal ? Math.round((confirmed / totalTerminal) * 10000) / 100 : null,
    callbackLagP95Ms: p95,
    duplicateRatePercent: callbacks.length ? Math.round((totalDuplicates / callbacks.length) * 10000) / 100 : null,
    unresolvedCritical: observations.filter((item) => item.severity === "critical").length,
    rollbackReady: hasVerifiedRollbackEvidence(config.config),
  }));
  return {
    generatedAt: new Date().toISOString(), metricsWindowStartedAt: metricsSince.toISOString(),
    brandId: brandId ?? null, environment,
    readiness: !configs.length ? "unknown" : gates.every((gate) => gate.eligible) ? "ready" : "blocked",
    rollout: gates,
    templates: templateRows,
    observations: observations.filter(isActionableFulfillmentObservation).map((item) => ({
      id: item.id, key: item.observationKey, code: item.driftType, severity: item.severity, status: item.status,
      entityType: item.entityType, internalEntityId: item.internalEntityId,
      lastObservedAt: item.lastObservedAt.toISOString(), details: redactBossValue(item.details),
    })),
    lineageCoverage: { assignments: scopedAssignments.length, evidenced, coverageGaps: scopedAssignments.length - evidenced, historicalEvidenceOnly: true },
  };
}