import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import express, { type Express } from "express";
import { PDFDocument } from "pdf-lib";
import test from "node:test";
import {
  collectMigrationProjectReport,
  MigrationReportSnapshotError,
  type MigrationProjectReport,
  type MigrationReportReadClient,
} from "../server/migration/report-snapshot";
import { renderMigrationProjectReport } from "../server/migration/report-pdf";
import {
  createMigrationReportsRouter,
  type MigrationReportsRouterOptions,
} from "../server/routes-migration-reports";

const projectId = "11111111-1111-4111-8111-111111111111";
const brandId = "33333333-3333-4333-8333-333333333333";
const snapshotId = "22222222-2222-4222-8222-222222222222";

/**
 * This fixture is deliberately SQL-shaped rather than a repository mock. It
 * catches accidental use of getProject/initializers, unbounded collection,
 * and writes from the snapshot transaction.
 */
class ReportFixtureClient implements MigrationReportReadClient {
  readonly statements: string[] = [];
  readonly values: unknown[][] = [];
  constructor(readonly cohortRows = 1) {}

  async query(text: string, values: readonly unknown[] = []) {
    this.statements.push(text);
    this.values.push([...values]);
    if (text.startsWith("BEGIN") || text.startsWith("SET ") || text.startsWith("COMMIT") || text.startsWith("ROLLBACK")) {
      return { rows: [] };
    }
    if (text.includes("FROM migration_projects p")) {
      return {
        rows: [{
          id: projectId,
          name: "Private owner@example.com https://private.example/secret",
          status: "draft",
          brand_id: brandId,
          environment: "staging",
          source_contract_system: "Legacy BrandVNO",
          source_contract_status: "vendor_unverified",
          target_contract_system: "BOSS/Kloudville",
          target_contract_status: "disconnected",
          target_contract_adapter: "unavailable",
          stages: ["profiling", "simulation", "staging"],
          data_as_of: "2025-01-14T23:59:59.000Z",
        }],
      };
    }
    // The report performs a scalar JSON budget preflight before materializing
    // cohort rules, approval policies, or evidence metrics. Keep this
    // response distinct from the broad cohort query matcher below.
    if (text.includes("WITH cohort_json_budget")) {
      return {
        rows: [{
          cohort_record_count: this.cohortRows,
          cohort_json_bytes: this.cohortRows * 256,
          cohort_oversized_count: 0,
          approval_record_count: 1,
          approval_json_bytes: 256,
          approval_oversized_count: 0,
          evidence_record_count: 1,
          evidence_json_bytes: 256,
          evidence_oversized_count: 0,
          evidence_metrics_oversized_count: 0,
        }],
      };
    }
    if (text.includes("FROM migration_cohorts c")) {
      return {
        rows: Array.from({ length: this.cohortRows }, (_, index) => ({
          id: `cohort-${index}`,
          status: "frozen",
          rules: {
            requiredAttributes: ["accountStatus"],
            maxAgeSeconds: 3600,
            filters: [{ attribute: "brandId", type: "string", operator: "equals", value: "private-value" }],
            exclusions: ["private-source-key"],
          },
          grouping_policy: { wholeAccountRequired: true, multiLineBoundary: "account" },
        })),
      };
    }
    if (text.includes("FROM migration_sources s")) {
      return { rows: [{ id: "source-1", source_type: "operational", contract_status: "existing", identity_joinability: "verified" }] };
    }
    if (text.includes("FROM migration_controlled_documents d")) {
      return { rows: [{ kind: "private", classification: "approved", lifecycle_status: "approved", approved_sanitized_at: "2025-01-01T00:00:00.000Z" }] };
    }
    if (text.includes("FROM migration_ingestion_jobs j")) {
      return { rows: [{ id: "ingestion-1", state: "completed", row_count: 2, accepted_count: 2, quarantined_count: 0, chunk_count: 1 }] };
    }
    if (text.includes("FROM migration_cohort_members cm")) {
      return { rows: [{ snapshot_id: snapshotId, eligibility_state: "eligible", count: "2" }] };
    }
    if (text.includes("FROM observability_evidence_snapshots o")) {
      return { rows: [{ evidence_version: "v1", created_at: "2025-01-14T00:00:00.000Z", metric_count: 2, exact_binding: true }] };
    }
    if (text.includes("FROM migration_cohort_snapshots s")) {
      return {
        rows: [{
          id: snapshotId,
          cohort_id: "cohort-0",
          version: 1,
          policy_version: "policy-v1",
          catalog_version: null,
          brand_id: brandId,
          environment: "staging",
          migration_path: "batch",
          member_count: 2,
          created_at: "2025-01-14T00:00:00.000Z",
        }],
      };
    }
    if (text.includes("SELECT w.id AS wave_id")) {
      return { rows: [{ wave_id: "wave-1", exception_count: 1 }] };
    }
    if (text.includes("FROM migration_waves w")) {
      return { rows: [{ id: "wave-1", snapshot_id: snapshotId, cohort_id: "cohort-0", snapshot_version: 1, mode: "dry_run", state: "draft", member_count: 2 }] };
    }
    if (text.includes("SELECT wm.wave_id,wm.state")) {
      return { rows: [{ wave_id: "wave-1", state: "frozen", member_count: 2 }] };
    }
    if (text.includes("FROM migration_approvals a")) {
      return { rows: [{ id: "approval-1", snapshot_id: snapshotId, decision: "approved", policy_version: "policy-v1", expires_at: "2025-12-01T00:00:00.000Z", created_at: "2025-01-14T00:00:00.000Z" }] };
    }
    if (text.includes("FROM migration_evidence_snapshots e")) {
      return { rows: [{ id: "evidence-1", provider: "synthetic-fixture", provider_version: "v1", outcome: "pass", created_at: "2025-01-14T00:00:00.000Z", observed_at: "2025-01-14T00:00:00.000Z" }] };
    }
    if (text.includes("FROM migration_governance_entries g")) {
      return { rows: [{ section: "dependency", status: "unresolved", stage: null }] };
    }
    if (text.includes("FROM migration_worker_jobs j")) {
      return { rows: [{ kind: "ingestion", state: "completed", attempts: 1, max_attempts: 3 }] };
    }
    if (text.includes("FROM migration_audit_events a")) {
      return { rows: [{ event_type: "project_created", event_count: 1, latest_at: "2025-01-14T00:00:00.000Z" }] };
    }
    return { rows: [] };
  }

