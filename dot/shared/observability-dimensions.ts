import { z } from "zod";

/**
 * Typed, registered dimension facts for Task #859.  They intentionally live
 * beside (rather than replace) the original flat-string dimensions contract:
 * `buildLegacyCompatibleDimensionSqlPredicate` reads either representation.
 */
export const OBSERVABILITY_UNKNOWN_BUCKET = "unknown";
export const OBSERVABILITY_STALE_BUCKET = "stale";

export type RegisteredDimensionValueType = "string" | "number" | "boolean" | "date";
export type RegisteredDimensionCardinality = "single";
export type DimensionFactQuality = "verified" | "probable" | "unknown" | "stale";

export interface RegisteredObservabilityDimension {
  readonly key: string;
  readonly valueType: RegisteredDimensionValueType;
  readonly operators: readonly string[];
  readonly cardinality: RegisteredDimensionCardinality;
  /** A fact older than this is placed in the explicit stale bucket. */
  readonly freshnessSeconds: number;
  readonly acceptedProvenance: readonly string[];
}

const stringDimension = (
  key: string,
  freshnessSeconds: number,
  acceptedProvenance: readonly string[] = ["verified_service_telemetry", "source_declared", "operator_verified"],
) => ({
  key,
  valueType: "string" as const,
  operators: ["eq", "in"] as const,
  cardinality: "single" as const,
  freshnessSeconds,
  acceptedProvenance,
});

export const REGISTERED_OBSERVABILITY_DIMENSIONS = [
  stringDimension("geography", 7 * 24 * 60 * 60),
  stringDimension("deviceOs", 24 * 60 * 60, ["verified_service_telemetry"]),
  stringDimension("deviceOsVersion", 24 * 60 * 60, ["verified_service_telemetry"]),
  // Browser-declared OS is intentionally separate from subscriber telemetry.
  stringDimension("browserDeviceOs", 24 * 60 * 60, ["browser"]),
  stringDimension("deviceModel", 30 * 24 * 60 * 60),
  stringDimension("accessTechnology", 60 * 60),
  stringDimension("networkElement", 5 * 60),
  stringDimension("planProduct", 24 * 60 * 60, ["operator_verified", "source_declared"]),
  stringDimension("environment", 24 * 60 * 60, ["operator_verified", "source_declared"]),
  stringDimension("accountState", 24 * 60 * 60, ["operator_verified", "source_declared"]),
  {
    key: "incidentExposure",
    valueType: "boolean" as const,
    operators: ["eq", "in"] as const,
    cardinality: "single" as const,
    freshnessSeconds: 5 * 60,
    acceptedProvenance: ["verified_service_telemetry", "source_declared", "operator_verified"],
  },
  {
    key: "sourceLoad",
    valueType: "number" as const,
    operators: ["eq", "in", "gt", "gte", "lt", "lte"] as const,
    cardinality: "single" as const,
    freshnessSeconds: 5 * 60,
    acceptedProvenance: ["verified_service_telemetry", "source_declared"],
  },
  {
    key: "serviceActivationDate",
    valueType: "date" as const,
    operators: ["eq", "in", "gt", "gte", "lt", "lte"] as const,
    cardinality: "single" as const,
    freshnessSeconds: 365 * 24 * 60 * 60,
    acceptedProvenance: ["operator_verified", "source_declared"],
  },
] as const satisfies readonly RegisteredObservabilityDimension[];

export type RegisteredObservabilityDimensionKey =
  (typeof REGISTERED_OBSERVABILITY_DIMENSIONS)[number]["key"];

const definitionByKey = new Map<string, RegisteredObservabilityDimension>(
  REGISTERED_OBSERVABILITY_DIMENSIONS.map((definition) => [definition.key, definition]),
);

export function getRegisteredObservabilityDimension(
  key: string,
): RegisteredObservabilityDimension | undefined {
  return definitionByKey.get(key);
}

const qualitySchema = z.enum(["verified", "probable", "unknown", "stale"]);
const observedAtSchema = z.coerce.date();
const standardFactFields = {
  observedAt: observedAtSchema,
  quality: qualitySchema,
};

const ordinaryStringFactSchema = z.object({
  value: z.string().min(1).max(120),
  provenance: z.enum(["verified_service_telemetry", "source_declared", "operator_verified"]),
  ...standardFactFields,
}).strict();

