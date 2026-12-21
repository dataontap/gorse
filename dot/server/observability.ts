import { randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  OBSERVABILITY_EVIDENCE_VERSION,
  evidenceRequestSchema,
  normalizedObservationSchema,
  type DimensionFilter,
  type EvidenceRequest,
  type EvidenceSnapshot,
  type NormalizedObservation,
  type ObservabilityScope,
  getObservabilityMetric,
} from "@shared/observability";
import {
  STANDARD_READ_ONLY_SOURCE_DESCRIPTORS,
  buildBlockedTelecomSourceDescriptors,
  sanitizeAdapterError,
  type SourceAdapterDescriptor,
} from "./observability-adapters";
import { buildDimensionSqlPredicate, validateObservationDimensionFacts } from "@shared/observability-dimensions";

export const isObservabilityEnabled = () => process.env.OBSERVABILITY_ENABLED !== "false";

/** A caller-owned pinned client used to compose a larger durable transaction. */
export interface ObservabilityPersistenceClient {
  query(text: string, values?: readonly unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

const MAX_STALE_SECONDS = 24 * 60 * 60;
export function sanitizeObservabilityError(error: unknown): string {
  return sanitizeAdapterError(error).replace(/[\r\n\t]+/g, " ").slice(0, 300) || "Collection failed";
}

export function publicSource(source: any) {
  // Explicit projection prevents endpoint/authConfig/raw vendor errors escaping
  // through this registry surface.
  return {
    id: source.id, name: source.name, description: source.description,
    sourceType: source.source_type ?? source.sourceType,
    organizationId: source.organization_id ?? source.organizationId,
    brandId: source.brand_id ?? source.brandId,
    provider: source.provider, sourcePurpose: source.source_purpose ?? source.sourcePurpose,
    environmentScope: source.environment_scope ?? source.environmentScope,
    ownerUserId: source.owner_user_id ?? source.ownerUserId,
    collectionMethod: source.collection_method ?? source.collectionMethod,
    upstreamFeedId: source.upstream_feed_id ?? source.upstreamFeedId ?? null,
    upstreamSignalId: source.upstream_signal_id ?? source.upstreamSignalId ?? null,
    restrictedSource: source.restricted_source ?? source.restrictedSource ?? false,
    signalFamilies: source.signal_families ?? source.signalFamilies ?? [],
    connectionStatus: source.connection_status ?? source.connectionStatus ?? "unverified",
    contractStatus: source.contract_status ?? source.contractStatus ?? "blocked",
    freshnessSeconds: source.freshness_seconds ?? source.freshnessSeconds ?? null,
    freshnessSlaSeconds: source.freshness_sla_seconds ?? source.freshnessSlaSeconds ?? null,
    completeness: source.completeness == null ? null : Number(source.completeness),
    lagSeconds: source.lag_seconds ?? source.lagSeconds ?? null,
    lastSuccessfulCollectionAt: source.last_successful_collection_at ?? source.lastSuccessfulCollectionAt ?? null,
    sanitizedError: source.sanitized_error ?? source.sanitizedError ?? null,
    isEnabled: source.is_enabled ?? source.isEnabled,
    status: source.status,
  };
}

export async function listObservabilitySources(scope: ObservabilityScope, includeRestricted = false) {
  const result = await sessionPool.query(
    `SELECT id, name, description, source_type, organization_id, brand_id,
            provider, source_purpose, environment_scope, owner_user_id,
            collection_method, upstream_feed_id, upstream_signal_id, restricted_source, signal_families, connection_status, contract_status,
            freshness_seconds, freshness_sla_seconds, completeness, lag_seconds,
            last_successful_collection_at, sanitized_error, is_enabled, status
       FROM data_sources
      WHERE ($1::varchar IS NULL OR organization_id IS NULL OR organization_id = $1)
        AND ($2::varchar IS NULL OR brand_id = $2)
         AND (COALESCE(restricted_source, false) = false OR $3::boolean = true)
      ORDER BY name ASC
      LIMIT 250`,
    [scope.organizationId ?? null, scope.brandId ?? null, includeRestricted],
  );
  return result.rows.map(publicSource);
}

const descriptorSourceType = (descriptor: SourceAdapterDescriptor) =>
  descriptor.provider === "kafka_msk" ? "kafka" : "api_poll";

/**
 * Materializes capability descriptors into the existing `data_sources`
 * registry, rather than maintaining a parallel monitoring registry. Entries
 * are deliberately disconnected/blocked until secure connection management
 * and the documented read-only preflight approve a real source.
 */
export async function ensureObservabilityRegistryDescriptors(): Promise<void> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["observability-standard-source-descriptors-v1"]);
    for (const descriptor of [...STANDARD_READ_ONLY_SOURCE_DESCRIPTORS, ...buildBlockedTelecomSourceDescriptors()]) {
      const name = `Observability · ${descriptor.provider}`;
      await client.query(
        `INSERT INTO data_sources
          (name, source_type, description, provider, source_purpose, collection_method, signal_families,
           connection_status, contract_status, is_enabled, metadata, observability_managed)
         SELECT $1,$2,$3,$4,$5,$6,$7::jsonb,$8,'blocked',false,$9::jsonb,true
          WHERE NOT EXISTS (SELECT 1 FROM data_sources WHERE name = $1)`,
        [
          name, descriptorSourceType(descriptor), descriptor.statusDetail, descriptor.provider, descriptor.purpose,
          descriptor.collectionMethod, JSON.stringify(descriptor.signalFamilies),
          descriptor.connectionStatus === "blocked" ? "blocked" : "disconnected",
          JSON.stringify({ adapterContractVersion: descriptor.contractVersion, registryManaged: true }),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export interface ApprovedCollectionRunner {
  collect(source: ReturnType<typeof publicSource>): Promise<{
    observations: NormalizedObservation[];
    quality?: { freshnessSeconds?: number | null; completeness?: number | null; lagSeconds?: number | null };
  }>;
}

// This registry is intentionally server-only: no route accepts an endpoint,
// credential, query, or adapter class from the browser. A secure connection
// manager may register a runner only after its own documented preflight.
const collectionRunners = new Map<string, ApprovedCollectionRunner>();
let approvedCollectionRunnerFactory: ((source: ReturnType<typeof publicSource>) => ApprovedCollectionRunner) | null = null;
export function registerApprovedCollectionRunner(sourceId: string, runner: ApprovedCollectionRunner): void {
  collectionRunners.set(sourceId, runner);
}
export function unregisterApprovedCollectionRunner(sourceId: string): void {
  collectionRunners.delete(sourceId);
}
/** Startup-only server composition hook for secure persisted collectors. */
export function configureApprovedCollectionRunnerFactory(
  factory: ((source: ReturnType<typeof publicSource>) => ApprovedCollectionRunner) | null,
): void {
  approvedCollectionRunnerFactory = factory;
}

export async function runApprovedCollection(sourceId: string) {
  const sourceResult = await sessionPool.query(
    `SELECT id, name, description, source_type, organization_id, brand_id, provider, source_purpose,
            environment_scope, owner_user_id, collection_method, upstream_feed_id, upstream_signal_id, signal_families, connection_status,
            contract_status, freshness_seconds, freshness_sla_seconds, completeness, lag_seconds, last_successful_collection_at,
            sanitized_error, is_enabled, status
       FROM data_sources WHERE id = $1 LIMIT 1`,
    [sourceId],
  );
  const source = sourceResult.rows[0] ? publicSource(sourceResult.rows[0]) : null;
  if (!source) throw Object.assign(new Error("Data source not found"), { status: 404 });
  if (source.contractStatus !== "approved" || source.connectionStatus !== "connected" || !source.isEnabled) {
    throw Object.assign(new Error("Source is blocked until an approved read-only contract and connection preflight succeed"), { status: 409 });
  }
  const runner = collectionRunners.get(sourceId) ?? approvedCollectionRunnerFactory?.(source);
  if (!runner) throw Object.assign(new Error("No authorized collector is configured for this source"), { status: 409 });
  try {
    const result = await runner.collect(source);
    // Observation writes and their successful-collection metadata form one
    // durable outcome. In particular, never leave accepted observations behind
    // if the metadata/counter update fails after collection.
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      const persisted = await persistNormalizedObservations(result.observations, { client });
      await recordObservabilityCollectionSuccess(sourceId, result.quality, client);
      await client.query("COMMIT");
      return persisted;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (caught) {
    await recordObservabilityCollectionFailure(sourceId, caught);
    throw caught;
  }
}

/**
 * Called by read-only adapters. A pinned transaction makes replay protection
 * dependable on transaction-pooled Postgres. The source's configured scope is
 * checked before insert, so a collector cannot self-assert a different tenant.
 */
export async function persistNormalizedObservations(
  input: NormalizedObservation[],
  options: { readonly client?: ObservabilityPersistenceClient } = {},
) {
  if (!isObservabilityEnabled()) throw new Error("Observability is disabled");
  if (input.length === 0) return { accepted: 0, duplicate: 0 };
  if (input.length > 500) throw new Error("Observation batch exceeds 500 records");
  const observations = input.map((item) => normalizedObservationSchema.parse(item));
  const ownedClient = options.client ? null : await sessionPool.connect();
  const client: ObservabilityPersistenceClient = options.client ?? ownedClient!;
  const ownsTransaction = ownedClient !== null;
  let accepted = 0;
  try {
    if (ownsTransaction) await client.query("BEGIN");
    for (const item of observations) {
      // pg_advisory_xact_lock is deliberately inside the pinned client/BEGIN.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${item.sourceId}:${item.sourceVersion}:${item.externalEventId}`,
      ]);
      const source = await client.query(
        `SELECT organization_id, brand_id, environment_scope, upstream_feed_id, upstream_signal_id
           FROM data_sources WHERE id = $1 AND is_enabled = true FOR SHARE`,
        [item.sourceId],
      );
      if (!source.rows[0]) throw new Error("Observation source is unavailable or disabled");
      const configured = source.rows[0];
      if (
        (configured.organization_id && configured.organization_id !== item.scope.organizationId) ||
        (configured.brand_id && configured.brand_id !== item.scope.brandId) ||
        (configured.environment_scope && configured.environment_scope !== item.scope.environment)
      ) throw new Error("Observation scope does not match verified source scope");
      const definition = getObservabilityMetric(item.metricId);
      if (!definition || item.unit !== definition.unit) {
        throw new Error("Observation metric unit does not match its registered definition");
      }
      const facts = item.dimensionFacts ?? validateObservationDimensionFacts(
        Object.entries(item.dimensions).map(([dimension, value]) => ({
          dimension,
          value: dimension === "sourceLoad" ? Number(value)
            : dimension === "incidentExposure" ? value === "true"
            : dimension === "serviceActivationDate" ? new Date(value)
            : value,
          observedAt: item.observedAt,
          provenance: dimension === "deviceOs" && item.deviceOsSource === "verified_service_telemetry"
            ? "verified_service_telemetry" : "source_declared",
          quality: dimension === "deviceOs" && item.deviceOsSource === "verified_service_telemetry" ? "verified" : "unknown",
        })),
      );
      const inserted = await client.query(
        `INSERT INTO observability_observations
          (source_id, source_version, external_event_id, protected_subject_reference, upstream_feed_id, metric_id, value, unit, denominator,
           observed_at, ingested_at, organization_id, brand_id, environment, dimensions,
           attribution_confidence, classification, completeness, provenance)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19)
         ON CONFLICT DO NOTHING`,
        [
          item.sourceId, item.sourceVersion, item.externalEventId, item.protectedSubjectReference ?? null,
          configured.upstream_signal_id ?? configured.upstream_feed_id ?? null, item.metricId, item.value, item.unit, item.denominator ?? null, item.observedAt, item.ingestedAt ?? new Date(),
          item.scope.organizationId ?? null, item.scope.brandId ?? null, item.scope.environment ?? null,
          JSON.stringify(facts.length ? Object.fromEntries(facts.map((fact) => [fact.dimension, {
            value: fact.value instanceof Date ? fact.value.toISOString() : String(fact.value),
            observedAt: fact.observedAt.toISOString(), provenance: fact.provenance, quality: fact.quality,
          }])) : item.dimensions), item.attributionConfidence, item.classification,
          item.completeness, item.provenance,
        ],
      );
      accepted += inserted.rowCount ?? 0;
    }
    if (ownsTransaction) await client.query("COMMIT");
    return { accepted, duplicate: observations.length - accepted };
  } catch (error) {
    if (ownsTransaction) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (ownedClient) ownedClient.release();
  }
}

export async function recordObservabilityCollectionFailure(sourceId: string, error: unknown) {
  const message = sanitizeObservabilityError(error);
  await sessionPool.query(
    `UPDATE data_sources
        SET connection_status = 'error', sanitized_error = $2, last_error = $2,
            error_count = COALESCE(error_count, 0) + 1, updated_at = NOW()
      WHERE id = $1`,
    [sourceId, message],
  );
}

/** Adapter status hook; values are bounded operational metadata, not payloads. */
export async function recordObservabilityCollectionSuccess(
  sourceId: string,
  quality: { freshnessSeconds?: number | null; completeness?: number | null; lagSeconds?: number | null } = {},
  client: ObservabilityPersistenceClient = sessionPool,
) {
  const completeness = quality.completeness == null ? null : Math.max(0, Math.min(1, quality.completeness));
  const freshnessSeconds = quality.freshnessSeconds == null ? null : Math.max(0, Math.floor(quality.freshnessSeconds));
  const lagSeconds = quality.lagSeconds == null ? null : Math.max(0, Math.floor(quality.lagSeconds));
  await client.query(
    `UPDATE data_sources
        SET last_successful_collection_at = NOW(), last_sync_at = NOW(), connection_status = 'connected',
            sanitized_error = NULL, freshness_seconds = $2, completeness = $3, lag_seconds = $4,
            success_count = COALESCE(success_count, 0) + 1, updated_at = NOW()
      WHERE id = $1`,
    [sourceId, freshnessSeconds, completeness, lagSeconds],
  );
}

/**
 * The authorizer ID is resolved from the protected source configuration, never
 * accepted from an evidence request. It binds every membership reference to
 * the authority that registered its canonical crosswalk.
 */
export interface MembershipEvidenceScope {
  sourceId: string;
  sourceAuthorizerId: string;
  protectedSubjectReferences: readonly string[];
  scope: ObservabilityScope;
}

export function buildEvidenceQueryParts(request: EvidenceRequest, membership?: MembershipEvidenceScope, allowRestrictedSources = false) {
  const args: unknown[] = [request.window.from, request.window.to, request.metricIds];
  const where = ["observed_at >= $1", "observed_at < $2", "metric_id = ANY($3::text[])"];
  const add = (clause: string, value: unknown) => { args.push(value); where.push(clause.replace("?", `$${args.length}`)); };
  if (request.scope.organizationId) add("organization_id = ?", request.scope.organizationId);
  if (request.scope.brandId) add("brand_id = ?", request.scope.brandId);
  if (request.scope.environment) add("environment = ?", request.scope.environment);
  if (request.canonicalScope) {
    args.push(request.canonicalScope.accountId, request.canonicalScope.userId ?? null, request.canonicalScope.lineAssignmentId ?? null);
    const account = args.length - 2;
    const user = args.length - 1;
    const line = args.length;
    where.push(`EXISTS (SELECT 1 FROM observability_identity_crosswalks canonical_crosswalk
      WHERE canonical_crosswalk.source_id = o.source_id
        AND canonical_crosswalk.source_subject_reference = o.protected_subject_reference
        AND canonical_crosswalk.canonical_account_id = $${account}
        AND canonical_crosswalk.canonical_account_id = o.organization_id
        AND canonical_crosswalk.canonical_brand_id = o.brand_id
        AND canonical_crosswalk.environment = o.environment
        AND ($${user}::varchar IS NULL OR canonical_crosswalk.canonical_user_id = $${user})
        AND ($${line}::varchar IS NULL OR canonical_crosswalk.canonical_line_assignment_id = $${line})
        AND canonical_crosswalk.attribution_status = 'verified'
        AND canonical_crosswalk.valid_until > NOW())`);
  }
  const dimensions = buildDimensionSqlPredicate(request.filters, { parameterOffset: args.length });
  args.push(...dimensions.parameters);
  where.push(dimensions.sql);
  args.push(allowRestrictedSources);
  where.push(`EXISTS (SELECT 1 FROM data_sources source_visibility
    WHERE source_visibility.id = source_id
      AND (COALESCE(source_visibility.restricted_source, false) = false OR $${args.length}::boolean = true))`);
  if (membership) {
    args.push(
      membership.sourceId,
      membership.protectedSubjectReferences,
      membership.sourceAuthorizerId,
      membership.scope.organizationId,
      membership.scope.brandId,
      membership.scope.environment,
    );
    const sourceIndex = args.length - 5;
    const refsIndex = args.length - 4;
    const authorizerIndex = args.length - 3;
    const orgIndex = args.length - 2;
    const brandIndex = args.length - 1;
    const environmentIndex = args.length;
    where.push(`source_id = $${sourceIndex}`);
    where.push(`protected_subject_reference = ANY($${refsIndex}::text[])`);
    where.push(`EXISTS (
      SELECT 1 FROM observability_identity_crosswalks crosswalk
       WHERE crosswalk.source_id = o.source_id
         AND crosswalk.source_subject_reference = o.protected_subject_reference
          AND crosswalk.source_authorizer_id = $${authorizerIndex}
         AND crosswalk.canonical_account_id = $${orgIndex}
         AND crosswalk.canonical_brand_id = $${brandIndex}
         AND crosswalk.environment = $${environmentIndex}
         AND crosswalk.canonical_account_id = o.organization_id
         AND crosswalk.canonical_brand_id = o.brand_id
         AND crosswalk.environment = o.environment
         AND crosswalk.attribution_status = 'verified'
         AND crosswalk.valid_until > NOW()
    )`);
  }
  return { args, where: where.join(" AND ") };
}

export async function buildEvidenceSnapshot(rawRequest: EvidenceRequest, options: {
  actorUserId: string;
  restrictedConsumerContext?: boolean;
  allowRestrictedSources?: boolean;
  membership?: MembershipEvidenceScope & {
    snapshotId: string; sourceId: string; capturedAt: string; attribution: "verified" | "stale";
  };
}): Promise<EvidenceSnapshot> {
  const request = evidenceRequestSchema.parse(rawRequest);
  const { args, where } = buildEvidenceQueryParts(request, options.membership, options.allowRestrictedSources === true);
  const restrictedClause = options.restrictedConsumerContext || request.canonicalScope ? " AND classification <> 'demo'" : "";
  const result = await sessionPool.query(
    `WITH filtered AS MATERIALIZED (
       SELECT o.*
         FROM observability_observations o
        WHERE ${where}${restrictedClause}
      ), population AS (
        SELECT COUNT(*)::int AS total_count FROM filtered
      ), bounded AS (
        SELECT *
          FROM filtered
        ORDER BY observed_at DESC
        LIMIT 50000
      ), per_source_freshness AS (
        -- Coverage is deliberately computed over the complete filtered
        -- population, not only the newest bounded rows. A recent unrestricted
        -- source must not hide an older restricted, stale, or SLA-less source.
        SELECT o.metric_id, o.source_id, MAX(o.observed_at) AS latest_observed_at,
               COALESCE(ds.restricted_source, false) AS restricted_source,
               NULLIF(ds.freshness_sla_seconds, 0) AS freshness_sla_seconds
          FROM filtered o
          LEFT JOIN data_sources ds ON ds.id = o.source_id
         GROUP BY o.metric_id, o.source_id, ds.restricted_source, ds.freshness_sla_seconds
      ), source_coverage AS (
        SELECT metric_id,
               BOOL_OR(restricted_source) AS has_restricted_source,
               BOOL_OR(freshness_sla_seconds IS NULL) AS has_unknown_sla,
               BOOL_OR(freshness_sla_seconds IS NOT NULL
                 AND latest_observed_at < NOW() - (freshness_sla_seconds * INTERVAL '1 second')) AS has_stale_source
          FROM per_source_freshness
         GROUP BY metric_id
      ), aggregates AS (
        SELECT o.metric_id, (array_agg(o.unit ORDER BY o.observed_at DESC))[1] AS unit,
             array_agg(DISTINCT o.unit) AS units,
             (array_agg(o.value ORDER BY o.observed_at DESC))[1]::float8 AS latest_value,
             AVG(o.value)::float8 AS average_value, SUM(o.value)::float8 AS sum_value,
             SUM(o.value * o.denominator)::float8 AS weighted_numerator, SUM(o.denominator)::float8 AS denominator,
             COUNT(*)::int AS measurement_count, MAX(o.observed_at) AS measured_at,
             MAX(o.ingested_at) AS source_watermark, AVG(o.completeness)::float8 AS completeness,
             BOOL_AND(o.classification = 'measured') AS all_measured,
             BOOL_OR(o.classification = 'demo') AS has_demo,
             (array_agg(DISTINCT o.provenance))[1:20] AS provenance
        FROM bounded o
       GROUP BY o.metric_id
     )
      SELECT source_coverage.metric_id, aggregates.unit, aggregates.units, aggregates.latest_value,
             aggregates.average_value, aggregates.sum_value, aggregates.weighted_numerator, aggregates.denominator,
             aggregates.measurement_count, (population.total_count > 50000) AS scan_capped,
             aggregates.measured_at, aggregates.source_watermark, aggregates.completeness,
             aggregates.all_measured, aggregates.has_demo, aggregates.provenance,
             source_coverage.has_restricted_source, source_coverage.has_unknown_sla, source_coverage.has_stale_source
        FROM source_coverage
        LEFT JOIN aggregates ON aggregates.metric_id = source_coverage.metric_id
       CROSS JOIN population
      LIMIT 20`,
    args,
  );
  const byMetric = new Map(result.rows.map((row: any) => [row.metric_id, row]));
  const hasRestrictedContribution = result.rows.some((row: any) => row.has_restricted_source === true);
  const now = Date.now();
  const metrics = request.metricIds.map((metricId) => {
    const row: any = byMetric.get(metricId);
    if (!row) return {
      metricId, definition: getObservabilityMetric(metricId)!.definition, reducer: getObservabilityMetric(metricId)!.reducer,
      value: null, unit: getObservabilityMetric(metricId)!.unit, denominator: null, measurementCount: 0,
      measuredAt: null, provenance: [], completeness: 0, freshnessSeconds: null,
      availability: result.rows[0]?.scan_capped ? "partial" as const : "unavailable" as const,
      classification: "unavailable" as const,
      window: { from: request.window.from.toISOString(), to: request.window.to.toISOString() },
    };
    const definition = getObservabilityMetric(metricId)!;
    const denominator = row.denominator == null ? null : Number(row.denominator);
    // Do not combine or label a source's incompatible unit as the canonical
    // unit. There is deliberately no implicit conversion at this boundary.
    const unitCompatible = Array.isArray(row.units) && row.units.length === 1 && row.units[0] === definition.unit;
    const calculatedValue = definition.reducer === "sum" ? Number(row.sum_value)
      : definition.reducer === "weighted_ratio"
        ? (denominator && denominator > 0 ? Number(row.weighted_numerator) / denominator : null)
        : definition.reducer === "latest" ? Number(row.latest_value)
        : Number(row.average_value);
    const value = unitCompatible ? calculatedValue : null;
    if (!row.measured_at) return {
      metricId, definition: definition.definition, reducer: definition.reducer, value: null, unit: definition.unit,
      denominator: null, measurementCount: 0, measuredAt: null, provenance: [], completeness: 0,
      freshnessSeconds: null, availability: row.scan_capped ? "partial" as const : "unavailable" as const,
      classification: "unavailable" as const,
      window: { from: request.window.from.toISOString(), to: request.window.to.toISOString() },
    };
    const freshnessSeconds = Math.max(0, Math.floor((now - new Date(row.measured_at).getTime()) / 1000));
    const classification: "measured" | "derived" | "demo" = row.has_demo && !row.all_measured ? "demo"
      : row.all_measured ? "measured" : "derived";
    // A capped population has unknown omitted coverage even if all retained
    // rows report completeness=1. Keep that uncertainty explicit in evidence.
    const completeness = Math.max(0, Math.min(
      row.scan_capped ? 0.999 : 1,
      Number(row.completeness),
    ));
    const availability: "available" | "partial" | "stale" | "unknown" =
      row.scan_capped ? "partial"
      : row.has_unknown_sla ? "unknown"
      : row.has_stale_source ? "stale"
      : row.scan_capped || !unitCompatible || completeness < 0.999 || classification !== "measured" || value === null ? "partial" : "available";
    return {
      metricId, definition: definition.definition, reducer: definition.reducer, value, unit: definition.unit, denominator,
      measurementCount: Number(row.measurement_count), measuredAt: new Date(row.measured_at).toISOString(),
       provenance: (row.provenance ?? []).slice(0, 20), completeness,
      freshnessSeconds, availability, classification,
      window: { from: request.window.from.toISOString(), to: request.window.to.toISOString() },
    };
  });
  const watermark = result.rows.reduce<Date | null>((latest: Date | null, row: any) => {
    const candidate = row.source_watermark ? new Date(row.source_watermark) : null;
    return candidate && (!latest || candidate > latest) ? candidate : latest;
  }, null);
  const evidenceId = randomUUID();
  const snapshot: EvidenceSnapshot = {
    evidenceVersion: OBSERVABILITY_EVIDENCE_VERSION, evidenceId, createdAt: new Date().toISOString(),
    scope: request.scope, window: { from: request.window.from.toISOString(), to: request.window.to.toISOString() },
    canonicalScope: request.canonicalScope ?? null,
    sourceWatermark: watermark?.toISOString() ?? null, metrics, baselineEvidenceId: request.baselineEvidenceId ?? null,
    restrictedConsumerContext: options.restrictedConsumerContext === true || !!request.canonicalScope || hasRestrictedContribution,
    membershipSnapshot: options.membership ? {
      snapshotId: options.membership.snapshotId, sourceId: options.membership.sourceId,
      capturedAt: options.membership.capturedAt, attribution: options.membership.attribution,
    } : null,
  };
  await sessionPool.query(
    `INSERT INTO observability_evidence_snapshots
        (id, evidence_version, organization_id, brand_id, payload, restricted_consumer_context,
         membership_snapshot_id, membership_source_id, membership_captured_at, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)`,
    [evidenceId, OBSERVABILITY_EVIDENCE_VERSION, request.scope.organizationId ?? null,
      request.scope.brandId ?? null, JSON.stringify(snapshot), snapshot.restrictedConsumerContext,
      options.membership?.snapshotId ?? null, options.membership?.sourceId ?? null,
      options.membership?.capturedAt ?? null, options.actorUserId],
  );
  return snapshot;
}

export async function getEvidenceSnapshot(id: string): Promise<EvidenceSnapshot | null> {
  const result = await sessionPool.query(
    `SELECT payload FROM observability_evidence_snapshots WHERE id = $1 LIMIT 1`, [id],
  );
  return result.rows[0]?.payload ?? null;
}

export async function compareEvidence(
  left: EvidenceRequest, right: EvidenceRequest, actorUserId: string, allowRestrictedSources = false,
) {
  // Comparison semantics are positional in reports/UI. Refuse a request that
  // could otherwise subtract distinct metrics simply because arrays differ.
  if (left.metricIds.length !== right.metricIds.length ||
      left.metricIds.some((metricId, index) => metricId !== right.metricIds[index])) {
    throw new Error("Evidence comparisons require the same metric IDs in the same order");
  }
  const [leftSnapshot, rightSnapshot] = await Promise.all([
    buildEvidenceSnapshot(left, { actorUserId, allowRestrictedSources }),
    buildEvidenceSnapshot(right, { actorUserId, allowRestrictedSources }),
  ]);
  return {
    left: leftSnapshot, right: rightSnapshot,
    deltas: leftSnapshot.metrics.map((metric, index) => ({
      metricId: metric.metricId,
      delta: metric.value == null || rightSnapshot.metrics[index].value == null
        ? null : rightSnapshot.metrics[index].value! - metric.value,
      availability: metric.availability === "available" && rightSnapshot.metrics[index].availability === "available"
        ? "available" : "unknown",
    })),
  };
}

export function filtersForSegment(filters: DimensionFilter[]) {
  return filters.map((filter) => ({ ...filter }));
}

/**
 * Server-to-server consumer seam for an immutable membership snapshot. The
 * caller must supply an authorizer owned by the membership system; this module
 * never looks up or trusts an opaque cohort id itself. The resolved scope is
 * still used for every query and persisted snapshot boundary.
 */
export interface MembershipSnapshotAuthorizer {
  authorizeAndResolve(reference: string, actorUserId: string): Promise<{
    scope: ObservabilityScope;
    immutable: true;
  } | null>;
}

export async function buildConsumerEvidenceForMembership(
  request: Omit<EvidenceRequest, "scope"> & { membershipSnapshotReference: string },
  actorUserId: string,
  authorizer: MembershipSnapshotAuthorizer,
): Promise<EvidenceSnapshot> {
  // This legacy broad-scope seam cannot prove materialized protected members.
  // It is deliberately fail-closed; use resolveImmutableMembershipSnapshotConsumer
  // through the owner-protected route/integration instead.
  void request; void actorUserId; void authorizer;
  throw new Error("Broad membership scope authorization is unavailable; a protected immutable membership snapshot is required");
}