  release() {}
}

function assertNoSnapshotMutation(client: ReportFixtureClient) {
  const mutations = client.statements.filter((statement) => /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP)\b/i.test(statement));
  assert.deepEqual(mutations, []);
}

test("maximum valid fifty-filter cohorts render with explicit filter-shape omissions", async () => {
  const fixture = new ReportFixtureClient();
  const client: MigrationReportReadClient = {
    query: async (text, values) => {
      const result = await fixture.query(text, values);
      if (text.includes("FROM migration_cohorts c") && !text.includes("WITH cohort_json_budget")) {
        for (const row of result.rows as Array<Record<string, any>>) {
          if (!row.rules) continue;
          row.rules.filters = Array.from({ length: 50 }, () => ({
            attribute: "osVersion", type: "string", operator: "greater_than_or_equal", value: "private-filter-value",
          }));
        }
      }
      return result;
    },
  };
  const report = await collectMigrationProjectReport(projectId, { client });
  assert.match(JSON.stringify(report.sections[5]), /48 additional filter shapes omitted \(50 total\)/);
  assert.doesNotMatch(JSON.stringify(report), /private-filter-value/);
  const pdf = await PDFDocument.load(await renderMigrationProjectReport(report));
  assert.ok(pdf.getPageCount() >= 20 && pdf.getPageCount() <= 25);
});

