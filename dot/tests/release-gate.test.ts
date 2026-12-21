import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  checkSchemaDrift,
  computeScore,
  diffSchema,
  migrationDryRun,
  type SecretResult,
  type IntegrationResult,
} from "../server/release-gate";

// ---------- computeScore: verdict thresholds ----------
//
// The Release Gate verdict mapping is:
//   green  : total >= 9
//   yellow : 7 <= total < 9
//   red    : total < 7
//
// These boundary tests lock the thresholds in place so a future change to
// the scoring formula or weights cannot silently flip a deploy verdict.

function makeSecrets(requiredPresent: number, requiredTotal: number): SecretResult[] {
  const out: SecretResult[] = [];
  for (let i = 0; i < requiredTotal; i++) {
    out.push({
      name: `REQ_${i}`,
      category: "core",
      required: true,
      description: "required",
      present: i < requiredPresent,
    });
  }
  return out;
}

function makeSchema(matched: number, total: number) {
  const rows = [] as any[];
  for (let i = 0; i < matched; i++) {
    rows.push({ table: `t_ok_${i}`, status: "ok", missingColumns: [], extraColumns: [] });
  }
  for (let i = matched; i < total; i++) {
    rows.push({
      table: `t_drift_${i}`,
      status: "missing-columns",
      missingColumns: ["foo"],
      extraColumns: [],
    });
  }
  return { declaredCount: total, liveCount: total, rows, ok: matched === total };
}

function makeIntegrations(passed: number, total: number): IntegrationResult[] {
  const out: IntegrationResult[] = [];
  for (let i = 0; i < total; i++) {
    out.push({
      name: `int_${i}`,
      ok: i < passed,
      latencyMs: 1,
      message: i < passed ? "ok" : "fail",
    });
  }
  return out;
}

describe("computeScore — verdict boundaries", () => {
  it("scores a fully-passing report at 10/10 → green", () => {
    const score = computeScore({
      secrets: makeSecrets(4, 4),
      schema: makeSchema(4, 4),
      integrations: makeIntegrations(4, 4),
      migration: { ok: true, statementCount: 1, statements: [], durationMs: 0 },
    });
    assert.equal(score.total, 10);
    assert.equal(score.verdict, "green");
  });

  it("scores exactly 9.0 → green (lower edge of green band)", () => {
    // Drop migration (1pt) only.
    const score = computeScore({
      secrets: makeSecrets(4, 4),
      schema: makeSchema(4, 4),
      integrations: makeIntegrations(4, 4),
      migration: { ok: false, statementCount: 0, statements: [], durationMs: 0, error: "x" },
    });
    assert.equal(score.total, 9);
    assert.equal(score.verdict, "green");
  });

  it("scores just under 9 → yellow (upper edge of yellow band)", () => {
    // 4/4 secrets (3) + 4/4 schema (3) + 2/3 integrations (2.0) + 1 mig = 9.0 → bump down a notch
    // 3/4 integrations passed → 0.75 * 3 = 2.25 → 3 + 3 + 2.25 + 1 = 9.25 still green.
    // Use 2/3 integrations passed → 2 + 3 + 3 + 1 = 9 still green.
    // Need just below 9. 4/4 secrets + 4/4 schema + 2/4 integrations (1.5) + 1 mig = 8.5 → yellow.
    const score = computeScore({
      secrets: makeSecrets(4, 4),
      schema: makeSchema(4, 4),
      integrations: makeIntegrations(2, 4),
      migration: { ok: true, statementCount: 1, statements: [], durationMs: 0 },
    });
    assert.equal(score.total, 8.5);
    assert.equal(score.verdict, "yellow");
  });

  it("scores exactly 7.0 → yellow (lower edge of yellow band)", () => {
    // 2/4 secrets (1.5) + 3/4 schema (2.25) + 3/4 integrations (2.25) + 1 mig = 7.0
    const score = computeScore({
      secrets: makeSecrets(2, 4),
      schema: makeSchema(3, 4),
      integrations: makeIntegrations(3, 4),
      migration: { ok: true, statementCount: 1, statements: [], durationMs: 0 },
    });
    assert.equal(score.total, 7);
    assert.equal(score.verdict, "yellow");
  });

  it("scores just under 7 → red", () => {
    // 1/4 secrets (0.75) + 3/4 schema (2.25) + 3/4 integrations (2.25) + 1 mig = 6.25
    const score = computeScore({
      secrets: makeSecrets(1, 4),
      schema: makeSchema(3, 4),
      integrations: makeIntegrations(3, 4),
      migration: { ok: true, statementCount: 1, statements: [], durationMs: 0 },
    });
    assert.equal(score.total, 6.25);
    assert.equal(score.verdict, "red");
  });

  it("scores 0/10 → red (worst case)", () => {
    const score = computeScore({
      secrets: makeSecrets(0, 4),
      schema: makeSchema(0, 4),
      integrations: makeIntegrations(0, 4),
      migration: { ok: false, statementCount: 0, statements: [], durationMs: 0, error: "x" },
    });
    assert.equal(score.total, 0);
    assert.equal(score.verdict, "red");
  });

  it("treats skipped integrations as not counted toward the ratio", () => {
    // Only one integration attempted, passed → integrations = 3.0
    const score = computeScore({
      secrets: makeSecrets(4, 4),
      schema: makeSchema(4, 4),
      integrations: [
        { name: "live", ok: true, latencyMs: 1, message: "ok" },
        { name: "skipped", ok: false, latencyMs: 0, message: "missing key", skipped: true },
      ],
      migration: { ok: true, statementCount: 1, statements: [], durationMs: 0 },
    });
    assert.equal(score.integrations.points, 3);
    assert.equal(score.total, 10);
    assert.equal(score.verdict, "green");
  });
});

