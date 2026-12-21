/**
 * Server-only collection runner for approved external collectors.
 *
 * The data_sources.auth_config value is used only as an opaque connection
 * reference. This module never decrypts it, reads a credential value, accepts
 * a browser endpoint, or supplies an AWS/vendor URL. A secure connection
 * manager resolves the reference and owns authenticated fetch construction.
 */
import { createHash } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  getObservabilityMetric,
  type NormalizedObservation,
  type ObservabilityMetricId,
} from "@shared/observability";
import { validateObservationDimensionFacts } from "@shared/observability-dimensions";
import {
  type CloudWatchMetricDataRequest,
  FixedWindowRateLimiter,
  ObservabilityAdapterError,
} from "./observability-adapters";
import {
  type ApprovedExternalCollectorConfig,
  type AuthenticatedCollectorFetch,
  ApprovedExternalCollectorTransport,
  createApprovedCollectorAdapterSet,
} from "./observability-adapters-transport";
import { registerApprovedCollectionRunner, type ApprovedCollectionRunner } from "./observability";

export interface PersistedCollectorSource {
  readonly id: string;
  readonly organizationId?: string | null;
  readonly brandId?: string | null;
  readonly environmentScope?: string | null;
  readonly signalFamilies?: readonly string[];
}

export interface PersistedCollectorReference {
  readonly connectionRef: string;
}

/**
 * The only supported persisted auth_config shape for this runner. An encrypted
 * secret blob, endpoint, token, or arbitrary configuration is deliberately
 * rejected instead of being interpreted as a connection.
 */
export function parsePersistedCollectorReference(authConfig: unknown): PersistedCollectorReference {
  if (!authConfig || typeof authConfig !== "object" || Array.isArray(authConfig)) {
    throw new ObservabilityAdapterError("source has no secure collector connection reference", "CONTRACT_BLOCKED");
  }
  const value = authConfig as Record<string, unknown>;
  if (Object.keys(value).length !== 1 || typeof value.connectionRef !== "string" || !/^secure-collector:[A-Za-z0-9_.:-]{1,160}$/.test(value.connectionRef)) {
    throw new ObservabilityAdapterError("source secure collector reference is malformed", "CONTRACT_BLOCKED");
  }
  return { connectionRef: value.connectionRef };
}

interface PlanBase {
  readonly sourceVersion: string;
  readonly metricId: ObservabilityMetricId;
  readonly unit: string;
  readonly windowSeconds: number;
  readonly completeness?: number;
  /**
   * Required for metrics whose canonical reducer is weighted_ratio. It is the
   * immutable, approved total-count query (PromQL) or JSON CloudWatch
   * MetricDataQuery array; it is never supplied by a collection request.
   */
  readonly denominatorQuery?: string;
  /** Deterministic fingerprint of the persisted approved plan. */
  readonly approvedPlanHash?: string;
}

export type ApprovedCollectorReadPlan =
  | (PlanBase & {
    readonly kind: "prometheus_range";
    readonly query: string;
    readonly stepSeconds: number;
  })
  | (PlanBase & {
    readonly kind: "cloudwatch_metrics";
    readonly metricDataQueries: readonly Record<string, unknown>[];
    readonly scanBy?: "TimestampAscending" | "TimestampDescending";
  })
  | (PlanBase & {
    readonly kind: "loki_count";
    readonly query: string;
  });

export interface ResolvedApprovedCollectorConnection {
  readonly config: ApprovedExternalCollectorConfig;
  /**
   * Built by the secure connection manager. It may use mTLS or a secret-store
   * backed authorization mechanism; credentials never cross this interface.
   */
  readonly authenticatedFetch: AuthenticatedCollectorFetch;
  /** A preflight-approved query plan; it is not request input. */
  readonly readPlan: ApprovedCollectorReadPlan;
}

export interface SecureCollectorConnectionManager {
  resolveApprovedCollector(input: {
    readonly sourceId: string;
    readonly connectionRef: string;
  }): Promise<ResolvedApprovedCollectorConnection | null>;
}