/**
 * Browser information remains distinguishable from verified service-device
 * telemetry. Browser OS facts can be useful UI context but can never claim
 * verified quality or be silently promoted to subscriber-device evidence.
 */
export const browserDeviceOsFactSchema = z.object({
  value: z.string().min(1).max(120),
  observedAt: observedAtSchema,
  provenance: z.literal("browser"),
  quality: z.enum(["probable", "unknown", "stale"]),
}).strict();
export const verifiedServiceDeviceOsFactSchema = z.object({
  value: z.string().min(1).max(120),
  observedAt: observedAtSchema,
  provenance: z.literal("verified_service_telemetry"),
  quality: qualitySchema,
}).strict();
const numberFactSchema = z.object({
  value: z.number().finite(),
  provenance: z.enum(["verified_service_telemetry", "source_declared"]),
  ...standardFactFields,
}).strict();
const booleanFactSchema = z.object({
  value: z.boolean(),
  provenance: z.enum(["verified_service_telemetry", "source_declared", "operator_verified"]),
  ...standardFactFields,
}).strict();
const dateFactSchema = z.object({
  value: z.coerce.date(),
  provenance: z.enum(["operator_verified", "source_declared"]),
  ...standardFactFields,
}).strict();

const factFor = <K extends RegisteredObservabilityDimensionKey, T extends z.AnyZodObject>(dimension: K, fact: T) =>
  z.object({ dimension: z.literal(dimension), ...fact.shape }).strict();
const verifiedDeviceFactFor = (dimension: "deviceOs" | "deviceOsVersion") =>
  z.object({ dimension: z.literal(dimension), ...verifiedServiceDeviceOsFactSchema.shape }).strict();
const browserDeviceFactFor = (dimension: "browserDeviceOs") =>
  z.object({ dimension: z.literal(dimension), ...browserDeviceOsFactSchema.shape }).strict();

/**
 * A discriminated fact record has a real primitive value schema, rather than
 * treating every dimension as an enum/string. It is intentionally an array
 * of facts so duplicate dimensions can be rejected and cardinality remains
 * explicit.
 */
export const registeredDimensionFactSchema = z.union([
  factFor("geography", ordinaryStringFactSchema),
  verifiedDeviceFactFor("deviceOs"),
  verifiedDeviceFactFor("deviceOsVersion"),
  browserDeviceFactFor("browserDeviceOs"),
  factFor("deviceModel", ordinaryStringFactSchema),
  factFor("accessTechnology", ordinaryStringFactSchema),
  factFor("networkElement", ordinaryStringFactSchema),
  factFor("planProduct", ordinaryStringFactSchema),
  factFor("environment", ordinaryStringFactSchema),
  factFor("accountState", ordinaryStringFactSchema),
  factFor("incidentExposure", booleanFactSchema),
  factFor("sourceLoad", numberFactSchema),
  factFor("serviceActivationDate", dateFactSchema),
]);
export type RegisteredDimensionFact = z.infer<typeof registeredDimensionFactSchema>;

export const observationDimensionFactsSchema = z.array(registeredDimensionFactSchema)
  .max(REGISTERED_OBSERVABILITY_DIMENSIONS.length)
  .superRefine((facts, context) => {
    const present = new Set<string>();
    for (const [index, fact] of facts.entries()) {
      if (present.has(fact.dimension)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "dimension"],
          message: "A dimension can have only one fact per observation",
        });
      }
      present.add(fact.dimension);
      const definition = getRegisteredObservabilityDimension(fact.dimension);
      if (definition && !definition.acceptedProvenance.includes(fact.provenance)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "provenance"],
          message: "Dimension provenance is not registered for this dimension",
        });
      }
    }
  });

export function validateObservationDimensionFacts(input: unknown): RegisteredDimensionFact[] {
  return observationDimensionFactsSchema.parse(input);
}