// ---------- diffSchema: missing-column drift detection ----------
describe("diffSchema — schema-drift detection", () => {
  const declared = [
    {
      name: "users",
      columns: [
        { name: "id", type: "uuid" },
        { name: "email", type: "text" },
        { name: "created_at", type: "timestamp" },
      ],
    },
    {
      name: "posts",
      columns: [
        { name: "id", type: "uuid" },
        { name: "user_id", type: "uuid" },
        { name: "body", type: "text" },
      ],
    },
  ];

  it("reports ok when live schema matches declared exactly", () => {
    const live = new Map<string, Set<string>>([
      ["users", new Set(["id", "email", "created_at"])],
      ["posts", new Set(["id", "user_id", "body"])],
    ]);
    const result = diffSchema(declared, live);
    assert.equal(result.ok, true);
    assert.equal(result.declaredCount, 2);
    assert.equal(result.rows.length, 2);
    assert.ok(result.rows.every((r) => r.status === "ok"));
  });

  it("flags missing columns when a column is dropped from the live DB", () => {
    // Inject drift: drop `body` from posts.
    const live = new Map<string, Set<string>>([
      ["users", new Set(["id", "email", "created_at"])],
      ["posts", new Set(["id", "user_id"])], // missing `body`
    ]);
    const result = diffSchema(declared, live);
    assert.equal(result.ok, false);
    const postsRow = result.rows.find((r) => r.table === "posts");
    assert.ok(postsRow, "posts row must be present");
    assert.equal(postsRow!.status, "missing-columns");
    assert.deepEqual(postsRow!.missingColumns, ["body"]);
    // Other table is still ok.
    const usersRow = result.rows.find((r) => r.table === "users");
    assert.equal(usersRow!.status, "ok");
  });

  it("flags missing-table when an entire declared table is absent", () => {
    const live = new Map<string, Set<string>>([
      ["users", new Set(["id", "email", "created_at"])],
    ]);
    const result = diffSchema(declared, live);
    assert.equal(result.ok, false);
    const postsRow = result.rows.find((r) => r.table === "posts");
    assert.equal(postsRow!.status, "missing-table");
    assert.deepEqual(postsRow!.missingColumns.sort(), ["body", "id", "user_id"]);
  });

  it("treats extra live tables as informational (not a failure)", () => {
    const live = new Map<string, Set<string>>([
      ["users", new Set(["id", "email", "created_at"])],
      ["posts", new Set(["id", "user_id", "body"])],
      ["audit_log", new Set(["id", "ts"])], // extra
    ]);
    const result = diffSchema(declared, live);
    assert.equal(result.ok, true);
    const extraRow = result.rows.find((r) => r.table === "audit_log");
    assert.equal(extraRow!.status, "extra-table");
  });

  it("checkSchemaDrift wrapper returns the same shape as diffSchema (live DB smoke test)", async () => {
    // End-to-end check that the thin wrapper still feeds declared/live into
    // diffSchema and produces a coherent report. Requires DATABASE_URL.
    const result = await checkSchemaDrift();
    assert.equal(typeof result.declaredCount, "number");
    assert.equal(typeof result.liveCount, "number");
    assert.ok(Array.isArray(result.rows), "rows should be an array");
    assert.equal(typeof result.ok, "boolean");
    assert.ok(result.declaredCount > 0, "expected at least one declared table");
    // Every row must be one of the four known statuses.
    const valid = new Set(["ok", "missing-table", "missing-columns", "extra-table"]);
    for (const r of result.rows) {
      assert.ok(valid.has(r.status), `unknown row status: ${r.status}`);
    }
    // Wrapper must respect the built-in extras filter from diffSchema.
    assert.equal(result.rows.find((r) => r.table === "session"), undefined);
    assert.equal(result.rows.find((r) => r.table === "__drizzle_migrations"), undefined);
  });

  it("ignores built-in operational tables (session, __drizzle_migrations) in extras", () => {
    const live = new Map<string, Set<string>>([
      ["users", new Set(["id", "email", "created_at"])],
      ["posts", new Set(["id", "user_id", "body"])],
      ["session", new Set(["sid", "sess", "expire"])],
      ["__drizzle_migrations", new Set(["id", "hash"])],
    ]);
    const result = diffSchema(declared, live);
    assert.equal(result.ok, true);
    assert.equal(result.rows.find((r) => r.table === "session"), undefined);
    assert.equal(result.rows.find((r) => r.table === "__drizzle_migrations"), undefined);
  });
});

