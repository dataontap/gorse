/**
 * Task 858 cohort-study helpers.
 *
 * This file is intentionally a pure planning module.  It neither imports the
 * migration engine nor has database, network, adapter, or LLM dependencies.
 * A recommendation is evidence about a study population, not an instruction
 * to migrate an account or an authorization to perform a write.
 */
import { z } from "zod";

export const COHORT_SELECTION_CONTEXT_VERSION = "task858.cohort-selection.v1" as const;
export const MIGRATION_CONTROL_CONTEXT_VERSION = "task858.migration-control.v1" as const;
export const COHORT_STUDY_MODULE_VERSION = "task858.cohort-study.v1" as const;

export const migrationPathSchema = z.enum(["batch", "renewal_aligned", "event_triggered"]);
export type MigrationStudyPath = z.infer<typeof migrationPathSchema>;

const fieldStatusSchema = z.enum(["available", "missing", "unknown", "unsupported"]);
type FieldStatus = z.infer<typeof fieldStatusSchema>;

/**
 * `unsupported` means that an approved source contract does not provide a
 * field.  It is deliberately distinct from an empty or unknown value.
 */
function studyFieldSchema<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion("status", [
    z.object({
      status: z.literal("available"),
      value,
      observedAt: z.string().datetime().optional(),
    }).strict(),
    z.object({
      status: z.enum(["missing", "unknown", "unsupported"]),
      observedAt: z.string().datetime().optional(),
    }).strict(),
  ]);
}

const textFieldSchema = studyFieldSchema(z.string().trim().min(1).max(200));
const billingFieldSchema = studyFieldSchema(z.enum(["prepaid", "postpaid", "hybrid"]));
const accountStatusFieldSchema = studyFieldSchema(z.enum(["active", "suspended", "terminated", "inactive", "fraud_hold"]));
const renewalFieldSchema = studyFieldSchema(z.string().datetime());
const incidentFieldSchema = studyFieldSchema(z.enum(["none", "open", "resolved"]));
const qualityFieldSchema = studyFieldSchema(z.enum(["good", "degraded", "unknown_assessment"]));
const headroomFieldSchema = studyFieldSchema(z.enum(["sufficient", "constrained", "unknown_assessment"]));
const riskFieldSchema = studyFieldSchema(z.enum(["low", "medium", "high"]));
const activityFieldSchema = studyFieldSchema(z.enum(["present", "absent"]));
const exceptionFieldSchema = studyFieldSchema(z.array(z.object({
  code: z.string().trim().min(1).max(100),
  state: z.enum(["open", "remediated", "waived"]),
}).strict()).max(100));

const comparisonDimensionSchema = z.enum([
  "region",
  "product",
  "accountType",
  "billingType",
  "renewal",
  "incident",
  "quality",
  "headroom",
  "exceptions",
]);
type ComparisonDimension = z.infer<typeof comparisonDimensionSchema>;

export const cohortStudyRecordSchema = z.object({
  /**
   * This is a caller-provided opaque study reference, not a subscriber name,
   * telephone number, IMSI, or other direct identifier.
   */
  subjectReference: z.string().trim().min(1).max(200),
  accountId: textFieldSchema,
  region: textFieldSchema,
  product: textFieldSchema,
  accountType: textFieldSchema,
  billingType: billingFieldSchema,
  accountStatus: accountStatusFieldSchema,
  renewal: renewalFieldSchema,
  incident: incidentFieldSchema,
  quality: qualityFieldSchema,
  headroom: headroomFieldSchema,
  exceptions: exceptionFieldSchema,
  riskLevel: riskFieldSchema,
  eventTrigger: textFieldSchema,
  externalFlows: z.object({
    pendingOrders: activityFieldSchema,
    pendingPorts: activityFieldSchema,
    inFlightChanges: activityFieldSchema,
  }).strict(),
  observedAt: z.string().datetime().nullable(),
}).strict();
export type CohortStudyRecord = z.infer<typeof cohortStudyRecordSchema>;

