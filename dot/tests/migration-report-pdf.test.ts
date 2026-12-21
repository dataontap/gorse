import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import {
  MIGRATION_REPORT_PDF_PAGE_COUNT,
  renderMigrationProjectReport,
} from "../server/migration/report-pdf";
import {
  buildMigrationProjectReport,
  type MigrationReportReadClient,
} from "../server/migration/report-snapshot";

const baseReport = {
  reportId: "rpt-test-001",
  templateVersion: "migration-reference-v1",
  generatedAt: "2025-01-15T10:30:00.000Z",
  dataAsOf: "2025-01-14T23:59:59.000Z",
  projectName: "Atlas Migration",
  projectId: "project-atlas-001",
};

const snapshotProjectId = "11111111-1111-4111-8111-111111111111";
const snapshotId = "22222222-2222-4222-8222-222222222222";

/**
 * SQL-shaped fixture client for the real buildMigrationProjectReport model.
 * It intentionally returns either one bounded populated record per source or
 * an empty model, rather than bypassing snapshot collection with a hand-built
 * report object.
 */
class SnapshotPdfFixtureClient implements MigrationReportReadClient {
  constructor(private readonly populated: boolean) {}

  async query(text: string) {
    if (/^(BEGIN|SET |COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (text.includes("FROM migration_projects p")) {
      return {
        rows: [{
          id: snapshotProjectId,
          name: "PDF fixture migration",
          status: "draft",
          brand_id: "33333333-3333-4333-8333-333333333333",
          environment: "staging",
          data_as_of: "2025-01-14T23:59:59.000Z",
        }],
      };
    }
    if (!this.populated) return { rows: [] };
    if (text.includes("FROM migration_cohorts c")) {
      return {
        rows: [{
          id: "cohort-1",
          status: "frozen",
          rules: { requiredAttributes: ["accountStatus"], maxAgeSeconds: 3600, filters: [], exclusions: [] },
          grouping_policy: { wholeAccountRequired: true, multiLineBoundary: "account" },
        }],
      };
    }
    if (text.includes("FROM migration_sources s")) {
      return { rows: [{ id: "source-1", contract_status: "existing", identity_joinability: "verified" }] };
    }
    if (text.includes("FROM migration_controlled_documents d")) {
      return { rows: [{ approved_sanitized_at: "2025-01-01T00:00:00.000Z" }] };
    }
    if (text.includes("FROM migration_ingestion_jobs j")) {
      return { rows: [{ id: "ingestion-1", state: "completed", row_count: 2, accepted_count: 2, quarantined_count: 0, chunk_count: 1 }] };
    }
    if (text.includes("FROM migration_cohort_members cm")) {
      return { rows: [{ snapshot_id: snapshotId, eligibility_state: "eligible", count: "2" }] };
    }
    if (text.includes("FROM migration_cohort_snapshots s")) {
      return {
        rows: [{
          id: snapshotId,
          cohort_id: "cohort-1",
          version: 1,
          policy_version: "policy-v1",
          catalog_version: null,
          brand_id: "33333333-3333-4333-8333-333333333333",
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
      return { rows: [{ id: "wave-1", mode: "dry_run", state: "draft", member_count: 2 }] };
    }
    if (text.includes("FROM migration_approvals a")) {
      return { rows: [{ id: "approval-1", snapshot_id: snapshotId, decision: "approved", expires_at: "2025-12-01T00:00:00.000Z" }] };
    }
    if (text.includes("FROM migration_evidence_snapshots e")) {
      return { rows: [{ provider: "synthetic-fixture", outcome: "pass", created_at: "2025-01-14T00:00:00.000Z", observed_at: "2025-01-14T00:00:00.000Z" }] };
    }
    if (text.includes("FROM observability_evidence_snapshots o")) {
      return { rows: [{ evidence_version: "v1", created_at: "2025-01-14T00:00:00.000Z", metric_count: 2 }] };
    }
    if (text.includes("FROM migration_governance_entries g")) {
      return { rows: [{ section: "dependency", status: "unresolved", stage: null }] };
    }
    if (text.includes("FROM migration_audit_events a")) {
      return { rows: [{ event_type: "project_created", event_count: 1, latest_at: "2025-01-14T00:00:00.000Z" }] };
    }
    return { rows: [] };
  }

  release() {}
}

function extractText(pdf: Buffer): string | null {
  const probe = spawnSync("pdftotext", ["-v"], { stdio: "ignore" });
  if (probe.error || probe.status !== 0) {
    return null;
  }
  const directory = mkdtempSync(join(tmpdir(), "migration-report-pdf-test-"));
  const pdfPath = join(directory, "report.pdf");
  try {
    writeFileSync(pdfPath, pdf);
    return execFileSync("pdftotext", ["-layout", pdfPath, "-"], {
      encoding: "utf8",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("migration report PDF always has twenty landscape pages", async () => {
  const pdf = await renderMigrationProjectReport({
    ...baseReport,
    sections: [],
  });
  const document = await PDFDocument.load(pdf);
  assert.equal(document.getPageCount(), MIGRATION_REPORT_PDF_PAGE_COUNT);
  for (const page of document.getPages()) {
    const { width, height } = page.getSize();
    assert.equal(width, 792);
    assert.equal(height, 612);
    assert.ok(width > height);
  }
});

test("migration report PDF renders populated and empty buildMigrationProjectReport models", async () => {
  const generatedAt = new Date("2025-01-15T10:30:00.000Z");
  const populated = await buildMigrationProjectReport(snapshotProjectId, {
    client: new SnapshotPdfFixtureClient(true),
    now: () => generatedAt,
  });
  const empty = await buildMigrationProjectReport(snapshotProjectId, {
    client: new SnapshotPdfFixtureClient(false),
    now: () => generatedAt,
  });
  assert.equal(populated.sections.length, MIGRATION_REPORT_PDF_PAGE_COUNT);
  assert.equal(empty.sections.length, MIGRATION_REPORT_PDF_PAGE_COUNT);
  assert.ok((await PDFDocument.load(await renderMigrationProjectReport(populated))).getPageCount() >= 20);
  assert.ok((await PDFDocument.load(await renderMigrationProjectReport(empty))).getPageCount() >= 20);
});

test("inventory register keeps one hundred short records complete with readable two-column pages", async () => {
  const rows = Array.from({ length: 100 }, (_, index): [string, string] => [
    `C${String(index + 1).padStart(3, "0")}`,
    `${index % 2 ? "D" : "F"}:v${(index % 4) + 1}:${index * 3}`,
  ]);
  const sections = Array.from({ length: 20 }, (_, index) => ({
    title: index === 4 ? "Cohort inventory" : `Section ${index + 1}`,
    kicker: "FIXTURE",
    summary: "A bounded report fixture.",
    bullets: ["All inventory records remain visible.", "No private payloads are included."],
    rows: index === 4 ? rows : [["Status", "fixture"] as [string, string]],
    flow: ["Read", "Review"],
  }));
  const pdf = await renderMigrationProjectReport({
    ...baseReport,
    projectId: snapshotProjectId,
    sections,
  });
  const document = await PDFDocument.load(pdf);
  assert.equal(document.getPageCount(), 21);
  const text = extractText(pdf);
  if (text === null) return;
  assert.match(text, /C001/);
  assert.match(text, /C050/);
  assert.match(text, /C051/);
  assert.match(text, /C100/);
  assert.match(text, /FORMAT NOTE: Complete inventory register expands/);
  assert.match(text, /PAGE 21\/21/);
});

test("migration report PDF keeps operational text extractable", async () => {
  const pdf = await renderMigrationProjectReport({
    ...baseReport,
    sections: [
      {
        kicker: "Readiness control",
        title: "Cutover evidence",
        summary: "The evidence package is ready for accountable review.",
        bullets: ["Owner confirmed", "Rollback path tested"],
        rows: [
          ["Status", "Ready for review"],
          ["Data set", "Subscriber inventory"],
        ],
        flow: ["Capture", "Validate", "Promote"],
      },
    ],
  });
  const text = extractText(pdf);
  if (text === null) return;
  assert.match(text, /Atlas Migration/);
  assert.match(text, /rpt-test-001/);
  assert.match(text, /Cutover evidence/);
  assert.match(text, /The evidence package is ready/);
  assert.match(text, /Owner confirmed/);
  assert.match(text, /Subscriber inventory/);
  assert.match(text, /Capture/);
  assert.match(text, /PAGE 1\/20/);
});

test("migration report PDF rejects sections that cannot own a fixed page", async () => {
  const sections = Array.from({ length: MIGRATION_REPORT_PDF_PAGE_COUNT + 1 }, () => ({
    kicker: "Capacity test",
    title: "Too many sections",
    summary: "This content should never render because the section count is invalid.",
    bullets: [],
  }));
  await assert.rejects(
    renderMigrationProjectReport({
      ...baseReport,
      sections,
    }),
    /layout capacity exceeded/i,
  );
});

test("migration report PDF renders unsupported Unicode as visible code-point text", async () => {
  const pdf = await renderMigrationProjectReport({
    ...baseReport,
    projectName: "Café 東京",
    reportId: "rpt-unicode-😀",
    sections: [
      {
        kicker: "Unicode safety",
        title: "Résumé → review",
        summary: "A non-WinAnsi value must remain visible in the plain PDF.",
        bullets: ["日本語 and emoji 😀 are retained as U+ markers."],
        rows: [["Signal ✓", "value"]],
        flow: ["Capture → 検証"],
      },
    ],
  });
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), MIGRATION_REPORT_PDF_PAGE_COUNT);
  const text = extractText(pdf);
  if (text === null) return;
  assert.match(text, /U\+1F600/);
  assert.match(text, /U\+6771/);
  assert.match(text, /Résumé|Resume/);
});