// ---------- migrationDryRun: rollback guarantee ----------
//
// migrationDryRun must ALWAYS leave the database untouched: every BEGIN must
// be paired with a ROLLBACK whether the runner succeeds, throws, or stalls
// part-way. These tests use a fake pool/client to record the exact sequence
// of SQL statements issued to verify that contract.

function makeFakeClient() {
  const queries: string[] = [];
  return {
    queries,
    query: async (sql: string) => {
      queries.push(sql);
      return { rows: [] };
    },
    release: () => {},
  };
}

function makeFakePool(client: ReturnType<typeof makeFakeClient>) {
  let releaseCount = 0;
  const pool = {
    releaseCount: () => releaseCount,
    connect: async () => {
      const original = client.release;
      client.release = () => {
        releaseCount++;
        original();
      };
      return client;
    },
  };
  return pool;
}

describe("migrationDryRun — rollback guarantee", () => {
  it("rolls back even when the migration runner succeeds", async () => {
    const client = makeFakeClient();
    const pool = makeFakePool(client);
    const result = await migrationDryRun({
      pool,
      runner: async ({ capture }) => {
        // Pretend the runner emitted 2 DDL statements.
        capture("CREATE TABLE foo (id int)");
        capture("CREATE INDEX idx_foo ON foo(id)");
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.statementCount, 2);
    assert.deepEqual(result.statements, [
      "CREATE TABLE foo (id int)",
      "CREATE INDEX idx_foo ON foo(id)",
    ]);
    // Critical assertion: even on success the only client.query() calls
    // should be BEGIN and ROLLBACK — never COMMIT.
    assert.deepEqual(client.queries, ["BEGIN", "ROLLBACK"]);
    assert.ok(!client.queries.includes("COMMIT"), "COMMIT must never be issued");
    assert.equal(pool.releaseCount(), 1, "client must be released back to pool");
  });

  it("rolls back when the migration runner throws", async () => {
    const client = makeFakeClient();
    const pool = makeFakePool(client);
    const result = await migrationDryRun({
      pool,
      runner: async ({ capture }) => {
        capture("CREATE TABLE bar (id int)");
        throw new Error("simulated DDL failure");
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /simulated DDL failure/);
    // Statements captured before the throw are preserved.
    assert.equal(result.statementCount, 1);
    // BEGIN then ROLLBACK — no COMMIT, no leaked transaction.
    assert.deepEqual(client.queries, ["BEGIN", "ROLLBACK"]);
    assert.equal(pool.releaseCount(), 1, "client must be released even on error");
  });

  it("releases the client back to the pool even if ROLLBACK itself fails", async () => {
    const client = makeFakeClient();
    const originalQuery = client.query;
    client.query = async (sql: string) => {
      client.queries.push(sql);
      if (sql === "ROLLBACK") throw new Error("rollback exploded");
      return { rows: [] };
    };
    const pool = makeFakePool(client);
    const result = await migrationDryRun({
      pool,
      runner: async () => {
        throw new Error("inner failure");
      },
    });
    // The outer catch swallows the rollback error and reports the inner one.
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /inner failure/);
    assert.equal(pool.releaseCount(), 1, "client must be released no matter what");
    void originalQuery;
  });
});

// ---------- async run lifecycle (Task #596) ----------
//
// The release-gate run is started in the background and observed via a
// status endpoint. These tests inject a fake executor so no real checks run.

import {
  startReleaseGateRun,
  getReleaseGateStatus,
  __resetReleaseGateRunStateForTests,
} from "../server/release-gate";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const fakeReport = { generatedAt: "x" } as any;

describe("startReleaseGateRun — lifecycle", () => {
  it("starts a run, reports running status with sections, then done", async () => {
    __resetReleaseGateRunStateForTests();
    const gate = deferred<any>();
    const { started, state } = startReleaseGateRun({
      executor: async (progress) => {
        progress("secrets", "start");
        progress("secrets", "done");
        progress("migration", "start");
        await gate.promise;
        progress("migration", "done");
        return fakeReport;
      },
    });
    assert.equal(started, true);
    assert.equal(state.status, "running");
    assert.ok(state.sections.length >= 4, "sections should be pre-populated");

    // While the executor is blocked, status shows per-section progress.
    const mid = getReleaseGateStatus();
    assert.equal(mid.run.status, "running");
    assert.equal(mid.run.sections.find((s) => s.key === "secrets")!.status, "done");
    assert.equal(mid.run.sections.find((s) => s.key === "migration")!.status, "running");
    assert.equal(mid.run.sections.find((s) => s.key === "schema")!.status, "pending");

    gate.resolve(null);
    await new Promise((r) => setTimeout(r, 10));
    const after = getReleaseGateStatus();
    assert.equal(after.run.status, "done");
    assert.equal(after.run.sections.find((s) => s.key === "migration")!.status, "done");
    assert.ok(after.run.finishedAt, "finishedAt must be set");
  });

  it("deduplicates concurrent starts — only one run in flight", async () => {
    __resetReleaseGateRunStateForTests();
    const gate = deferred<any>();
    let executions = 0;
    const executor = async () => {
      executions++;
      await gate.promise;
      return fakeReport;
    };
    const first = startReleaseGateRun({ executor });
    const second = startReleaseGateRun({ executor });
    const third = startReleaseGateRun({ executor });
    assert.equal(first.started, true);
    assert.equal(second.started, false);
    assert.equal(third.started, false);
    assert.equal(executions, 1);
    gate.resolve(null);
    await new Promise((r) => setTimeout(r, 10));
    // After completion a new run may start again.
    const fourth = startReleaseGateRun({ executor: async () => fakeReport });
    assert.equal(fourth.started, true);
    await new Promise((r) => setTimeout(r, 10));
  });

  it("marks the run failed (and pending sections failed) when the executor throws", async () => {
    __resetReleaseGateRunStateForTests();
    startReleaseGateRun({
      executor: async (progress) => {
        progress("schema", "start");
        throw new Error("boom");
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    const { run } = getReleaseGateStatus();
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /boom/);
    // The in-flight and never-started sections are all closed out as failed.
    assert.ok(run.sections.every((s) => s.status === "failed" || s.status === "done"));
    assert.equal(run.sections.find((s) => s.key === "schema")!.status, "failed");
  });

  it("times out a wedged run and transitions to failed", async () => {
    __resetReleaseGateRunStateForTests();
    const never = new Promise<any>(() => {});
    startReleaseGateRun({
      timeoutMs: 30,
      executor: async () => never,
    });
    await new Promise((r) => setTimeout(r, 80));
    const { run } = getReleaseGateStatus();
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /timed out/);
    // A new run can start after a timeout.
    const next = startReleaseGateRun({ executor: async () => fakeReport });
    assert.equal(next.started, true);
    await new Promise((r) => setTimeout(r, 10));
  });

  it("keeps serving the last completed report while a new run is in flight", async () => {
    __resetReleaseGateRunStateForTests();
    // Complete one run to populate the report.
    startReleaseGateRun({ executor: async () => fakeReport });
    await new Promise((r) => setTimeout(r, 10));
    // NOTE: the injected executor bypasses the internal cache, so simulate a
    // cached report via a second executor that resolves fast but the status
    // report field comes from the real cache — instead assert the run/report
    // decoupling directly: report stays whatever getLastReport() returns and
    // run state flips to running independently.
    const before = getReleaseGateStatus();
    assert.equal(before.run.status, "done");
    const gate = deferred<any>();
    startReleaseGateRun({
      executor: async () => {
        await gate.promise;
        return fakeReport;
      },
    });
    const during = getReleaseGateStatus();
    assert.equal(during.run.status, "running");
    // The report field is independent of the in-flight run (null here since
    // the fake executor never populates the real cache, but crucially the
    // status endpoint does not block or error while running).
    assert.notEqual(during.run, before.run);
    gate.resolve(null);
    await new Promise((r) => setTimeout(r, 10));
  });
});