test("report snapshot uses a pinned read-only transaction and emits twenty renderable sections", async () => {
  const client = new ReportFixtureClient();
  const report = await collectMigrationProjectReport(projectId, {
    client,
    now: () => new Date("2025-01-15T10:30:00.000Z"),
  });
  assert.equal(report.sections.length, 20);
  assert.match(report.projectName, /name withheld/);
  assert.doesNotMatch(JSON.stringify(report), /private-value|private-source-key|owner@example\.com|private\.example/);
  assert.match(JSON.stringify(report.sections[5]), /brandId equals/);
  assert.match(JSON.stringify(report.sections[5]), /excl 1 withheld/);
  const sectionTitles = report.sections.map((section) => section.title).join(" | ");
  assert.match(sectionTitles, /Ingestion and identity/);
   assert.match(sectionTitles, /safeguards and recovery/i);
  assert.match(sectionTitles, /Worker and stage limits/);
  assert.match(JSON.stringify(report), /rollback|recovery|AI boundary/i);
  assert.ok(client.statements.some((statement) => /REPEATABLE READ, READ ONLY/.test(statement)));
  assert.ok(client.statements.some((statement) => /statement_timeout/.test(statement)));
  assert.ok(client.statements.every((statement) => statement.includes("$1") || /^(BEGIN|SET|COMMIT|ROLLBACK)/.test(statement)));
  assert.ok(client.statements.some((statement) => /source_contract->>/.test(statement) && /target_contract->>/.test(statement)));
  assert.ok(client.statements.some((statement) => /wm\.state/.test(statement) && /snapshot_id/.test(statement) && /cohort_id/.test(statement)));
  assert.ok(client.statements.some((statement) => /metrics/.test(statement) && /denominator/.test(statement) && /freshnessSeconds/.test(statement)));
  for (const table of [
    "migration_projects", "migration_cohorts", "migration_sources",
    "migration_controlled_documents", "migration_ingestion_jobs",
    "migration_cohort_snapshots", "migration_cohort_members", "migration_waves",
    "migration_wave_members", "migration_approvals", "migration_evidence_snapshots",
    "observability_evidence_snapshots", "migration_governance_entries",
    "migration_audit_events",
  ]) {
    assert.ok(client.statements.some((statement) => statement.includes(table)), `missing bounded query for ${table}`);
  }
  assertNoSnapshotMutation(client);
  const pdf = await renderMigrationProjectReport(report);
  // Dense operational sections and complete cohort inventories may add
  // continuation pages; the twenty-section model remains the floor.
  assert.ok((await PDFDocument.load(pdf)).getPageCount() >= 20);
});

test("report snapshot retains one hundred cohorts in compact inventory and rule aggregates", async () => {
  const client = new ReportFixtureClient(100);
  const report = await collectMigrationProjectReport(projectId, { client });
  assert.equal(report.sections[4].rows?.length, 100);
  assert.equal(report.sections[5].rows?.length, 5);
   assert.match(JSON.stringify(report.sections[4]), /C001.*F.*2 members/);
   assert.match(JSON.stringify(report.sections[4]), /C100.*F.*0 members/);
  assert.match(JSON.stringify(report.sections[5]), /C005-C100/);
  assert.doesNotMatch(JSON.stringify(report), /private-value|private-source-key/);
});

test("report snapshot rejects more cohorts than its explicit bounded inventory limit", async () => {
  const client = new ReportFixtureClient(101);
  await assert.rejects(
    collectMigrationProjectReport(projectId, { client }),
    (error: unknown) =>
      error instanceof MigrationReportSnapshotError &&
      error.status === 413 &&
      error.code === "MIGRATION_REPORT_TOO_LARGE",
  );
  assert.ok(client.statements.some((statement) => /^ROLLBACK/.test(statement)));
  assertNoSnapshotMutation(client);
});

function routeReport(reportId = randomUUID()): MigrationProjectReport {
  return {
    reportId,
    templateVersion: "migration-project-report-v1",
    generatedAt: "2025-01-15T10:30:00.000Z",
    dataAsOf: "2025-01-15T10:29:00.000Z",
    projectName: "Fixture migration",
    projectId,
    sections: Array.from({ length: 20 }, (_, index) => ({
      title: `Section ${index + 1}`,
      kicker: "FIXTURE",
      summary: "A bounded report fixture.",
      bullets: ["No provider action is implied."],
      rows: [["Status", "fixture"]],
      flow: ["Read", "Review"],
    })),
  };
}

