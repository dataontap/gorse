import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { sessionPool } from "../shared/db";
import { buildEvidenceSnapshot } from "../server/observability";
import { migrationRouter } from "../server/routes-migration";
import { runMigrationWorkerPass } from "../server/migration/worker";

test("disabled migration routes and jobs are dormant while standalone observability evidence remains available", async () => {
  const priorMigration = process.env.MIGRATION_WORKSPACE_ENABLED;
  const originalQuery = sessionPool.query;
  const statements: string[] = [];
  let server: import("node:http").Server | undefined;
  try {
    // No database is used by the disabled migration route or worker. The
    // observability producer's real service contract gets an isolated SQL
    // recorder so this runtime boundary test cannot alter production data.
    sessionPool.query = (async (sql: string) => {
      statements.push(sql);
      return { rows: [], rowCount: 0 };
    }) as typeof sessionPool.query;
    process.env.MIGRATION_WORKSPACE_ENABLED = "false";

    const app = express();
    app.use((req, _res, next) => {
      (req as any).user = { id: "owner-runtime-fixture", role: "owner" };
      (req as any).session = {};
      (req as any).isAuthenticated = () => true;
      next();
    });
    app.use("/migration", migrationRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const migrationResponse = await fetch(`http://127.0.0.1:${port}/migration/projects`);
    assert.equal(migrationResponse.status, 503);
    assert.deepEqual(await migrationResponse.json(), {
      error: "Migration workspace is disabled",
      code: "MIGRATION_DISABLED",
    });
    assert.deepEqual(await runMigrationWorkerPass(), { processed: 0, disabled: true });
    assert.deepEqual(statements, [], "disabled migration must not initialize projects or touch retained jobs");

    const snapshot = await buildEvidenceSnapshot({
      scope: {},
      filters: [],
      metricIds: ["availability"],
      window: { from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-01-02T00:00:00.000Z") },
    }, { actorUserId: "owner-runtime-fixture" });
    assert.equal(snapshot.evidenceVersion, "1.0");
    assert.equal(snapshot.metrics[0]?.metricId, "availability");
    assert.equal(snapshot.metrics[0]?.availability, "unavailable");
    assert.ok(statements.some((sql) => sql.includes("observability_observations")));
    assert.ok(statements.some((sql) => sql.includes("observability_evidence_snapshots")));
    assert.ok(statements.every((sql) => !/\bmigration_(?:projects|cohorts|cohort_members|worker_jobs)\b/i.test(sql)));
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    sessionPool.query = originalQuery;
    if (priorMigration === undefined) delete process.env.MIGRATION_WORKSPACE_ENABLED;
    else process.env.MIGRATION_WORKSPACE_ENABLED = priorMigration;
  }
});