export const cohortSelectionPolicySchema = z.object({
  version: z.string().trim().min(1).max(100),
  requiredDimensions: z.array(comparisonDimensionSchema).min(1).max(9),
  /**
   * No implicit freshness interval exists.  Omit this only when the caller
   * intends freshness to be reported as not evaluated.
   */
  maxAgeSeconds: z.number().int().positive().max(604800).optional(),
  /**
   * No default "near renewal" window exists.  The caller must supply an
   * approved window before that cohort can be selected.
   */
  nearRenewalWindowSeconds: z.number().int().nonnegative().max(31536000).optional(),
  grouping: z.object({
    boundary: z.enum(["line", "whole_account", "unknown"]),
    ruleVersion: z.string().trim().min(1).max(100).nullable(),
    approval: z.enum(["approved", "pending", "unknown", "not_approved"]),
  }).strict(),
}).strict();
export type CohortSelectionPolicy = z.infer<typeof cohortSelectionPolicySchema>;

/**
 * The selection context intentionally contains source study data and no
 * migration controls.  It can safely be passed to this pure evaluator.
 */
export const cohortSelectionContextSchema = z.object({
  contextVersion: z.literal(COHORT_SELECTION_CONTEXT_VERSION),
  contextType: z.literal("cohort_selection"),
  policy: cohortSelectionPolicySchema,
  records: z.array(cohortStudyRecordSchema).max(100000),
}).strict();
export type CohortSelectionContext = z.infer<typeof cohortSelectionContextSchema>;

/**
 * Migration-control context is purposefully separate from selection data.
 * It cannot carry records, selection rules, adapters, credentials, or a live
 * execution mode.  The engine agent must separately enforce approvals/gates.
 */
export const migrationControlContextSchema = z.object({
  contextVersion: z.literal(MIGRATION_CONTROL_CONTEXT_VERSION),
  contextType: z.literal("migration_control"),
  studyPolicyVersion: z.string().trim().min(1).max(100),
  requestedPath: migrationPathSchema.nullable(),
  ownerApproval: z.object({
    status: z.enum(["approved", "pending", "not_approved", "unknown"]),
    reference: z.string().trim().min(1).max(200).nullable(),
  }).strict(),
  executionMode: z.literal("planning_only"),
}).strict();
export type MigrationControlContext = z.infer<typeof migrationControlContextSchema>;

type StudyField = { status: FieldStatus; value?: unknown; observedAt?: string };
type SelectionState = "candidate" | "excluded" | "unknown" | "review_required" | "not_selected";
type FreshnessState = "fresh" | "stale" | "unknown" | "not_evaluated";

const dimensions: readonly ComparisonDimension[] = [
  "region", "product", "accountType", "billingType", "renewal",
  "incident", "quality", "headroom", "exceptions",
];
const flowNames = ["pendingOrders", "pendingPorts", "inFlightChanges"] as const;
const pathTieOrder: readonly MigrationStudyPath[] = ["renewal_aligned", "event_triggered", "batch"];

function field(record: CohortStudyRecord, name: keyof CohortStudyRecord): StudyField {
  return record[name] as StudyField;
}

function fieldStatus(record: CohortStudyRecord, dimension: ComparisonDimension): FieldStatus {
  return field(record, dimension === "renewal" ? "renewal" : dimension).status;
}

function statusReason(label: string, status: FieldStatus) {
  return `${label} is ${status}`;
}

function freshnessFor(record: CohortStudyRecord, policy: CohortSelectionPolicy, at: Date) {
  if (!policy.maxAgeSeconds) {
    return { state: "not_evaluated" as const, reason: "No approved maximum data age was supplied" };
  }
  if (!record.observedAt) return { state: "unknown" as const, reason: "Record observation time is unknown" };
  const observed = Date.parse(record.observedAt);
  if (!Number.isFinite(observed) || observed > at.getTime()) {
    return { state: "unknown" as const, reason: "Record observation time is invalid or in the future" };
  }
  if (at.getTime() - observed > policy.maxAgeSeconds * 1000) {
    return { state: "stale" as const, reason: "Record observation exceeds the approved maximum age" };
  }
  return { state: "fresh" as const, reason: "Record observation is within the approved maximum age" };
}

function hasOpenException(record: CohortStudyRecord) {
  const exceptions = field(record, "exceptions");
  return exceptions.status === "available" &&
    Array.isArray(exceptions.value) &&
    exceptions.value.some((item) => !!item && typeof item === "object" && (item as { state?: string }).state === "open");
}

