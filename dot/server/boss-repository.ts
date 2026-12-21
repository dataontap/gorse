import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { carrierLockPool, db, transactionDb } from "@shared/db";
import {
  bossBrandConfigs,
  bossCallbackEvents,
  bossCatalogOfferingCharacteristics,
  bossCatalogOfferings,
  bossReconciliationObservations,
  bossReconciliationRuns,
  bossResourceHolds,
  bossResourceInventory,
  bossServiceOrderExternalRefs,
  bossServiceOrderItems,
  bossServiceOrderStatusHistory,
  bossServiceOrders,
  catalogExternalBindings,
  catalogCommercialTemplateRevisions,
  catalogCompatibilityMappings,
  catalogMigrationReviews,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  catalogTechnicalTemplates,
  brandServiceProfiles,
  oxioLines,
  plans,
  serviceProfiles,
  userServiceTemplateAssignmentHistory,
  userServiceTemplateAssignments,
  users,
  type BossBrandConfig,
  type BossEnvironment,
  type BossOrderStatus,
} from "@shared/schema";
import {
  bossInventorySearchResponseSchema,
  bossHoldResourceResponseSchema,
  bossCatalogSyncResponseSchema,
  bossServiceOrderCreateSchema,
  bossServiceOrderSchema,
  type BossServiceOrderCreate,
  type BossCallbackEvent as BossCallbackPayload,
  type BossServiceOrder as BossServiceOrderPayload,
} from "./boss-contract";
import { BossGatewayClient, BossGatewayError } from "./boss-client";
import {
  assertBossReadAllowed,
  assertBossWriteAllowed,
  deriveBossCapabilities,
  getBossConfig,
  type BossConfig,
} from "./boss-config";
import {
  compareLegacyToBoss,
  isPollingDue,
  mapBossOrderState,
  mapSavedProfileToCreateLineOrder,
  nextPollDelayMs,
  redactBossValue,
  type BossServiceSnapshot,
  type LegacyServiceSnapshot,
  type ProfileOrderContext,
  type SavedServiceProfileSnapshot,
} from "./boss-service";
import { bossOutcomeStatus } from "./boss-order-contract";
import type { FulfillmentState } from "./service-order-orchestrator";

type JsonObject = Record<string, unknown>;
const bossDb = db;

function fulfillmentStatusFromBossState(state: string): FulfillmentState {
  return bossOutcomeStatus(state);
}

export class BossRepositoryError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "BossRepositoryError";
  }
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "Unknown BOSS error")
    .replace(/Basic\s+\S+/gi, "Basic [REDACTED]")
    .slice(0, 500);
}

function toBossConfig(row: BossBrandConfig): BossConfig {
  const env = getBossConfig();
  const stored = row.config && typeof row.config === "object" ? row.config as JsonObject : {};
  const baseUrl =
    typeof stored.baseUrl === "string" && stored.baseUrl.trim()
      ? stored.baseUrl.trim()
      : env.baseUrl;
  return {
    ...env,
    stage: row.rolloutStage as BossConfig["stage"],
    environment: row.environment as BossEnvironment,
    baseUrl,
    brandId: row.externalBrandId,
  };
}

function ensureConfigOwner(row: BossBrandConfig, brandId: string, environment: BossEnvironment): void {
  if (row.brandId !== brandId || row.environment !== environment) {
    throw new BossRepositoryError("BOSS brand/environment ownership mismatch", 403);
  }
  if (!row.externalBrandId) throw new BossRepositoryError("BOSS external brand is not configured", 409);
}

async function requireBrandConfig(brandId: string, environment: BossEnvironment): Promise<BossBrandConfig> {
  // Configuration gates and timestamps are authoritative reads. neon-http has
  // returned driver-coerced booleans/timestamps inconsistently; use the pooled
  // transaction driver for every read which can admit or reject work.
  const [row] = await transactionDb
    .select()
    .from(bossBrandConfigs)
    .where(and(eq(bossBrandConfigs.brandId, brandId), eq(bossBrandConfigs.environment, environment)))
    .limit(1);
  if (!row) throw new BossRepositoryError("BOSS brand configuration not found", 404);
  ensureConfigOwner(row, brandId, environment);
  return row;
}

/**
 * Narrow gateway seam for canonical fulfillment. It intentionally does not
 * create a parallel BOSS order record or mutate subscriber state: the durable
 * service_fulfillment_operation remains the authoritative dispatch record.
 */
export async function submitFulfillmentBossServiceOrder(input: {
  brandId: string;
  environment: BossEnvironment;
  correlationId: string;
  idempotencyKey: string;
  payload: BossServiceOrderCreate;
}): Promise<
  | { disposition: "simulated"; reason: string }
  | { disposition: "submitted"; order: BossServiceOrderPayload }
> {
  const configRow = await requireBrandConfig(input.brandId, input.environment);
  const config = toBossConfig(configRow);
  const capability = deriveBossCapabilities(config);
  if (!capability.writes || !configRow.orderSubmissionEnabled) {
    return { disposition: "simulated", reason: capability.reason ?? "BOSS order submission is disabled" };
  }
  assertBossWriteAllowed(config);
  const response = await new BossGatewayClient(config).request<unknown>(
    "POST",
    "/v1/service-orders",
    {
      body: bossServiceOrderCreateSchema.parse(input.payload),
      idempotent: true,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
    },
  );
  return { disposition: "submitted", order: bossServiceOrderSchema.parse(response.data) };
}

/** Resolves the BOSS tenant identifier only at the gateway boundary. */
export async function getFulfillmentBossExternalBrandId(
  brandId: string,
  environment: BossEnvironment,
): Promise<string> {
  return (await requireBrandConfig(brandId, environment)).externalBrandId!;
}

/** Read-only recovery path for a previously acknowledged fulfillment child. */
export async function getFulfillmentBossServiceOrder(input: {
  brandId: string;
  environment: BossEnvironment;
  externalOperationId: string;
  correlationId: string;
}): Promise<BossServiceOrderPayload> {
  const config = toBossConfig(await requireBrandConfig(input.brandId, input.environment));
  assertBossReadAllowed(config);
  const response = await new BossGatewayClient(config).request<unknown>(
    "GET",
    `/v1/service-orders/${encodeURIComponent(input.externalOperationId)}`,
    { correlationId: input.correlationId },
  );
  return bossServiceOrderSchema.parse(response.data);
}

export interface AssignServiceTemplateInput {
  userId: string;
  serviceProfileId: string;
  source: string;
  reason?: string;
  externalTemplateId?: string;
  templateVersion?: string;
  assignedByUserId?: string;
  metadata?: JsonObject;
  brandId?: string;
  environment?: BossEnvironment;
}

/**
 * The current assignment is authoritative. Every revision stores an immutable
 * copy of the app-owned service profile configuration used at that instant.
 */
export async function assignServiceTemplate(input: AssignServiceTemplateInput) {
  const [profile] = await transactionDb.select().from(serviceProfiles)
    .where(eq(serviceProfiles.id, input.serviceProfileId)).limit(1);
  if (!profile || profile.isActive === false) {
    throw new BossRepositoryError("Active service profile not found", 404);
  }
  if (input.externalTemplateId) {
    if (!input.brandId || !input.environment) {
      throw new BossRepositoryError("Brand and environment are required for a BOSS template reference", 400);
    }
    const [offering] = await transactionDb.select().from(bossCatalogOfferings).where(and(
      eq(bossCatalogOfferings.brandId, input.brandId),
      eq(bossCatalogOfferings.environment, input.environment),
      eq(bossCatalogOfferings.externalOfferingId, input.externalTemplateId),
      eq(bossCatalogOfferings.serviceProfileId, input.serviceProfileId),
      eq(bossCatalogOfferings.sourceState, "live"),
    )).limit(1);
    if (!offering || !offering.freshUntil || offering.freshUntil <= new Date() ||
      offering.lifecycleStatus !== "active" || !offering.version ||
      input.templateVersion !== offering.version) {
      throw new BossRepositoryError("BOSS offering is not a live, fresh, exact-version mapping for this service profile", 409);
    }
  }
  const snapshot = {
    code: profile.code,
    name: profile.name,
    country: profile.country,
    category: profile.category,
    enabledServices: profile.enabledServices,
    optionalServices: profile.optionalServices,
    connectivity: profile.connectivity,
    simType: profile.simType,
  };
  return transactionDb.transaction(async (tx) => {
    const [existing] = await tx.select().from(userServiceTemplateAssignments)
      .where(eq(userServiceTemplateAssignments.userId, input.userId)).limit(1);
    const revision = (existing?.revision ?? 0) + 1;
    const values = {
      userId: input.userId,
      serviceProfileId: input.serviceProfileId,
      source: input.source,
      reason: input.reason ?? null,
      externalTemplateId: input.externalTemplateId ?? null,
      templateVersion: input.templateVersion ?? null,
      configurationSnapshot: snapshot,
      revision,
      effectiveAt: new Date(),
      assignedByUserId: input.assignedByUserId ?? null,
      metadata: input.metadata ?? {},
      updatedAt: new Date(),
    };
    await (existing
      ? await tx.update(userServiceTemplateAssignments).set(values)
          .where(eq(userServiceTemplateAssignments.id, existing.id)).returning()
      : await tx.insert(userServiceTemplateAssignments).values(values).returning());
    // neon-http may commit a mutation but return an empty RETURNING result.
    // The user uniqueness constraint is the authoritative refetch key.
    const [assignment] = await tx.select().from(userServiceTemplateAssignments)
      .where(eq(userServiceTemplateAssignments.userId, input.userId)).limit(1);
    if (!assignment) throw new BossRepositoryError("Service-template assignment write could not be verified", 503);
    await tx.insert(userServiceTemplateAssignmentHistory).values({
      assignmentId: assignment.id,
      userId: input.userId,
      serviceProfileId: input.serviceProfileId,
      previousServiceProfileId: existing?.serviceProfileId ?? null,
      revision,
      action: existing ? "reassigned" : "assigned",
      source: input.source,
      reason: input.reason ?? null,
      externalTemplateId: input.externalTemplateId ?? null,
      templateVersion: input.templateVersion ?? null,
      configurationSnapshot: snapshot,
      changedByUserId: input.assignedByUserId ?? null,
      effectiveAt: assignment.effectiveAt,
      metadata: input.metadata ?? {},
    });
    return assignment;
  });
}

export interface CatalogOfferingInput {
  id: string;
  code: string;
  name: string;
  description?: string;
  offeringType?: string;
  lifecycleStatus: string;
  version?: string;
  sourceUpdatedAt?: string;
  characteristics?: Array<{
    name: string;
    value?: unknown;
    valueType?: string;
    unit?: string;
    isRequired?: boolean;
  }>;
}

function safeJsonObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

