#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Subscriber Idempotent-Subscribe + Self-Service Activation Check (Task #662)
 * ---------------------------------------------------------------------------
 * CI-style gate for the Task #659 behaviors that were only verified manually:
 *
 *   1. POST /api/v1/me/subscriptions is idempotent — two PARALLEL subscribes
 *      (exercises the user_subscriptions_active_plan_uniq race path) followed
 *      by two SEQUENTIAL subscribes to the same plan yield exactly ONE
 *      subscription row and exactly ONE order row.
 *   2. POST /api/v1/me/oxio/activate-line without an OXIO end-user ID returns
 *      400 with reason "no_end_user_id".
 *   3. POST /api/v1/me/oxio/activate-line when the user already has a
 *      non-archived current-environment line returns 409 with reason
 *      "already_has_line" (guard fires before any OXIO API call).
 *   4. Activate-line responses can never appear in request logs: the
 *      SENSITIVE_LOG_PATH_RE in server/index.ts must match the route, and the
 *      logging middleware must gate response capture on that regex.
 *
 * Test state is set up directly in the database (dummy end-user ID + fake
 * oxio_lines rows for BOTH environments so the duplicate guard matches
 * regardless of the deployment's OXIO env).  The plan is selected only from
 * a current, readiness-approved canonical fixture chain.  Ephemeral line/user
 * mutations are restored in a finally block; subscription rows and their
 * canonical assignment/order/event history are cancelled and retained rather
 * than deleted, because canonical history is immutable evidence.
 *
 * Run: node scripts/check-subscriber-activation.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 (the "Start
 * application" workflow sets this) and DATABASE_URL.
 *
 * Exit code 0 = pass, 1 = any assertion failed or the app/DB is unreachable.
 */

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { portalSimulationSession, ensureSubscriberActivationSimulationFixture } from "./subscriber-activation-fixture.mjs";

const BASE_URL =
  process.env.SUBSCRIBER_CHECK_BASE_URL ||
  `http://localhost:${process.env.PORT || 5000}`;
const TEST_LOGIN_EMAIL =
  process.env.SUBSCRIBER_CHECK_EMAIL || "demo-owner@oxio.local";

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

// ---------------------------------------------------------------------------
// HTTP helpers (session-cookie auth) — same pattern as check-demo-seed.mjs
// ---------------------------------------------------------------------------

let cookie = "";

async function waitForServer(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`).catch(() => fetch(BASE_URL));
      if (r) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server at ${BASE_URL} did not become reachable within ${timeoutMs / 1000}s`);
}

async function api(method, path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, json };
}

async function login() {
  const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: TEST_LOGIN_EMAIL }),
  });
  if (res.status !== 200) {
    throw new Error(
      `test-login failed (HTTP ${res.status}). Is the dev server running with ENABLE_TEST_LOGIN=1?`,
    );
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("test-login returned no session cookie");
  cookie = setCookie.split(";")[0];
  return (await res.json()).id;
}

