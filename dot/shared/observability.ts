import { z } from "zod";
import { observationDimensionFactsSchema, registeredDimensionFilterSchema } from "./observability-dimensions";

/**
 * Versioned, migration-independent evidence contract.  It deliberately
 * contains measurements and quality only: consumers apply their own policies
 * and no member identity is carried in an observation.
 */
export const OBSERVABILITY_EVIDENCE_VERSION = "1.0";

export const OBSERVABILITY_METRICS = [
  // Stable public ids consumed by the WNOC observability surface.
  { id: "availability", definition: "Observed available service intervals divided by measured intervals.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "session_success_rate", definition: "Successful data sessions divided by session attempts.", unit: "percent", reducer: "weighted_ratio", critical: false },
  { id: "attach_success_rate", definition: "Successful network attaches divided by attach attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "policy_error_rate", definition: "Policy authorization errors divided by observed policy requests.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "p95_latency_ms", definition: "Most recently reported 95th percentile latency from an approved source window.", unit: "milliseconds", reducer: "latest", critical: false },
  { id: "traffic_bytes", definition: "Measured traffic bytes during the observation window.", unit: "bytes", reducer: "sum", critical: false },
  { id: "capacity_utilization_pct", definition: "Used capacity divided by measured capacity.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "routing_consistency_rate", definition: "Consistent routing observations divided by routing observations.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "incident_count", definition: "Observed incident events during the measurement window.", unit: "count", reducer: "sum", critical: false },
  { id: "voice_call_success_rate", definition: "Successful voice call attempts divided by voice call attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "voice.call_success_rate", definition: "Successful voice call attempts divided by voice call attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "voice_drop_rate", definition: "Dropped voice calls divided by measured voice calls.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "voice.drop_rate", definition: "Dropped voice calls divided by measured voice calls.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "sms_delivery_success_rate", definition: "Delivered SMS messages divided by SMS send attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "sms.delivery_success_rate", definition: "Delivered SMS messages divided by SMS send attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "usage_bytes", definition: "Measured subscriber service usage bytes.", unit: "bytes", reducer: "sum", critical: false },
  { id: "usage.bytes", definition: "Measured subscriber service usage bytes.", unit: "bytes", reducer: "sum", critical: false },
  { id: "operational.event_count", definition: "Approved collector operational events during the measurement window.", unit: "count", reducer: "sum", critical: false },
  { id: "kafka.consumer_lag", definition: "Most recently measured approved collector consumer lag.", unit: "count", reducer: "latest", critical: true },
  // Dot ids are retained for non-UI producer compatibility.
  { id: "availability.rate", definition: "Observed available service intervals divided by measured intervals.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "attach.success_rate", definition: "Successful network attaches divided by attach attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "service.success_rate", definition: "Successful supported service attempts divided by attempts.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "session.success_rate", definition: "Successful data sessions divided by session attempts.", unit: "percent", reducer: "weighted_ratio", critical: false },
  { id: "latency.p50_ms", definition: "Most recently reported median latency from an approved source window.", unit: "milliseconds", reducer: "latest", critical: false },
  { id: "latency.p95_ms", definition: "Most recently reported 95th percentile latency from an approved source window.", unit: "milliseconds", reducer: "latest", critical: false },
  { id: "traffic.bytes", definition: "Measured traffic bytes during the observation window.", unit: "bytes", reducer: "sum", critical: false },
  { id: "capacity.utilization", definition: "Used capacity divided by measured capacity.", unit: "percent", reducer: "weighted_ratio", critical: true },
  { id: "infrastructure.cpu_utilization", definition: "Observed infrastructure CPU utilization.", unit: "percent", reducer: "average", critical: false },
  { id: "charging.error_count", definition: "Observed charging errors.", unit: "count", reducer: "sum", critical: true },
  { id: "policy.error_count", definition: "Observed policy authorization errors.", unit: "count", reducer: "sum", critical: true },
  { id: "routing.inconsistency_count", definition: "Observed routing consistency violations.", unit: "count", reducer: "sum", critical: true },
] as const;
export type ObservabilityMetricId = typeof OBSERVABILITY_METRICS[number]["id"];
export const observabilityMetricIds = OBSERVABILITY_METRICS.map((metric) => metric.id) as [ObservabilityMetricId, ...ObservabilityMetricId[]];
export const getObservabilityMetric = (id: string) => OBSERVABILITY_METRICS.find((metric) => metric.id === id);

export const OBSERVABILITY_DIMENSIONS = [
  "geography", "deviceOs", "deviceOsVersion", "deviceModel",
  "accessTechnology", "networkElement", "planProduct", "environment",
  "accountState", "incidentExposure", "sourceLoad", "serviceActivationDate",
] as const;
export type ObservabilityDimension = typeof OBSERVABILITY_DIMENSIONS[number];

export const observationClassificationSchema = z.enum([
  "measured", "derived", "demo", "unavailable",
]);
export const availabilitySchema = z.enum(["available", "partial", "stale", "unavailable", "unknown"]);
export const attributionConfidenceSchema = z.enum(["verified", "probable", "unknown"]);

export const observabilityScopeSchema = z.object({
  organizationId: z.string().uuid().optional(),
  brandId: z.string().uuid().optional(),
  environment: z.string().max(80).optional(),
}).strict();
export type ObservabilityScope = z.infer<typeof observabilityScopeSchema>;
export const canonicalIdentityScopeSchema = z.object({
  accountId: z.string().uuid(),
  userId: z.string().uuid().optional(),
  lineAssignmentId: z.string().uuid().optional(),
}).strict();

/** Registered primitive/value operators, including explicit unknown/stale buckets. */
export const dimensionFilterSchema = registeredDimensionFilterSchema;
export type DimensionFilter = z.infer<typeof dimensionFilterSchema>;

export const observabilityWindowSchema = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
}).strict().superRefine((value, ctx) => {
  if (value.to <= value.from || value.to.getTime() - value.from.getTime() > 90 * 86400000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Window must be positive and no longer than 90 days" });
  }
});