export async function ingestBossCatalog(
  brandId: string,
  environment: BossEnvironment,
  externalBrandId: string,
  offerings: CatalogOfferingInput[],
  freshnessMs = 60 * 60_000,
  options: { fullSnapshot?: boolean; contentVersion?: string } = {},
) {
  if (typeof options.fullSnapshot !== "boolean" ||
    typeof options.contentVersion !== "string" || !options.contentVersion.trim()) {
    throw new BossRepositoryError(
      "BOSS catalog snapshot semantics and content version are required",
      502,
    );
  }
  const snapshotOptions = {
    fullSnapshot: options.fullSnapshot,
    contentVersion: options.contentVersion,
  };
  const observedIds = new Set<string>();
  for (const offering of offerings) {
    if (observedIds.has(offering.id)) {
      throw new BossRepositoryError(`BOSS catalog contains duplicate offering ${offering.id}`, 502);
    }
    observedIds.add(offering.id);
  }
  const configRow = await requireBrandConfig(brandId, environment);
  return transactionDb.transaction(async (tx) => {
    // Direct ingestion calls must serialize with a sync holding the
    // cross-instance session lock.  syncBossCatalog skips this xact lock while
    // its carrier lock is held, then uses the same atomic writer below.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"boss-catalog-sync:" + brandId + ":" + environment}::text, 0)
      )
    `);
    const [authoritative] = await tx.select().from(bossBrandConfigs)
      .where(eq(bossBrandConfigs.id, configRow.id)).limit(1);
    if (!authoritative) throw new BossRepositoryError("BOSS brand configuration not found", 404);
    ensureConfigOwner(authoritative, brandId, environment);
    return persistBossCatalogSnapshot(tx, {
      brandId, environment, externalBrandId, offerings, freshnessMs,
      options: snapshotOptions,
      configRow: authoritative,
    });
  });
}

interface CatalogSnapshotWriteInput {
  brandId: string;
  environment: BossEnvironment;
  externalBrandId: string;
  offerings: CatalogOfferingInput[];
  freshnessMs: number;
  options: { fullSnapshot: boolean; contentVersion: string };
  configRow: BossBrandConfig;
}

export interface CollectedBossCatalog {
  brandId: string;
  offerings: CatalogOfferingInput[];
  fullSnapshot: boolean;
  contentVersion: string;
}

/** Full snapshots are the only upstream response allowed to retire rows. */
export function planBossCatalogRemovals(
  existingOfferingIds: readonly string[],
  observedOfferingIds: readonly string[],
  fullSnapshot: boolean,
): string[] {
  if (!fullSnapshot) return [];
  const observed = new Set(observedOfferingIds);
  return [...new Set(existingOfferingIds)].filter((id) => !observed.has(id));
}

/**
 * Collect only the cursor-based catalog contract represented by the BOSS
 * integration contract.  No arbitrary provider URL/path is followed.
 * Keeping this network-independent makes pagination and version consistency
 * testable without a live BOSS tenant.
 */
export async function collectBossCatalogPages(
  initialPath: string,
  expectedBrandId: string,
  requestPage: (path: string) => Promise<unknown>,
  maxPages = 25,
): Promise<CollectedBossCatalog> {
  const offerings: CatalogOfferingInput[] = [];
  let requestPath = initialPath;
  let fullSnapshot: boolean | undefined;
  let contentVersion: string | undefined;
  const seenCursors = new Set<string>();
  const boundedMaxPages = Math.max(1, Math.min(Number(maxPages) || 25, 100));
  for (let page = 0; page < boundedMaxPages; page++) {
    const catalog = bossCatalogSyncResponseSchema.parse(await requestPage(requestPath));
    if (catalog.brandId !== expectedBrandId) {
      throw new BossRepositoryError("BOSS catalog response brand mismatch", 502);
    }
    if (fullSnapshot !== undefined && fullSnapshot !== catalog.fullSnapshot) {
      throw new BossRepositoryError("BOSS catalog snapshot semantics changed during pagination", 502);
    }
    if (contentVersion !== undefined && contentVersion !== catalog.contentVersion) {
      throw new BossRepositoryError("BOSS catalog content version changed during pagination", 502);
    }
    fullSnapshot = catalog.fullSnapshot;
    contentVersion = catalog.contentVersion;
    offerings.push(...catalog.offerings);
    if (offerings.length > 10_000) {
      throw new BossRepositoryError("BOSS catalog exceeded the safe item limit", 502);
    }
    if (!catalog.nextCursor) {
      const ids = new Set<string>();
      for (const offering of offerings) {
        if (ids.has(offering.id)) {
          throw new BossRepositoryError(`BOSS catalog contains duplicate offering ${offering.id}`, 502);
        }
        ids.add(offering.id);
      }
      // The schema requires these fields; the guards make the invariant
      // explicit to callers and protect this helper if the schema changes.
      if (fullSnapshot === undefined || contentVersion === undefined) {
        throw new BossRepositoryError("BOSS catalog page omitted required snapshot metadata", 502);
      }
      return { brandId: catalog.brandId, offerings, fullSnapshot, contentVersion };
    }
    if (seenCursors.has(catalog.nextCursor)) {
      throw new BossRepositoryError("BOSS catalog pagination loop detected", 502);
    }
    seenCursors.add(catalog.nextCursor);
    const separator = initialPath.includes("?") ? "&" : "?";
    requestPath = `${initialPath}${separator}cursor=${encodeURIComponent(catalog.nextCursor)}`;
  }
  throw new BossRepositoryError("BOSS catalog exceeded the safe page limit", 502);
}

/**
 * Persist a complete, verified upstream response in one transaction.  The
 * caller either owns the cross-instance sync lock (the network sync path) or
 * holds the matching transaction advisory lock (direct ingestion/tests).
 */
async function persistBossCatalogSnapshot(tx: any, input: CatalogSnapshotWriteInput) {
  const {
    brandId, environment, externalBrandId, offerings, freshnessMs, options, configRow,
  } = input;
  if (!configRow.catalogSyncEnabled) throw new BossRepositoryError("Catalog sync is disabled", 403);
  if (configRow.externalBrandId !== externalBrandId) {
    throw new BossRepositoryError("Catalog external brand does not match configured brand", 403);
  }
  assertBossReadAllowed(toBossConfig(configRow));
  const now = new Date();
  const freshUntil = new Date(now.getTime() + Math.max(60_000, Math.min(freshnessMs, 24 * 60 * 60_000)));
  let changed = 0;
  let unchanged = 0;
  const observedIds = new Set(offerings.map((offering) => offering.id));
  for (const offering of offerings) {
    const safeRaw = redactBossValue(offering) as JsonObject;
    const contentHash = createHash("sha256").update(JSON.stringify(safeRaw)).digest("hex");
    const sourceUpdatedAt = offering.sourceUpdatedAt ? new Date(offering.sourceUpdatedAt) : null;
    if (sourceUpdatedAt && !Number.isFinite(sourceUpdatedAt.getTime())) {
      throw new BossRepositoryError(`BOSS catalog offering ${offering.id} has an invalid source timestamp`, 502);
    }
    const [previous] = await tx.select({
      contentHash: bossCatalogOfferings.contentHash,
      sourceState: bossCatalogOfferings.sourceState,
      lifecycleStatus: bossCatalogOfferings.lifecycleStatus,
      version: bossCatalogOfferings.version,
    }).from(bossCatalogOfferings).where(and(
      eq(bossCatalogOfferings.brandId, brandId),
      eq(bossCatalogOfferings.environment, environment),
      eq(bossCatalogOfferings.externalOfferingId, offering.id),
    )).limit(1);
    await tx.insert(bossCatalogOfferings).values({
      brandId,
      environment,
      externalOfferingId: offering.id,
      code: offering.code,
      name: offering.name,
      description: offering.description ?? null,
      offeringType: offering.offeringType ?? "service",
      lifecycleStatus: offering.lifecycleStatus,
      sourceState: "live",
      version: offering.version ?? null,
      rawPayload: safeRaw,
      sourceUpdatedAt,
      syncedAt: now,
      freshUntil,
      contentHash,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [bossCatalogOfferings.brandId, bossCatalogOfferings.environment, bossCatalogOfferings.externalOfferingId],
      set: {
        code: offering.code,
        name: offering.name,
        description: offering.description ?? null,
        offeringType: offering.offeringType ?? "service",
        lifecycleStatus: offering.lifecycleStatus,
        sourceState: "live",
        version: offering.version ?? null,
        rawPayload: safeRaw,
        sourceUpdatedAt,
        syncedAt: now,
        freshUntil,
        contentHash,
        updatedAt: now,
      },
    });
    const [row] = await tx.select().from(bossCatalogOfferings).where(and(
      eq(bossCatalogOfferings.brandId, brandId),
      eq(bossCatalogOfferings.environment, environment),
      eq(bossCatalogOfferings.externalOfferingId, offering.id),
    )).limit(1);
    if (!row) throw new BossRepositoryError("Catalog offering write could not be verified", 503);
    if (previous?.contentHash === contentHash && previous.sourceState === "live" &&
      previous.lifecycleStatus === offering.lifecycleStatus && previous.version === (offering.version ?? null)) {
      unchanged += 1;
    } else {
      changed += 1;
    }
    // An omitted characteristics member is not interpreted as "empty" because
    // that would destroy a last-good component on a partial upstream response.
    if (offering.characteristics !== undefined) {
      await tx.delete(bossCatalogOfferingCharacteristics)
        .where(eq(bossCatalogOfferingCharacteristics.offeringId, row.id));
      for (const [index, characteristic] of offering.characteristics.entries()) {
        await tx.insert(bossCatalogOfferingCharacteristics).values({
          offeringId: row.id,
          name: characteristic.name,
          valueType: characteristic.valueType ?? typeof characteristic.value,
          value: redactBossValue(characteristic.value ?? null),
          unit: characteristic.unit ?? null,
          isRequired: characteristic.isRequired ?? false,
          sortOrder: index,
          sourceUpdatedAt,
          syncedAt: now,
          updatedAt: now,
        });
      }
    }
  }
  let removed = 0;
  if (options.fullSnapshot) {
    const existing: Array<{ id: string; externalOfferingId: string }> = await tx.select({
      id: bossCatalogOfferings.id,
      externalOfferingId: bossCatalogOfferings.externalOfferingId,
    }).from(bossCatalogOfferings).where(and(
      eq(bossCatalogOfferings.brandId, brandId),
      eq(bossCatalogOfferings.environment, environment),
      eq(bossCatalogOfferings.sourceState, "live"),
    ));
    const missingIdsByExternalId = planBossCatalogRemovals(
      existing.map((row) => row.externalOfferingId),
      [...observedIds],
      options.fullSnapshot,
    );
    const missing = existing.filter((row) => missingIdsByExternalId.includes(row.externalOfferingId));
    removed = missing.length;
    if (missing.length) {
      const missingIds = missing.map((row) => row.id);
      await tx.update(bossCatalogOfferings).set({
        sourceState: "stale", lifecycleStatus: "retired", freshUntil: now, updatedAt: now,
      }).where(inArray(bossCatalogOfferings.id, missingIds));
      await tx.update(catalogExternalBindings).set({
        status: "stale", effectiveTo: now,
        metadata: sql`${catalogExternalBindings.metadata} || ${JSON.stringify({
          removalReason: "absent_from_verified_full_snapshot",
          removedAt: now.toISOString(),
        })}::jsonb`,
      }).where(and(
        eq(catalogExternalBindings.brandId, brandId),
        eq(catalogExternalBindings.environment, environment),
        eq(catalogExternalBindings.target, "boss"),
        inArray(catalogExternalBindings.externalTemplateId, missing.map((row) => row.externalOfferingId)),
        eq(catalogExternalBindings.status, "active"),
      ));
    }
  }
  await tx.update(bossCatalogOfferings).set({ sourceState: "stale", updatedAt: now })
    .where(and(
      eq(bossCatalogOfferings.brandId, brandId),
      eq(bossCatalogOfferings.environment, environment),
      or(isNull(bossCatalogOfferings.freshUntil), lte(bossCatalogOfferings.freshUntil, now)),
      eq(bossCatalogOfferings.sourceState, "live"),
    ));
  await tx.update(bossBrandConfigs).set({
    lastCatalogSyncAt: now,
    updatedAt: now,
    config: sql`(${bossBrandConfigs.config}
      - 'catalogLastFailureAt'
      - 'catalogLastFailureCode') || jsonb_build_object(
      'catalogContentVersion', ${options.contentVersion},
      'catalogFullSnapshot', ${options.fullSnapshot},
      'catalogLastChanged', ${changed},
      'catalogLastRemoved', ${removed}
    )`,
  }).where(eq(bossBrandConfigs.id, configRow.id));
  return {
    ingested: offerings.length, changed, unchanged, removed,
    fullSnapshot: options.fullSnapshot,
    contentVersion: options.contentVersion,
    freshUntil: freshUntil.toISOString(),
  };
}

export async function syncBossCatalog(brandId: string, environment: BossEnvironment) {
  const row = await requireBrandConfig(brandId, environment);
  if (!row.catalogSyncEnabled) throw new BossRepositoryError("Catalog sync is disabled", 403);
  const config = toBossConfig(row);
  assertBossReadAllowed(config);
  const stored = row.config as JsonObject;
  const path = typeof stored.catalogPath === "string" ? stored.catalogPath : "/v1/catalog/offerings";
  const lockClient = await carrierLockPool.connect();
  const lockKey = `boss-catalog-sync:${brandId}:${environment}`;
  let locked = false;
  try {
    const claim = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) AS locked",
      [lockKey],
    );
    locked = claim.rows[0]?.locked === true;
    if (!locked) throw new BossRepositoryError("A catalog sync is already running for this brand/environment", 409);
    const client = new BossGatewayClient(config);
    const maxPages = Math.max(1, Math.min(Number(stored.catalogMaxPages) || 25, 100));
    const catalog = await collectBossCatalogPages(
      path,
      row.externalBrandId!,
      async (requestPath) => (await client.request<unknown>("GET", requestPath)).data,
      maxPages,
    );
    // The session lock is held while the atomic transaction commits.  The
    // transaction writer deliberately does not take a second advisory lock,
    // which would deadlock against this connection's session lock.
    return transactionDb.transaction(async (tx) => {
      const [authoritative] = await tx.select().from(bossBrandConfigs)
        .where(eq(bossBrandConfigs.id, row.id)).limit(1);
      if (!authoritative) throw new BossRepositoryError("BOSS brand configuration not found", 404);
      ensureConfigOwner(authoritative, brandId, environment);
      return persistBossCatalogSnapshot(tx, {
        brandId,
        environment,
        externalBrandId: catalog.brandId,
        offerings: catalog.offerings,
        freshnessMs: 60 * 60_000,
        options: {
          fullSnapshot: catalog.fullSnapshot,
          contentVersion: catalog.contentVersion,
        },
        configRow: authoritative,
      });
    });
  } catch (error) {
    // Preserve the last-good mirror during outages. Readiness expires naturally
    // at freshUntil; a transient upstream failure must not invent removals.
    // A second scheduler/worker losing the advisory lock is ordinary
    // contention, not an upstream outage.  Do not make diagnostics report a
    // catalog failure for a sync that never attempted a request.
    if (locked) {
      const failureCode = error instanceof BossGatewayError
        ? `BOSS_${error.kind.toUpperCase()}`
        : error instanceof BossRepositoryError
          ? `CATALOG_SYNC_${error.status}`
          : "CATALOG_SYNC_FAILED";
      await transactionDb.update(bossBrandConfigs).set({
        updatedAt: new Date(),
        config: sql`${bossBrandConfigs.config} || jsonb_build_object(
          'catalogLastFailureAt', ${new Date().toISOString()},
          'catalogLastFailureCode', ${failureCode}
        )`,
      }).where(eq(bossBrandConfigs.id, row.id)).catch(() => undefined);
    }
    throw error;
  } finally {
    if (locked) {
      try { await lockClient.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))", [lockKey]); }
      catch { /* connection release also drops the session lock */ }
    }
    lockClient.release();
  }
}

export async function listBossCatalogOfferings(input: {
  brandId: string; environment: BossEnvironment; limit?: number; offset?: number;
}) {
  await requireBrandConfig(input.brandId, input.environment);
  const limit = Math.max(1, Math.min(input.limit ?? 100, 200));
  const offset = Math.max(0, input.offset ?? 0);
  const items = await transactionDb.select({
    id: bossCatalogOfferings.id,
    externalOfferingId: bossCatalogOfferings.externalOfferingId,
    code: bossCatalogOfferings.code,
    name: bossCatalogOfferings.name,
    description: bossCatalogOfferings.description,
    offeringType: bossCatalogOfferings.offeringType,
    lifecycleStatus: bossCatalogOfferings.lifecycleStatus,
    sourceState: bossCatalogOfferings.sourceState,
    version: bossCatalogOfferings.version,
    serviceProfileId: bossCatalogOfferings.serviceProfileId,
    sourceUpdatedAt: bossCatalogOfferings.sourceUpdatedAt,
    syncedAt: bossCatalogOfferings.syncedAt,
    freshUntil: bossCatalogOfferings.freshUntil,
    contentHash: bossCatalogOfferings.contentHash,
  }).from(bossCatalogOfferings).where(and(
    eq(bossCatalogOfferings.brandId, input.brandId),
    eq(bossCatalogOfferings.environment, input.environment),
  )).orderBy(asc(bossCatalogOfferings.code)).limit(limit).offset(offset);
  const [{ total }] = await transactionDb.select({ total: count() }).from(bossCatalogOfferings).where(and(
    eq(bossCatalogOfferings.brandId, input.brandId),
    eq(bossCatalogOfferings.environment, input.environment),
  ));
  return { brandId: input.brandId, environment: input.environment, items, page: { limit, offset, total } };
}

/** Explicitly binds an existing app profile to one live BOSS offering mirror. */
export async function mapServiceProfileToBossOffering(input: {
  brandId: string;
  environment: BossEnvironment;
  offeringId: string;
  serviceProfileId: string;
  /** The exact validated technical revision selected by the operator. */
  technicalRevisionId?: string;
  database?: any;
}): Promise<typeof bossCatalogOfferings.$inferSelect> {
  if (!input.database) {
    return transactionDb.transaction((tx) =>
      mapServiceProfileToBossOffering({ ...input, database: tx }));
  }
  const db = input.database;
  // Every mapping caller must acquire the offering and profile locks in the
  // same order.  Locking only by profile allowed two operators to race on one
  // offering and leave both profiles looking mapped.
  const mappingLockKeys = [
    `catalog-boss-offering:${input.brandId}:${input.environment}:${input.offeringId}`,
    `catalog-boss-profile:${input.serviceProfileId}`,
  ].sort();
  for (const lockKey of mappingLockKeys) {
    await db.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))
    `);
  }
  if (!input.technicalRevisionId) {
    throw new BossRepositoryError("An explicit technical revision is required for a BOSS mapping", 400);
  }
  const [profile] = await db.select().from(serviceProfiles)
    .where(eq(serviceProfiles.id, input.serviceProfileId)).limit(1);
  if (!profile || profile.isActive === false) throw new BossRepositoryError("Active local service profile not found", 404);
  const [offering] = await db.select().from(bossCatalogOfferings).where(and(
    eq(bossCatalogOfferings.id, input.offeringId),
    eq(bossCatalogOfferings.brandId, input.brandId),
    eq(bossCatalogOfferings.environment, input.environment),
  )).limit(1);
  if (!offering || offering.sourceState !== "live" || offering.lifecycleStatus !== "active" ||
    !offering.freshUntil || offering.freshUntil <= new Date()) {
    throw new BossRepositoryError("Offering is not live, fresh, active, or owned by this brand/environment", 409);
  }
  if (offering.serviceProfileId && offering.serviceProfileId !== input.serviceProfileId) {
    throw new BossRepositoryError(
      "BOSS offering is already owned by another service profile; retire the existing mapping first",
      409,
    );
  }
  if (!offering.version) {
    throw new BossRepositoryError("BOSS offering has no authoritative content version", 409);
  }
  const characteristics = await db.select().from(bossCatalogOfferingCharacteristics)
    .where(eq(bossCatalogOfferingCharacteristics.offeringId, offering.id))
    .orderBy(asc(bossCatalogOfferingCharacteristics.sortOrder));
  const configuration = {
    offeringType: offering.offeringType,
    characteristics: Object.fromEntries(characteristics.map((characteristic: any) => [
      characteristic.name,
      {
        valueType: characteristic.valueType,
        value: characteristic.value,
        unit: characteristic.unit,
        required: characteristic.isRequired,
      },
    ])),
  };
  const [technicalTemplate] = await db.select({
    id: catalogTechnicalTemplates.id,
    lifecycleStatus: catalogTechnicalTemplates.lifecycleStatus,
  })
    .from(catalogTechnicalTemplates)
    .where(eq(catalogTechnicalTemplates.legacyServiceProfileId, input.serviceProfileId))
    .limit(1);
  if (!technicalTemplate || technicalTemplate.lifecycleStatus !== "active") {
    throw new BossRepositoryError("Canonical technical revision is missing for this service profile", 409);
  }
  const [selected] = await db.select().from(catalogTechnicalTemplateRevisions)
    .where(and(
      eq(catalogTechnicalTemplateRevisions.id, input.technicalRevisionId),
      eq(catalogTechnicalTemplateRevisions.templateId, technicalTemplate.id),
    ))
    .limit(1);
  if (!selected || selected.lifecycleStatus !== "active" || selected.effectiveTo ||
    selected.effectiveFrom > new Date() || !selected.definitionSealedAt) {
    throw new BossRepositoryError("Selected technical revision must be current, active, and validated", 409);
  }
  const [successor] = await db.select({ id: catalogTechnicalTemplateRevisions.id })
    .from(catalogTechnicalTemplateRevisions)
    .where(eq(catalogTechnicalTemplateRevisions.supersedesRevisionId, selected.id))
    .limit(1);
  if (successor) {
    throw new BossRepositoryError("Superseded technical revisions cannot receive a BOSS mapping", 409);
  }
  const selectedSnapshot = safeJsonObject(selected.snapshot);
  const selectedServiceProfile = safeJsonObject(selectedSnapshot.serviceProfile);
  if (selectedServiceProfile.legacyServiceProfileId !== profile.id) {
    throw new BossRepositoryError("Selected technical revision does not belong to this service profile", 409);
  }
  // An active BOSS binding is an ownership claim on the offering.  Do not
  // rewrite the offering to a new profile/revision while its previous
  // canonical binding remains active; an operator must retire that binding
  // first so the old mapping remains available in history.
  const activeBossBindings: Array<{
    id: string;
    technicalRevisionId: string;
    serviceProfileId: string | null;
  }> = await db.select({
    id: catalogExternalBindings.id,
    technicalRevisionId: catalogExternalBindings.technicalRevisionId,
    serviceProfileId: catalogTechnicalTemplates.legacyServiceProfileId,
  }).from(catalogExternalBindings)
    .innerJoin(
      catalogTechnicalTemplateRevisions,
      eq(catalogExternalBindings.technicalRevisionId, catalogTechnicalTemplateRevisions.id),
    )
    .innerJoin(
      catalogTechnicalTemplates,
      eq(catalogTechnicalTemplateRevisions.templateId, catalogTechnicalTemplates.id),
    )
    .where(and(
      eq(catalogExternalBindings.brandId, input.brandId),
      eq(catalogExternalBindings.environment, input.environment),
      eq(catalogExternalBindings.target, "boss"),
      eq(catalogExternalBindings.externalTemplateId, offering.externalOfferingId),
      eq(catalogExternalBindings.status, "active"),
      isNull(catalogExternalBindings.effectiveTo),
    ));
  if (activeBossBindings.length) {
    const conflict = activeBossBindings.find((binding) =>
      binding.serviceProfileId !== input.serviceProfileId ||
      binding.technicalRevisionId !== input.technicalRevisionId,
    ) ?? activeBossBindings[0];
    throw new BossRepositoryError(
      conflict.serviceProfileId !== input.serviceProfileId
        ? "BOSS offering is already actively mapped to another service profile; retire the existing binding first"
        : "BOSS offering is already actively mapped to another technical revision; retire the existing binding first",
      409,
    );
  }
  const [latest] = await db.select({ revision: catalogTechnicalTemplateRevisions.revision })
    .from(catalogTechnicalTemplateRevisions)
    .where(eq(catalogTechnicalTemplateRevisions.templateId, technicalTemplate.id))
    .orderBy(desc(catalogTechnicalTemplateRevisions.revision))
    .limit(1);
  const selectedComponents = await db.select().from(catalogTechnicalComponents)
    .where(eq(catalogTechnicalComponents.technicalRevisionId, selected.id));
  const selectedSettings = await db.select().from(catalogSettingTargets)
    .where(eq(catalogSettingTargets.technicalRevisionId, selected.id));
  const selectedComponentSnapshot = safeJsonObject(selectedSnapshot.components);
  for (const component of selectedComponents) {
    if (component.componentKey !== "boss") {
      selectedComponentSnapshot[component.componentKey] = component.configuration;
    }
  }
  const technicalSnapshot = {
    // Keep the immutable selected revision as the source of truth.  In
    // particular, do not rebuild it from the mutable profile row and lose
    // OCS/HSS/network component intent.
    ...selectedSnapshot,
    sourceTechnicalRevisionId: selected.id,
    sourceTechnicalRevision: selected.revision,
    serviceProfile: selectedServiceProfile,
    components: { ...selectedComponentSnapshot, boss: configuration },
  };
  const technicalHash = createHash("sha256")
    .update(JSON.stringify(technicalSnapshot))
    .digest("hex");
  await db.update(bossCatalogOfferings).set({
    serviceProfileId: input.serviceProfileId, updatedAt: new Date(),
  }).where(eq(bossCatalogOfferings.id, offering.id));
  let technicalRevisionCreated = false;
  let [technical] = await db.select().from(catalogTechnicalTemplateRevisions)
    .where(and(
      eq(catalogTechnicalTemplateRevisions.templateId, technicalTemplate.id),
      eq(catalogTechnicalTemplateRevisions.contentHash, technicalHash),
    )).limit(1);
  if (!technical) {
    await db.insert(catalogTechnicalTemplateRevisions).values({
      id: randomUUID(),
      templateId: technicalTemplate.id,
      revision: (latest?.revision ?? 0) + 1,
      snapshot: technicalSnapshot,
      contentHash: technicalHash,
      lifecycleStatus: "active",
      supersedesRevisionId: selected.id,
    });
    technicalRevisionCreated = true;
    [technical] = await db.select().from(catalogTechnicalTemplateRevisions)
      .where(and(
        eq(catalogTechnicalTemplateRevisions.templateId, technicalTemplate.id),
        eq(catalogTechnicalTemplateRevisions.contentHash, technicalHash),
      )).limit(1);
  }
  if (!technical) {
    throw new BossRepositoryError("Canonical technical revision write could not be verified", 503);
  }
  const bindingMetadata = {
    bossCatalogOfferingId: offering.id,
    source: "explicit_mapping",
    sourceTechnicalRevisionId: selected.id,
    sourceTechnicalRevision: selected.revision,
  };
  await db.insert(catalogExternalBindings).values({
    technicalRevisionId: technical.id,
    brandId: input.brandId,
    environment: input.environment,
    target: "boss",
    externalTemplateId: offering.externalOfferingId,
    externalVersion: offering.version,
    status: "active",
    metadata: bindingMetadata,
  }).onConflictDoUpdate({
    target: [
      catalogExternalBindings.technicalRevisionId,
      catalogExternalBindings.brandId,
      catalogExternalBindings.environment,
      catalogExternalBindings.target,
      catalogExternalBindings.externalTemplateId,
    ],
    set: {
      externalVersion: offering.version,
      status: "active",
      effectiveTo: null,
      metadata: bindingMetadata,
    },
  });
  const [binding] = await db.select({ id: catalogExternalBindings.id })
    .from(catalogExternalBindings)
    .where(and(
      eq(catalogExternalBindings.technicalRevisionId, technical.id),
      eq(catalogExternalBindings.brandId, input.brandId),
      eq(catalogExternalBindings.environment, input.environment),
      eq(catalogExternalBindings.target, "boss"),
      eq(catalogExternalBindings.externalTemplateId, offering.externalOfferingId),
    )).limit(1);
  if (!binding) {
    throw new BossRepositoryError("Canonical external binding write could not be verified", 503);
  }
  const componentKey = "boss";
  if (technicalRevisionCreated) {
    if (selected) {
      for (const component of selectedComponents.filter(
        (item: typeof catalogTechnicalComponents.$inferSelect) => item.componentKey !== componentKey,
      )) {
        await db.insert(catalogTechnicalComponents).values({
          technicalRevisionId: technical.id,
          componentKey: component.componentKey,
          configuration: component.configuration,
          ownerTarget: component.ownerTarget,
          deliveryMode: component.deliveryMode,
          externalBindingId: null,
          contentHash: component.contentHash,
        });
      }
      for (const setting of selectedSettings.filter(
        (item: typeof catalogSettingTargets.$inferSelect) => item.ownerTarget !== "boss",
      )) {
        await db.insert(catalogSettingTargets).values({
          technicalRevisionId: technical.id,
          settingKey: setting.settingKey,
          ownerTarget: setting.ownerTarget,
          deliveryMode: setting.deliveryMode,
          required: setting.required,
        });
      }
    }
    await db.insert(catalogTechnicalComponents).values({
      technicalRevisionId: technical.id,
      componentKey,
      configuration,
      ownerTarget: "boss",
      deliveryMode: "boss_characteristic",
      externalBindingId: null,
      contentHash: createHash("sha256").update(JSON.stringify(configuration)).digest("hex"),
    });
    for (const characteristic of characteristics) {
      await db.insert(catalogSettingTargets).values({
        technicalRevisionId: technical.id,
        settingKey: `${componentKey}.${characteristic.name}`,
        ownerTarget: "boss",
        deliveryMode: "boss_characteristic",
        required: characteristic.isRequired,
      });
    }
    await db.update(catalogTechnicalTemplateRevisions).set({
      definitionSealedAt: new Date(),
    }).where(eq(catalogTechnicalTemplateRevisions.id, technical.id));
  }
  const [mapped] = await db.select().from(bossCatalogOfferings)
    .where(eq(bossCatalogOfferings.id, offering.id)).limit(1);
  if (!mapped) throw new BossRepositoryError("Offering mapping write could not be verified", 503);
  return mapped;
}

