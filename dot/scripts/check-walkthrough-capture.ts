/**
 * Walkthrough capture engine regression checks (Task #766).
 *
 * [1] Demo-account-only boundary: captures may only ever run as the seeded
 *     demo owner. A custom DEV_TEST_LOGIN_EMAILS allowlist that omits the
 *     demo account must make capture resolution fail closed (null), never
 *     fall back to another (potentially real) allowlisted account.
 * [2] Concurrent enqueue safety: DB constraints forbid duplicate version
 *     numbers per scenario and more than one in-flight run per scenario, so
 *     parallel capture requests cannot create duplicate runs.
 * [3] Readiness reports Playwright's recording-specific ffmpeg helper
 *     separately from the transcoding binary.
 */
import pg from "pg";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.DATABASE_URL;
let failures = 0;
const ok = (msg: string) => console.log(`  \u2713 ${msg}`);
const bad = (msg: string, detail?: string) => {
  failures++;
  console.log(`  \u2717 ${msg}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond: boolean, msg: string, detail?: string) => (cond ? ok(msg) : bad(msg, detail));

async function main() {
  console.log("walkthrough-capture-check");

  console.log("\n[1] demo-account-only login resolution (no fallback)");
  const savedEnv = process.env.DEV_TEST_LOGIN_EMAILS;
  const { resolveDemoCaptureEmail, captureAvailability } = await import("../server/walkthrough-capture");
  const { DEMO_OWNER_EMAIL } = await import("../server/special-access");
  try {
    delete process.env.DEV_TEST_LOGIN_EMAILS;
    assert(
      resolveDemoCaptureEmail() === DEMO_OWNER_EMAIL,
      "default allowlist resolves to the seeded demo owner",
      `got ${resolveDemoCaptureEmail()}`,
    );

    process.env.DEV_TEST_LOGIN_EMAILS = "real-operator@example.com, another-admin@example.com";
    assert(
      resolveDemoCaptureEmail() === null,
      "custom allowlist WITHOUT the demo account fails closed (null, no fallback)",
      `got ${resolveDemoCaptureEmail()}`,
    );

    process.env.DEV_TEST_LOGIN_EMAILS = `real-operator@example.com, ${DEMO_OWNER_EMAIL}`;
    assert(
      resolveDemoCaptureEmail() === DEMO_OWNER_EMAIL,
      "custom allowlist WITH the demo account resolves to exactly the demo owner",
      `got ${resolveDemoCaptureEmail()}`,
    );
  } finally {
    if (savedEnv === undefined) delete process.env.DEV_TEST_LOGIN_EMAILS;
    else process.env.DEV_TEST_LOGIN_EMAILS = savedEnv;
  }

  console.log("\n[2] readiness preflight is actionable and fail-closed");
  const savedNodeEnv = process.env.NODE_ENV;
  const savedGate = process.env.ENABLE_TEST_LOGIN;
  try {
    process.env.NODE_ENV = "production";
    process.env.ENABLE_TEST_LOGIN = "1";
    const readiness = captureAvailability();
    assert(readiness.available === false, "production capture remains unavailable");
    assert(readiness.checks?.testLogin === false, "readiness reports the closed test-login gate");
    assert(!!readiness.reason && /development instance/i.test(readiness.reason), "readiness gives an actionable development-instance remedy");
  } finally {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedGate === undefined) delete process.env.ENABLE_TEST_LOGIN;
    else process.env.ENABLE_TEST_LOGIN = savedGate;
  }

  console.log("\n[3] Playwright recording helper readiness");
  const savedReadinessNodeEnv = process.env.NODE_ENV;
  const savedReadinessGate = process.env.ENABLE_TEST_LOGIN;
  try {
    process.env.NODE_ENV = "development";
    process.env.ENABLE_TEST_LOGIN = "1";
    const readiness = captureAvailability();
    assert(
      typeof readiness.checks?.playwrightFfmpeg === "boolean",
      "readiness reports Playwright's recording-specific ffmpeg helper",
    );
    if (!readiness.checks?.playwrightFfmpeg) {
      assert(
        !!readiness.reason && /playwright install ffmpeg/i.test(readiness.reason),
        "missing Playwright ffmpeg includes the exact install remedy",
        readiness.reason,
      );
    }
  } finally {
    if (savedReadinessNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedReadinessNodeEnv;
    if (savedReadinessGate === undefined) delete process.env.ENABLE_TEST_LOGIN;
    else process.env.ENABLE_TEST_LOGIN = savedReadinessGate;
  }

  console.log("\n[4] concurrent enqueue guards (DB constraints)");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const q = (text: string, params?: unknown[]) => pool.query(text, params);
  const slug = `check-fixture-${randomUUID().slice(0, 8)}`;
  let scenarioId: string | undefined;
  try {
    // Serialize with the other DB-mutating checks.
    await q(`SELECT pg_advisory_lock(662001)`);
    ok("acquired cross-check advisory lock (662001)");

    const sr = await q(
      `INSERT INTO walkthrough_scenarios (slug, title, role, feature_area, steps, is_active)
       VALUES ($1, 'Check fixture', 'owner', 'general', '[{"label":"x","path":"/","caption":"x"}]'::jsonb, false)
       RETURNING id`,
      [slug],
    );
    scenarioId = sr.rows[0].id;
    ok("inserted inactive fixture scenario");

    await q(
      `INSERT INTO walkthrough_runs (scenario_id, version, status) VALUES ($1, 1, 'queued')`,
      [scenarioId],
    );
    ok("first active run inserted (v1 queued)");

    // Second in-flight run for the same scenario must be rejected.
    let activeRejected = false;
    try {
      await q(
        `INSERT INTO walkthrough_runs (scenario_id, version, status) VALUES ($1, 2, 'recording')`,
        [scenarioId],
      );
    } catch (err: any) {
      activeRejected = err?.code === "23505";
    }
    assert(activeRejected, "second concurrent in-flight run rejected (unique active-run index)");

    // Duplicate version (even non-active) must be rejected.
    let versionRejected = false;
    try {
      await q(
        `INSERT INTO walkthrough_runs (scenario_id, version, status) VALUES ($1, 1, 'failed')`,
        [scenarioId],
      );
    } catch (err: any) {
      versionRejected = err?.code === "23505";
    }
    assert(versionRejected, "duplicate (scenario, version) rejected (unique version index)");

    // A finished run frees the active slot for a new version.
    await q(`UPDATE walkthrough_runs SET status = 'failed' WHERE scenario_id = $1`, [scenarioId]);
    await q(
      `INSERT INTO walkthrough_runs (scenario_id, version, status) VALUES ($1, 2, 'queued')`,
      [scenarioId],
    );
    ok("new run allowed once the prior run finished (v2 queued)");
  } finally {
    if (scenarioId) {
      await q(`DELETE FROM walkthrough_scenarios WHERE id = $1`, [scenarioId]).catch(() => {});
    }
    const residue = scenarioId
      ? await q(`SELECT 1 FROM walkthrough_runs WHERE scenario_id = $1 LIMIT 1`, [scenarioId])
      : { rows: [] };
    assert(residue.rows.length === 0, "cleanup left zero fixture residue (runs cascade-deleted)");
    await q(`SELECT pg_advisory_unlock_all()`).catch(() => {});
    await pool.end();
  }

  if (failures > 0) {
    console.log(`\nwalkthrough-capture-check: FAILED (${failures} assertions)`);
    process.exit(1);
  }
  console.log("\nwalkthrough-capture-check: PASS — demo-only capture and concurrency guards hold.");
}

main().catch((err) => {
  console.error("walkthrough-capture-check: ERROR", err);
  process.exit(1);
});