const filterBase = (dimension: RegisteredObservabilityDimensionKey) => ({
  dimension: z.literal(dimension),
});
const bucketFilter = (dimension: RegisteredObservabilityDimensionKey) => z.object({
  ...filterBase(dimension),
  operator: z.literal("is"),
  values: z.tuple([z.enum([OBSERVABILITY_UNKNOWN_BUCKET, OBSERVABILITY_STALE_BUCKET])]),
}).strict();
const stringFilter = (dimension: RegisteredObservabilityDimensionKey) => z.union([
  z.object({ ...filterBase(dimension), operator: z.literal("eq"), values: z.tuple([z.string().min(1).max(120)]) }).strict(),
  z.object({ ...filterBase(dimension), operator: z.literal("in"), values: z.array(z.string().min(1).max(120)).min(1).max(20) }).strict(),
  bucketFilter(dimension),
]);
const booleanFilter = (dimension: RegisteredObservabilityDimensionKey) => z.union([
  z.object({ ...filterBase(dimension), operator: z.literal("eq"), values: z.tuple([z.boolean()]) }).strict(),
  z.object({ ...filterBase(dimension), operator: z.literal("in"), values: z.array(z.boolean()).min(1).max(2) }).strict(),
  bucketFilter(dimension),
]);
const numericOrDateFilter = (
  dimension: RegisteredObservabilityDimensionKey,
  value: z.ZodTypeAny,
) => z.union([
  z.object({ ...filterBase(dimension), operator: z.literal("eq"), values: z.tuple([value]) }).strict(),
  z.object({ ...filterBase(dimension), operator: z.literal("in"), values: z.array(value).min(1).max(20) }).strict(),
  ...(["gt", "gte", "lt", "lte"] as const).map((operator) =>
    z.object({ ...filterBase(dimension), operator: z.literal(operator), values: z.tuple([value]) }).strict()),
  bucketFilter(dimension),
]);

export const registeredDimensionFilterSchema = z.union([
  stringFilter("geography"), stringFilter("deviceOs"), stringFilter("deviceOsVersion"), stringFilter("browserDeviceOs"),
  stringFilter("deviceModel"), stringFilter("accessTechnology"), stringFilter("networkElement"),
  stringFilter("planProduct"), stringFilter("environment"), stringFilter("accountState"),
  booleanFilter("incidentExposure"),
  numericOrDateFilter("sourceLoad", z.number().finite()),
  numericOrDateFilter("serviceActivationDate", z.coerce.date()),
]);
export type RegisteredDimensionFilter = z.infer<typeof registeredDimensionFilterSchema>;

export function validateRegisteredDimensionFilters(input: unknown): RegisteredDimensionFilter[] {
  return z.array(registeredDimensionFilterSchema).max(12).parse(input);
}

