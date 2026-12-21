import type { MigrationProjectReport, MigrationReportReadClient } from "./report-snapshot";

/** Read inside the report's existing read-only snapshot, never refresh a run. */
export async function readSimulationReportSummary(client: MigrationReportReadClient, projectId: string) {
  const result = await client.query(
    `SELECT s.execution_mode,r.state,r.scenario_version,r.target_users,
            r.generated_users,r.generated_accounts,r.generated_lines,
            r.canonical_boundary_state,
            (SELECT coalesce(sum(w.user_count),0)::text FROM migration_simulation_waves w
             WHERE w.run_id=r.id AND w.state='completed') AS simulated_completed,
            (SELECT coalesce(sum(w.user_count),0)::text FROM migration_simulation_waves w
             WHERE w.run_id=r.id AND w.state='in_progress') AS simulated_in_progress
     FROM migration_simulation_project_state s
     LEFT JOIN migration_simulation_runs r ON r.id=s.active_run_id AND r.project_id=s.project_id
       AND s.execution_mode='simulation' AND r.state <> 'cleared'
     WHERE s.project_id=$1 LIMIT 1`,
    [projectId],
  );
  return result.rows[0] ?? null;
}

const count = (value: unknown) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number.toLocaleString("en-US") : "unknown";
};

export function annotateSimulationReport(
  report: MigrationProjectReport,
  summary: Record<string, any> | null,
) {
  if (!summary) return;
  const executive = report.sections[0];
  if (summary.execution_mode === "real") {
    executive.bullets.push("Real-run mode. Archived simulation populations, progress and evidence are excluded from this current report.");
    return;
  }
  const states = new Set(["queued", "running", "partial", "awaiting_canonical_bridge", "complete", "failed",
    "cancel_requested", "clearing", "awaiting_canonical_cleanup"]);
  const state = states.has(summary.state) ? summary.state.replaceAll("_", " ") : "not generated";
  executive.kicker = "OWNER-ONLY / SYNTHETIC SCENARIO";
  executive.bullets.push(
    `SYNTHETIC: ${count(summary.generated_users)} of ${count(summary.target_users)} source users generated; ` +
    `${count(summary.generated_accounts)} accounts; ${count(summary.generated_lines)} lines. Generation: ${state}.`,
    `Scenario only: ${count(summary.simulated_completed)} users simulated completed; ${count(summary.simulated_in_progress)} simulated in progress. No carrier success, approval or certification is implied.`,
  );
  const source = report.sections.find((section) => section.title === "Source inventory");
  if (source) {
    source.bullets.push(
      summary.canonical_boundary_state === "attached"
        ? "Synthetic source watermark is reconciled. Eligibility remains a separate canonical rule evaluation; scenario completion grants no dispatch authority."
        : "Synthetic source watermark is not attached. Generated population and imagined scenario progress are not a completed ingestion checkpoint.",
    );
  }
}