function assertPlan(plan: ApprovedCollectorReadPlan): void {
  if (!getObservabilityMetric(plan.metricId) || !/^[A-Za-z0-9._:-]{1,80}$/.test(plan.sourceVersion) || !plan.unit.trim() || plan.unit.length > 40 || !Number.isInteger(plan.windowSeconds) || plan.windowSeconds < 60 || plan.windowSeconds > 31 * 24 * 60 * 60 || (plan.completeness !== undefined && (!Number.isFinite(plan.completeness) || plan.completeness < 0 || plan.completeness > 1))) {
    throw new ObservabilityAdapterError("approved collector read plan is malformed", "CONTRACT_BLOCKED");
  }
  const metric = getObservabilityMetric(plan.metricId);
  const needsDenominator = metric?.reducer === "weighted_ratio";
  if (needsDenominator && (typeof plan.denominatorQuery !== "string" || !plan.denominatorQuery.trim())) {
    throw new ObservabilityAdapterError("weighted-ratio collector plans require an approved denominator query", "CONTRACT_BLOCKED");
  }
  if (!needsDenominator && plan.denominatorQuery !== undefined) {
    throw new ObservabilityAdapterError("non-rate collector plans cannot configure a denominator query", "CONTRACT_BLOCKED");
  }
  if (plan.approvedPlanHash !== undefined && !/^[a-f0-9]{64}$/i.test(plan.approvedPlanHash)) {
    throw new ObservabilityAdapterError("approved collector plan fingerprint is malformed", "CONTRACT_BLOCKED");
  }
}

function scopeFor(source: PersistedCollectorSource): NormalizedObservation["scope"] {
  return {
    ...(source.organizationId ? { organizationId: source.organizationId } : {}),
    ...(source.brandId ? { brandId: source.brandId } : {}),
    ...(source.environmentScope ? { environment: source.environmentScope } : {}),
  };
}

function canonicalDimensions(dimensions: Record<string, string>): NormalizedObservation["dimensions"] {
  const map: Record<string, keyof NormalizedObservation["dimensions"]> = {
    geography: "geography",
    region: "geography",
    access_technology: "accessTechnology",
    network_element: "networkElement",
    plan: "planProduct",
    product: "planProduct",
    environment: "environment",
    sourceLoad: "sourceLoad",
  };
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(dimensions)) {
    const target = map[key];
    if (target && !normalized[target]) normalized[target] = value;
  }
  return normalized;
}

/**
 * Collector adapters expose only their normalized, approved-label dimensions.
 * Turn those whitelisted labels into typed facts before persistence so normal
 * segment predicates use their value/provenance/measurement time. Device OS
 * is intentionally absent from the mapper: an approved plan has no mechanism
 * to establish verified device telemetry and must not promote an arbitrary
 * inbound label into subscriber-device evidence.
 */
function collectorDimensionFacts(
  dimensions: NormalizedObservation["dimensions"],
  observedAt: Date,
): NonNullable<NormalizedObservation["dimensionFacts"]> {
  const candidates: any[] = [];
  for (const [dimension, rawValue] of Object.entries(dimensions)) {
    if (dimension === "sourceLoad") {
      const value = Number(rawValue);
      if (Number.isFinite(value)) candidates.push({ dimension, value, observedAt, provenance: "source_declared", quality: "unknown" });
      continue;
    }
    if (dimension === "incidentExposure") {
      if (rawValue === "true" || rawValue === "false") candidates.push({ dimension, value: rawValue === "true", observedAt, provenance: "source_declared", quality: "unknown" });
      continue;
    }
    if (dimension === "serviceActivationDate") {
      const value = new Date(rawValue);
      if (!Number.isNaN(value.valueOf())) candidates.push({ dimension, value, observedAt, provenance: "source_declared", quality: "unknown" });
      continue;
    }
    candidates.push({ dimension, value: rawValue, observedAt, provenance: "source_declared", quality: "unknown" });
  }
  return validateObservationDimensionFacts(candidates);
}

function externalEventId(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 48);
}

function makeObservation(
  source: PersistedCollectorSource,
  plan: PlanBase,
  measuredAt: Date,
  value: number,
  dimensions: Record<string, string>,
  contractId: string,
  denominator?: number,
): NormalizedObservation {
  const canonical = canonicalDimensions(dimensions);
  return {
    sourceId: source.id,
    sourceVersion: plan.sourceVersion,
    externalEventId: externalEventId([
      source.id, plan.sourceVersion, plan.approvedPlanHash ?? "legacy-approved-plan",
      plan.metricId, measuredAt.toISOString(), JSON.stringify(canonical),
    ]),
    metricId: plan.metricId,
    value,
    unit: plan.unit,
    ...(denominator === undefined ? {} : { denominator }),
    observedAt: measuredAt,
    scope: scopeFor(source),
    dimensions: canonical,
    dimensionFacts: collectorDimensionFacts(canonical, measuredAt),
    attributionConfidence: "unknown",
    classification: "measured",
    completeness: plan.completeness ?? 1,
    provenance: `approved-external-collector:${contractId}`,
  };
}