export const normalizedObservationSchema = z.object({
  sourceId: z.string().uuid(),
  sourceVersion: z.string().min(1).max(80),
  externalEventId: z.string().min(1).max(200),
  // Opaque, source-scoped crosswalk reference; never a raw member identity.
  protectedSubjectReference: z.string().regex(/^crosswalk:[A-Za-z0-9_.-]{1,160}$/).optional(),
  metricId: z.enum(observabilityMetricIds),
  value: z.number().finite(),
  unit: z.string().min(1).max(40),
  denominator: z.number().int().nonnegative().nullable().optional(),
  observedAt: z.coerce.date(),
  ingestedAt: z.coerce.date().optional(),
  scope: observabilityScopeSchema,
  dimensions: z.record(z.enum(OBSERVABILITY_DIMENSIONS), z.string().min(1).max(120)).default({}),
  /** Typed dimension facts retain provenance/quality/freshness in storage. */
  dimensionFacts: observationDimensionFactsSchema.optional(),
  deviceOsSource: z.enum(["verified_service_telemetry", "browser", "unknown"]).optional(),
  attributionConfidence: attributionConfidenceSchema.default("unknown"),
  classification: observationClassificationSchema.default("measured"),
  completeness: z.number().min(0).max(1).default(1),
  provenance: z.string().min(1).max(300),
}).strict().superRefine((value, ctx) => {
  const deviceOsFact = value.dimensionFacts?.find((fact) => fact.dimension === "deviceOs");
  if (value.dimensions.deviceOs && value.deviceOsSource !== "verified_service_telemetry") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "deviceOs requires verified service-device telemetry; browser OS is not subscriber-device evidence",
      path: ["deviceOsSource"],
    });
  }
  if (deviceOsFact?.provenance === "browser" && value.deviceOsSource === "verified_service_telemetry") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "browser OS cannot be promoted to verified subscriber-device telemetry", path: ["dimensionFacts"] });
  }
});
export type NormalizedObservation = z.infer<typeof normalizedObservationSchema>;

export const evidenceRequestSchema = z.object({
  scope: observabilityScopeSchema,
  /** Owner-gated; SQL joins only verified protected crosswalks. */
  canonicalScope: canonicalIdentityScopeSchema.optional(),
  filters: z.array(dimensionFilterSchema).max(12).default([]),
  metricIds: z.array(z.enum(observabilityMetricIds)).min(1).max(20),
  window: observabilityWindowSchema,
  baselineEvidenceId: z.string().uuid().optional(),
}).strict();
export type EvidenceRequest = z.infer<typeof evidenceRequestSchema>;

export const evidenceMetricSchema = z.object({
  metricId: z.string(),
  definition: z.string(),
  reducer: z.enum(["sum", "average", "weighted_ratio", "latest"]),
  value: z.number().nullable(),
  unit: z.string().nullable(),
  denominator: z.number().nullable(),
  measurementCount: z.number().int().nonnegative(),
  measuredAt: z.string().datetime().nullable(),
  provenance: z.array(z.string()),
  completeness: z.number().min(0).max(1),
  freshnessSeconds: z.number().int().nonnegative().nullable(),
  window: z.object({ from: z.string().datetime(), to: z.string().datetime() }),
  availability: availabilitySchema,
  classification: observationClassificationSchema,
});

export const evidenceSnapshotSchema = z.object({
  evidenceVersion: z.literal(OBSERVABILITY_EVIDENCE_VERSION),
  evidenceId: z.string().uuid(),
  createdAt: z.string().datetime(),
  scope: observabilityScopeSchema,
  canonicalScope: canonicalIdentityScopeSchema.nullable().default(null),
  window: z.object({ from: z.string().datetime(), to: z.string().datetime() }),
  sourceWatermark: z.string().datetime().nullable(),
  metrics: z.array(evidenceMetricSchema),
  baselineEvidenceId: z.string().uuid().nullable(),
  restrictedConsumerContext: z.boolean(),
  membershipSnapshot: z.object({
    snapshotId: z.string().max(200),
    sourceId: z.string().uuid(),
    capturedAt: z.string().datetime(),
    attribution: z.enum(["verified", "stale"]),
  }).nullable().default(null),
});
export type EvidenceSnapshot = z.infer<typeof evidenceSnapshotSchema>;

/**
 * Adapter hand-off contract. Adapter implementations must only return this
 * normalized shape, never credentials, raw log lines, IMSIs, MSISDNs, URLs
 * with query credentials, or arbitrary source user IDs.
 */
export interface ObservabilityReadOnlyAdapter {
  readonly kind: string;
  collect(request: {
    sourceId: string;
    cursor?: string | null;
    limit: number;
    signalFamilies: string[];
  }): Promise<{ observations: NormalizedObservation[]; nextCursor: string | null; exhausted: boolean }>;
}