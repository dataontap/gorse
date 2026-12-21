import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { migrationWorkspaceEnabled } from "../server/migration/engine";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("migration feature disable is independent and leaves its worker dormant", () => {
  const prior = process.env.MIGRATION_WORKSPACE_ENABLED;
  process.env.MIGRATION_WORKSPACE_ENABLED = "false";
  try {
    assert.equal(migrationWorkspaceEnabled(), false);
  } finally {
    if (prior === undefined) delete process.env.MIGRATION_WORKSPACE_ENABLED;
    else process.env.MIGRATION_WORKSPACE_ENABLED = prior;
  }
  const worker = source("server/migration/worker.ts");
  assert.match(worker, /if \(!migrationWorkspaceEnabled\(\)\) return \{ processed: 0, disabled: true \}/);
  assert.match(worker, /if \(!migrationWorkspaceEnabled\(\) \|\| timer\) return false/);
});

test("migration persistence is additive, retained, and has no observability writer dependency", () => {
  const ddl = source("migrations/0025_cohort_migration_workspace.sql");
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS migration_/);
  assert.match(ddl, /ON DELETE RESTRICT/);
  assert.doesNotMatch(ddl, /ON DELETE CASCADE/);

  for (const path of ["server/migration/engine.ts", "server/migration/worker.ts"]) {
    const capability = source(path);
    assert.doesNotMatch(capability, /from ["'][^"']*(?:observability|network360|wnoc)[^"']*["']/);
    assert.doesNotMatch(capability, /(?:boss|oxio|carrier).*client/i);
  }
});

test("existing observability read surfaces remain outside the migration capability", () => {
  const routes = source("server/routes.ts");
  const storage = source("server/storage.ts");
  assert.match(routes, /getCoreNetworkObservability/);
  assert.match(routes, /\/api\/wnoc\/core-observability/);
  assert.match(storage, /export async function getCoreNetworkObservability/);
  assert.match(routes, /app\.use\("\/api\/admin\/migration", migrationRouter\)/);
});

test("scale runner defaults to a guarded ten-million-record synthetic target", () => {
  const benchmark = source("scripts/benchmark-migration-scale.ts");
  assert.match(benchmark, /MIGRATION_BENCHMARK_DATABASE_URL/);
  assert.match(benchmark, /MIGRATION_BENCHMARK_SYNTHETIC !== "1"/);
  assert.match(benchmark, /MIGRATION_BENCHMARK_ALLOW_DATABASE_WRITES !== "YES"/);
  assert.match(benchmark, /positiveInteger\("records", 10_000_000, 10_000_000\)/);
  assert.match(benchmark, /carrierWrites: 0/);
});