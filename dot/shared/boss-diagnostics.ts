import { z } from "zod";

/**
 * Read-only BOSS migration diagnostics are intentionally a separate contract
 * from the legacy catalog diagnostics.  In particular, a global scope is a
 * collection of independently-labelled brand/environment observations, never
 * an aggregate health assertion across staging and production.
 */
export const bossDiagnosticsEnvironmentSchema = z.enum(["staging", "production"]);
export const bossDiagnosticStatusSchema = z.enum([
  "healthy", "degraded", "unhealthy", "unknown", "stale", "simulated", "unavailable",
]);
export const bossDiagnosticEvidenceStateSchema = z.enum([
  "measured", "simulated", "unavailable", "unknown",
]);

const observationWindowSchema = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
}).strict().superRefine((window, context) => {
  if (window.to <= window.from || window.to.getTime() - window.from.getTime() > 90 * 86_400_000) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Observation window must be positive and no longer than 90 days" });
  }
});

const globalScopeSchema = z.object({
  mode: z.literal("global"),
  // Both fields are optional for the landing view. When omitted, the response
  // carries one separately-labelled context per permitted brand/environment.
  brandId: z.string().uuid().optional(),
  environment: bossDiagnosticsEnvironmentSchema.optional(),
}).strict();

const rawBossDiagnosticsScopeSchema = z.discriminatedUnion("mode", [
  globalScopeSchema,
  z.object({
    mode: z.literal("project"),
    projectId: z.string().uuid(),
  }).strict(),
  z.object({
    mode: z.literal("cohort"),
    projectId: z.string().uuid(),
    cohortId: z.string().uuid(),
    snapshotId: z.string().uuid(),
  }).strict(),
]);
export const bossDiagnosticsScopeSchema = rawBossDiagnosticsScopeSchema.superRefine((scope, context) => {
  if (scope.mode === "global" && Boolean(scope.brandId) !== Boolean(scope.environment)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["brandId"],
      message: "Global diagnostics require brandId and environment together",
    });
  }
});

export const bossDiagnosticsRequestSchema = z.object({
  scope: bossDiagnosticsScopeSchema,
  observationWindow: observationWindowSchema.optional(),
  issueLimit: z.coerce.number().int().min(1).max(100).default(50),
  // This is an opaque, scope-bound page position, not a member identifier.
  issueCursor: z.coerce.number().int().min(0).max(100_000).default(0),
  issueCategory: z.literal("membership_eligibility").optional(),
  issueStage: z.literal("membership").optional(),
  issueComponent: z.literal("immutable_cohort").optional(),
  safeCorrelationReference: z.string().regex(/^cohort_issue_[a-f0-9]{24}$/).optional(),
}).strict();

export const bossDiagnosticProvenanceSchema = z.object({
  source: z.enum([
    "boss_brand_configuration",
    "migration_immutable_membership",
    "observability_evidence_snapshot",
  ]),
  observedAt: z.string().datetime().nullable(),
  freshnessSeconds: z.number().int().nonnegative().nullable(),
  coverage: z.object({
    numerator: z.number().int().nonnegative().nullable(),
    denominator: z.number().int().nonnegative().nullable(),
  }).strict().nullable(),
  reason: z.string().max(200).nullable(),
}).strict();

export const bossDiagnosticIssueSchema = z.object({
  id: z.string().regex(/^issue_[a-f0-9]{24}$/),
  category: z.enum(["membership_eligibility"]),
  stage: z.literal("membership"),
  component: z.literal("immutable_cohort"),
  severity: z.enum(["warning", "error", "unknown"]),
  code: z.enum(["MEMBERSHIP_BLOCKED", "MEMBERSHIP_UNKNOWN"]),
  safeCorrelationReference: z.string().regex(/^cohort_issue_[a-f0-9]{24}$/),
  observedAt: z.string().datetime().nullable(),
  provenance: bossDiagnosticProvenanceSchema,
}).strict();

export const bossDiagnosticsOptionsResponseSchema = z.object({
  globalContexts: z.array(z.object({
    brandId: z.string().uuid(),
    brandName: z.string().max(200),
    environment: bossDiagnosticsEnvironmentSchema,
  }).strict()),
  projects: z.array(z.object({
    id: z.string().uuid(),
    name: z.string().max(200),
    brandId: z.string().uuid().nullable(),
    environment: bossDiagnosticsEnvironmentSchema,
  }).strict()),
  projectSelection: z.enum(["available_to_owner", "unavailable_to_effective_role"]),
  authority: z.literal("read_only"),
}).strict();

export type BossDiagnosticsScope =
  | { mode: "global"; brandId?: string; environment?: "staging" | "production" }
  | { mode: "project"; projectId: string }
  | { mode: "cohort"; projectId: string; cohortId: string; snapshotId: string };
export type BossDiagnosticsRequest = {
  scope: BossDiagnosticsScope;
  observationWindow?: { from: Date; to: Date };
  issueLimit: number;
  issueCursor: number;
  issueCategory?: "membership_eligibility";
  issueStage?: "membership";
  issueComponent?: "immutable_cohort";
  safeCorrelationReference?: string;
};
export type BossDiagnosticIssue = z.infer<typeof bossDiagnosticIssueSchema>;