function recordConstraints(
  record: CohortStudyRecord,
  policy: CohortSelectionPolicy,
  at: Date,
  accountGroupingIssues: Map<string, string[]>,
) {
  const exclusions: string[] = [];
  const unknowns: string[] = [];
  const freshness = freshnessFor(record, policy, at);

  for (const dimension of policy.requiredDimensions) {
    const status = fieldStatus(record, dimension);
    if (status === "unsupported") exclusions.push(statusReason(dimension, status));
    else if (status !== "available") unknowns.push(statusReason(dimension, status));
  }

  const accountStatus = field(record, "accountStatus");
  if (accountStatus.status !== "available") unknowns.push(statusReason("account status", accountStatus.status));
  else if (accountStatus.value !== "active") exclusions.push("Account is not explicitly active");

  if (freshness.state === "stale") exclusions.push(freshness.reason);
  else if (freshness.state === "unknown") unknowns.push(freshness.reason);

  for (const flowName of flowNames) {
    const flow = record.externalFlows[flowName] as StudyField;
    if (flow.status === "available" && flow.value === "present") {
      exclusions.push(`${flowName} is present`);
    } else if (flow.status === "unsupported") {
      exclusions.push(`${flowName} is unsupported`);
    } else if (flow.status !== "available") {
      unknowns.push(statusReason(flowName, flow.status));
    }
  }

  if (record.exceptions.status === "unsupported") exclusions.push("exceptions are unsupported");
  else if (record.exceptions.status !== "available") unknowns.push(statusReason("exceptions", record.exceptions.status));
  else if (hasOpenException(record)) exclusions.push("Open exception requires remediation");

  const accountId = field(record, "accountId");
  if (policy.grouping.boundary === "whole_account") {
    if (policy.grouping.approval !== "approved" || !policy.grouping.ruleVersion) {
      exclusions.push("Whole-account grouping has no approved rule version");
    } else if (accountId.status !== "available") {
      if (accountId.status === "unsupported") exclusions.push("Whole-account join key is unsupported");
      else unknowns.push(statusReason("whole-account join key", accountId.status));
    } else {
      for (const issue of accountGroupingIssues.get(String(accountId.value)) ?? []) exclusions.push(issue);
    }
  } else if (policy.grouping.boundary === "unknown") {
    unknowns.push("Grouping boundary is unknown");
  }

  return { exclusions, unknowns, freshness };
}

function groupingIssues(records: CohortStudyRecord[], policy: CohortSelectionPolicy) {
  const issues = new Map<string, string[]>();
  if (policy.grouping.boundary !== "whole_account") return issues;
  const byAccount = new Map<string, CohortStudyRecord[]>();
  for (const record of records) {
    const account = field(record, "accountId");
    if (account.status === "available") {
      const key = String(account.value);
      byAccount.set(key, [...(byAccount.get(key) ?? []), record]);
    }
  }
  for (const [account, members] of byAccount) {
    const billing = new Set(
      members
        .map((member) => field(member, "billingType"))
        .filter((value) => value.status === "available")
        .map((value) => String(value.value)),
    );
    if (billing.has("prepaid") && billing.has("postpaid")) {
      issues.set(account, ["Whole account mixes prepaid and postpaid billing"]);
    }
  }
  return issues;
}

function cohortState(constraints: { exclusions: string[]; unknowns: string[] }, matched: boolean, review = false): SelectionState {
  if (review) return "review_required";
  if (constraints.exclusions.length) return "excluded";
  if (constraints.unknowns.length) return "unknown";
  return matched ? "candidate" : "not_selected";
}