function exactPointKey(measuredAt: string, dimensions: Record<string, string>): string {
  return `${measuredAt}\u0000${JSON.stringify(Object.entries(dimensions).sort(([left], [right]) => left.localeCompare(right)))}`;
}

function pairedRateObservations(
  source: PersistedCollectorSource,
  plan: PlanBase,
  numerators: readonly { measuredAt: string; value: number; dimensions: Record<string, string> }[],
  denominators: readonly { measuredAt: string; value: number; dimensions: Record<string, string> }[],
  contractId: string,
): NormalizedObservation[] {
  const denominatorByPoint = new Map<string, typeof denominators[number]>();
  for (const denominator of denominators) {
    const key = exactPointKey(denominator.measuredAt, denominator.dimensions);
    if (denominatorByPoint.has(key) || !Number.isInteger(denominator.value) || denominator.value <= 0) {
      throw new ObservabilityAdapterError("approved rate denominator points are ambiguous or invalid", "INVALID_DATA");
    }
    denominatorByPoint.set(key, denominator);
  }
  if (numerators.length !== denominators.length) {
    throw new ObservabilityAdapterError("approved rate numerator and denominator points are incomplete", "INVALID_DATA");
  }
  const observations: NormalizedObservation[] = [];
  const seen = new Set<string>();
  const emitted = new Set<string>();
  for (const numerator of numerators) {
    const key = exactPointKey(numerator.measuredAt, numerator.dimensions);
    const denominator = denominatorByPoint.get(key);
    if (!denominator || seen.has(key) || !Number.isInteger(numerator.value) || numerator.value < 0 || numerator.value > denominator.value) {
      throw new ObservabilityAdapterError("approved rate numerator and denominator points are unmatched or invalid", "INVALID_DATA");
    }
    seen.add(key);
    const emittedKey = exactPointKey(numerator.measuredAt, canonicalDimensions(numerator.dimensions) as Record<string, string>);
    if (emitted.has(emittedKey)) {
      throw new ObservabilityAdapterError("approved rate points are ambiguous after approved label normalization", "INVALID_DATA");
    }
    emitted.add(emittedKey);
    observations.push(makeObservation(
      source, plan, new Date(numerator.measuredAt), (numerator.value / denominator.value) * 100,
      numerator.dimensions, contractId, denominator.value,
    ));
  }
  return observations;
}

function cloudWatchDenominatorQueries(value: string): readonly Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.length || parsed.length > 20 ||
        !parsed.every((query) => query && typeof query === "object" && !Array.isArray(query))) {
      throw new Error("invalid");
    }
    return parsed as readonly Record<string, unknown>[];
  } catch {
    throw new ObservabilityAdapterError("CloudWatch weighted-ratio denominator query is malformed", "CONTRACT_BLOCKED");
  }
}

/**
 * Creates the real runner used by the backend collection hook. Only three
 * normalized, contract-mappable plan types are enabled. Athena/S3 rows and
 * other vendor shapes remain unavailable until their approved schema mapping
 * is explicitly added; this runner will not guess one.
 */