function enabled(snapshot: JsonObject, key: string): boolean {
  const services = Array.isArray(snapshot.enabledServices) ? snapshot.enabledServices.map(String) : [];
  return services.some((value) => value.toLowerCase() === key.toLowerCase());
}

function countryCode(value: unknown): string {
  const country = String(value ?? "").toUpperCase();
  if (/^[A-Z]{2}$/.test(country)) return country;
  if (country === "USA" || country === "UNITED STATES") return "US";
  if (country === "MEXICO") return "MX";
  if (country === "CANADA") return "CA";
  throw new BossRepositoryError("Assigned profile does not contain a supported ISO country", 409);
}

function canonicalContact(contact: ProfileOrderContext["contact"]): JsonObject {
  return {
    city: contact.city ?? null,
    stateOrProvince: contact.stateOrProvince ?? null,
    postCode: contact.postCode ?? null,
    street1: contact.street1 ?? null,
    street2: contact.street2 ?? null,
  };
}

function contactHash(contact: ProfileOrderContext["contact"]): string {
  return createHash("sha256").update(JSON.stringify(canonicalContact(contact))).digest("hex");
}

function canonicalResources(resources: ProfileOrderContext["supportingResources"] = []) {
  return [...resources].sort((left, right) =>
    `${left.name}\0${left.id}\0${left.status}`.localeCompare(`${right.name}\0${right.id}\0${right.status}`));
}

export interface CreateStagingLineInput {
  brandId: string;
  userId: string;
  requestedByUserId: string;
  idempotencyKey: string;
  contact: ProfileOrderContext["contact"];
  supportingResources?: ProfileOrderContext["supportingResources"];
}

export interface SubmitTesterNetworkBetaActionInput {
  brandId: string;
  userId: string;
  requestedByUserId: string;
  idempotencyKey: string;
  operation: "suspend" | "resume";
  cohort: "direct_tester" | "staff_preview";
}

/**
 * Submit the deliberately small Tester beta mutation. This is kept beside the
 * other BOSS writers rather than letting the subscriber route manufacture an
 * order: target ownership, normalized TMF641 payload, durable acknowledgement,
 * and ambiguous submission handling must remain identical to provisioning.
 */