function segmentFor(
  name: "near_renewal" | "low_risk_active" | "exception_remediation",
  record: CohortStudyRecord,
  policy: CohortSelectionPolicy,
  at: Date,
  constraints: ReturnType<typeof recordConstraints>,
) {
  if (name === "near_renewal") {
    const renewal = field(record, "renewal");
    if (renewal.status !== "available") {
      return { state: cohortState(constraints, false), reasons: [statusReason("renewal", renewal.status)] };
    }
    if (policy.nearRenewalWindowSeconds === undefined) {
      return { state: "unknown" as SelectionState, reasons: ["No approved near-renewal window was supplied; no threshold was inferred"] };
    }
    const secondsUntilRenewal = (Date.parse(String(renewal.value)) - at.getTime()) / 1000;
    if (secondsUntilRenewal < 0) return { state: cohortState(constraints, false), reasons: ["Renewal time has passed"] };
    const matched = secondsUntilRenewal <= policy.nearRenewalWindowSeconds;
    return {
      state: cohortState(constraints, matched),
      reasons: matched
        ? ["Renewal falls inside the caller-approved window"]
        : ["Renewal is outside the caller-approved window"],
    };
  }

  if (name === "low_risk_active") {
    const risk = field(record, "riskLevel");
    const accountStatus = field(record, "accountStatus");
    if (risk.status !== "available" || accountStatus.status !== "available") {
      return {
        state: cohortState(constraints, false),
        reasons: [
          ...(risk.status !== "available" ? [statusReason("risk level", risk.status)] : []),
          ...(accountStatus.status !== "available" ? [statusReason("account status", accountStatus.status)] : []),
        ],
      };
    }
    const matched = risk.value === "low" && accountStatus.value === "active";
    return {
      state: cohortState(constraints, matched),
      reasons: matched
        ? ["Source-supplied risk level is low and account status is active"]
        : ["Source-supplied risk level is not low or account is not active"],
    };
  }

  if (record.exceptions.status !== "available") {
    return { state: "unknown" as SelectionState, reasons: [statusReason("exceptions", record.exceptions.status)] };
  }
  const matched = hasOpenException(record);
  return {
    // This is a remediation queue, never an assertion that the account is
    // migration-ready.  It remains visible even if other evidence is absent.
    state: matched ? "review_required" as SelectionState : "not_selected" as SelectionState,
    reasons: matched ? ["Open exception requires explicit remediation"] : ["No open exception is recorded"],
  };
}

function coverage(records: CohortStudyRecord[]) {
  return dimensions.map((dimension) => {
    const counts: Record<FieldStatus, number> = { available: 0, missing: 0, unknown: 0, unsupported: 0 };
    for (const record of records) counts[fieldStatus(record, dimension)]++;
    return {
      dimension,
      ...counts,
      coverage: records.length ? counts.available / records.length : null,
      supportedForStudy: counts.unsupported === 0,
    };
  });
}

function joinCoverage(records: CohortStudyRecord[], policy: CohortSelectionPolicy) {
  const counts: Record<FieldStatus, number> = { available: 0, missing: 0, unknown: 0, unsupported: 0 };
  for (const record of records) counts[field(record, "accountId").status]++;
  return {
    joinKey: "accountId",
    groupingBoundary: policy.grouping.boundary,
    ...counts,
    joinCoverage: records.length ? counts.available / records.length : null,
    supportedForGrouping: counts.unsupported === 0,
    approvedRule: policy.grouping.boundary !== "whole_account"
      ? null
      : policy.grouping.approval === "approved" && !!policy.grouping.ruleVersion,
    message: policy.grouping.boundary === "whole_account"
      ? "Whole-account membership requires an approved grouping rule and a supported account join key."
      : "Join coverage is reported without asserting a migration-safe account boundary.",
  };
}

function confidence(
  candidates: Array<{ constraints: ReturnType<typeof recordConstraints> }>,
) {
  const allReasons = candidates.flatMap((candidate) => [
    ...candidate.constraints.exclusions,
    ...candidate.constraints.unknowns,
  ]);
  if (allReasons.some((reason) => reason.includes("unsupported"))) {
    return { level: "unsupported" as const, reasons: ["Required evidence is unsupported by the supplied source contract", ...allReasons] };
  }
  if (allReasons.length) {
    return { level: "low" as const, reasons: ["Evidence has exclusions or unknowns", ...allReasons] };
  }
  if (candidates.some((candidate) => candidate.constraints.freshness.state === "not_evaluated")) {
    return { level: "medium" as const, reasons: ["Relevant fields are available, but no approved freshness interval was supplied"] };
  }
  return { level: "high" as const, reasons: ["Relevant fields are available and satisfy the supplied freshness policy"] };
}

type EvaluatedRecord = {
  record: CohortStudyRecord;
  constraints: ReturnType<typeof recordConstraints>;
  segments: Record<"near_renewal" | "low_risk_active" | "exception_remediation", { state: SelectionState; reasons: string[] }>;
};

