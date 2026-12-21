import test from "node:test";
import assert from "node:assert/strict";
import { annotateSimulationReport, readSimulationReportSummary } from "../server/migration/simulation-report";
import type { MigrationProjectReport } from "../server/migration/report-snapshot";

function report(): MigrationProjectReport {
  return {
    reportId: "test", templateVersion: "test", generatedAt: "", dataAsOf: "",
    projectName: "Legacy", projectId: "test",
    sections: [
      { title: "Executive readout", kicker: "", summary: "", bullets: [] },
      { title: "Source inventory", kicker: "", summary: "", bullets: [] },
    ],
  };
}

test("PDF distinguishes full generated population from imagined migration progress", () => {
  const result = report();
  annotateSimulationReport(result, {
    execution_mode: "simulation", state: "complete", target_users: "1000000",
    generated_users: "1000000", generated_accounts: "450000", generated_lines: "1100000",
    simulated_completed: "450000", simulated_in_progress: "150000", canonical_boundary_state: "attached",
  });
  const text = JSON.stringify(result);
  assert.match(text, /SYNTHETIC/);
  assert.match(text, /1,000,000 of 1,000,000 source users/);
  assert.match(text, /450,000 users simulated completed/);
  assert.match(text, /No carrier success/);
  assert.match(text, /watermark is reconciled/);
});

test("real reports do not inherit archived simulation counts", () => {
  const result = report();
  annotateSimulationReport(result, { execution_mode: "real", generated_users: 10000000 });
  const text = JSON.stringify(result);
  assert.match(text, /Archived simulation/);
  assert.doesNotMatch(text, /10,000,000/);
});

test("report query stays project-scoped and uses the caller pinned transaction", async () => {
  const statements: string[] = [];
  await readSimulationReportSummary({
    query: async (sql, values) => {
      statements.push(sql);
      assert.deepEqual(values, ["project"]);
      return { rows: [] };
    },
  }, "project");
  assert.equal(statements.length, 1);
  assert.match(statements[0], /s\.project_id=\$1/);
  assert.match(statements[0], /s\.execution_mode='simulation'/);
  assert.doesNotMatch(statements[0], /migration_simulation_users|INSERT|UPDATE|DELETE/);
});