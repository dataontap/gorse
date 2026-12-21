import assert from "node:assert/strict";
import test from "node:test";
import { processWaveDryRun } from "../server/migration/worker";

test("dry-run batch pins its lease and wave lock through revalidation, member update, completion, and job release", async () => {
  const calls: string[] = [];
  const client = {
    async query(sql: string) {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      }
      if (sql.trimStart().startsWith("SELECT id FROM migration_worker_jobs")) {
        calls.push("lease-lock");
        return { rows: [{ id: "job-1" }], rowCount: 1 };
      }
      if (sql.includes("SELECT * FROM migration_waves")) {
        calls.push("wave-lock");
        return { rows: [{ id: "wave-1", mode: "dry_run", state: "scheduled" }], rowCount: 1 };
      }
      if (sql.includes("WITH lease AS")) {
        calls.push("member-update");
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("UPDATE migration_waves SET state='completed'")) {
        calls.push("wave-complete");
        return { rows: [{ id: "wave-1" }], rowCount: 1 };
      }
      if (sql.includes("UPDATE migration_worker_jobs SET state='completed'")) {
        calls.push("job-release");
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {
      calls.push("release");
    },
  };

  await processWaveDryRun({
    id: "job-1",
    project_id: "project-1",
    kind: "wave_dry_run",
    payload: { waveId: "wave-1" },
    checkpoint: { processed: 0, after: null },
    attempts: 0,
    max_attempts: 3,
  }, "wave-1", {
    connect: async () => client as any,
    revalidate: async () => { calls.push("revalidate"); },
  });

  assert.deepEqual(calls, [
    "BEGIN",
    "lease-lock",
    "wave-lock",
    "revalidate",
    "lease-lock",
    "member-update",
    "wave-complete",
    "job-release",
    "COMMIT",
    "release",
  ]);
});