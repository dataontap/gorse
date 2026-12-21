import { z } from "zod";

/** Deterministic JSON bytes across validation, key ordering, and pretty files. */
export function canonicalMigrationJson(value: unknown): string {
  function normalize(item: any): any {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.keys(item).sort()
        .filter((key) => item[key] !== undefined)
        .map((key) => [key, normalize(item[key])]));
    }
    return item;
  }
  return JSON.stringify(normalize(value));
}

/**
 * Shared, provider-neutral contract for the isolated migration capability.
 * Scope references identify data to measure; they are deliberately not provider
 * credentials or an authorization to perform a migration.
 */
export const migrationEnvironmentSchema = z.enum(["staging", "production"]);
export const migrationProjectStatusSchema = z.enum(["draft", "paused", "archived"]);
export const migrationMemberStateSchema = z.enum([
  "eligible", "blocked", "unknown", "frozen", "identity_reconciled",
  "provisioning_pending", "provisioning_unknown", "provisioned",
  "verification_pending", "verified", "simulated", "exception", "deferred",
]);
export const migrationGateOutcomeSchema = z.enum(["pass", "fail", "unknown"]);

export const migrationAttributeSchema = z.object({
  key: z.string().trim().min(1).max(100),
  type: z.enum(["string", "number", "boolean", "date", "enum"]),
  required: z.boolean().default(false),
  provenance: z.string().trim().min(1).max(200),
  observedAt: z.string().datetime().nullable().default(null),
  completeness: z.enum(["complete", "partial", "unknown"]).default("unknown"),
}).strict();

export const migrationEvidenceMetricSchema = z.object({
  metricId: z.string().trim().min(1).max(160),
  value: z.number().finite().nullable(),
  unit: z.string().trim().min(1).max(48),
  denominator: z.number().finite().nonnegative().nullable().default(null),
  measuredAt: z.string().datetime().nullable(),
  provenance: z.string().trim().min(1).max(200),
  completeness: z.enum(["complete", "partial", "unknown"]),
  freshnessSeconds: z.number().int().nonnegative().nullable(),
  availability: z.enum(["available", "unavailable", "unknown"]),
}).strict();

export const migrationEvidenceSnapshotSchema = z.object({
  provider: z.string().trim().min(1).max(80),
  version: z.string().trim().min(1).max(40),
  scopeReference: z.string().trim().min(1).max(300),
  baselineReference: z.string().trim().min(1).max(300).nullable().optional(),
  observedAt: z.string().datetime().nullable(),
  metrics: z.array(migrationEvidenceMetricSchema).max(500),
}).strict();

export const migrationGatePolicySchema = z.object({
  version: z.string().trim().min(1).max(80),
  provider: z.string().trim().min(1).max(80).optional(),
  scopeReference: z.string().trim().min(1).max(300).optional(),
  baselineReference: z.string().trim().min(1).max(300).nullable().optional(),
  evaluationWindow: z.object({
    start: z.string().datetime(),
    end: z.string().datetime(),
  }).strict().optional(),
  requiredMetrics: z.array(z.object({
    metricId: z.string().trim().min(1).max(160),
    max: z.number().finite().optional(),
    min: z.number().finite().optional(),
    maxAgeSeconds: z.number().int().positive().max(604800),
  }).strict()).min(1).max(100),
}).strict();

export type MigrationEvidenceSnapshot = z.infer<typeof migrationEvidenceSnapshotSchema>;
export type MigrationGatePolicy = z.infer<typeof migrationGatePolicySchema>;
export type MigrationGateOutcome = z.infer<typeof migrationGateOutcomeSchema>;

export type MigrationEvidenceProvider = {
  /** Stable provider name, e.g. "observability". */
  readonly name: string;
  /** Semver-like provider payload version understood by this consumer. */
  readonly version: string;
  getSnapshot(input: {
    scopeReference: string;
    metricIds: string[];
    evaluationWindow: { start: string; end: string };
    baselineReference?: string | null;
  }): Promise<MigrationEvidenceSnapshot | null>;
};

export type MigrationEligibility = {
  state: "eligible" | "blocked" | "unknown";
  reasons: string[];
  observedAt: string | null;
};