export async function collectWithApprovedExternalCollector(
  source: PersistedCollectorSource,
  resolved: ResolvedApprovedCollectorConnection,
  now = new Date(),
  rateLimiter?: FixedWindowRateLimiter,
): Promise<{ observations: NormalizedObservation[]; quality: { freshnessSeconds: number; completeness: number } }> {
  assertPlan(resolved.readPlan);
  if (resolved.config.sourceId !== source.id) {
    throw new ObservabilityAdapterError("approved collector source does not match the registry source", "CONTRACT_BLOCKED");
  }
  const transport = new ApprovedExternalCollectorTransport(resolved.config, resolved.authenticatedFetch);
  const adapters = createApprovedCollectorAdapterSet(transport, { rateLimiter });
  const plan = resolved.readPlan;
  const start = new Date(now.valueOf() - plan.windowSeconds * 1_000);
  let observations: NormalizedObservation[];

  if (plan.kind === "prometheus_range") {
    const points = await adapters.prometheus.queryRange({
      query: plan.query,
      start,
      end: now,
      stepSeconds: plan.stepSeconds,
    });
    if (getObservabilityMetric(plan.metricId)?.reducer === "weighted_ratio") {
      const denominator = await adapters.prometheus.queryRange({
        query: plan.denominatorQuery!, start, end: now, stepSeconds: plan.stepSeconds,
      });
      observations = pairedRateObservations(
        source, plan, points.points, denominator.points, resolved.config.approvedContractId,
      );
    } else {
      observations = points.points.map((point) =>
        makeObservation(source, plan, new Date(point.measuredAt), point.value, point.dimensions, resolved.config.approvedContractId));
    }
  } else if (plan.kind === "cloudwatch_metrics") {
    const request: Omit<CloudWatchMetricDataRequest, "nextToken"> = {
      metricDataQueries: plan.metricDataQueries,
      startTime: start,
      endTime: now,
      scanBy: plan.scanBy,
    };
    const points = await adapters.cloudWatchMetrics.getMetricData(request);
    if (getObservabilityMetric(plan.metricId)?.reducer === "weighted_ratio") {
      const denominator = await adapters.cloudWatchMetrics.getMetricData({
        ...request,
        metricDataQueries: cloudWatchDenominatorQueries(plan.denominatorQuery!),
      });
      observations = pairedRateObservations(source, plan, points, denominator, resolved.config.approvedContractId);
    } else {
      observations = points.map((point) =>
        makeObservation(source, plan, new Date(point.measuredAt), point.value, point.dimensions, resolved.config.approvedContractId));
    }
  } else {
    // Loki's range response has no completeness proof. In particular, an
    // empty result is not proof of zero incidents and an exactly-full page
    // can be truncated. Only a non-empty, below-cap sample is emitted, and it
    // is explicitly derived/sample-coverage evidence rather than a measured
    // incident claim.
    const entries = await adapters.loki.queryRange({ query: plan.query, start, end: now, limit: 1_000 });
    if (!entries.length || entries.length >= 1_000) {
      return {
        observations: [],
         quality: { freshnessSeconds: 0, completeness: 0 },
      };
    }
    const observation = makeObservation(
      source,
      plan,
      now,
      entries.reduce((count, entry) => count + entry.eventCount, 0),
      { sourceLoad: "redacted_log_sample_coverage" },
      resolved.config.approvedContractId,
    );
    observations = [{
      ...observation,
      classification: "derived",
      completeness: Math.min(plan.completeness ?? 1, 0.5),
    }];
  }
  return {
    observations,
    quality: { freshnessSeconds: 0, completeness: plan.completeness ?? 1 },
  };
}

/**
 * Reads the opaque reference from persistence. It must be called only through
 * `runApprovedCollection`, which has already verified contract/connection
 * status and source enablement.
 */
export async function loadPersistedCollectorReference(sourceId: string): Promise<PersistedCollectorReference> {
  const result = await sessionPool.query("SELECT auth_config FROM data_sources WHERE id = $1 LIMIT 1", [sourceId]);
  return parsePersistedCollectorReference(result.rows[0]?.auth_config);
}

export function createPersistedApprovedCollectorRunner(
  connectionManager: SecureCollectorConnectionManager,
): ApprovedCollectionRunner {
  const rateLimiters = new Map<string, FixedWindowRateLimiter>();
  return {
    async collect(source) {
      const typedSource = source as PersistedCollectorSource;
      const reference = await loadPersistedCollectorReference(typedSource.id);
      const resolved = await connectionManager.resolveApprovedCollector({
        sourceId: typedSource.id,
        connectionRef: reference.connectionRef,
      });
      if (!resolved) throw new ObservabilityAdapterError("approved secure collector connection is unavailable", "CONTRACT_BLOCKED");
      const rateLimiter = rateLimiters.get(typedSource.id)
        ?? new FixedWindowRateLimiter(30, 60_000, Date.now);
      rateLimiters.set(typedSource.id, rateLimiter);
      return collectWithApprovedExternalCollector(typedSource, resolved, new Date(), rateLimiter);
    },
  };
}

/** Backend bootstrap calls this after registering its secure connection manager. */
export function registerPersistedApprovedCollectorRunner(
  sourceId: string,
  connectionManager: SecureCollectorConnectionManager,
): void {
  registerApprovedCollectionRunner(sourceId, createPersistedApprovedCollectorRunner(connectionManager));
}