import test from "node:test";
import assert from "node:assert/strict";
import {
  collectMigrationProjectReport,
  MigrationReportSnapshotError,
  type MigrationReportReadClient,
} from "../server/migration/report-snapshot";

const projectId = "11111111-1111-4111-8111-111111111111";
const brandId = "33333333-3333-4333-8333-333333333333";
const cohortId = "cohort-1";
const snapshotV1 = "22222222-2222-4222-8222-222222222222";
const snapshotV2 = "22222222-2222-4222-8222-222222222223";
const evidenceId = "evidence-1";

type GateFixtureOptions = {
  projectStatus?: string;
  snapshots?: Array<Record<string, unknown>>;
  evidence?: Record<string, unknown>;
  policy?: Record<string, unknown>;
  preflight?: Record<string, unknown>;
  historyTotal?: number;
};

class GateFixtureClient implements MigrationReportReadClient {
  readonly statements: string[] = [];
  constructor(private readonly options: GateFixtureOptions = {}) {}

  async query(text: string) {
    this.statements.push(text);
    if (/^(BEGIN|SET |COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (text.includes("WITH cohort_json_budget")) {
      return {
        rows: [{
          cohort_record_count: 1, cohort_json_bytes: 100, cohort_oversized_count: 0,
          approval_record_count: 1, approval_json_bytes: 100, approval_oversized_count: 0,
          evidence_record_count: 1, evidence_json_bytes: 100, evidence_oversized_count: 0,
          evidence_metrics_oversized_count: 0,
          ...this.options.preflight,
        }],
      };
    }
    if (text.includes("FROM migration_projects p")) {
      return {
        rows: [{
          id: projectId, name: "Gate fixture", status: this.options.projectStatus ?? "draft", brand_id: brandId,
          environment: "staging", live_writes_enabled: false, stages: ["simulation"],
          source_contract_system: "source", source_contract_status: "existing",
          target_contract_system: "target", target_contract_status: "disconnected",
          target_contract_adapter: "unavailable", data_as_of: "2026-01-01T00:00:00.000Z",
        }],
      };
    }
    if (text.includes("FROM migration_cohort_members cm")) {
      return { rows: [{ snapshot_id: snapshotV2, eligibility_state: "eligible", count: "1" }] };
    }
    if (text.includes("FROM migration_approvals a")) {
      return {
        rows: [{
          id: "approval-1", snapshot_id: this.options.snapshots?.[0]?.id ?? snapshotV1,
          decision: "approved", policy_version: this.options.policy?.version ?? "gate-v1",
          policy: this.options.policy ?? {
            version: "gate-v1",
            requiredMetrics: [{ metricId: "required", maxAgeSeconds: 300 }],
          },
          evidence_snapshot_ids: [evidenceId],
          expires_at: "2026-02-01T00:00:00.000Z",
          created_at: "2026-01-01T00:00:00.000Z",
          ...(this.options.historyTotal ? { report_total_count: this.options.historyTotal } : {}),
        }],
      };
    }
    if (text.includes("FROM migration_evidence_snapshots e")) {
      return {
        rows: [{
          id: evidenceId, provider: "synthetic-fixture", provider_version: "v1",
          scope_reference: `synthetic:${this.options.snapshots?.[0]?.id ?? snapshotV1}`,
          outcome: "pass", created_at: "2026-01-01T00:00:00.000Z",
          observed_at: "2026-01-01T00:00:00.000Z",
          ...(this.options.evidence ?? {}),
          ...(this.options.historyTotal ? { report_total_count: this.options.historyTotal } : {}),
        }],
      };
    }
    if (text.includes("FROM migration_cohorts c")) {
      return {
        rows: [{
          id: cohortId, status: "frozen",
          rules: { requiredAttributes: ["accountStatus"] },
          grouping_policy: { wholeAccountRequired: false },
        }],
      };
    }
    if (text.includes("FROM migration_cohort_snapshots s")) {
      return {
        rows: this.options.snapshots ?? [{
          id: snapshotV1, cohort_id: cohortId, version: 1, policy_version: "gate-v1",
          brand_id: brandId, environment: "staging", migration_path: "batch",
          member_count: 1, created_at: "2026-01-01T00:00:00.000Z",
        }],
      };
    }
    return { rows: [] };
  }

  release() {}
}

function validEvidence(metricId: string, overrides: Record<string, unknown> = {}) {
  return {
    provider: "synthetic-fixture",
    provider_version: "v1",
    scope_reference: `synthetic:${snapshotV1}`,
    observed_at: "2026-01-01T00:00:00.000Z",
    metrics: [{
      metricId, value: 1, unit: "count", denominator: 1,
      measuredAt: "2026-01-01T00:00:00.000Z", provenance: "synthetic",
      completeness: "complete", freshnessSeconds: 10, availability: "available",
    }],
    ...overrides,
  };
}

test("report gate keeps distinct unregistered metric IDs distinct", async () => {
  const client = new GateFixtureClient({
    policy: {
      version: "gate-v1",
      requiredMetrics: [{ metricId: "unregistered-required", maxAgeSeconds: 300 }],
    },
    evidence: validEvidence("unregistered-other"),
  });
  const report = await collectMigrationProjectReport(projectId, {
    client,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  const approvalText = JSON.stringify(report.sections[11]);
  assert.match(approvalText, /unknown/);
  assert.doesNotMatch(approvalText, /unregistered-required|unregistered-other/);
  assert.match(JSON.stringify(report.sections[16]), /0 pass/);
});

test("report gate rejects superseded snapshot, brand/environment mismatch, and non-synthetic evidence", async () => {
  const superseded = new GateFixtureClient({
    snapshots: [
      { id: snapshotV1, cohort_id: cohortId, version: 1, policy_version: "gate-v1", brand_id: brandId, environment: "staging", member_count: 1, created_at: "2026-01-01T00:00:00.000Z" },
      { id: snapshotV2, cohort_id: cohortId, version: 2, policy_version: "gate-v1", brand_id: brandId, environment: "staging", member_count: 1, created_at: "2026-01-01T00:00:01.000Z" },
    ],
    policy: { version: "gate-v1", requiredMetrics: [{ metricId: "required", maxAgeSeconds: 300 }] },
    evidence: validEvidence("required"),
  });
  const report = await collectMigrationProjectReport(projectId, {
    client: superseded,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  assert.match(JSON.stringify(report.sections[11]), /frozen snapshot/);
  assert.match(JSON.stringify(report.sections[16]), /0 pass/);

  const providerMismatch = new GateFixtureClient({
    policy: { version: "gate-v1", provider: "observability", requiredMetrics: [{ metricId: "required", maxAgeSeconds: 300 }] },
    evidence: validEvidence("required", { provider: "observability" }),
  });
  const providerReport = await collectMigrationProjectReport(projectId, {
    client: providerMismatch,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  assert.match(JSON.stringify(providerReport.sections[11]), /synthetic|unknown/i);
  assert.match(JSON.stringify(providerReport.sections[16]), /0 pass/);
});

test("report gate evaluates at fixed report time and future metrics remain unknown", async () => {
  const client = new GateFixtureClient({
    policy: { version: "gate-v1", requiredMetrics: [{ metricId: "required", maxAgeSeconds: 300 }] },
    evidence: validEvidence("required", {
      observed_at: "2026-01-01T00:00:00.000Z",
      metrics: [{
        metricId: "required", value: 1, unit: "count", denominator: 1,
        measuredAt: "2026-01-01T00:02:00.000Z", provenance: "synthetic",
        completeness: "complete", freshnessSeconds: 10, availability: "available",
      }],
    }),
  });
  const report = await collectMigrationProjectReport(projectId, {
    client,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  assert.match(JSON.stringify(report.sections[16]), /0 pass/);
  assert.match(JSON.stringify(report.sections[11]), /unknown/);
});

test("report rejects oversized JSON before materializing cohort rules", async () => {
  const client = new GateFixtureClient({
    preflight: {
      cohort_record_count: 101,
      cohort_json_bytes: 10_000_000,
      cohort_oversized_count: 2,
    },
  });
  await assert.rejects(
    collectMigrationProjectReport(projectId, { client }),
    (error: unknown) => error instanceof MigrationReportSnapshotError &&
      error.status === 413 && error.code === "MIGRATION_REPORT_TOO_LARGE" &&
      /withheld/.test(error.message),
  );
  assert.equal(client.statements.filter((statement) => statement.includes("FROM migration_cohorts c")).length, 1);
});

test("cohort inventory keeps latest version and its count together", async () => {
  const client = new GateFixtureClient({
    snapshots: [
      { id: snapshotV1, cohort_id: cohortId, version: 1, member_count: 100 },
      { id: snapshotV2, cohort_id: cohortId, version: 2, member_count: 110 },
    ],
  });
  const report = await collectMigrationProjectReport(projectId, { client });
  const inventory = JSON.stringify(report.sections[4]);
  assert.match(inventory, /v2.*110 members/);
  assert.doesNotMatch(inventory, /210 members/);
});

test("paused and archived projects cannot report an execution-current approval", async () => {
  for (const projectStatus of ["paused", "archived"]) {
    const client = new GateFixtureClient({
      projectStatus,
      policy: { version: "gate-v1", requiredMetrics: [{ metricId: "required", maxAgeSeconds: 300 }] },
      evidence: validEvidence("required"),
    });
    const report = await collectMigrationProjectReport(projectId, {
      client, now: () => new Date("2026-01-01T00:01:00.000Z"),
    });
    assert.match(JSON.stringify(report.sections[16]), /0 pass/);
  }
});

test("historical overflow remains a bounded detail window with authoritative totals", async () => {
  const client = new GateFixtureClient({ historyTotal: 201 });
  const report = await collectMigrationProjectReport(projectId, {
    client,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  assert.match(JSON.stringify(report.sections[11]), /201 immutable approval record total/);
  assert.match(JSON.stringify(report.sections[11]), /200 omitted from this report window/);
});

test("oversized selected observability payload is rejected before metric projection", async () => {
  const client = new GateFixtureClient({
    preflight: {
      observability_record_count: 1,
      observability_json_bytes: 700_000,
      observability_oversized_count: 1,
    },
  });
  await assert.rejects(
    collectMigrationProjectReport(projectId, { client }),
    (error: unknown) => error instanceof MigrationReportSnapshotError &&
      error.status === 413 && error.code === "MIGRATION_REPORT_TOO_LARGE" &&
      /observability JSON budget/.test(error.message),
  );
  assert.equal(client.statements.filter((statement) => statement.includes("SELECT o.id,o.evidence_version")).length, 0);
});

test("current approval and linked evidence selection precede older history", async () => {
  const client = new GateFixtureClient({ historyTotal: 201 });
  await collectMigrationProjectReport(projectId, {
    client,
    now: () => new Date("2026-01-01T00:01:00.000Z"),
  });
  const approvalSelection = client.statements.find((statement) =>
    statement.includes("selected_report_approvals") && statement.includes("SELECT selected.id"));
  assert.ok(approvalSelection);
  assert.match(approvalSelection!, /a\.decision='approved'/);
  assert.match(approvalSelection!, /a\.expires_at>\$2/);
  assert.match(approvalSelection!, /a\.policy_version=latest\.policy_version/);
  assert.match(approvalSelection!, /w\.state IN \('draft','scheduled','running','paused'\)/);

  const evidenceSelection = client.statements.find((statement) =>
    statement.includes("selected_report_evidence") && statement.includes("SELECT e.id"));
  assert.ok(evidenceSelection);
  assert.match(evidenceSelection!, /report_evidence_references/);
  assert.match(evidenceSelection!, /report_referenced_evidence/);
  assert.match(evidenceSelection!, /ORDER BY e\.evidence_priority/);
});