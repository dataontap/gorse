import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  simulationCatalogSelectionSchema,
  simulationDefaults,
} from "../shared/migration-simulation";
import {
  estimateSimulationCapacity,
  getMigrationSimulationStatus,
  listSimulationCatalogOptions,
} from "../server/migration/simulation";

const legacyKey = "task-858-legacy-brandvno-boss-kv";
const projectId = "00000000-0000-4000-8000-000000000862";

test("simulation defaults preserve exact distinct user and line targets", () => {
  assert.equal(simulationDefaults[legacyKey].users, 10_000);
  assert.equal(simulationDefaults[legacyKey].lines, 11_000);
  assert.equal(simulationDefaults["task-858-melissa-mexico-boss-kv"].users, 100_000);
  assert.equal(simulationDefaults["task-858-melissa-mexico-boss-kv"].lines, 110_000);
  const estimate = estimateSimulationCapacity(legacyKey);
  assert.ok(estimate.requiredBytes > estimate.estimatedCompactDataBytes);
  assert.match(estimate.assumptions.join(" "), /canonical ingestion bridge/i);
});

test("simulation status uses injected queries and never treats an absent state as populated", async () => {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const query = async (sql: string, values?: unknown[]) => {
    calls.push({ sql, values });
    if (sql.includes("catalog_commercial_templates")) return { rows: [] };
    if (sql.includes("FROM migration_simulation_project_state")) return { rows: [] };
    if (sql.includes("pg_database_size")) return { rows: [] };
    if (sql.includes("FROM migration_projects")) {
      return { rows: [{ id: projectId, seed_key: legacyKey, status: "draft" }] };
    }
    throw new Error("unexpected fixture query");
  };
  const status = await getMigrationSimulationStatus(projectId, { query } as any);
  assert.equal(status.activeRun, null);
  assert.equal(status.executionMode, "simulation");
  assert.equal(status.liveWritesEnabled, false);
  assert.equal(calls.length, 3);
});

test("quarantined catalog provenance cannot be presented as an assignable plan", () => {
  const parsed = simulationCatalogSelectionSchema.safeParse({
    commercialTemplateId: "00000000-0000-4000-8000-000000000001",
    commercialRevisionId: "00000000-0000-4000-8000-000000000002",
    stableKey: "global-template",
    revision: 1,
    lifecycleStatus: "quarantined",
    marketScope: "global",
    targetMappingStatus: "missing",
    sourceIllustrationOnly: false,
  });
  assert.equal(parsed.success, false);
});

test("catalog choices use existing source country and reject explicit cross-market scope", async () => {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const query = async (sql: string, values?: unknown[]) => {
    calls.push({ sql, values });
    if (sql.includes("catalog_commercial_templates")) return { rows: [] };
    if (sql.includes("FROM migration_projects")) {
      return { rows: [{ id: projectId, seed_key: legacyKey, status: "draft" }] };
    }
    throw new Error("unexpected fixture query");
  };
  assert.deepEqual(await listSimulationCatalogOptions(projectId, undefined, { query } as any), []);
  const catalogSql = calls.find((call) => call.sql.includes("catalog_commercial_templates"))?.sql ?? "";
  assert.match(catalogSql, /snapshot->'planData'->'country'/);
  assert.match(catalogSql, /jsonb_array_elements_text/);
  assert.match(catalogSql, /task-858-melissa-mexico-boss-kv/);
  assert.match(catalogSql, /task-858-legacy-brandvno-boss-kv/);
  assert.match(catalogSql, /t\.is_global=true/);
});

function lifecycleForResidue(residue: number) {
  if (residue === 0 || residue === 99) return "unknown";
  if (residue === 1) return "fraud_hold";
  if (residue >= 2 && residue <= 4) return "porting";
  if (residue >= 5 && residue <= 8) return "terminated";
  if (residue >= 9 && residue <= 13) return "expired";
  if (residue >= 14 && residue <= 20) return "suspended";
  if (residue >= 21 && residue <= 28) return "pending_activation";
  return "active";
}

function progressForUser(userNumber: number, completed: number, inProgress: number, pending: number, held: number) {
  const lifecycle = lifecycleForResidue(userNumber % 100);
  const rotated = (userNumber + 71) % 100;
  if (lifecycle === "active" && rotated < completed) return { lifecycle, progress: "simulated_completed" };
  if (rotated < completed + inProgress) return { lifecycle, progress: "simulated_in_progress" };
  if (rotated < completed + inProgress + pending) return { lifecycle, progress: "pending" };
  if (rotated < completed + inProgress + pending + held) return { lifecycle, progress: "held_for_review" };
  return { lifecycle, progress: "failed_retry" };
}

test("exact progress mixes keep all simulated completion on eligible active records", () => {
  for (const [seedKey, scenario] of Object.entries(simulationDefaults)) {
    if (!("users" in scenario)) continue;
    const buckets: Record<string, number> = {};
    const lifecycleBuckets: Record<string, number> = {};
    for (let userNumber = 1; userNumber <= 100; userNumber++) {
      const result = progressForUser(
        userNumber,
        scenario.progress.simulated_completed,
        scenario.progress.simulated_in_progress,
        scenario.progress.pending,
        scenario.progress.held_for_review,
      );
      buckets[result.progress] = (buckets[result.progress] ?? 0) + 1;
      lifecycleBuckets[result.lifecycle] = (lifecycleBuckets[result.lifecycle] ?? 0) + 1;
      if (result.progress === "simulated_completed") assert.equal(result.lifecycle, "active", `${seedKey} completed user must be eligible/active`);
    }
    assert.equal(buckets.simulated_completed, scenario.progress.simulated_completed);
    assert.equal(buckets.simulated_in_progress, scenario.progress.simulated_in_progress);
    assert.equal(buckets.pending, scenario.progress.pending);
    assert.equal(buckets.held_for_review, scenario.progress.held_for_review);
    assert.equal(buckets.failed_retry, scenario.progress.failed_retry);
    assert.deepEqual(lifecycleBuckets, {
      fraud_hold: 1, porting: 3, terminated: 4, expired: 5,
      suspended: 7, pending_activation: 8, active: 70, unknown: 2,
    });
    // Both required population sizes are multiples of 100, so this exact
    // cycle projects without rounding to the requested million-scale totals.
    assert.equal((buckets.simulated_completed * scenario.users) / 100, scenario.users * scenario.progress.simulated_completed / 100);
  }
});

test("worker and migration use the same project/run fence and bounded cleanup", () => {
  const worker = readFileSync(new URL("../server/migration/simulation-worker.ts", import.meta.url), "utf8");
  const ddl = readFileSync(new URL("../migrations/0030_migration_simulation.sql", import.meta.url), "utf8");
  assert.match(worker, /p\.generation_fence=\$3 AND r\.generation_fence=\$3/);
  assert.match(worker, /LIMIT \$\{BATCH_SIZE\}/);
  assert.match(worker, /awaiting_canonical_cleanup/);
  assert.match(worker, /lifecycle='active' AND \(\(user_number \+ 71\) % 100\)<\$7/);
  assert.match(worker, /scenario_progress='held_for_review' AND user_number % 1000=19/);
  assert.match(worker, /scenario_progress='failed_retry' AND user_number % 1000=27/);
  assert.match(ddl, /migration_simulation_archives_immutable/);
  assert.match(ddl, /migration_simulation_one_active_run_idx/);
});