function pathRecommendation(path: MigrationStudyPath, records: EvaluatedRecord[]) {
  const segment = path === "batch"
    ? "low_risk_active"
    : path === "renewal_aligned"
      ? "near_renewal"
      : "exception_remediation";
  const matched = records.filter((item) => item.segments[segment].state === "candidate");
  const reviewRequired = records.filter((item) => item.segments[segment].state === "review_required");
  const unknown = records.filter((item) => item.segments[segment].state === "unknown");
  const excluded = records.filter((item) => item.segments[segment].state === "excluded");

  // An event-triggered study candidate needs a separately supplied event and
  // clean current study constraints.  An open exception stays in the
  // remediation queue; it is not itself an event-triggered candidate.
  const eventReady = path !== "event_triggered"
    ? matched
    : records.filter((item) =>
      field(item.record, "eventTrigger").status === "available" &&
      !hasOpenException(item.record) &&
      !item.constraints.exclusions.length &&
      !item.constraints.unknowns.length,
    );
  const eventUnknown = path === "event_triggered"
    ? records.filter((item) => field(item.record, "eventTrigger").status !== "available")
    : [];
  const relevant = path === "event_triggered" ? [...eventReady, ...reviewRequired] : matched;
  const baseEvidence = confidence(relevant.length ? relevant : records);
  const evidence = path === "event_triggered" && eventUnknown.length
    ? {
      level: eventUnknown.some((item) => field(item.record, "eventTrigger").status === "unsupported")
        ? "unsupported" as const
        : "low" as const,
      reasons: [
        ...baseEvidence.reasons,
        "Event-trigger evidence is missing, unknown, or unsupported for one or more records",
      ],
    }
    : baseEvidence;
  const disposition = eventReady.length
    ? "study_candidate"
    : unknown.length || eventUnknown.length || evidence.level === "unsupported"
      ? "insufficient_evidence"
      : "not_recommended";
  const tradeoffs: Record<MigrationStudyPath, string[]> = {
    batch: [
      "Batch ranking only reflects matching study evidence; it does not estimate outcome or authorize a wave.",
      "Pending orders, ports, in-flight changes, unsupported fields, and unresolved exceptions remain exclusions.",
    ],
    renewal_aligned: [
      "Renewal alignment depends on the caller-approved window; this module does not infer one.",
      "A renewal date does not establish customer consent, timing suitability, or migration success.",
    ],
    event_triggered: [
      "An event trigger must be explicitly supplied and separately controlled; exception remediation alone is not a trigger.",
      "This path is not recommended while an exception is open or trigger evidence is absent.",
    ],
  };
  const reasons = [
    `${eventReady.length} record(s) meet this path's study signal`,
    ...(reviewRequired.length ? [`${reviewRequired.length} record(s) require exception remediation`] : []),
    ...(unknown.length ? [`${unknown.length} record(s) have unknown evidence`] : []),
    ...(eventUnknown.length ? [`${eventUnknown.length} record(s) lack an explicit event trigger`] : []),
    ...(excluded.length ? [`${excluded.length} record(s) are excluded by constraints`] : []),
    ...evidence.reasons,
  ];
  return {
    path,
    disposition,
    confidence: evidence,
    matchedCount: eventReady.length,
    excludedCount: excluded.length,
    unknownCount: unknown.length + eventUnknown.length,
    reviewRequiredCount: reviewRequired.length,
    reasons,
    tradeoffs: tradeoffs[path],
    executionAuthorization: "not_authorized" as const,
    safety: "not_assessed" as const,
  };
}

/**
 * Builds deterministic study cohorts, coverage, exclusions, explanations, and
 * ranked planning-only paths.  The optional clock exists solely for
 * reproducible callers/tests; it does not read a provider clock.
 */