async function makePool() {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set — cannot set up/verify test state");
  }
  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  // One connection remains transaction-pinned for the cross-check advisory
  // lock; normal setup/assertion queries use the second connection. This is
  // reliable with Neon transaction pooling, unlike a session lock issued via
  // independent pool.query() calls.
  return new Pool({ connectionString: databaseUrl, max: 2 });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log(`subscriber-activation-check: base URL ${BASE_URL}`);

  let userId;
  try {
    await waitForServer();
    userId = await login();
    ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL} (${userId})`);
  } catch (err) {
    fail("sign in via dev test-login", err.message);
    process.exit(1);
  }

  const pool = await makePool();
  const q = (text, params) => pool.query(text, params);
  const lockClient = await pool.connect();

  // Validation workflows run in parallel; this check temporarily inserts
  // user_subscriptions / subscription_events rows that would show up as
  // "row count drift" in check-demo-seed.mjs if the two overlap. Both
  // scripts serialize on the same session-level advisory lock (pool max=1,
  // so the lock lives on this single connection until released/pool.end).
  await lockClient.query("BEGIN");
  await lockClient.query(`SELECT pg_advisory_xact_lock(662001)`);
  ok("acquired cross-check advisory lock (662001)");

  // State captured for cleanup/restore.
  let createdSubIds = [];
  let planId = null;
  let savedUser = null;
  const fakeLineIds = [];
  let baselineSubIds = [];
  let baselineOrderIds = [];

  try {
    // =======================================================================
    // 1) Idempotent subscribe: 2 parallel + 2 sequential → 1 sub, 1 order
    // =======================================================================
    console.log("\n[1] POST /api/v1/me/subscriptions idempotency");

    // Task #835 made canonical catalog readiness authoritative for new
    // subscriptions.  Do not select an arbitrary legacy `plans` row: many
    // active rows are intentionally quarantined or awaiting a migration
    // review, and the API must continue to reject those with HTTP 409.
    //
    // This query finds a complete local canonical fixture chain.  The
    // read-only API preflight below is still required because readiness also
    // evaluates brand/contract/BOSS scope and the current environment.
    const fixtureSession = await portalSimulationSession(pool,BASE_URL);
    if (fixtureSession) { cookie=fixtureSession.cookie; userId=fixtureSession.userId; }
    const candidatePlans = await q(
      `SELECT DISTINCT p.id
         FROM plans p
         JOIN catalog_plan_lineage l ON l.plan_id = p.id
         JOIN catalog_commercial_template_revisions cr
           ON cr.id = l.commercial_revision_id
         JOIN catalog_compatibility_mappings m
           ON m.id = l.compatibility_mapping_id
          AND m.commercial_revision_id = cr.id
          AND m.technical_revision_id = l.technical_revision_id
         JOIN catalog_technical_template_revisions tr
           ON tr.id = l.technical_revision_id
        WHERE p.status = 'active'
          AND cr.lifecycle_status = 'active'
          AND cr.orderable = true
          AND cr.effective_from <= NOW()
          AND (cr.effective_to IS NULL OR cr.effective_to > NOW())
          AND m.status = 'active'
          AND m.mapping_kind = 'PRIMARY'
          AND m.is_primary = true
          AND m.effective_from <= NOW()
          AND (m.effective_to IS NULL OR m.effective_to > NOW())
          AND tr.lifecycle_status = 'active'
          AND tr.effective_from <= NOW()
          AND (tr.effective_to IS NULL OR tr.effective_to > NOW())
          AND NOT EXISTS (
            SELECT 1
              FROM catalog_migration_reviews review
             WHERE review.source_table = 'plans'
               AND review.source_id = p.id
               AND review.status = 'pending'
               AND review.orderable = false
          )
          AND NOT EXISTS (
            SELECT 1
              FROM user_subscriptions s
             WHERE s.user_id = $1
               AND s.plan_id = p.id
               AND s.status <> 'cancelled'
          )
        ORDER BY p.id`,
      [userId],
    );
    for (const candidate of fixtureSession ? [{id:fixtureSession.planId}] : candidatePlans.rows) {
      const readiness = await api(
        "GET",
        `/api/v1/catalog/plans/${encodeURIComponent(String(candidate.id))}`,
      );
      if (readiness.status === 200) {
        planId = candidate.id;
        break;
      }
    }
    if (!planId) {
      // Keep the production readiness gate authoritative.  A blank local
      // catalog is not a reason to select a quarantined plan: create the
      // complete local-only simulation chain, then require the same HTTP
      // preflight to approve it.
      const simulationPlanId = await ensureSubscriberActivationSimulationFixture(pool);
      const readiness = await api(
        "GET",
        `/api/v1/catalog/plans/${encodeURIComponent(simulationPlanId)}`,
      );
      if (readiness.status !== 200) {
        throw new Error(
          `local simulation canonical plan did not pass the current readiness gate (HTTP ${readiness.status}): ` +
          `${JSON.stringify(readiness.json)}`,
        );
      }
      planId = simulationPlanId;
      ok("created/reused a readiness-approved local simulation canonical plan");
    }

    // A cancelled subscription and its orders are canonical audit history and
    // must remain.  Snapshot IDs rather than requiring a pristine pairing so
    // this check remains repeatable after a prior run.
    const baselineSubs = await q(
      `SELECT id FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2`,
      [userId, planId],
    );
    baselineSubIds = baselineSubs.rows.map((row) => Number(row.id));
    const baselineOrders = await q(
      `SELECT id
         FROM orders
        WHERE user_id = $1
          AND plan_id = $2
          AND order_type = 'subscription_created'`,
      [userId, planId],
    );
    baselineOrderIds = baselineOrders.rows.map((row) => Number(row.id));
    ok(
      `using readiness-approved canonical plan ${planId} ` +
        `(${baselineSubIds.length} prior cancelled/audit subscription row(s) retained)`,
    );

    // Two PARALLEL double-tap requests first (no live same-plan row →
    // exercises the partial-unique-index race), then two SEQUENTIAL requests.
    const [p1, p2] = await Promise.all([
      api("POST", "/api/v1/me/subscriptions", { planId }),
      api("POST", "/api/v1/me/subscriptions", { planId }),
    ]);
    const s1 = await api("POST", "/api/v1/me/subscriptions", { planId });
    const s2 = await api("POST", "/api/v1/me/subscriptions", { planId });
    const all = [p1, p2, s1, s2];

    assert(
      all.every((r) => r.status === 200 || r.status === 201),
      `all four subscribes succeeded (${all.map((r) => r.status).join(", ")})`,
      all.map((r) => `${r.status}: ${JSON.stringify(r.json).slice(0, 120)}`).join(" | "),
    );
    assert(
      all.filter((r) => r.status === 201).length <= 1,
      "at most one request created (201); the rest returned the existing subscription (200)",
      `statuses: ${all.map((r) => r.status).join(", ")}`,
    );
    const subIds = new Set(all.map((r) => r.json?.id).filter((v) => v != null));
    assert(
      subIds.size === 1,
      `all responses returned the same subscription id (${[...subIds].join(", ")})`,
      JSON.stringify(all.map((r) => r.json?.id)),
    );
    createdSubIds = [...subIds];

    // Absolute, attributable assertions: no non-cancelled pairing existed
    // before the test, and the baseline IDs above distinguish this run's
    // canonical rows from retained audit history.
    const after = await q(
      `SELECT
         (SELECT COUNT(*)::int
            FROM user_subscriptions
           WHERE user_id = $1 AND plan_id = $2 AND status <> 'cancelled') AS subs,
         (SELECT COUNT(*)::int
            FROM orders
           WHERE user_id = $1 AND plan_id = $2 AND order_type = 'subscription_created'
             AND NOT (id = ANY($3::int[]))) AS orders`,
      [userId, planId, baselineOrderIds],
    );
    assert(
      after.rows[0].subs === 1,
      `exactly one live subscription row exists for the test user+plan (${after.rows[0].subs})`,
    );
    assert(
      after.rows[0].orders === 1,
      `exactly one new subscription_created order exists for the test run (${after.rows[0].orders})`,
    );

    // =======================================================================
    // 2) activate-line without an OXIO end-user ID → 400 no_end_user_id
    // =======================================================================
    console.log("\n[2] POST /api/v1/me/oxio/activate-line guards");

    const saved = await q(`SELECT oxio_end_user_id FROM users WHERE id = $1`, [userId]);
    savedUser = saved.rows[0];

    await q(`UPDATE users SET oxio_end_user_id = NULL WHERE id = $1`, [userId]);
    const r400 = await api("POST", "/api/v1/me/oxio/activate-line", {});
    assert(
      r400.status === 400 && r400.json?.reason === "no_end_user_id",
      `activate-line without end-user ID → 400 reason no_end_user_id`,
      `HTTP ${r400.status}: ${JSON.stringify(r400.json)}`,
    );

    // =======================================================================
    // 3) activate-line with an existing current-env line → 409 already_has_line
    // =======================================================================
    // Give the user a dummy end-user ID and insert fake non-archived lines for
    // BOTH environments so the duplicate guard matches whichever OXIO env the
    // server is pointed at. The guard fires before any OXIO API call, so the
    // dummy IDs never reach the real API.
    await q(`UPDATE users SET oxio_end_user_id = $2 WHERE id = $1`, [
      userId,
      `check-662-dummy-${randomUUID()}`,
    ]);
    for (const env of ["staging", "production"]) {
      const lineId = `check-662-line-${env}-${randomUUID()}`;
      fakeLineIds.push(lineId);
      await q(
        `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, oxio_environment, country_code)
         VALUES ($1, $2, $3, $4, 'US')`,
        [userId, `check-662-dummy-enduser`, lineId, env],
      );
    }
    const r409 = await api("POST", "/api/v1/me/oxio/activate-line", {});
    assert(
      r409.status === 409 && r409.json?.reason === "already_has_line",
      "activate-line with existing current-env line → 409 reason already_has_line",
      `HTTP ${r409.status}: ${JSON.stringify(r409.json)}`,
    );
    assert(
      typeof r409.json?.existingLineId === "string" && r409.json.existingLineId.startsWith("check-662-line-"),
      "409 response identifies the existing (test) line",
      JSON.stringify(r409.json),
    );

    // =======================================================================
    // 4) activate-line responses never appear in request logs
    // =======================================================================
    console.log("\n[4] request-log redaction (static check on server/index.ts)");
    const indexSrc = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");
    const reMatch = indexSrc.match(/SENSITIVE_LOG_PATH_RE\s*=\s*\n?\s*\/(.+)\/;/);
    assert(!!reMatch, "found SENSITIVE_LOG_PATH_RE in server/index.ts");
    if (reMatch) {
      let sensitiveRe;
      try {
        sensitiveRe = new RegExp(reMatch[1]);
      } catch (e) {
        fail("SENSITIVE_LOG_PATH_RE parses as a valid RegExp", e.message);
      }
      if (sensitiveRe) {
        for (const p of ["/api/v1/me/oxio/activate-line", "/api/v1/me/subscriptions/123/esim-activation"]) {
          assert(sensitiveRe.test(p), `SENSITIVE_LOG_PATH_RE matches ${p}`);
        }
      }
    }
    assert(
      /if\s*\(!isSensitive\)\s*capturedJsonResponse\s*=/.test(indexSrc),
      "logging middleware only captures response JSON for non-sensitive paths",
    );
  } catch (err) {
    fail("unexpected error", err.stack || err.message);
  } finally {
    // ---- Cleanup: restore ephemeral state, retain canonical audit history ----
    try {
      if (fakeLineIds.length) {
        await q(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [fakeLineIds]);
      }
      if (savedUser) {
        await q(`UPDATE users SET oxio_end_user_id = $2 WHERE id = $1`, [
          userId,
          savedUser.oxio_end_user_id,
        ]);
      }
      // Canonical assignment history is immutable and references its current
      // assignment with ON DELETE RESTRICT.  Deleting a test subscription
      // would therefore either fail with a canonical-history FK violation or
      // tempt this check to delete evidence.  Cleanup is instead driven from
      // the baseline IDs and transitions only this run's rows to cancelled;
      // the resulting subscription/order/event/history rows are deliberately
      // retained as audit records.
      if (planId) {
        const created = await q(
          `SELECT id, status
             FROM user_subscriptions
            WHERE user_id = $1
              AND plan_id = $2
              AND NOT (id = ANY($3::int[]))`,
          [userId, planId, baselineSubIds],
        );
        createdSubIds = created.rows.map((row) => Number(row.id));
        for (const row of created.rows) {
          if (row.status === "cancelled") continue;
          const cancelled = await api(
            "POST",
            `/api/v1/me/subscriptions/${encodeURIComponent(String(row.id))}/cancel`,
            { reason: "subscriber activation validation cleanup" },
          );
          assert(
            cancelled.status === 200,
            `cancelled test subscription ${row.id} without upstream operations`,
            `HTTP ${cancelled.status}: ${JSON.stringify(cancelled.json)}`,
          );
        }
      }
      // Prove no live test state remains.  Canonical audit rows are expected
      // and are checked rather than deleted.
      const residue = await q(
        `SELECT
           (SELECT COUNT(*)::int FROM oxio_lines WHERE line_id = ANY($3::text[])) AS lines,
           (SELECT COUNT(*)::int
              FROM users
             WHERE id = $1 AND oxio_end_user_id LIKE 'check-662-dummy-%') AS dummyusers,
           (SELECT COUNT(*)::int
              FROM user_subscriptions
             WHERE user_id = $1 AND plan_id = $2
               AND status <> 'cancelled'
               AND NOT (id = ANY($4::int[]))) AS "liveSubs",
           (SELECT COUNT(*)::int
              FROM catalog_assignment_history h
              JOIN catalog_assignments a ON a.id = h.assignment_id
             WHERE a.subscription_id = ANY($4::int[])) AS "canonicalHistory"`,
        [userId, planId, fakeLineIds, createdSubIds],
      );
      const rr = residue.rows[0];
      assert(
        rr.lines === 0 && rr.dummyusers === 0 && rr.liveSubs === 0 && (
          createdSubIds.length === 0 || rr.canonicalHistory > 0
        ),
        "cleanup left no live test state (canonical audit history retained)",
        JSON.stringify(rr),
      );
    } catch (e) {
      fail("cleanup", e.stack || e.message);
    }
    await lockClient.query("ROLLBACK").catch(() => undefined);
    lockClient.release();
    await pool.end();
  }

  if (failures > 0) {
    console.error(`\nsubscriber-activation-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("\nsubscriber-activation-check: PASS — idempotent subscribe + activation guards are healthy.");
}

main().catch((err) => {
  console.error("subscriber-activation-check: fatal error:", err);
  process.exit(1);
});