export async function submitTesterNetworkBetaAction(input: SubmitTesterNetworkBetaActionInput) {
  const environment: BossEnvironment = "staging";
  const configRow = await requireBrandConfig(input.brandId, environment);
  const capability = deriveBossCapabilities(toBossConfig(configRow));
  if (!capability.writes || !configRow.orderSubmissionEnabled) {
    throw new BossRepositoryError("BOSS staging writes are not enabled", 403);
  }
  if (!["suspend", "resume"].includes(input.operation)) {
    throw new BossRepositoryError("Tester operation is not allowlisted", 400);
  }

  // The external service identity is only read from the caller's own confirmed
  // order in this tenant. BOSS callbacks persist service.id in the sanitized
  // itemStates response summary; an order-item id is not a service id and must
  // never be used as the target. The identity is never copied into subscriber
  // responses or activity metadata.
  const candidates = await db.select({
    orderId: bossServiceOrders.id,
    orderType: bossServiceOrders.orderType,
    requestedState: bossServiceOrders.requestedState,
    requestedCharacteristics: bossServiceOrders.requestedCharacteristics,
    responsePayload: bossServiceOrders.responsePayload,
    completedAt: bossServiceOrders.completedAt,
    lastPolledAt: bossServiceOrders.lastPolledAt,
  }).from(bossServiceOrders)
    .where(and(
      eq(bossServiceOrders.brandId, input.brandId),
      eq(bossServiceOrders.environment, environment),
      eq(bossServiceOrders.userId, input.userId),
      eq(bossServiceOrders.status, "confirmed"),
    ))
    .orderBy(desc(bossServiceOrders.updatedAt))
    .limit(20);
  const observed = candidates.flatMap((candidate) => {
      const response = candidate.responsePayload as JsonObject;
      const itemStates = Array.isArray(response.itemStates) ? response.itemStates : [];
      return itemStates
        .map((item) => item && typeof item === "object" && !Array.isArray(item)
          ? (item as JsonObject).serviceId
          : null)
        .filter((serviceId): serviceId is string =>
          typeof serviceId === "string" && serviceId.trim().length > 0)
        .map((serviceId) => ({ ...candidate, serviceId }));
    });
  const serviceIds = [...new Set(observed.map((candidate) => candidate.serviceId))];
  if (serviceIds.length !== 1) {
    throw new BossRepositoryError(
      serviceIds.length
        ? "Tester actions are unavailable while multiple BOSS services are assigned"
        : "No confirmed BOSS service is available for this subscriber",
      409,
    );
  }
  const target = observed.find((candidate) => candidate.serviceId === serviceIds[0])!;
  const targetCharacteristics = target.requestedCharacteristics as JsonObject;
  const profileSnapshot = targetCharacteristics.profileSnapshot as JsonObject | undefined;
  const targetCountry = profileSnapshot?.country ?? (configRow.config as JsonObject)?.country;
  const targetRequestedState = target.requestedState as JsonObject;
  const targetLifecycleState =
    typeof targetRequestedState.lifecycleState === "string"
      ? targetRequestedState.lifecycleState
      : target.orderType === "CREATE_LINE"
        ? "active"
        : targetCharacteristics.operation === "suspend"
          ? "suspended"
          : targetCharacteristics.operation === "resume"
            ? "active"
            : null;
  const betaDocument = (configRow.config as JsonObject)?.testerNetworkBeta as JsonObject | undefined;
  const freshnessSeconds = typeof betaDocument?.freshnessSeconds === "number"
    ? Math.max(60, Math.min(86_400, betaDocument.freshnessSeconds))
    : 900;
  const observedAt = target.lastPolledAt ?? target.completedAt;
  if (!observedAt || Date.now() - observedAt.getTime() > freshnessSeconds * 1_000) {
    throw new BossRepositoryError("The confirmed BOSS service state is stale; refresh it before testing", 409);
  }
  const requiredState = input.operation === "suspend" ? "active" : "suspended";
  if (targetLifecycleState !== requiredState) {
    throw new BossRepositoryError(
      `The last confirmed BOSS state does not allow ${input.operation}`,
      409,
    );
  }

  const orderType = input.operation === "suspend" ? "SUSPEND" : "RESUME";
  const transactionId = randomUUID();
  const externalId = randomUUID();
  const payload = bossServiceOrderCreateSchema.parse({
    "@type": "ServiceOrder_Create" as const,
    "@schemaLocation": "http://www.kloudville.com/extension/tmf/serviceOrder/kvs" as const,
    orderType,
    externalId,
    requestedStartDate: new Date().toISOString(),
    serviceOrderItem: [{
      action: orderType,
      service: {
         id: target.serviceId,
        serviceCharacteristic: [{ name: "testerBetaOrigin", value: true }],
      },
    }],
    externalReference: [{ externalReferenceType: "transactionId" as const, id: transactionId }],
    relatedParty: [{ id: configRow.externalBrandId! }],
    contactMedium: [{
      "@type": "ContactMedium" as const,
      "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs" as const,
      mediumType: "ADDRESS" as const,
      characteristic: { country: countryCode(targetCountry), contactType: "SHIPPING" as const },
    }],
  });
  const targetState = orderType === "SUSPEND" ? "suspended" : "active";
  const claimed = await transactionDb.transaction(async (tx) => {
    const claimKey = `${input.brandId}:${environment}:${input.userId}:tester-network-beta`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${claimKey}::text, 0))`);
    const [existing] = await tx.select().from(bossServiceOrders).where(and(
      eq(bossServiceOrders.brandId, input.brandId),
      eq(bossServiceOrders.environment, environment),
      eq(bossServiceOrders.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (existing) {
      if (existing.userId !== input.userId || existing.orderType !== orderType) {
        throw new BossRepositoryError("Idempotency key conflicts with another request", 409);
      }
      return { order: existing, replayed: true };
    }
    const [active] = await tx.select({ id: bossServiceOrders.id }).from(bossServiceOrders).where(and(
      eq(bossServiceOrders.brandId, input.brandId),
      eq(bossServiceOrders.environment, environment),
      eq(bossServiceOrders.userId, input.userId),
      inArray(bossServiceOrders.orderType, ["SUSPEND", "RESUME"]),
      inArray(bossServiceOrders.status, ["pending", "in_progress"]),
      sql`${bossServiceOrders.requestedCharacteristics}->>'betaOrigin' = 'tester_network_beta'`,
    )).limit(1);
    if (active) throw new BossRepositoryError("A tester network action is already pending", 409);
    const [inserted] = await tx.insert(bossServiceOrders).values({
      brandId: input.brandId, environment, userId: input.userId,
      requestedByUserId: input.requestedByUserId, idempotencyKey: input.idempotencyKey,
      orderType, status: "pending", correlationId: transactionId, transactionId, externalId,
      requestedCharacteristics: {
        betaOrigin: "tester_network_beta",
        operation: input.operation,
        cohort: input.cohort,
      },
      requestedState: { lifecycleState: targetState }, confirmedState: {},
      // Internal normalized order state may retain the target for safe retry;
      // subscriber responses and activity metadata never include this document.
      requestPayload: payload,
    }).returning();
    const local = inserted ?? (await tx.select().from(bossServiceOrders).where(and(
      eq(bossServiceOrders.brandId, input.brandId),
      eq(bossServiceOrders.environment, environment),
      eq(bossServiceOrders.idempotencyKey, input.idempotencyKey),
    )).limit(1))[0];
    if (!local) throw new BossRepositoryError("Order write could not be verified", 503);
    if (local.userId !== input.userId || local.orderType !== orderType || local.externalId !== externalId) {
      throw new BossRepositoryError("Concurrent order claim conflicts with this request", 409);
    }
    await tx.insert(bossServiceOrderItems).values({
      orderId: local.id, lineNumber: 1, action: orderType, status: "pending",
      characteristics: { betaOrigin: "tester_network_beta" },
    });
    await tx.insert(bossServiceOrderStatusHistory).values({
      orderId: local.id, status: "pending", source: "internal",
    });
    return { order: local, replayed: false };
  });
  if (claimed.replayed) return claimed;
  const local = claimed.order;
  try {
    // Hold the brand-config row lock through the outbound call. Admin disable
    // updates the same row, so either disable commits first and this fails
    // closed, or this already-admitted request finishes before disable returns.
    // This deliberately trades a short transaction for an authoritative
    // emergency kill switch at the mutation boundary.
    const response = await transactionDb.transaction(async (tx) => {
      const [currentConfig] = await tx.select().from(bossBrandConfigs).where(and(
        eq(bossBrandConfigs.brandId, input.brandId),
        eq(bossBrandConfigs.environment, environment),
      )).for("update").limit(1);
      if (!currentConfig || currentConfig.externalBrandId !== configRow.externalBrandId) {
        throw new BossRepositoryError("BOSS beta tenant changed before submission", 409);
      }
      const root = currentConfig.config as JsonObject;
      const beta = root.testerNetworkBeta as JsonObject | undefined;
      const operations = Array.isArray(beta?.operations) ? beta.operations : [];
      const cohorts = Array.isArray(beta?.cohorts) ? beta.cohorts : [];
      const runtimeEnvironment = process.env.BOSS_ENVIRONMENT?.trim() || "staging";
      const globalEnabled = process.env.TESTER_NETWORK_BETA_ENABLED === "1" ||
        process.env.TESTER_NETWORK_BETA_ENABLED === "true";
      const globalKilled = process.env.TESTER_NETWORK_BETA_KILL_SWITCH === "1" ||
        process.env.TESTER_NETWORK_BETA_KILL_SWITCH === "true";
      if (
        !globalEnabled ||
        globalKilled ||
        runtimeEnvironment !== "staging" ||
        beta?.enabled !== true ||
        beta?.healthy === false ||
        !operations.includes(input.operation) ||
        !cohorts.includes(input.cohort) ||
        !currentConfig.orderSubmissionEnabled ||
        !currentConfig.reconciliationEnabled ||
        !currentConfig.callbackProcessingEnabled ||
        !["staging_writes", "beta"].includes(currentConfig.rolloutStage)
      ) {
        throw new BossRepositoryError("Tester network beta was disabled before submission", 403);
      }
      const currentBossConfig = toBossConfig(currentConfig);
      assertBossWriteAllowed(currentBossConfig);
      return new BossGatewayClient(currentBossConfig).request<unknown>(
        "POST", "/v1/service-orders",
        { body: payload, idempotent: true, idempotencyKey: input.idempotencyKey, correlationId: transactionId },
      );
    });
    const external = bossServiceOrderSchema.parse(response.data);
    const mapped = mapBossOrderState(external.state);
    await db.update(bossServiceOrders).set({
      status: mapped, externalOrderId: external.id,
      responsePayload: { state: external.state, orderType: external.orderType ?? orderType },
      submittedAt: new Date(), nextPollAt: new Date(Date.now() + nextPollDelayMs(0)),
      failureCode: null, failureMessage: null, completedAt: null, updatedAt: new Date(),
    }).where(eq(bossServiceOrders.id, local.id));
    await db.insert(bossServiceOrderExternalRefs).values({
      orderId: local.id, provider: "boss", referenceType: "order", externalId: external.id,
    }).onConflictDoNothing();
    const [updated] = await db.select().from(bossServiceOrders).where(eq(bossServiceOrders.id, local.id)).limit(1);
    if (!updated) throw new BossRepositoryError("Order acknowledgement write could not be verified", 503);
    return { order: updated, replayed: false };
  } catch (error) {
    const definitive =
      (error instanceof BossGatewayError &&
        error.status >= 400 && error.status < 500 && error.status !== 429 && !error.retryable) ||
      (error instanceof BossRepositoryError && error.status >= 400 && error.status < 500);
    await db.update(bossServiceOrders).set(definitive
      ? { status: "failed", failureCode: "SUBMISSION_REJECTED", failureMessage: safeMessage(error), completedAt: new Date(), updatedAt: new Date() }
      : {
          status: "pending",
          failureCode: "SUBMISSION_UNKNOWN",
          failureMessage: safeMessage(error),
          completedAt: null,
          nextPollAt: new Date(Date.now() + nextPollDelayMs(0)),
          updatedAt: new Date(),
        },
    ).where(eq(bossServiceOrders.id, local.id));
    await db.insert(bossServiceOrderStatusHistory).values({
      orderId: local.id, status: definitive ? "failed" : "pending",
      source: definitive ? "submission" : "submission_unknown", message: safeMessage(error),
    });
    throw error;
  }
}

export async function createStagingLineOrder(input: CreateStagingLineInput) {
  const environment: BossEnvironment = "staging";
  const configRow = await requireBrandConfig(input.brandId, environment);
  const [assignment] = await transactionDb.select().from(userServiceTemplateAssignments)
    .where(eq(userServiceTemplateAssignments.userId, input.userId)).limit(1);
  if (!assignment) throw new BossRepositoryError("Subscriber has no saved service-profile assignment", 409);
  const allowed = await transactionDb.select({ id: brandServiceProfiles.id }).from(brandServiceProfiles)
    .where(and(
      eq(brandServiceProfiles.brandId, input.brandId),
      eq(brandServiceProfiles.serviceProfileId, assignment.serviceProfileId),
    )).limit(1);
  if (!allowed.length) throw new BossRepositoryError("Assigned profile is not allowed for this brand", 403);
  if (!assignment.externalTemplateId) {
    throw new BossRepositoryError("Saved assignment has no BOSS offering reference", 409);
  }
  const [offering] = await transactionDb.select().from(bossCatalogOfferings).where(and(
    eq(bossCatalogOfferings.brandId, input.brandId),
    eq(bossCatalogOfferings.environment, environment),
    eq(bossCatalogOfferings.externalOfferingId, assignment.externalTemplateId),
    eq(bossCatalogOfferings.serviceProfileId, assignment.serviceProfileId),
    eq(bossCatalogOfferings.sourceState, "live"),
  )).limit(1);
  if (!offering || offering.lifecycleStatus !== "active" || !offering.freshUntil ||
    offering.freshUntil <= new Date() || !assignment.templateVersion ||
    assignment.templateVersion !== offering.version) {
    throw new BossRepositoryError("Saved assignment does not have a live, fresh BOSS offering mapping", 409);
  }
  const requestedResources = canonicalResources(input.supportingResources);
  const requestedContactHash = contactHash(input.contact);
  const ownedHoldIds: string[] = [];
  for (const reference of requestedResources) {
    if (reference.status !== "HOLD") {
      throw new BossRepositoryError("A create-line resource must be an owned HOLD", 409);
    }
    const [resource] = await db.select().from(bossResourceInventory).where(and(
      eq(bossResourceInventory.brandId, input.brandId),
      eq(bossResourceInventory.environment, environment),
      eq(bossResourceInventory.resourceType, reference.name),
      eq(bossResourceInventory.externalResourceId, reference.id),
      eq(bossResourceInventory.status, "RESERVED"),
    )).limit(1);
    if (!resource) throw new BossRepositoryError("Referenced resource is not reserved for this brand/environment", 409);
    const [hold] = await db.select().from(bossResourceHolds).where(and(
      eq(bossResourceHolds.resourceId, resource.id),
      eq(bossResourceHolds.brandId, input.brandId),
      eq(bossResourceHolds.environment, environment),
      eq(bossResourceHolds.userId, input.userId),
      eq(bossResourceHolds.status, "HELD"),
    )).limit(1);
    if (!hold || hold.heldUntil <= new Date()) {
      throw new BossRepositoryError("Referenced resource hold is expired or belongs to another subscriber", 409);
    }
    ownedHoldIds.push(hold.id);
  }
  const [existing] = await db.select().from(bossServiceOrders).where(and(
    eq(bossServiceOrders.brandId, input.brandId),
    eq(bossServiceOrders.environment, environment),
    eq(bossServiceOrders.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (existing && existing.userId !== input.userId) {
    throw new BossRepositoryError("Idempotency key belongs to a different subscriber", 409);
  }
  const retryUnknown = existing?.failureCode === "SUBMISSION_UNKNOWN" && existing.status === "pending";
  if (existing && !retryUnknown) return { order: existing, replayed: true, outbound: false };
  if (retryUnknown) {
    if (existing.profileAssignmentId !== assignment.id || existing.profileRevision !== assignment.revision) {
      throw new BossRepositoryError("Saved profile assignment changed since the unknown submission", 409);
    }
    const storedResources = JSON.stringify(canonicalResources(
      (existing.supportingResources ?? []) as NonNullable<ProfileOrderContext["supportingResources"]>,
    ));
    if (storedResources !== JSON.stringify(requestedResources)) {
      throw new BossRepositoryError("Resource set differs from the unknown submission", 409);
    }
    const storedRequest = existing.requestPayload as JsonObject;
    if (storedRequest.contactHash !== requestedContactHash) {
      throw new BossRepositoryError("Contact differs from the unknown submission", 409);
    }
    if (!existing.externalId || !existing.transactionId) {
      throw new BossRepositoryError("Unknown submission is missing durable request identity", 409);
    }
  }

  const transactionId = existing?.transactionId ?? randomUUID();
  const externalId = existing?.externalId ?? randomUUID();
  const snapshot = assignment.configurationSnapshot as JsonObject;
  const profileSnapshot: SavedServiceProfileSnapshot = {
    snapshotId: `${assignment.id}:${assignment.revision}`,
    subscriberId: externalId,
    brandId: configRow.externalBrandId!,
    bossOfferingId: assignment.externalTemplateId,
    country: countryCode(snapshot.country),
    createdAt: assignment.effectiveAt.toISOString(),
    intent: {
      voice: enabled(snapshot, "voice"),
      data: enabled(snapshot, "data"),
      messaging: enabled(snapshot, "messaging") || enabled(snapshot, "sms"),
      roaming: enabled(snapshot, "roaming"),
      conferenceCalling: enabled(snapshot, "conferenceCalling"),
      callDisplay: enabled(snapshot, "callDisplay"),
    },
  };
  if (retryUnknown) {
    const requested = existing!.requestedCharacteristics as JsonObject;
    const savedSnapshot = requested.profileSnapshot as JsonObject | undefined;
    if (savedSnapshot?.snapshotId !== profileSnapshot.snapshotId) {
      throw new BossRepositoryError("Profile snapshot identity differs from the unknown submission", 409);
    }
  }
  const payload = mapSavedProfileToCreateLineOrder(profileSnapshot, {
    transactionId,
    contact: input.contact,
    supportingResources: requestedResources,
  });
  const capability = deriveBossCapabilities(toBossConfig(configRow));
  const status: BossOrderStatus = capability.writes && configRow.orderSubmissionEnabled ? "pending" : "simulated";
  if (!existing) await db.insert(bossServiceOrders).values({
    brandId: input.brandId,
    environment,
    userId: input.userId,
    profileAssignmentId: assignment.id,
    profileRevision: assignment.revision,
    idempotencyKey: input.idempotencyKey,
    orderType: "CREATE_LINE",
    status,
    requestedByUserId: input.requestedByUserId,
    correlationId: transactionId,
    externalId,
    transactionId,
    requestedCharacteristics: { profileSnapshot },
    supportingResources: requestedResources,
    requestedState: { lifecycleState: "active" },
    // Persist a reconstructable but identifier-redacted request audit. Concrete
    // resource ownership remains in boss_resource_holds/inventory.
    requestPayload: {
      type: payload["@type"],
      schemaLocation: payload["@schemaLocation"],
      orderType: payload.orderType,
      itemCount: payload.serviceOrderItem.length,
      profileSnapshotId: profileSnapshot.snapshotId,
      contactHash: requestedContactHash,
    },
  }).onConflictDoNothing({
    target: [
      bossServiceOrders.brandId,
      bossServiceOrders.environment,
      bossServiceOrders.idempotencyKey,
    ],
  }).returning();
  // Refetch using the idempotency key. neon-http can write successfully while
  // returning [] for RETURNING; the generated externalId distinguishes our
  // successful insert from a concurrent winner.
  const [local] = await db.select().from(bossServiceOrders).where(and(
    eq(bossServiceOrders.brandId, input.brandId),
    eq(bossServiceOrders.environment, environment),
    eq(bossServiceOrders.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (!local) throw new BossRepositoryError("Order write could not be verified", 503);
  if (local.externalId !== externalId) {
    return { order: local, replayed: true, outbound: false };
  }
  if (!existing) await persistInitialOrderRows(local.id, assignment.serviceProfileId, payload, status);
  if (!existing && ownedHoldIds.length) {
    await db.update(bossResourceHolds).set({ orderId: local.id, updatedAt: new Date() })
      .where(inArray(bossResourceHolds.id, ownedHoldIds));
  }
  if (status === "simulated") return { order: local, replayed: false, outbound: false };

  const config = toBossConfig(configRow);
  assertBossWriteAllowed(config);
  try {
    const response = await new BossGatewayClient(config).request<unknown>(
      "POST",
      "/v1/service-orders",
      { body: payload, idempotent: true, idempotencyKey: input.idempotencyKey, correlationId: transactionId },
    );
    const external = bossServiceOrderSchema.parse(response.data);
    const mapped = mapBossOrderState(external.state);
    await db.update(bossServiceOrders).set({
      status: mapped,
      externalOrderId: external.id,
      responsePayload: {
        id: external.id,
        state: external.state,
        orderType: external.orderType ?? "CREATE_LINE",
      },
      submittedAt: new Date(),
      nextPollAt: new Date(Date.now() + nextPollDelayMs(0)),
      failureCode: null,
      failureMessage: null,
      completedAt: null,
      updatedAt: new Date(),
    }).where(eq(bossServiceOrders.id, local.id)).returning();
    const [updated] = await db.select().from(bossServiceOrders)
      .where(eq(bossServiceOrders.id, local.id)).limit(1);
    if (!updated) throw new BossRepositoryError("Order acknowledgement write could not be verified", 503);
    await db.insert(bossServiceOrderExternalRefs).values({
      orderId: local.id, provider: "boss", referenceType: "order", externalId: external.id,
    }).onConflictDoNothing();
    return { order: updated, replayed: false, outbound: true };
  } catch (error) {
    const definitive =
      error instanceof BossGatewayError &&
      error.status >= 400 && error.status < 500 &&
      error.status !== 429 && !error.retryable;
    if (definitive) {
      await db.update(bossServiceOrders).set({
        status: "failed", failureCode: "SUBMISSION_REJECTED", failureMessage: safeMessage(error),
        completedAt: new Date(), updatedAt: new Date(),
      }).where(eq(bossServiceOrders.id, local.id));
      await db.insert(bossServiceOrderStatusHistory).values({
        orderId: local.id, status: "failed", source: "submission", message: safeMessage(error),
      });
      await releaseOrderHolds(local.id);
    } else {
      // Includes transport/timeout/429/5xx and malformed 2xx acknowledgements:
      // BOSS may have accepted the idempotent request, so never claim failure.
      await db.update(bossServiceOrders).set({
        status: "pending", failureCode: "SUBMISSION_UNKNOWN", failureMessage: safeMessage(error),
        completedAt: null, nextPollAt: null, updatedAt: new Date(),
      }).where(eq(bossServiceOrders.id, local.id));
      await db.insert(bossServiceOrderStatusHistory).values({
        orderId: local.id, status: "pending", source: "submission_unknown", message: safeMessage(error),
      });
    }
    throw error;
  }
}

async function persistInitialOrderRows(
  orderId: string,
  serviceProfileId: string,
  payload: ReturnType<typeof mapSavedProfileToCreateLineOrder>,
  status: BossOrderStatus,
) {
  for (const [index, item] of payload.serviceOrderItem.entries()) {
    await db.insert(bossServiceOrderItems).values({
      orderId,
      lineNumber: index + 1,
      action: item.action ?? "ADD",
      serviceProfileId,
      status,
      characteristics: Object.fromEntries(
        (item.service.serviceCharacteristic ?? []).map((entry: { name: string; value: unknown }) => [entry.name, entry.value]),
      ),
      supportingResources: redactBossValue(item.service.supportingResource ?? []),
    });
  }
  await db.insert(bossServiceOrderStatusHistory).values({
    orderId, status, source: status === "simulated" ? "simulation" : "internal",
  });
}

const stateRank: Record<BossOrderStatus, number> = {
  simulated: 0, pending: 1, in_progress: 2, partial: 3, failed: 3, confirmed: 3,
};

async function applyExternalOrderState(
  localId: string,
  external: BossServiceOrderPayload,
  source: "callback" | "poll",
  externalEventId?: string,
  occurredAt = new Date(),
) {
  const [current] = await db.select().from(bossServiceOrders)
    .where(eq(bossServiceOrders.id, localId)).limit(1);
  if (!current) throw new BossRepositoryError("Correlated BOSS order not found", 404);
  const next = mapBossOrderState(external.state) as BossOrderStatus;
  const [latestExternalTransition] = await db.select({
    occurredAt: bossServiceOrderStatusHistory.occurredAt,
  }).from(bossServiceOrderStatusHistory).where(and(
    eq(bossServiceOrderStatusHistory.orderId, localId),
    inArray(bossServiceOrderStatusHistory.source, ["callback", "poll"]),
  )).orderBy(desc(bossServiceOrderStatusHistory.occurredAt)).limit(1);
  const isCurrentTerminal = stateRank[current.status as BossOrderStatus] === 3;
  if (
    (latestExternalTransition && occurredAt < latestExternalTransition.occurredAt) ||
    stateRank[next] < stateRank[current.status as BossOrderStatus] ||
    (isCurrentTerminal && next !== current.status)
  ) {
    return { applied: false, reason: "out_of_order", order: current };
  }
  const itemPayload = external.orderItem ?? external.serviceOrderItem ?? [];
  for (const [index, item] of itemPayload.entries()) {
    const itemStatus = item.state ? mapBossOrderState(item.state) : next;
    await db.update(bossServiceOrderItems).set({
      externalItemId: item.id ?? null,
      status: itemStatus,
      updatedAt: new Date(),
    }).where(and(
      eq(bossServiceOrderItems.orderId, localId),
      eq(bossServiceOrderItems.lineNumber, index + 1),
    ));
  }
  const terminal = ["confirmed", "failed", "partial"].includes(next);
  const confirmedState = next === "confirmed"
    ? { state: external.state, completionDate: external.completionDate ?? null }
    : {};
  await db.update(bossServiceOrders).set({
    status: next,
    externalOrderId: external.id,
    confirmedState,
    responsePayload: {
      id: external.id,
      state: external.state,
      orderType: external.orderType ?? null,
      itemStates: itemPayload.map((item) => ({
        id: item.id ?? null,
        state: item.state ?? null,
        action: item.action ?? null,
        serviceId: item.service.id,
      })),
    },
    failureMessage: next === "failed" || next === "partial"
      ? external.note?.map((note) => note.text).join("; ").slice(0, 500) ?? null
      : null,
    completedAt: terminal ? occurredAt : null,
    nextPollAt: terminal ? null : new Date(Date.now() + nextPollDelayMs(current.pollAttemptCount)),
    updatedAt: new Date(),
  }).where(eq(bossServiceOrders.id, localId)).returning();
  const [updated] = await db.select().from(bossServiceOrders)
    .where(eq(bossServiceOrders.id, localId)).limit(1);
  if (!updated) throw new BossRepositoryError("Order status write could not be verified", 503);
  await db.insert(bossServiceOrderStatusHistory).values({
    orderId: localId,
    status: next,
    source,
    externalEventId: externalEventId ?? null,
    message: next === "partial" ? "Partial outcome requires item-level review; not confirmed" : null,
    details: { externalState: external.state },
    occurredAt,
  }).onConflictDoNothing();
  if (next === "confirmed") await consumeOrderHolds(localId);
  if (next === "failed" || next === "partial") await releaseOrderHolds(localId);
  return { applied: true, reason: "advanced", order: updated };
}

export async function claimCallbackReplay(
  brandId: string,
  environment: BossEnvironment,
  externalEventId: string,
  eventType = "ServiceOrderStateChangeEvent",
): Promise<boolean> {
  const configuredLease = Number(process.env.BOSS_CALLBACK_PROCESSING_LEASE_MS ?? 120_000);
  const leaseMs = Math.max(30_000, Math.min(Number.isFinite(configuredLease) ? configuredLease : 120_000, 600_000));
  const staleBefore = new Date(Date.now() - leaseMs);
  const claimToken = randomUUID();
  const inserted = await db.insert(bossCallbackEvents).values({
    brandId, environment, externalEventId, eventType, status: "received", safePayload: { claimToken },
  }).onConflictDoNothing().returning({ id: bossCallbackEvents.id });
  if (inserted.length) return true;
  let [claimed] = await db.select({
    status: bossCallbackEvents.status,
    attemptCount: bossCallbackEvents.attemptCount,
    safePayload: bossCallbackEvents.safePayload,
    updatedAt: bossCallbackEvents.updatedAt,
  })
    .from(bossCallbackEvents).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, externalEventId),
    )).limit(1);
  // An empty RETURNING result is ambiguous. The token proves this request,
  // rather than a duplicate, performed the insert.
  if ((claimed?.safePayload as JsonObject | null)?.claimToken === claimToken) return true;
  if (claimed?.status === "failed") {
    if (claimed.attemptCount >= 5) {
      throw new BossRepositoryError("Callback recovery requires operator intervention", 503);
    }
    // The status predicate is the atomic failed -> received lease. Concurrent
    // redeliveries cannot both reclaim the same failed event.
    await db.update(bossCallbackEvents).set({
      status: "received",
      nextAttemptAt: null,
      lastError: null,
      safePayload: { claimToken },
      updatedAt: new Date(),
    }).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, externalEventId),
      eq(bossCallbackEvents.status, "failed"),
      sql`${bossCallbackEvents.attemptCount} < 5`,
    )).returning({ id: bossCallbackEvents.id });
    [claimed] = await db.select({
      status: bossCallbackEvents.status,
      attemptCount: bossCallbackEvents.attemptCount,
      safePayload: bossCallbackEvents.safePayload,
      updatedAt: bossCallbackEvents.updatedAt,
    }).from(bossCallbackEvents).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, externalEventId),
    )).limit(1);
    if ((claimed?.safePayload as JsonObject | null)?.claimToken === claimToken) return true;
  }
  if (
    (claimed?.status === "received" || claimed?.status === "processing") &&
    claimed.updatedAt <= staleBefore
  ) {
    if (claimed.attemptCount >= 5) {
      throw new BossRepositoryError("Callback recovery requires operator intervention", 503);
    }
    await db.update(bossCallbackEvents).set({
      status: "received",
      attemptCount: sql`${bossCallbackEvents.attemptCount} + 1`,
      nextAttemptAt: null,
      lastError: null,
      safePayload: { claimToken },
      updatedAt: new Date(),
    }).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, externalEventId),
      eq(bossCallbackEvents.status, claimed.status),
      lte(bossCallbackEvents.updatedAt, staleBefore),
      sql`${bossCallbackEvents.attemptCount} < 5`,
    )).returning({ id: bossCallbackEvents.id });
    const [reclaimed] = await db.select({
      safePayload: bossCallbackEvents.safePayload,
    }).from(bossCallbackEvents).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, externalEventId),
    )).limit(1);
    if ((reclaimed?.safePayload as JsonObject | null)?.claimToken === claimToken) return true;
  }
  if (claimed?.status === "received" || claimed?.status === "processing" || claimed?.status === "failed") {
    throw new BossRepositoryError("Callback processing is temporarily unavailable", 503);
  }
  await db.update(bossCallbackEvents).set({
    duplicateCount: sql`${bossCallbackEvents.duplicateCount} + 1`,
    updatedAt: new Date(),
  }).where(and(
    eq(bossCallbackEvents.brandId, brandId),
    eq(bossCallbackEvents.environment, environment),
    eq(bossCallbackEvents.externalEventId, externalEventId),
  ));
  return false;
}

export async function resolveBossCallbackOwner(
  externalBrandId: string,
  environment: BossEnvironment,
): Promise<{ brandId: string; environment: BossEnvironment }> {
  const [row] = await transactionDb.select({
    brandId: bossBrandConfigs.brandId,
    environment: bossBrandConfigs.environment,
    callbackProcessingEnabled: bossBrandConfigs.callbackProcessingEnabled,
    rolloutStage: bossBrandConfigs.rolloutStage,
  }).from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.externalBrandId, externalBrandId),
    eq(bossBrandConfigs.environment, environment),
  )).limit(1);
  if (!row) throw new BossRepositoryError("Unknown BOSS callback brand/environment", 403);
  if (!row.callbackProcessingEnabled || row.rolloutStage === "killed") {
    throw new BossRepositoryError("BOSS callback processing is disabled", 403);
  }
  return { brandId: row.brandId, environment: row.environment as BossEnvironment };
}

async function processBossCallbackClaimed(
  brandId: string,
  environment: BossEnvironment,
  callback: BossCallbackPayload,
) {
  const config = await requireBrandConfig(brandId, environment);
  if (!config.callbackProcessingEnabled || config.rolloutStage === "killed") {
    throw new BossRepositoryError("BOSS callback processing is disabled", 403);
  }
  const external = callback.event.serviceOrder;
  const transactionId = callback.correlationId ??
    external.externalReference?.find((reference) => reference.externalReferenceType === "transactionId")?.id ??
    "";
  const [local] = await transactionDb.select().from(bossServiceOrders).where(and(
    eq(bossServiceOrders.brandId, brandId),
    eq(bossServiceOrders.environment, environment),
    or(
      eq(bossServiceOrders.externalOrderId, external.id),
      eq(bossServiceOrders.externalId, external.externalId),
      eq(bossServiceOrders.transactionId, transactionId),
    ),
  )).limit(1);
  const occurredAt = new Date(callback.timeOccurred ?? callback.eventTime ?? new Date().toISOString());
  await db.update(bossCallbackEvents).set({
    correlationId: transactionId || null,
    transactionId: local?.transactionId ?? transactionId,
    externalOrderId: external.id,
    userId: local?.userId ?? null,
    orderId: local?.id ?? null,
    profileRevision: local?.profileRevision ?? null,
    safePayload: {
      eventId: callback.eventId,
      eventType: callback.eventType,
      state: external.state,
      orderType: external.orderType,
      itemStates: (external.orderItem ?? external.serviceOrderItem ?? []).map((item) => item.state),
    },
    payloadHash: createHash("sha256").update(JSON.stringify(callback)).digest("hex"),
    occurredAt,
    status: local ? "processing" : "ignored",
    lastError: local ? null : "No matching local order",
    updatedAt: new Date(),
  }).where(and(
    eq(bossCallbackEvents.brandId, brandId),
    eq(bossCallbackEvents.environment, environment),
    eq(bossCallbackEvents.externalEventId, callback.eventId),
  ));
  if (!local) {
    // Canonical fulfillment dispatch deliberately does not create a second
    // boss_service_orders row. Its callback is still actionable through the
    // durable fulfillment correlation, but cannot touch any shadow record.
    const {
      applyBossFulfillmentOutcomeByCorrelation,
      applyBossFulfillmentOutcomeByExternalId,
    } = await import("./service-order-orchestrator");
    const outcomeInput = {
      brandId,
      environment,
      status: fulfillmentStatusFromBossState(external.state),
      externalOperationId: external.id,
      outcome: bossOutcomeSnapshot(external),
    };
    const fulfillment = transactionId
      ? await applyBossFulfillmentOutcomeByCorrelation({ ...outcomeInput, correlationId: transactionId })
      : await applyBossFulfillmentOutcomeByExternalId({ ...outcomeInput, externalId: external.externalId });
    await db.update(bossCallbackEvents).set({
      status: fulfillment.applied ? "processed" : "ignored",
      processedAt: new Date(),
      lastError: fulfillment.applied ? null : fulfillment.reason ?? "No matching fulfillment operation",
      updatedAt: new Date(),
    }).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, callback.eventId),
    ));
    return { correlated: fulfillment.applied, applied: fulfillment.applied };
  }
  try {
    const result = await applyExternalOrderState(local.id, external, "callback", callback.eventId, occurredAt);
    // Task #836: a BOSS event may also be a child of the durable multi-system
    // plan. Correlation is the only bridge; shadow/legacy BOSS records with no
    // parent cannot overwrite canonical subscription state.
    const {
      applyBossFulfillmentOutcomeByCorrelation,
      applyBossFulfillmentOutcomeByExternalId,
    } = await import("./service-order-orchestrator");
    const canonicalOutcome = {
      brandId,
      environment,
      status: fulfillmentStatusFromBossState(external.state),
      externalOperationId: external.id,
      outcome: bossOutcomeSnapshot(external),
    };
    if (transactionId) {
      await applyBossFulfillmentOutcomeByCorrelation({
        ...canonicalOutcome,
        correlationId: transactionId,
      });
    } else {
      await applyBossFulfillmentOutcomeByExternalId({
        ...canonicalOutcome,
        externalId: external.externalId,
      });
    }
    await db.update(bossCallbackEvents).set({
      status: result.applied ? "processed" : "ignored",
      processedAt: new Date(),
      lastError: result.applied ? null : result.reason,
      updatedAt: new Date(),
    }).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, callback.eventId),
    ));
    return { correlated: true, applied: result.applied };
  } catch (error) {
    await db.update(bossCallbackEvents).set({
      status: "failed",
      attemptCount: sql`${bossCallbackEvents.attemptCount} + 1`,
      lastError: safeMessage(error),
      nextAttemptAt: new Date(Date.now() + 60_000),
      updatedAt: new Date(),
    }).where(and(
      eq(bossCallbackEvents.brandId, brandId),
      eq(bossCallbackEvents.environment, environment),
      eq(bossCallbackEvents.externalEventId, callback.eventId),
    ));
    throw error;
  }
}

function bossOutcomeSnapshot(external: BossServiceOrderPayload) {
  const items = external.orderItem ?? external.serviceOrderItem ?? [];
  return {
    confirmedSnapshot: {
      bossOrderId: external.id,
      state: external.state,
      items: items.map((item) => ({
        itemId: item.id ?? null,
        state: item.state ?? null,
        serviceId: item.service.id,
      })),
    },
    confirmedResources: {
      bossOrderId: external.id,
      bossOrderItems: items.map((item) => ({
        itemId: item.id ?? null,
        serviceId: item.service.id,
        state: item.state ?? null,
      })),
    },
  };
}

export async function processBossCallback(
  brandId: string,
  environment: BossEnvironment,
  callback: BossCallbackPayload,
) {
  try {
    return await processBossCallbackClaimed(brandId, environment, callback);
  } catch (error) {
    // The inner processor records ordinary processing failures. This guarded
    // fallback also covers config lookup, correlation and initial audit-write
    // failures that occur after a durable replay claim.
    try {
      await db.update(bossCallbackEvents).set({
        status: "failed",
        attemptCount: sql`${bossCallbackEvents.attemptCount} + 1`,
        lastError: safeMessage(error),
        nextAttemptAt: new Date(Date.now() + 60_000),
        updatedAt: new Date(),
      }).where(and(
        eq(bossCallbackEvents.brandId, brandId),
        eq(bossCallbackEvents.environment, environment),
        eq(bossCallbackEvents.externalEventId, callback.eventId),
        sql`${bossCallbackEvents.status} <> 'failed'`,
      ));
    } catch {
      // If the database itself is unavailable, the stale updatedAt lease lets
      // an authenticated provider redelivery reclaim this event later.
    }
    throw error;
  }
}

function localResourceStatus(status: string): "AVAILABLE" | "RESERVED" | "ASSIGNED" | "QUARANTINED" | "RETIRED" {
  if (status === "HOLD" || status === "ALLOCATED") return "RESERVED";
  if (status === "ASSIGNED" || status === "SUSPENDED" || status === "PORTIN") return "ASSIGNED";
  if (status === "DISCONTINUED" || status === "PORTOUT") return "RETIRED";
  return "AVAILABLE";
}

export async function searchBossInventory(
  brandId: string,
  environment: BossEnvironment,
  query: { status?: string; npa?: number; perPage?: number },
) {
  const row = await requireBrandConfig(brandId, environment);
  const config = toBossConfig(row);
  assertBossReadAllowed(config);
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.npa) params.set("npa", String(query.npa));
  params.set("pager.perPage", String(Math.min(query.perPage ?? 20, 100)));
  const response = await new BossGatewayClient(config).request<unknown>(
    "GET", `/v1/resource-inventory/msisdn?${params}`,
  );
  const parsed = bossInventorySearchResponseSchema.parse(response.data);
  for (const resource of parsed.msisdns) {
    await db.insert(bossResourceInventory).values({
      brandId, environment, resourceType: "MSISDN", externalResourceId: resource.value,
      status: localResourceStatus(resource.status), attributes: redactBossValue(resource),
      sourceUpdatedAt: new Date(resource.lastUpdated), syncedAt: new Date(), updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: [
        bossResourceInventory.brandId, bossResourceInventory.environment,
        bossResourceInventory.resourceType, bossResourceInventory.externalResourceId,
      ],
      set: {
        status: localResourceStatus(resource.status), attributes: redactBossValue(resource),
        sourceUpdatedAt: new Date(resource.lastUpdated), syncedAt: new Date(), updatedAt: new Date(),
      },
    });
  }
  return parsed;
}

export async function holdInventoryResource(input: {
  brandId: string; environment: BossEnvironment; userId: string;
  resourceId: string; idempotencyKey: string; holdMinutes?: number;
}) {
  const configRow = await requireBrandConfig(input.brandId, input.environment);
  const config = toBossConfig(configRow);
  assertBossWriteAllowed(config);
  if (!configRow.orderSubmissionEnabled) throw new BossRepositoryError("BOSS mutations are disabled", 403);
  const [resource] = await db.select().from(bossResourceInventory).where(and(
    eq(bossResourceInventory.id, input.resourceId),
    eq(bossResourceInventory.brandId, input.brandId),
    eq(bossResourceInventory.environment, input.environment),
  )).limit(1);
  if (!resource || resource.status !== "AVAILABLE") {
    throw new BossRepositoryError("Resource is unavailable or belongs to another owner", 409);
  }
  const [replay] = await db.select().from(bossResourceHolds).where(and(
    eq(bossResourceHolds.brandId, input.brandId),
    eq(bossResourceHolds.environment, input.environment),
    eq(bossResourceHolds.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (replay) return replay;
  // Claim locally first. The partial active-hold index serializes competing
  // claimers before any outbound call; a failed upstream hold never leaves it reusable.
  const heldUntil = new Date(Date.now() + Math.min(input.holdMinutes ?? 10, 60) * 60_000);
  const holdId = randomUUID();
  await db.insert(bossResourceHolds).values({
    id: holdId, resourceId: resource.id, brandId: input.brandId, environment: input.environment,
    userId: input.userId, idempotencyKey: input.idempotencyKey, heldUntil,
  }).returning();
  const [hold] = await db.select().from(bossResourceHolds).where(and(
    eq(bossResourceHolds.brandId, input.brandId),
    eq(bossResourceHolds.environment, input.environment),
    eq(bossResourceHolds.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (!hold) throw new BossRepositoryError("Resource hold write could not be verified", 503);
  if (hold.id !== holdId) return hold; // concurrent same idempotency request won
  await db.update(bossResourceInventory).set({ status: "RESERVED", updatedAt: new Date() })
    .where(eq(bossResourceInventory.id, resource.id));
  try {
    const response = await new BossGatewayClient(config).request<unknown>("POST", "/v1/resource-inventory/hold-resource", {
      body: {
        resourceId: `${resource.resourceType}.${resource.externalResourceId}`,
        resourceType: resource.resourceType,
      },
      idempotent: true,
      idempotencyKey: input.idempotencyKey,
    });
    const held = bossHoldResourceResponseSchema.parse(response.data);
    if (held.msisdn && (resource.resourceType !== "MSISDN" || held.msisdn.value !== resource.externalResourceId)) {
      throw new BossRepositoryError("BOSS hold response resource identity mismatch", 502);
    }
    const sim = held.sim;
    if (resource.resourceType === "ESIM") {
      const simIdentity = sim?.id ?? sim?.simId;
      if (!simIdentity || simIdentity !== resource.externalResourceId) {
        throw new BossRepositoryError("BOSS hold response eSIM identity mismatch", 502);
      }
    }
    if (resource.resourceType === "PSIM" && (!sim?.iccid || sim.iccid !== resource.externalResourceId)) {
      throw new BossRepositoryError("BOSS hold response physical SIM identity mismatch", 502);
    }
    const record = held.msisdn ?? held.sim ?? {};
    const status = typeof (record as JsonObject).status === "string"
      ? String((record as JsonObject).status) : "HOLD";
    await db.update(bossResourceInventory).set({
      status: localResourceStatus(status),
      // Never persist the raw resource response: store only lifecycle-safe
      // attributes, while identity remains in the owned inventory row.
      attributes: { upstreamStatus: status, heldObservedAt: new Date().toISOString() },
      syncedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(bossResourceInventory.id, resource.id));
  } catch (error) {
    await db.update(bossResourceHolds).set({
      status: "RELEASED", releasedAt: new Date(), updatedAt: new Date(),
    }).where(eq(bossResourceHolds.id, holdId));
    await db.update(bossResourceInventory).set({ status: "QUARANTINED", updatedAt: new Date() })
      .where(eq(bossResourceInventory.id, resource.id));
    throw error;
  }
  return hold;
}

export async function referenceInventoryHold(
  holdId: string, orderId: string, owner: { brandId: string; environment: BossEnvironment; userId: string },
) {
  await expireInventoryHolds();
  const [hold] = await db.select().from(bossResourceHolds).where(and(
    eq(bossResourceHolds.id, holdId), eq(bossResourceHolds.brandId, owner.brandId),
    eq(bossResourceHolds.environment, owner.environment), eq(bossResourceHolds.userId, owner.userId),
    eq(bossResourceHolds.status, "HELD"),
  )).limit(1);
  if (!hold || hold.heldUntil <= new Date()) throw new BossRepositoryError("Active owned hold not found", 409);
  const [order] = await db.select().from(bossServiceOrders).where(and(
    eq(bossServiceOrders.id, orderId), eq(bossServiceOrders.brandId, owner.brandId),
    eq(bossServiceOrders.environment, owner.environment), eq(bossServiceOrders.userId, owner.userId),
  )).limit(1);
  if (!order) throw new BossRepositoryError("Owned order not found", 404);
  await db.update(bossResourceHolds).set({ orderId, updatedAt: new Date() })
    .where(eq(bossResourceHolds.id, holdId)).returning();
  const [updated] = await db.select().from(bossResourceHolds)
    .where(eq(bossResourceHolds.id, holdId)).limit(1);
  if (!updated) throw new BossRepositoryError("Hold reference write could not be verified", 503);
  return updated;
}

export async function assignInventoryHold(
  holdId: string,
  owner: { brandId: string; environment: BossEnvironment; userId: string },
) {
  const [hold] = await db.select().from(bossResourceHolds).where(and(
    eq(bossResourceHolds.id, holdId),
    eq(bossResourceHolds.brandId, owner.brandId),
    eq(bossResourceHolds.environment, owner.environment),
    eq(bossResourceHolds.userId, owner.userId),
    eq(bossResourceHolds.status, "HELD"),
  )).limit(1);
  if (!hold || !hold.orderId) throw new BossRepositoryError("Owned, referenced hold not found", 409);
  await consumeOrderHolds(hold.orderId);
}

export async function releaseInventoryHold(
  holdId: string,
  owner: { brandId: string; environment: BossEnvironment; userId: string },
) {
  const [hold] = await db.select().from(bossResourceHolds).where(and(
    eq(bossResourceHolds.id, holdId),
    eq(bossResourceHolds.brandId, owner.brandId),
    eq(bossResourceHolds.environment, owner.environment),
    eq(bossResourceHolds.userId, owner.userId),
    eq(bossResourceHolds.status, "HELD"),
  )).limit(1);
  if (!hold) throw new BossRepositoryError("Owned active hold not found", 404);
  await db.update(bossResourceHolds).set({
    status: "RELEASED", releasedAt: new Date(), updatedAt: new Date(),
  }).where(eq(bossResourceHolds.id, hold.id));
  await db.update(bossResourceInventory).set({ status: "QUARANTINED", updatedAt: new Date() })
    .where(and(
      eq(bossResourceInventory.id, hold.resourceId),
      eq(bossResourceInventory.brandId, owner.brandId),
      eq(bossResourceInventory.environment, owner.environment),
    ));
}

async function consumeOrderHolds(orderId: string) {
  const holds = await db.select({ resourceId: bossResourceHolds.resourceId }).from(bossResourceHolds)
    .where(and(eq(bossResourceHolds.orderId, orderId), eq(bossResourceHolds.status, "HELD")));
  await db.update(bossResourceHolds).set({
    status: "CONSUMED", updatedAt: new Date(),
  }).where(and(eq(bossResourceHolds.orderId, orderId), eq(bossResourceHolds.status, "HELD")));
  if (holds.length) await db.update(bossResourceInventory).set({ status: "ASSIGNED", updatedAt: new Date() })
    .where(inArray(bossResourceInventory.id, holds.map((hold) => hold.resourceId)));
}

async function releaseOrderHolds(orderId: string) {
  const holds = await db.select({ resourceId: bossResourceHolds.resourceId }).from(bossResourceHolds)
    .where(and(eq(bossResourceHolds.orderId, orderId), eq(bossResourceHolds.status, "HELD")));
  await db.update(bossResourceHolds).set({
    status: "RELEASED", releasedAt: new Date(), updatedAt: new Date(),
  }).where(and(eq(bossResourceHolds.orderId, orderId), eq(bossResourceHolds.status, "HELD")));
  if (holds.length) await db.update(bossResourceInventory).set({ status: "QUARANTINED", updatedAt: new Date() })
    .where(inArray(bossResourceInventory.id, holds.map((hold) => hold.resourceId)));
}

export async function expireInventoryHolds(now = new Date()) {
  const holds = await db.select({ resourceId: bossResourceHolds.resourceId }).from(bossResourceHolds)
    .where(and(eq(bossResourceHolds.status, "HELD"), lte(bossResourceHolds.heldUntil, now)));
  await db.update(bossResourceHolds).set({
    status: "EXPIRED", releasedAt: now, updatedAt: now,
  }).where(and(eq(bossResourceHolds.status, "HELD"), lte(bossResourceHolds.heldUntil, now)));
  if (holds.length) await db.update(bossResourceInventory).set({ status: "QUARANTINED", updatedAt: now })
    .where(inArray(bossResourceInventory.id, holds.map((hold) => hold.resourceId)));
  return holds.length;
}

export async function reconcileBossOrders(
  brandId: string,
  environment: BossEnvironment,
  source: "scheduled" | "manual" = "manual",
  limit = 25,
) {
  const configRow = await requireBrandConfig(brandId, environment);
  if (!configRow.reconciliationEnabled) throw new BossRepositoryError("Reconciliation is disabled", 403);
  const config = toBossConfig(configRow);
  assertBossReadAllowed(config);
  await expireInventoryHolds();
  const runId = randomUUID();
  await db.insert(bossReconciliationRuns).values({
    id: runId, brandId, environment, source, status: "running", startedAt: new Date(),
  }).returning();
  const [run] = await db.select({ id: bossReconciliationRuns.id })
    .from(bossReconciliationRuns).where(eq(bossReconciliationRuns.id, runId)).limit(1);
  if (!run) throw new BossRepositoryError("Reconciliation run write could not be verified", 503);
  let scanned = 0;
  let failures = 0;
  try {
    const candidates = await db.select().from(bossServiceOrders).where(and(
      eq(bossServiceOrders.brandId, brandId),
      eq(bossServiceOrders.environment, environment),
      inArray(bossServiceOrders.status, ["pending", "in_progress"]),
      or(
        isNotNull(bossServiceOrders.externalOrderId),
        eq(bossServiceOrders.failureCode, "SUBMISSION_UNKNOWN"),
      ),
      sql`${bossServiceOrders.pollAttemptCount} < 10`,
      or(isNull(bossServiceOrders.nextPollAt), lte(bossServiceOrders.nextPollAt, new Date())),
    )).orderBy(asc(bossServiceOrders.nextPollAt)).limit(Math.min(limit, 100));
    const client = new BossGatewayClient(config);
    for (const order of candidates) {
      if (!isPollingDue({
        orderId: order.id,
        state: order.status as BossOrderStatus,
        lastPolledAt: order.lastPolledAt,
        attemptCount: order.pollAttemptCount,
      }, new Date())) continue;
      scanned += 1;
      try {
        if (!order.externalOrderId && order.failureCode === "SUBMISSION_UNKNOWN") {
          if (!order.idempotencyKey || !order.transactionId) {
            throw new BossRepositoryError("Unknown submission has no durable retry identity", 409);
          }
          const retryIdempotencyKey = order.idempotencyKey;
          const retryTransactionId = order.transactionId;
          const payload = bossServiceOrderCreateSchema.parse(order.requestPayload);
          const characteristics = order.requestedCharacteristics as JsonObject;
          const betaOrigin = characteristics.betaOrigin === "tester_network_beta";
          if (!betaOrigin) assertBossWriteAllowed(config);
          let retryResponse;
          try {
            retryResponse = betaOrigin
              ? await transactionDb.transaction(async (tx) => {
                  const [currentConfig] = await tx.select().from(bossBrandConfigs).where(and(
                    eq(bossBrandConfigs.brandId, brandId),
                    eq(bossBrandConfigs.environment, environment),
                  )).for("update").limit(1);
                  if (!currentConfig) {
                    throw new BossRepositoryError("Tester beta configuration is unavailable", 403);
                  }
                  const root = currentConfig.config as JsonObject;
                  const beta = root.testerNetworkBeta as JsonObject | undefined;
                  const operation = characteristics.operation;
                  const cohort = characteristics.cohort;
                  const operations = Array.isArray(beta?.operations) ? beta.operations : [];
                  const cohorts = Array.isArray(beta?.cohorts) ? beta.cohorts : [];
                  const payloadExternalBrandId =
                    payload.relatedParty?.length === 1 ? payload.relatedParty[0]?.id : null;
                  const globalEnabled = process.env.TESTER_NETWORK_BETA_ENABLED === "1" ||
                    process.env.TESTER_NETWORK_BETA_ENABLED === "true";
                  const globalKilled = process.env.TESTER_NETWORK_BETA_KILL_SWITCH === "1" ||
                    process.env.TESTER_NETWORK_BETA_KILL_SWITCH === "true";
                  if (
                    environment !== "staging" ||
                    (process.env.BOSS_ENVIRONMENT?.trim() || "staging") !== "staging" ||
                    !globalEnabled ||
                    globalKilled ||
                    !currentConfig.externalBrandId ||
                    payloadExternalBrandId !== currentConfig.externalBrandId ||
                    beta?.enabled !== true ||
                    beta?.healthy === false ||
                    (operation !== "suspend" && operation !== "resume") ||
                    (cohort !== "direct_tester" && cohort !== "staff_preview") ||
                    !operations.includes(operation) ||
                    !cohorts.includes(cohort) ||
                    !currentConfig.orderSubmissionEnabled ||
                    !currentConfig.reconciliationEnabled ||
                    !currentConfig.callbackProcessingEnabled ||
                    !["staging_writes", "beta"].includes(currentConfig.rolloutStage)
                  ) {
                    throw new BossRepositoryError(
                      "Ambiguous Tester beta submission retry blocked by current safety gates",
                      403,
                    );
                  }
                  const currentBossConfig = toBossConfig(currentConfig);
                  assertBossWriteAllowed(currentBossConfig);
                  return new BossGatewayClient(currentBossConfig).request<unknown>(
                    "POST",
                    "/v1/service-orders",
                    {
                      body: payload,
                      idempotent: true,
                      idempotencyKey: retryIdempotencyKey,
                      correlationId: retryTransactionId,
                    },
                  );
                })
              : await client.request<unknown>(
                  "POST",
                  "/v1/service-orders",
                  {
                    body: payload,
                    idempotent: true,
                    idempotencyKey: retryIdempotencyKey,
                    correlationId: retryTransactionId,
                  },
                );
          } catch (error) {
            if (betaOrigin && error instanceof BossRepositoryError && error.status < 500) {
              await db.update(bossServiceOrders).set({
                status: "failed",
                failureCode: "RETRY_BLOCKED_BY_BETA_GATE",
                failureMessage: safeMessage(error),
                completedAt: new Date(),
                nextPollAt: null,
                updatedAt: new Date(),
              }).where(eq(bossServiceOrders.id, order.id));
              await db.insert(bossServiceOrderStatusHistory).values({
                orderId: order.id,
                status: "failed",
                source: "reconciliation",
                message: safeMessage(error),
              });
              continue;
            }
            throw error;
          }
          const retriedExternal = bossServiceOrderSchema.parse(retryResponse.data);
          await db.update(bossServiceOrders).set({
            externalOrderId: retriedExternal.id,
            submittedAt: order.submittedAt ?? new Date(),
            failureCode: null,
            failureMessage: null,
            nextPollAt: new Date(Date.now() + nextPollDelayMs(order.pollAttemptCount)),
            updatedAt: new Date(),
          }).where(eq(bossServiceOrders.id, order.id));
          await db.insert(bossServiceOrderExternalRefs).values({
            orderId: order.id,
            provider: "boss",
            referenceType: "order",
            externalId: retriedExternal.id,
          }).onConflictDoNothing();
          await applyExternalOrderState(order.id, retriedExternal, "poll");
          await db.update(bossServiceOrders).set({
            lastPolledAt: new Date(),
            pollAttemptCount: order.pollAttemptCount + 1,
            updatedAt: new Date(),
          }).where(eq(bossServiceOrders.id, order.id));
          continue;
        }
        if (!order.externalOrderId) continue;
        const response = await client.request<unknown>(
          "GET", `/v1/service-orders/${encodeURIComponent(order.externalOrderId)}`,
        );
        const external = bossServiceOrderSchema.parse(response.data);
        await applyExternalOrderState(order.id, external, "poll");
        await db.update(bossServiceOrders).set({
          lastPolledAt: new Date(),
          pollAttemptCount: order.pollAttemptCount + 1,
          updatedAt: new Date(),
        }).where(eq(bossServiceOrders.id, order.id));
      } catch (error) {
        failures += 1;
        const attempts = order.pollAttemptCount + 1;
        await db.update(bossServiceOrders).set({
          lastPolledAt: new Date(), pollAttemptCount: attempts,
          nextPollAt: new Date(Date.now() + nextPollDelayMs(attempts)),
          failureMessage: safeMessage(error), updatedAt: new Date(),
        }).where(eq(bossServiceOrders.id, order.id));
      }
    }
    await db.update(bossReconciliationRuns).set({
      status: failures ? "partial" : "completed", scannedCount: scanned,
      completedAt: new Date(), updatedAt: new Date(),
    }).where(eq(bossReconciliationRuns.id, runId));
    return { runId, scanned, failures };
  } catch (error) {
    await db.update(bossReconciliationRuns).set({
      status: "failed", error: safeMessage(error), scannedCount: scanned,
      completedAt: new Date(), updatedAt: new Date(),
    }).where(eq(bossReconciliationRuns.id, runId));
    throw error;
  }
}

/** Shadow-only comparison: reads legacy user/line state and writes observations, never legacy rows. */
export async function compareLegacyShadow(
  brandId: string,
  environment: BossEnvironment,
  userId: string,
  boss: BossServiceSnapshot | null,
) {
  const configRow = await requireBrandConfig(brandId, environment);
  if (!deriveBossCapabilities(toBossConfig(configRow)).shadowComparison) {
    throw new BossRepositoryError("Legacy comparison requires shadow rollout stage", 403);
  }
  const [user] = await db.select({
    id: users.id, lifecycleState: users.oxioLineStatus,
    msisdn: users.oxioPhoneNumber, simId: users.oxioIccid,
  }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new BossRepositoryError("User not found", 404);
  const [line] = await db.select({ planId: oxioLines.planId }).from(oxioLines)
    .where(eq(oxioLines.userId, userId)).limit(1);
  const legacy: LegacyServiceSnapshot = {
    subscriberId: user.id,
    lifecycleState: user.lifecycleState ?? "unknown",
    offeringId: line?.planId ?? null,
    msisdn: user.msisdn,
    simId: user.simId,
  };
  const observations = compareLegacyToBoss(legacy, boss);
  for (const observation of observations) {
    const key = createHash("sha256")
      .update(`${userId}:${observation.field}:${observation.legacyValue}:${observation.bossValue}`)
      .digest("hex");
    await db.insert(bossReconciliationObservations).values({
      brandId, environment, source: "boss", observationKey: key,
      entityType: "subscriber", internalEntityId: userId,
      externalEntityId: boss?.subscriberId ?? null, observationType: "legacy_drift",
      driftType: observation.field, severity: observation.severity, status: "open",
      internalSnapshot: redactBossValue(legacy),
      externalSnapshot: redactBossValue(boss ?? {}),
      details: {},
    }).onConflictDoUpdate({
      target: [
        bossReconciliationObservations.brandId,
        bossReconciliationObservations.environment,
        bossReconciliationObservations.observationKey,
      ],
      set: { lastObservedAt: new Date(), status: "open", updatedAt: new Date() },
    });
  }
  return observations;
}

export function summarizeBossCatalogState<
  T extends {
    sourceState: string;
    lifecycleStatus: string;
    freshUntil: Date | null;
  },
>(
  rows: ReadonlyArray<T>,
  configs: ReadonlyArray<{
    rolloutStage: string;
    lastCatalogSyncAt: Date | null;
  }>,
  now = new Date(),
) {
  // Retired/stale rows are removal tombstones, not a stale mirror. Keep them
  // for removal counts/history, but exclude them from operational state,
  // alignment, and freshness calculations.
  const mirrorRows = rows.filter((row) =>
    !(row.lifecycleStatus === "retired" && row.sourceState === "stale"),
  );
  const states = new Set(mirrorRows.map((row) => row.sourceState));
  const latestSync = configs.reduce<Date | null>(
    (latest, row) => row.lastCatalogSyncAt && (!latest || row.lastCatalogSyncAt > latest)
      ? row.lastCatalogSyncAt : latest,
    null,
  );
  const status =
    states.has("simulated") || (configs.some((row) => row.rolloutStage === "simulation") && !mirrorRows.length) ? "simulated" :
    states.has("unavailable") ? "unavailable" :
    states.has("stale") || mirrorRows.some((row) => !row.freshUntil || row.freshUntil < now) ? "stale" :
    mirrorRows.length ? "live" : "unknown";
  return { mirrorRows, latestSync, status };
}

export async function getBossDiagnostics(brandId?: string) {
  const configCondition = brandId ? eq(bossBrandConfigs.brandId, brandId) : undefined;
  const configs = await transactionDb.select({
    id: bossBrandConfigs.id,
    brandId: bossBrandConfigs.brandId,
    environment: bossBrandConfigs.environment,
    rolloutStage: bossBrandConfigs.rolloutStage,
    externalBrandId: bossBrandConfigs.externalBrandId,
    catalogSyncEnabled: bossBrandConfigs.catalogSyncEnabled,
    orderSubmissionEnabled: bossBrandConfigs.orderSubmissionEnabled,
    callbackProcessingEnabled: bossBrandConfigs.callbackProcessingEnabled,
    reconciliationEnabled: bossBrandConfigs.reconciliationEnabled,
    lastCatalogSyncAt: bossBrandConfigs.lastCatalogSyncAt,
    config: bossBrandConfigs.config,
    createdAt: bossBrandConfigs.createdAt,
    updatedAt: bossBrandConfigs.updatedAt,
  }).from(bossBrandConfigs).where(configCondition);
  const [catalogRows, assignments, orderRows, callbackRows, runs, observations, resources, expiredHolds, externalBindings, blockedCommercial, pendingReviews] = await Promise.all([
    transactionDb.select().from(bossCatalogOfferings).where(brandId ? eq(bossCatalogOfferings.brandId, brandId) : undefined),
    transactionDb.select().from(userServiceTemplateAssignments),
    transactionDb.select().from(bossServiceOrders).where(brandId ? eq(bossServiceOrders.brandId, brandId) : undefined),
    transactionDb.select({
      duplicateCount: bossCallbackEvents.duplicateCount,
      occurredAt: bossCallbackEvents.occurredAt,
      receivedAt: bossCallbackEvents.receivedAt,
      status: bossCallbackEvents.status,
    }).from(bossCallbackEvents).where(brandId ? eq(bossCallbackEvents.brandId, brandId) : undefined),
    transactionDb.select().from(bossReconciliationRuns).where(brandId ? eq(bossReconciliationRuns.brandId, brandId) : undefined)
      .orderBy(desc(bossReconciliationRuns.createdAt)).limit(1),
    transactionDb.select({
      observationType: bossReconciliationObservations.observationType,
      driftType: bossReconciliationObservations.driftType,
      status: bossReconciliationObservations.status,
    }).from(bossReconciliationObservations).where(and(
      brandId ? eq(bossReconciliationObservations.brandId, brandId) : undefined,
      eq(bossReconciliationObservations.status, "open"),
    )),
    transactionDb.select({ status: bossResourceInventory.status }).from(bossResourceInventory)
      .where(brandId ? eq(bossResourceInventory.brandId, brandId) : undefined),
    transactionDb.select({ id: bossResourceHolds.id }).from(bossResourceHolds).where(and(
      brandId ? eq(bossResourceHolds.brandId, brandId) : undefined,
      eq(bossResourceHolds.status, "EXPIRED"),
    )),
    transactionDb.select({
      id: catalogExternalBindings.id,
      target: catalogExternalBindings.target,
      status: catalogExternalBindings.status,
      metadata: catalogExternalBindings.metadata,
      brandId: catalogExternalBindings.brandId,
      environment: catalogExternalBindings.environment,
    }).from(catalogExternalBindings).where(and(
      brandId ? eq(catalogExternalBindings.brandId, brandId) : undefined,
      inArray(catalogExternalBindings.target, ["direct_ocs", "direct_hss"]),
      isNull(catalogExternalBindings.effectiveTo),
    )),
    transactionDb.select({ id: catalogCommercialTemplateRevisions.id })
      .from(catalogCommercialTemplateRevisions)
      .leftJoin(catalogCompatibilityMappings, and(
        eq(catalogCompatibilityMappings.commercialRevisionId, catalogCommercialTemplateRevisions.id),
        eq(catalogCompatibilityMappings.isPrimary, true),
        eq(catalogCompatibilityMappings.status, "active"),
      ))
      .where(or(
        eq(catalogCommercialTemplateRevisions.orderable, false),
        isNull(catalogCompatibilityMappings.id),
      )),
    transactionDb.select({ id: catalogMigrationReviews.id }).from(catalogMigrationReviews)
      .where(eq(catalogMigrationReviews.status, "pending")),
  ]);
  const now = Date.now();
  const catalogSummary = summarizeBossCatalogState(catalogRows, configs, new Date(now));
  const catalogMirrorRows = catalogSummary.mirrorRows;
  const latestSync = catalogSummary.latestSync;
  const catalogStatus = catalogSummary.status;
  const externalTemplates = new Set(catalogMirrorRows.map((row) => row.externalOfferingId));
  const assignedWithTemplate = assignments.filter((row) => Boolean(row.externalTemplateId));
  const aligned = assignedWithTemplate.filter((row) => externalTemplates.has(row.externalTemplateId!)).length;
  const missingTemplates = assignments.filter((row) => !row.externalTemplateId).length;
  const mismatched = assignedWithTemplate.length - aligned;
  const orderTotal = orderRows.length;
  const callbackLags = callbackRows
    .filter((row) => row.occurredAt)
    .map((row) => Math.max(0, row.receivedAt.getTime() - row.occurredAt!.getTime()))
    .sort((a, b) => a - b);
  const percentile = (p: number) => callbackLags.length
    ? callbackLags[Math.min(callbackLags.length - 1, Math.floor((callbackLags.length - 1) * p))]
    : null;
  const latestRun = runs[0] ?? null;
  const outstanding = observations.length;
  const legacyObservations = observations.filter((row) => row.observationType === "legacy_drift");
  const legacyOnly = legacyObservations.filter((row) => row.driftType === "missing_in_boss").length;
  const gateOpen = configs.some((row) => {
    try {
      return deriveBossCapabilities(toBossConfig(row)).writes && row.orderSubmissionEnabled;
    } catch { return false; }
  });
  const killSwitchActive = configs.length > 0 && configs.every((row) => row.rolloutStage === "killed");
  const quarantinedResources = resources.filter((row) => row.status === "QUARANTINED").length;
  const errors = [
    ...configs.filter((row) => row.rolloutStage === "killed").map(() => ({
      component: "rollout", code: "KILL_SWITCH_ACTIVE", retryable: false,
    })),
    ...configs.filter((row) => !row.externalBrandId).map(() => ({
      component: "configuration", code: "EXTERNAL_BRAND_MISSING", retryable: false,
    })),
    ...(catalogStatus === "unavailable" ? [{
      component: "catalog", code: "CATALOG_UNAVAILABLE", retryable: true, retryAfterSeconds: 60,
    }] : []),
    ...(quarantinedResources ? [{
      component: "inventory", code: "RESOURCE_QUARANTINED", retryable: false,
    }] : []),
    ...(expiredHolds.length ? [{
      component: "inventory", code: "HOLD_EXPIRED", retryable: false,
    }] : []),
  ];
  const overallStatus =
    killSwitchActive || catalogStatus === "unavailable" ? "unhealthy" :
    errors.length || outstanding || catalogStatus === "stale" ? "degraded" :
    gateOpen ? "healthy" : "simulated";
  return {
    generatedAt: new Date().toISOString(),
    overallStatus,
    rollout: {
      gateOpen,
      rolloutPercent: gateOpen ? 100 : 0,
      eligible: configs.length ? configs.some((row) => row.rolloutStage !== "killed") : null,
      killSwitchActive,
    },
    integrations: [
      ...configs.map((row) => ({
      name: `BOSS ${row.environment}`,
      status: row.rolloutStage === "killed" ? "unavailable" : row.rolloutStage === "simulation" ? "simulated" :
        safeJsonObject(row.config).catalogLastFailureAt ? "degraded" :
        row.externalBrandId ? "healthy" : "unavailable",
      lastCheckedAt: row.lastCatalogSyncAt?.toISOString() ?? null,
      safeErrorCode: typeof safeJsonObject(row.config).catalogLastFailureCode === "string"
        ? safeJsonObject(row.config).catalogLastFailureCode as string
        : row.externalBrandId ? null : "EXTERNAL_BRAND_MISSING",
      })),
      {
        name: "Inventory reconciliation",
        status: quarantinedResources ? "degraded" : "healthy",
        safeErrorCode: quarantinedResources ? "RESOURCE_QUARANTINED" : null,
      },
    ],
    catalog: {
      status: catalogStatus,
      lastSuccessfulSyncAt: latestSync?.toISOString() ?? null,
      ageSeconds: latestSync ? Math.max(0, Math.floor((now - latestSync.getTime()) / 1000)) : null,
      itemCount: catalogMirrorRows.length,
      changedOfferings: configs.reduce((total, config) => {
        const value = safeJsonObject(config.config).catalogLastChanged;
        return total + (typeof value === "number" ? value : 0);
      }, 0),
      removedOfferings: catalogRows.filter((row) => row.lifecycleStatus === "retired" && row.sourceState === "stale").length,
      unmappedOfferings: catalogMirrorRows.filter((row) => !row.serviceProfileId).length,
      blockedCommercialTemplates: blockedCommercial.length,
      pendingMappingReviews: pendingReviews.length,
      contentVersions: configs.map((config) => {
        const safeConfig = config.config && typeof config.config === "object"
          ? config.config as JsonObject : {};
        return {
          brandId: config.brandId,
          environment: config.environment,
          contentVersion: typeof safeConfig.catalogContentVersion === "string"
            ? safeConfig.catalogContentVersion : null,
          fullSnapshot: safeConfig.catalogFullSnapshot === true,
          changed: typeof safeConfig.catalogLastChanged === "number"
            ? safeConfig.catalogLastChanged : null,
          removed: typeof safeConfig.catalogLastRemoved === "number"
            ? safeConfig.catalogLastRemoved : null,
        };
      }),
    },
    directTargets: externalBindings.map((binding) => {
      const metadata = binding.metadata && typeof binding.metadata === "object"
        ? binding.metadata as JsonObject : {};
      return {
        id: binding.id,
        target: binding.target,
        brandId: binding.brandId,
        environment: binding.environment,
        status: binding.status,
        contractVersion: typeof metadata.contractVersion === "string" ? metadata.contractVersion : null,
        requiredContractVersion: typeof metadata.requiredContractVersion === "string" ? metadata.requiredContractVersion : null,
        health: {
          // Direct OCS/HSS adapters are not authoritative in this service.
          // Never surface operator-supplied metadata as a health assertion.
          status: "unverified",
          checkedAt: null,
        },
      };
    }),
    profileTemplateAlignment: {
      status: mismatched || missingTemplates ? "drifted" : assignments.length ? "aligned" : "unknown",
      profiles: assignments.length,
      templates: assignedWithTemplate.length,
      aligned,
      mismatched,
      missingTemplates,
    },
    orders: {
      total: orderTotal,
      pending: orderRows.filter((row) => row.status === "pending" || row.status === "in_progress").length,
      completed: orderRows.filter((row) => row.status === "confirmed").length,
      failed: orderRows.filter((row) => row.status === "failed" || row.status === "partial").length,
      correlated: orderRows.filter((row) => Boolean(row.externalOrderId || row.correlationId)).length,
      uncorrelated: orderRows.filter((row) => !row.externalOrderId && !row.correlationId).length,
    },
    callbacks: {
      status: callbackRows.some((row) => row.status === "failed") ? "degraded" : callbackRows.length ? "healthy" : "unknown",
      received: callbackRows.length,
      deduplicated: callbackRows.reduce((sum, row) => sum + row.duplicateCount, 0),
      duplicateRatePercent: callbackRows.length
        ? Math.round((callbackRows.reduce((sum, row) => sum + row.duplicateCount, 0) / callbackRows.length) * 10000) / 100
        : null,
      lagP50Ms: percentile(0.5), lagP95Ms: percentile(0.95),
      lagMaxMs: callbackLags.length ? callbackLags[callbackLags.length - 1] : null,
      lastReceivedAt: callbackRows.reduce<Date | null>(
        (latest, row) => !latest || row.receivedAt > latest ? row.receivedAt : latest, null,
      )?.toISOString() ?? null,
    },
    reconciliation: {
      status: latestRun?.status === "completed" ? "healthy" :
        latestRun?.status === "partial" ? "degraded" :
        latestRun?.status === "failed" ? "unhealthy" : "unknown",
      lastRunAt: latestRun?.completedAt?.toISOString() ?? latestRun?.startedAt?.toISOString() ?? null,
      scanned: latestRun?.scannedCount ?? null,
      matched: latestRun ? Math.max(0, latestRun.scannedCount - latestRun.driftCount) : null,
      repaired: 0,
      outstanding,
    },
    legacyVsBoss: {
      status: legacyObservations.length ? "drifted" : configs.some((row) => row.rolloutStage === "shadow") ? "aligned" : "unknown",
      compared: legacyObservations.length,
      matching: 0,
      drifted: legacyObservations.length - legacyOnly,
      legacyOnly,
      bossOnly: 0,
    },
    errors,
    retryHint: errors.some((error) => error.retryable)
      ? "A dependency is temporarily unavailable; retry after the indicated delay."
      : null,
  };
}

/** Best-effort bridge for legacy subscription creation; never changes its result. */
export async function syncServiceTemplateAssignmentForPlan(
  userId: string,
  planId: string,
  source = "subscription_resolution",
): Promise<void> {
  const [plan] = await db.select({
    serviceProfileId: plans.serviceProfileId,
    brandId: plans.brandId,
  }).from(plans).where(eq(plans.id, planId)).limit(1);
  if (!plan?.serviceProfileId) return;
  const environment = getBossConfig().environment;
  const [mapped] = plan.brandId
    ? await transactionDb.select({
      externalOfferingId: bossCatalogOfferings.externalOfferingId,
      version: bossCatalogOfferings.version,
    })
      .from(bossCatalogOfferings).where(and(
        eq(bossCatalogOfferings.brandId, plan.brandId),
        eq(bossCatalogOfferings.environment, environment),
        eq(bossCatalogOfferings.serviceProfileId, plan.serviceProfileId),
        eq(bossCatalogOfferings.sourceState, "live"),
        eq(bossCatalogOfferings.lifecycleStatus, "active"),
        sql`${bossCatalogOfferings.freshUntil} > NOW()`,
      )).limit(1)
    : [];
  const [existing] = await db.select().from(userServiceTemplateAssignments)
    .where(eq(userServiceTemplateAssignments.userId, userId)).limit(1);
  // Legacy subscription flow may only adopt an explicitly validated catalog
  // mapping. It never infers or carries an unvalidated external template.
  const externalTemplateId = mapped?.externalOfferingId;
  // A catalog outage/stale mirror must never erase a previously authoritative
  // reference for the same effective profile. A later explicit mapping update
  // is the only path that changes it.
  if (existing && existing.serviceProfileId === plan.serviceProfileId && !externalTemplateId) return;
  if (
    existing &&
    existing.serviceProfileId === plan.serviceProfileId &&
    (existing.externalTemplateId ?? null) === (externalTemplateId ?? null) &&
    (existing.templateVersion ?? null) === (mapped?.version ?? null)
  ) return;
  await assignServiceTemplate({
    userId,
    serviceProfileId: plan.serviceProfileId,
    source,
    externalTemplateId,
    templateVersion: mapped?.version ?? existing?.templateVersion ?? undefined,
    ...(externalTemplateId && plan.brandId ? { brandId: plan.brandId, environment } : {}),
    metadata: { planId },
  });
}

export async function getServiceTemplateAlignment(userId: string) {
  const [assignment] = await db.select({
    userId: userServiceTemplateAssignments.userId,
    serviceProfileId: userServiceTemplateAssignments.serviceProfileId,
    revision: userServiceTemplateAssignments.revision,
    externalTemplateId: userServiceTemplateAssignments.externalTemplateId,
    templateVersion: userServiceTemplateAssignments.templateVersion,
    effectiveAt: userServiceTemplateAssignments.effectiveAt,
    profileName: serviceProfiles.name,
    profileCode: serviceProfiles.code,
  }).from(userServiceTemplateAssignments)
    .innerJoin(serviceProfiles, eq(userServiceTemplateAssignments.serviceProfileId, serviceProfiles.id))
    .where(eq(userServiceTemplateAssignments.userId, userId)).limit(1);
  if (!assignment) throw new BossRepositoryError("Subscriber has no service-template assignment", 404);
  return {
    ...assignment,
    status: assignment.externalTemplateId ? "referenced" : "missing_template",
  };
}

export async function listSchedulableBossConfigs() {
  return transactionDb.select().from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.reconciliationEnabled, true),
    sql`${bossBrandConfigs.rolloutStage} NOT IN ('simulation', 'killed')`,
  ));
}

/** Write-capable tenants require integrity evidence even if order polling is disabled. */
export async function listWriteEnabledBossConfigs() {
  return transactionDb.select().from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.orderSubmissionEnabled, true),
    inArray(bossBrandConfigs.rolloutStage, ["staging_writes", "beta", "cutover"]),
  ));
}

export async function listCatalogSyncConfigs() {
  return transactionDb.select().from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.catalogSyncEnabled, true),
    sql`${bossBrandConfigs.rolloutStage} NOT IN ('simulation', 'killed')`,
    sql`(
      ${bossBrandConfigs.lastCatalogSyncAt} IS NULL OR
      ${bossBrandConfigs.lastCatalogSyncAt} <= NOW() - make_interval(
        secs => LEAST(
          GREATEST(COALESCE((${bossBrandConfigs.config}->>'catalogSyncIntervalSeconds')::int, 900), 60),
          3600
        )
      )
    )`,
  ));
}