async function withHarness(
  user: { id: string; role: string } | null,
  options: {
    session?: Record<string, unknown>;
    collect?: MigrationReportsRouterOptions["collect"];
    render?: MigrationReportsRouterOptions["render"];
    query?: MigrationReportsRouterOptions["query"];
  } = {},
): Promise<{ url: string; close: () => Promise<void>; calls: string[] }> {
  const app: Express = express();
  const calls: string[] = [];
  app.use((req, _res, next) => {
    (req as any).user = user;
    (req as any).session = options.session ?? {};
    (req as any).isAuthenticated = () => !!user;
    next();
  });
  const query = options.query ?? (async (text: string) => {
    calls.push(text);
    if (text.startsWith("SELECT id,role,enabled")) return { rows: [{ id: user?.id, role: "owner", enabled: true }] };
    if (text.startsWith("INSERT INTO migration_audit_events")) return { rows: [] };
    return { rows: [] };
  });
  app.use(createMigrationReportsRouter({
    collect: options.collect ?? (async () => routeReport()),
    render: options.render ?? (async (report) => Buffer.from(`%PDF-1.7 fixture ${report.reportId}`)),
    query,
  }));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    url: `http://127.0.0.1:${address.port}/projects/${projectId}/report.pdf`,
    calls,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("report route denies anonymous, non-owner, and downgraded owner sessions", async () => {
  for (const [user, session] of [
    [null, {}],
    [{ id: "user-1", role: "user" }, {}],
    [{ id: "owner-downgraded", role: "owner" }, { viewAsRole: "admin" }],
  ] as const) {
    const harness = await withHarness(user, { session });
    try {
      const response = await fetch(harness.url, { method: "POST" });
      assert.equal(response.status, 403);
    } finally {
      await harness.close();
    }
  }
});

test("report route sends attachment headers and gives repeated generations fresh report IDs", async () => {
  const ids: string[] = [];
  const harness = await withHarness({ id: "owner-repeated", role: "owner" }, {
    collect: async () => {
      const report = routeReport();
      ids.push(report.reportId);
      return report;
    },
  });
  try {
    const first = await fetch(harness.url, { method: "POST" });
    const second = await fetch(harness.url, { method: "POST" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.match(first.headers.get("content-type") ?? "", /^application\/pdf/);
    assert.match(first.headers.get("content-disposition") ?? "", /^attachment; filename="migration-report-11111111-/);
    assert.equal(first.headers.get("cache-control"), "no-store, private");
    assert.notEqual(ids[0], ids[1]);
    assert.match(Buffer.from(await first.arrayBuffer()).toString(), /^%PDF-/);
    assert.match(Buffer.from(await second.arrayBuffer()).toString(), /^%PDF-/);
    assert.equal(harness.calls.filter((call) => call.startsWith("INSERT INTO migration_audit_events")).length, 4);
  } finally {
    await harness.close();
  }
});

test("report route preserves project isolation, missing-project errors, and generic renderer errors", async () => {
  let collectedProject = "";
  const harness = await withHarness({ id: "owner-errors", role: "owner" }, {
    collect: async (id) => {
      collectedProject = id;
      throw new MigrationReportSnapshotError("Migration project not found", 404, "PROJECT_NOT_FOUND");
    },
  });
  try {
    const response = await fetch(harness.url, { method: "POST" });
    assert.equal(response.status, 404);
    assert.equal(collectedProject, projectId);
  } finally {
    await harness.close();
  }

  const errorHarness = await withHarness({ id: "owner-render-error", role: "owner" }, {
    render: async () => { throw new Error("private renderer internals"); },
  });
  try {
    const response = await fetch(errorHarness.url, { method: "POST" });
    assert.equal(response.status, 500);
    const body = await response.text();
    assert.doesNotMatch(body, /private renderer internals/);
  } finally {
    await errorHarness.close();
  }
});

test("report route applies per-owner generation rate limiting", async () => {
  const oldLimit = process.env.MIGRATION_REPORT_RATE_LIMIT;
  const oldWindow = process.env.MIGRATION_REPORT_RATE_WINDOW_MS;
  process.env.MIGRATION_REPORT_RATE_LIMIT = "1";
  process.env.MIGRATION_REPORT_RATE_WINDOW_MS = "60000";
  const harness = await withHarness({ id: "owner-rate-limit", role: "owner" });
  try {
    const first = await fetch(harness.url, { method: "POST" });
    const second = await fetch(harness.url, { method: "POST" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).code, "MIGRATION_REPORT_RATE_LIMITED");
  } finally {
    await harness.close();
    if (oldLimit === undefined) delete process.env.MIGRATION_REPORT_RATE_LIMIT;
    else process.env.MIGRATION_REPORT_RATE_LIMIT = oldLimit;
    if (oldWindow === undefined) delete process.env.MIGRATION_REPORT_RATE_WINDOW_MS;
    else process.env.MIGRATION_REPORT_RATE_WINDOW_MS = oldWindow;
  }
});