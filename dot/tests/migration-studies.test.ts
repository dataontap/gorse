import test from "node:test";
import assert from "node:assert/strict";
import {
  COHORT_SELECTION_CONTEXT_VERSION,
  MIGRATION_CONTROL_CONTEXT_VERSION,
  createMigrationControlHandoff,
  evaluateCohortStudy,
} from "../server/migration/studies";
import type { CohortSelectionPolicy } from "../server/migration/studies";

const available = <T>(value: T) => ({ status: "available" as const, value });
const unknown = { status: "unknown" as const };
const unsupported = { status: "unsupported" as const };
const absent = available("absent" as const);

// Synthetic opaque references only: no names, phone numbers, account IDs, or
// provider identifiers are used in this fixture.
function syntheticRecord(subjectReference: string, overrides: Record<string, unknown> = {}) {
  return {
    subjectReference,
    accountId: available(`synthetic-account-${subjectReference}`),
    region: available("north"),
    product: available("synthetic-plan"),
    accountType: available("consumer"),
    billingType: available("prepaid" as const),
    accountStatus: available("active" as const),
    renewal: available("2026-01-01T00:10:00.000Z"),
    incident: available("none" as const),
    quality: available("good" as const),
    headroom: available("sufficient" as const),
    exceptions: available([]),
    riskLevel: available("low" as const),
    eventTrigger: unknown,
    externalFlows: { pendingOrders: absent, pendingPorts: absent, inFlightChanges: absent },
    observedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const policy: CohortSelectionPolicy = {
  version: "synthetic-study-policy-v1",
  requiredDimensions: ["region", "product", "accountType", "billingType", "renewal", "incident", "quality", "headroom", "exceptions"],
  maxAgeSeconds: 3600,
  nearRenewalWindowSeconds: 3600,
  grouping: { boundary: "line", ruleVersion: null, approval: "unknown" },
};

test("study ranks explicit renewal evidence without claiming safety or causality", () => {
  const report = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy,
    records: [syntheticRecord("subject-a", { eventTrigger: available("synthetic-event") })],
  }, new Date("2026-01-01T00:00:00.000Z"));

  assert.equal(report.executionAuthorization, "not_authorized");
  assert.equal(report.safety, "not_assessed");
  assert.equal(report.cohorts.find((cohort) => cohort.name === "near_renewal")?.counts.candidate, 1);
  assert.equal(report.recommendations[0].path, "renewal_aligned");
  assert.equal(report.recommendations[0].disposition, "study_candidate");
  assert.equal(report.recommendations.find((item) => item.path === "event_triggered")?.disposition, "study_candidate");
  assert.match(report.explanation.join(" "), /not a probability, causal claim/i);
});

test("unsupported, stale, and external in-flight data remain exclusions", () => {
  const report = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy,
    records: [syntheticRecord("subject-b", {
      region: unsupported,
      observedAt: "2025-12-31T20:00:00.000Z",
      externalFlows: { pendingOrders: absent, pendingPorts: absent, inFlightChanges: available("present" as const) },
    })],
  }, new Date("2026-01-01T00:00:00.000Z"));

  assert.equal(report.coverage.find((item) => item.dimension === "region")?.unsupported, 1);
  assert.equal(report.cohorts.find((cohort) => cohort.name === "low_risk_active")?.counts.excluded, 1);
  assert.ok(report.exclusions.some((item) => /region is unsupported/.test(item.reason)));
  assert.ok(report.exclusions.some((item) => /inFlightChanges is present/.test(item.reason)));
  assert.equal(report.recommendations.find((item) => item.path === "batch")?.safety, "not_assessed");
});

test("whole-account selection requires an approved rule and rejects mixed billing", () => {
  const wholeAccountPolicy = {
    ...policy,
    grouping: { boundary: "whole_account", ruleVersion: null, approval: "pending" as const },
  };
  const ruleMissing = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy: wholeAccountPolicy,
    records: [syntheticRecord("subject-c")],
  }, new Date("2026-01-01T00:00:00.000Z"));
  assert.ok(ruleMissing.exclusions.some((item) => /no approved rule version/.test(item.reason)));

  const mixed = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy: { ...wholeAccountPolicy, grouping: { boundary: "whole_account", ruleVersion: "group-v1", approval: "approved" } },
    records: [
      syntheticRecord("subject-d", { accountId: available("synthetic-shared"), billingType: available("prepaid" as const) }),
      syntheticRecord("subject-e", { accountId: available("synthetic-shared"), billingType: available("postpaid" as const) }),
    ],
  }, new Date("2026-01-01T00:00:00.000Z"));
  assert.ok(mixed.exclusions.some((item) => /mixes prepaid and postpaid/.test(item.reason)));
  assert.equal(mixed.joinCoverage.approvedRule, true);
});

test("exception remediation stays review-only and control handoff stays planning-only", () => {
  const report = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy,
    records: [syntheticRecord("subject-f", {
      exceptions: available([{ code: "synthetic-review", state: "open" as const }]),
      eventTrigger: available("synthetic-remediation-event"),
    })],
  }, new Date("2026-01-01T00:00:00.000Z"));

  assert.equal(report.cohorts.find((cohort) => cohort.name === "exception_remediation")?.counts.review_required, 1);
  assert.equal(report.recommendations.find((item) => item.path === "event_triggered")?.disposition, "not_recommended");

  const handoff = createMigrationControlHandoff(report, {
    contextVersion: MIGRATION_CONTROL_CONTEXT_VERSION,
    contextType: "migration_control",
    studyPolicyVersion: policy.version,
    requestedPath: "renewal_aligned",
    ownerApproval: { status: "approved", reference: "synthetic-approval" },
    executionMode: "planning_only",
  });
  assert.equal(handoff.executionAuthorization, "not_authorized");
  assert.ok(handoff.reasons.some((reason) => /engine must independently enforce/i.test(reason)));
});