export function evaluateCohortStudy(input: CohortSelectionContext, at: Date = new Date()) {
  const context = cohortSelectionContextSchema.parse(input);
  if (Number.isNaN(at.getTime())) throw new Error("Study evaluation time must be a valid Date");
  const accountIssues = groupingIssues(context.records, context.policy);
  const evaluated: EvaluatedRecord[] = context.records.map((record) => {
    const constraints = recordConstraints(record, context.policy, at, accountIssues);
    return {
      record,
      constraints,
      segments: {
        near_renewal: segmentFor("near_renewal", record, context.policy, at, constraints),
        low_risk_active: segmentFor("low_risk_active", record, context.policy, at, constraints),
        exception_remediation: segmentFor("exception_remediation", record, context.policy, at, constraints),
      },
    };
  });
  const allExclusions = evaluated.flatMap((item) => item.constraints.exclusions.map((reason) => ({
    subjectReference: item.record.subjectReference, reason,
  })));
  const allUnknowns = evaluated.flatMap((item) => item.constraints.unknowns.map((reason) => ({
    subjectReference: item.record.subjectReference, reason,
  })));
  const cohorts = (["near_renewal", "low_risk_active", "exception_remediation"] as const).map((name) => ({
    name,
    members: evaluated.map((item) => ({
      subjectReference: item.record.subjectReference,
      state: item.segments[name].state,
      reasons: item.segments[name].reasons,
    })),
    counts: Object.fromEntries(
      (["candidate", "excluded", "unknown", "review_required", "not_selected"] as const).map((state) => [
        state,
        evaluated.filter((item) => item.segments[name].state === state).length,
      ]),
    ) as Record<SelectionState, number>,
  }));
  const recommendations = pathTieOrder
    .map((path) => pathRecommendation(path, evaluated))
    .sort((left, right) => {
      const leftCandidate = left.disposition === "study_candidate" ? 1 : 0;
      const rightCandidate = right.disposition === "study_candidate" ? 1 : 0;
      if (rightCandidate !== leftCandidate) return rightCandidate - leftCandidate;
      if (right.matchedCount !== left.matchedCount) return right.matchedCount - left.matchedCount;
      return pathTieOrder.indexOf(left.path) - pathTieOrder.indexOf(right.path);
    })
    .map((recommendation, index) => ({ ...recommendation, rank: index + 1 }));

  return {
    moduleVersion: COHORT_STUDY_MODULE_VERSION,
    contextVersion: context.contextVersion,
    selectionPolicyVersion: context.policy.version,
    evaluatedAt: at.toISOString(),
    purpose: "cohort_selection_study_only" as const,
    executionAuthorization: "not_authorized" as const,
    safety: "not_assessed" as const,
    coverage: coverage(context.records),
    joinCoverage: joinCoverage(context.records, context.policy),
    freshness: {
      maxAgeSeconds: context.policy.maxAgeSeconds ?? null,
      states: Object.fromEntries(
        (["fresh", "stale", "unknown", "not_evaluated"] as const).map((state) => [
          state,
          evaluated.filter((item) => item.constraints.freshness.state === state).length,
        ]),
      ) as Record<FreshnessState, number>,
    },
    exclusions: allExclusions,
    unknowns: allUnknowns,
    cohorts,
    recommendations,
    explanation: [
      "Rank uses explicit study-signal matches and a fixed tie order only; it is not a probability, causal claim, threshold inference, or pilot-size recommendation.",
      "Unsupported, missing, and unknown source fields remain visible and do not become safe through this study.",
      "No migration write, adapter call, LLM call, network request, consent decision, or approval decision is made by this module.",
    ],
  };
}

/** Alias kept terse for engine/UI integration callers. */
export const buildCohortStudy = evaluateCohortStudy;

/**
 * Produces a typed handoff for a control-plane caller without combining the
 * two contexts or granting execution authority.
 */
export function createMigrationControlHandoff(
  study: ReturnType<typeof evaluateCohortStudy>,
  input: MigrationControlContext,
) {
  const control = migrationControlContextSchema.parse(input);
  const reasons: string[] = [
    "Study recommendations are planning-only and do not authorize migration.",
    "The migration engine must independently enforce current approvals, evidence gates, frozen snapshots, and the live-write hard stop.",
  ];
  if (study.selectionPolicyVersion !== control.studyPolicyVersion) {
    reasons.unshift("Control context policy version does not match the study policy version");
  }
  if (control.ownerApproval.status !== "approved") {
    reasons.push("Owner approval is absent, pending, unknown, or not approved");
  }
  const recommendation = control.requestedPath
    ? study.recommendations.find((item) => item.path === control.requestedPath) ?? null
    : null;
  if (recommendation && recommendation.disposition !== "study_candidate") {
    reasons.push("Requested path is not a study candidate");
  }
  return {
    contextVersion: control.contextVersion,
    contextType: control.contextType,
    studyPolicyVersion: control.studyPolicyVersion,
    requestedPath: control.requestedPath,
    recommendation,
    ownerApproval: control.ownerApproval,
    executionMode: "planning_only" as const,
    executionAuthorization: "not_authorized" as const,
    reasons,
  };
}

export const recommendMigrationPaths = evaluateCohortStudy;