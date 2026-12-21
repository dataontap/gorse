/**
 * Generate deterministic migration-report PDFs for local visual inspection.
 *
 * Outputs intentionally stay under /tmp and are never copied into public
 * assets.  Run with:
 *
 *   npx tsx scripts/generate-migration-report-fixtures.ts
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderMigrationProjectReport } from "../server/migration/report-pdf";
import {
  buildMigrationProjectReport,
  type MigrationReportReadClient,
} from "../server/migration/report-snapshot";

const OUTPUT_DIRECTORY = "/tmp/migration-report-fixtures";
const FIXTURE_PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FIXTURE_BRAND_ID = "22222222-2222-4222-8222-222222222222";
const FIXTURE_GENERATED_AT = new Date("2025-01-15T10:30:00.000Z");

class SnapshotFixtureClient implements MigrationReportReadClient {
  constructor(private readonly populated: boolean) {}

  async query(text: string) {
    if (/^(BEGIN|SET |COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (text.includes("FROM migration_projects p")) {
      return {
        rows: [{
          id: FIXTURE_PROJECT_ID,
          name: "Northstar Subscriber Migration",
          status: "draft",
          brand_id: FIXTURE_BRAND_ID,
          environment: "staging",
          live_writes_enabled: false,
          stages: ["ingestion", "validation", "staging"],
          data_as_of: "2025-01-14T23:59:59.000Z",
        }],
      };
    }
    if (!this.populated) return { rows: [] };
    if (text.includes("cohort_json_budget")) {
      return {
        rows: [{
          cohort_record_count: 100,
          cohort_json_bytes: 100 * 256,
          cohort_oversized_count: 0,
          approval_record_count: 0,
          approval_json_bytes: 0,
          approval_oversized_count: 0,
          evidence_record_count: 0,
          evidence_json_bytes: 0,
          evidence_oversized_count: 0,
          evidence_metrics_oversized_count: 0,
        }],
      };
    }
    if (text.includes("FROM migration_cohorts c")) {
      return {
        rows: Array.from({ length: 100 }, (_, index) => ({
          id: `cohort-${String(index + 1).padStart(3, "0")}`,
          status: index % 3 === 0 ? "frozen" : "draft",
          rules: { requiredAttributes: ["accountStatus"], maxAgeSeconds: 3600, filters: [], exclusions: [] },
          grouping_policy: { wholeAccountRequired: true, multiLineBoundary: "account" },
        })),
      };
    }
    if (text.includes("FROM migration_cohort_snapshots s")) {
      return {
        rows: Array.from({ length: 100 }, (_, index) => ({
          id: `snapshot-${String(index + 1).padStart(3, "0")}`,
          cohort_id: `cohort-${String(index + 1).padStart(3, "0")}`,
          version: 1,
          policy_version: "policy-v1",
          catalog_version: null,
          brand_id: FIXTURE_BRAND_ID,
          environment: "staging",
          migration_path: "batch",
          member_count: index + 1,
          created_at: "2025-01-14T00:00:00.000Z",
        })),
      };
    }
    return { rows: [] };
  }

  release() {}
}

async function buildFixture(populated: boolean, reportId: string) {
  const report = await buildMigrationProjectReport(FIXTURE_PROJECT_ID, {
    client: new SnapshotFixtureClient(populated),
    now: () => FIXTURE_GENERATED_AT,
  });
  return { ...report, reportId };
}

async function writeFixture(name: string, report: Awaited<ReturnType<typeof buildFixture>>): Promise<void> {
  const jsonPath = join(OUTPUT_DIRECTORY, `${name}.json`);
  const pdfPath = join(OUTPUT_DIRECTORY, `${name}.pdf`);
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const pdf = await renderMigrationProjectReport(report);
  await writeFile(pdfPath, pdf);
  console.log(`${name}: ${pdfPath} (${pdf.length} bytes)`);
}

await mkdir(OUTPUT_DIRECTORY, { recursive: true });
await writeFixture(
  "migration-report-empty",
  await buildFixture(false, "rpt-fixture-empty-2025-01"),
);
await writeFixture(
  "migration-report-populated",
  await buildFixture(true, "rpt-fixture-populated-2025-01"),
);
console.log(`Fixtures written under ${OUTPUT_DIRECTORY}`);