export interface DimensionSqlPredicate {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

export interface DimensionSqlPredicateOptions {
  /** PostgreSQL placeholder number at which this predicate should begin. */
  readonly parameterOffset?: number;
  readonly now?: Date;
}

const TIMESTAMPTZ_TEXT_RE = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T";

/**
 * Builds a bounded parameterized predicate for the `jsonb dimensions` column.
 * It reads new typed facts (`dimensions->key->value`) and legacy flat values
 * (`dimensions->>key`) without interpolating a dimension or filter value.
 */
export function buildDimensionSqlPredicate(
  rawFilters: readonly RegisteredDimensionFilter[] | unknown,
  options: DimensionSqlPredicateOptions = {},
): DimensionSqlPredicate {
  const filters = validateRegisteredDimensionFilters(rawFilters);
  const parameters: unknown[] = [];
  const parameterOffset = options.parameterOffset ?? 0;
  if (!Number.isInteger(parameterOffset) || parameterOffset < 0) {
    throw new Error("parameterOffset must be a non-negative integer");
  }
  const bind = (value: unknown) => {
    parameters.push(value);
    return `$${parameterOffset + parameters.length}`;
  };
  const currentTime = (options.now ?? new Date()).toISOString();
  const clauses = filters.map((filter) => {
    const definition = getRegisteredObservabilityDimension(filter.dimension)!;
    const key = bind(filter.dimension);
    const value = `COALESCE(dimensions -> ${key} ->> 'value', dimensions ->> ${key})`;
    const quality = `dimensions -> ${key} ->> 'quality'`;
    const observedAt = `dimensions -> ${key} ->> 'observedAt'`;
    const validTimestamp = `CASE WHEN ${observedAt} ~ '${TIMESTAMPTZ_TEXT_RE}' THEN (${observedAt})::timestamptz END`;
    if (filter.operator === "is") {
      if (filter.values[0] === OBSERVABILITY_UNKNOWN_BUCKET) {
        return `(${value} IS NULL OR ${quality} IS NULL OR ${observedAt} IS NULL OR ${quality} = 'unknown')`;
      }
      const freshness = bind(currentTime);
      return `(${quality} = 'stale' OR (
        ${validTimestamp} < (${freshness}::timestamptz - INTERVAL '${definition.freshnessSeconds} seconds')
      ))`;
    }
    const serializedValues = filter.values.map((candidate) =>
      candidate instanceof Date ? candidate.toISOString() : String(candidate));
    // A legacy flat value has neither quality nor observedAt and is therefore
    // unknown; it must never satisfy a current ordinary filter. Device OS is
    // even narrower: only verified service-device telemetry is eligible.
    const freshness = bind(currentTime);
    const provenance = `dimensions -> ${key} ->> 'provenance'`;
    const provenanceRequirement = filter.dimension === "deviceOs"
      ? ` AND ${provenance} = 'verified_service_telemetry'`
      : filter.dimension === "browserDeviceOs"
        ? ` AND ${provenance} = 'browser'`
        : "";
    const currentFact = `(${quality} IN ('verified','probable')
      AND ${validTimestamp} >= (${freshness}::timestamptz - INTERVAL '${definition.freshnessSeconds} seconds')${provenanceRequirement})`;
    if (filter.operator === "eq") return `(${currentFact} AND ${value} = ${bind(serializedValues[0])})`;
    if (filter.operator === "in") return `(${currentFact} AND ${value} = ANY(${bind(serializedValues)}::text[]))`;

    const comparable = definition.valueType === "number"
      ? `CASE WHEN ${value} ~ '^-?[0-9]+(?:\\.[0-9]+)?$' THEN (${value})::numeric END`
      : validTimestamp;
    const cast = definition.valueType === "number"
      ? "numeric" : "timestamptz";
    return `(${currentFact} AND ${comparable} ${filter.operator === "gt" ? ">" : filter.operator === "gte" ? ">=" : filter.operator === "lt" ? "<" : "<="} ${bind(serializedValues[0])}::${cast})`;
  });
  return { sql: clauses.length ? `(${clauses.join(" AND ")})` : "TRUE", parameters };
}

/**
 * Compatibility helper for routes still using the original Task #859 filter
 * shape (`{ dimension, operator: "eq"|"in", values: string[] }`). It preserves
 * flat JSON storage support while applying the registered type/operator bounds.
 */
export function buildLegacyCompatibleDimensionSqlPredicate(
  filters: readonly {
    readonly dimension: string;
    readonly operator: "eq" | "in";
    readonly values: readonly string[];
  }[],
  options: DimensionSqlPredicateOptions = {},
): DimensionSqlPredicate {
  const typed = filters.map((filter) => {
    const definition = getRegisteredObservabilityDimension(filter.dimension);
    if (!definition) throw new Error(`Unregistered observability dimension: ${filter.dimension}`);
    if (filter.values.length === 1 &&
        (filter.values[0] === OBSERVABILITY_UNKNOWN_BUCKET || filter.values[0] === OBSERVABILITY_STALE_BUCKET)) {
      return { dimension: filter.dimension, operator: "is", values: [filter.values[0]] };
    }
    const values = filter.values.map((value) => {
      if (definition.valueType === "number") {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) throw new Error(`Invalid numeric filter value for ${filter.dimension}`);
        return parsed;
      }
      if (definition.valueType === "boolean") {
        if (value !== "true" && value !== "false") throw new Error(`Invalid boolean filter value for ${filter.dimension}`);
        return value === "true";
      }
      if (definition.valueType === "date") {
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid date filter value for ${filter.dimension}`);
        return parsed;
      }
      return value;
    });
    return { dimension: filter.dimension, operator: filter.operator, values };
  });
  return buildDimensionSqlPredicate(typed, options);
}

/** Short backend-friendly alias; no change to legacy `shared/observability`. */
export const buildObservabilityDimensionPredicate = buildLegacyCompatibleDimensionSqlPredicate;