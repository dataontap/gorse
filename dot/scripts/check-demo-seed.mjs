#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { portalSimulationSession, ensureSubscriberActivationSimulationFixture } from "./subscriber-activation-fixture.mjs";
const databaseUrl = process.env.DATABASE_URL;
/**
 * WNOC Demo Seed/Clear Round-Trip Check (Task #577)
 * -------------------------------------------------
 * A repeatable, CI-style gate that verifies the WNOC "Seed demo data" button
 * keeps working as dashboards evolve. The seed writes into six real tables
 * (users, user_subscriptions, payments, subscription_events, csat/nps
 * responses, port_requests, value_offers/_responses); a regression in any
 * query or a schema change could silently break the one-button demo.
 *
 * What it does, end to end, against the RUNNING app (dev server must be up
 * with ENABLE_TEST_LOGIN=1, which the "Start application" workflow sets):
 *
 *   1. Signs in as the demo owner via POST /api/dev/test-login (session cookie).
 *   2. Clears any existing demo dataset (so the baseline is demo-free), then
 *      captures baseline total row counts of every table the seed touches.
 *   3. Seeds via POST /api/wnoc/intelligence/seed-demo and asserts the
 *      returned kpi counters are non-zero for every dataset.
 *   4. Asserts GET /api/admin/business-kpis (30d + 24h) returns non-zero
 *      grossAdditions / MRR / active subscribers with demo:true.
 *   5. Asserts GET /api/admin/subscriber-analytics (30d) returns non-zero
 *      grossAdds / activeBase with demo:true.
 *   6. Clears via POST /api/wnoc/intelligence/clear-demo and asserts the
 *      cleared counters are non-zero. Immutable canonical assignment evidence
 *      is retired and retained; all live demo/KPI rows are removed.
 *   7. Asserts, directly against the database, that (a) zero live demo-tagged
 *      rows remain, (b) immutable audit evidence remains, and (c) ephemeral
 *      table counts returned to the baseline captured in step 2.
 *
 * Run: node scripts/check-demo-seed.mjs
 * Base URL: DEMO_SEED_CHECK_BASE_URL, else PORT, else http://localhost:5000
 *
 * Exit code 0 = pass, 1 = any assertion failed or the app/DB is unreachable
 * (fails loudly instead of silently becoming a no-op).
 */

const BASE_URL =
  process.env.DEMO_SEED_CHECK_BASE_URL ||
  `http://localhost:${process.env.PORT || 5000}`;

const DEMO_EMAIL_DOMAIN = "wnoc-demo.example"; // keep in sync with server/demo-kpi-seed.ts
const TEST_LOGIN_EMAIL = process.env.DEMO_SEED_CHECK_EMAIL || "demo-owner@oxio.local";

let failures = 0;
function ok(label) {
  console.log(`  ✓ ${label}`);
}
function fail(label, detail) {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}
function assert(cond, label, detail) {
  if (cond) ok(label);
  else fail(label, detail);
}

// ---------------------------------------------------------------------------
// HTTP helpers (session-cookie auth)
// ---------------------------------------------------------------------------

let cookie = "";

// The validation workflow can start in parallel with "Start application", so
// wait for the dev server to come up (same pattern as check-swagger-mounts).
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
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, json, headers: res.headers };
}

async function login() {
  const res = await api("POST", "/api/dev/test-login", { email: TEST_LOGIN_EMAIL });
  if (res.status !== 200) {
    throw new Error(
      `test-login failed (HTTP ${res.status}): ${JSON.stringify(res.json)}. ` +
        `Is the dev server running with ENABLE_TEST_LOGIN=1?`,
    );
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("test-login returned no session cookie");
  cookie = setCookie.split(";")[0];
  return res.json?.id;
}

// ---------------------------------------------------------------------------
// DB helpers (baseline + residue assertions)
// ---------------------------------------------------------------------------

async function makePool() {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set — cannot verify DB baseline");
  }
  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  // Keep one connection pinned in a transaction for the cross-check advisory
  // lock while a second connection performs the validation queries. Neon may
  // use transaction pooling, where a session lock acquired by pool.query()
  // is not guaranteed to remain on the same backend between statements.
  return new Pool({ connectionString: databaseUrl, max: 2 });
}

// Note: network_alerts is intentionally NOT baseline-compared — the live
// ingestion poller can insert real alerts mid-run; the residue check below
// still proves zero demo-tagged alerts remain.
const SEEDED_TABLES = [
  "wholesale_invoices",
  "wholesale_invoice_line_items",
  "billing_anomaly_flags",
  "campaigns",
  "users",
  "user_subscriptions",
  "payments",
  "subscription_events",
  "csat_responses",
  "nps_responses",
  "port_requests",
  "value_offers",
  "value_offer_responses",
  "reporting_facts",
];

async function totalCounts(pool) {
  const out = {};
  for (const t of SEEDED_TABLES) {
    const r = await pool.query(`SELECT COUNT(*)::int AS n FROM ${t}`);
    out[t] = r.rows[0].n;
  }
  return out;
}

// Demo-tagged residue per table (mirrors the tagging conventions in
// server/demo-kpi-seed.ts). Rows owned by demo users are found through the
// email-domain join. A successful clear retains cancelled canonical evidence
// under disabled demo owners, so these joins intentionally exclude that audit
// history and prove no live demo state remains.
async function demoResidue(pool) {
  const like = `%@${DEMO_EMAIL_DOMAIN}`;
  const q = async (sqlText, params) => (await pool.query(sqlText, params)).rows[0].n;
  const tableExists = async (name) =>
    (await pool.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [name])).rows[0].ok;
  return {
    // Clear retains immutable canonical audit history but disables its demo
    // owners. These checks deliberately measure live demo lifecycle state.
    users: await q(`SELECT COUNT(*)::int AS n FROM users WHERE email LIKE $1 AND enabled = true`, [like]),
    subscriptions: await q(
      `SELECT COUNT(*)::int AS n
         FROM user_subscriptions s
         JOIN users u ON u.id = s.user_id
        WHERE u.email LIKE $1
          AND s.status <> 'cancelled'`,
      [like],
    ),
    payments: await q(
      `SELECT COUNT(*)::int AS n FROM payments p JOIN users u ON u.id = p.user_id WHERE u.email LIKE $1`,
      [like],
    ),
    events: await q(
      `SELECT COUNT(*)::int AS n FROM subscription_events e JOIN users u ON u.id = e.user_id WHERE u.email LIKE $1`,
      [like],
    ),
    csat: await q(`SELECT COUNT(*)::int AS n FROM csat_responses WHERE comment LIKE '[DEMO]%'`),
    nps: await q(`SELECT COUNT(*)::int AS n FROM nps_responses WHERE comment LIKE '[DEMO]%'`),
    portRequests: await q(
      `SELECT COUNT(*)::int AS n FROM port_requests WHERE requestor_name LIKE '[DEMO]%'`,
    ),
    offers: await q(
      `SELECT COUNT(*)::int AS n FROM value_offers WHERE title LIKE '[DEMO]%' AND created_by = 'wnoc-demo-seed'`,
    ),
    offerResponses: await q(
      `SELECT COUNT(*)::int AS n FROM value_offer_responses r JOIN users u ON u.id = r.user_id WHERE u.email LIKE $1`,
      [like],
    ),
    // Task #622 — unified demo lifecycle areas
    alerts: await q(
      `SELECT COUNT(*)::int AS n FROM network_alerts WHERE is_demo = true OR source_channel LIKE 'demo-%' OR title LIKE '%[DEMO]%'`,
    ),
    invoices: await q(
      `SELECT COUNT(*)::int AS n FROM wholesale_invoices WHERE invoice_number LIKE 'INV-DEMO-%'`,
    ),
    invoiceLines: await q(
      `SELECT COUNT(*)::int AS n FROM wholesale_invoice_line_items WHERE invoice_id IN (SELECT id FROM wholesale_invoices WHERE invoice_number LIKE 'INV-DEMO-%')`,
    ),
    campaignTemplates: await q(
      `SELECT COUNT(*)::int AS n FROM campaigns WHERE metadata->>'demo' = 'true' AND metadata->>'isTemplate' = 'true' AND name LIKE '[DEMO]%'`,
    ),
    reportingFacts: await q(
      `SELECT COUNT(*)::int AS n FROM reporting_facts WHERE provenance = 'demo'`,
    ),
    // Task #952 — LitHelp simulated tasks + demo reports (lazily created tables).
    // PostgreSQL resolves table names before evaluating CASE, so the
    // existence check must run as its own query.
    lithelpTasks: (await tableExists('lithelp_tasks'))
      ? await q(`SELECT COUNT(*)::int AS n FROM lithelp_tasks WHERE is_demo = true`)
      : 0,
    lithelpReports: (await tableExists('lithelp_reports'))
      ? await q(`SELECT COUNT(*)::int AS n FROM lithelp_reports WHERE is_demo = true`)
      : 0,
  };
}

async function ensureReadinessApprovedPlan(pool) {
  const candidates = await pool.query(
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
          SELECT 1 FROM catalog_migration_reviews review
           WHERE review.source_table = 'plans'
             AND review.source_id = p.id
             AND review.status = 'pending'
             AND review.orderable = false
        )
      ORDER BY p.id`,
  );
  for (const candidate of candidates.rows) {
    const readiness = await api(
      "GET",
      `/api/v1/catalog/plans/${encodeURIComponent(String(candidate.id))}`,
    );
    if (readiness.status === 200) return candidate.id;
  }
  const fixturePlanId = await ensureSubscriberActivationSimulationFixture(pool);
  const fixtureReadiness = await api(
    "GET",
    `/api/v1/catalog/plans/${encodeURIComponent(fixturePlanId)}`,
  );
  if (fixtureReadiness.status !== 200) {
    throw new Error(
      `local simulation canonical plan did not pass the readiness gate (HTTP ${fixtureReadiness.status}): ` +
      `${JSON.stringify(fixtureReadiness.json)}`,
    );
  }
  return fixturePlanId;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log(`demo-seed-check: base URL ${BASE_URL}`);

  // --- Reachability + login -------------------------------------------------
  let authenticatedUserId;
  try {
    await waitForServer();
    authenticatedUserId = await login();
    ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL}`);
  } catch (err) {
    fail("sign in via dev test-login", err.message);
    process.exit(1);
  }

  const pool = await makePool();
  const lockClient = await pool.connect();
  try {
    // Serialize with check-subscriber-activation.mjs (Task #662): that check
    // temporarily inserts user_subscriptions/subscription_events rows which
    // would otherwise appear as baseline row-count drift when the validation
    // workflows run in parallel. Same session-level advisory lock key; the
    // pool has max=1 so the lock is held on this one connection.
    await lockClient.query("BEGIN");
    await lockClient.query(`SELECT pg_advisory_xact_lock(662001)`);
    ok("acquired cross-check advisory lock (662001)");
    // --- Baseline: clear any leftover demo data first ------------------------
    // Task #622 — use the unified endpoint (covers alerts + KPI dataset +
    // wholesale demo invoices + demo campaign templates).
    const preClear = await api("POST", "/api/admin/demo-data/clear");
    assert(
      preClear.status === 200 && preClear.json?.success === true,
      "pre-check unified clear succeeded (demo-free baseline)",
      `HTTP ${preClear.status}: ${JSON.stringify(preClear.json)}`,
    );
    const statusAfterClear = await api("GET", "/api/admin/demo-data/status");
    assert(
      statusAfterClear.status === 200 && statusAfterClear.json?.present === false,
      "status endpoint reports demo data absent after pre-clear",
      `HTTP ${statusAfterClear.status}: ${JSON.stringify(statusAfterClear.json)}`,
    );
    const subscriber = await portalSimulationSession(pool,BASE_URL);
    const baseline = await totalCounts(pool);
    const baselineResidue = await demoResidue(pool);
    assert(
      Object.values(baselineResidue).every((n) => n === 0),
      "baseline has zero demo-tagged rows",
      JSON.stringify(baselineResidue),
    );
    let readinessPlanId;
    if (subscriber) {
      const readiness = await fetch(`${BASE_URL}/api/v1/catalog/plans/${subscriber.planId}`,{headers:{Cookie:subscriber.cookie}});
      if (!readiness.ok) throw Error(`Simulation subscriber readiness failed (${readiness.status})`);
      readinessPlanId=subscriber.planId;
    } else readinessPlanId = await ensureReadinessApprovedPlan(pool);
    ok(`using readiness-approved canonical plan ${readinessPlanId} for demo seed`);

    // --- Seed -----------------------------------------------------------------
    // The Intelligence-tab endpoint delegates to the unified service, so this
    // one call also round-trips invoices + campaign templates (Task #622).
    const seed = await api("POST", "/api/wnoc/intelligence/seed-demo");
    assert(
      seed.status === 200 && seed.json?.success === true,
      "POST /api/wnoc/intelligence/seed-demo returned success",
      `HTTP ${seed.status}: ${JSON.stringify(seed.json)}`,
    );
    assert(Number(seed.json?.seeded) > 0, `seed inserted demo alerts (${seed.json?.seeded})`);
    assert(Number(seed.json?.invoices) > 0, `seed inserted demo wholesale invoices (${seed.json?.invoices})`);
    assert(
      Number(seed.json?.campaignTemplates) > 0,
      `seed inserted demo campaign templates (${seed.json?.campaignTemplates})`,
    );
    assert(Number(seed.json?.reportingFacts) > 0, `seed inserted BrandIQ reporting facts (${seed.json?.reportingFacts})`);
    assert(Number(seed.json?.lithelp) > 0, `seed inserted LitHelp demo tasks + reports (${seed.json?.lithelp})`);
    const backfillRun = spawnSync(
      "npx",
      ["tsx", "-e", "import { backfillReportingFacts } from './server/reporting-capture'; backfillReportingFacts(1000).then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });"],
      { cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 120_000 },
    );
    assert(
      backfillRun.status === 0,
      "startup reporting backfill completes while demo rows exist",
      `${backfillRun.stderr || backfillRun.stdout || `exit ${backfillRun.status}`}`.slice(0, 500),
    );
    const demoCancellationBackfills = await pool.query(`
      SELECT COUNT(*)::int AS n
      FROM reporting_facts f
      JOIN user_subscriptions s
        ON split_part(f.source_event_id, ':', 1) = s.id::text
      JOIN users u ON u.id = s.user_id
      WHERE f.source_system = 'user_subscriptions'
        AND f.event_type = 'disconnection'
        AND f.provenance = 'backfill'
        AND lower(u.email) LIKE '%@wnoc-demo.example'
    `);
    assert(
      demoCancellationBackfills.rows[0].n === 0,
      "startup backfill does not convert demo cancellations into permanent history",
      `${demoCancellationBackfills.rows[0].n} contaminated cancellation facts`,
    );
    const statusAfterSeed = await api("GET", "/api/admin/demo-data/status");
    assert(
      statusAfterSeed.status === 200 && statusAfterSeed.json?.present === true,
      "status endpoint reports demo data present after seed",
      `HTTP ${statusAfterSeed.status}: ${JSON.stringify(statusAfterSeed.json)}`,
    );
    const areas = statusAfterSeed.json?.areas ?? {};
    for (const key of ["alerts", "kpiUsers", "invoices", "campaignTemplates", "reportingFacts", "lithelp"]) {
      assert(Number(areas[key]) > 0, `status area ${key} > 0 (${areas[key]})`, JSON.stringify(areas));
    }
    const kpi = seed.json?.kpi ?? {};
    for (const key of [
      "users",
      "subscriptions",
      "payments",
      "planChangeEvents",
      "csat",
      "nps",
      "portOuts",
      "offers",
      "offerResponses",
    ]) {
      assert(Number(kpi[key]) > 0, `seed inserted ${key} (${kpi[key]})`, JSON.stringify(kpi));
    }

    // --- Business KPIs show non-zero values with the demo badge ---------------
    for (const period of ["24h", "30d"]) {
      const bk = await api("GET", `/api/admin/business-kpis?period=${period}`);
      assert(bk.status === 200, `business-kpis (${period}) HTTP 200`, `HTTP ${bk.status}`);
      const b = bk.json ?? {};
      assert(b.demo === true, `business-kpis (${period}) flags demo:true`, JSON.stringify(b).slice(0, 300));
      assert(
        Number(b.grossAdditions?.current) > 0,
        `business-kpis (${period}) grossAdditions.current > 0 (${b.grossAdditions?.current})`,
      );
      assert(Number(b.mrr?.current) > 0, `business-kpis (${period}) mrr.current > 0 (${b.mrr?.current})`);
      assert(
        Number(b.arpu?.activeSubscribers) > 0,
        `business-kpis (${period}) arpu.activeSubscribers > 0 (${b.arpu?.activeSubscribers})`,
      );
      assert(Number(b.churn?.current) > 0, `business-kpis (${period}) churn.current > 0 (${b.churn?.current})`);
    }

    // --- Subscriber analytics show non-zero values with the demo badge --------
    const sa = await api("GET", "/api/admin/subscriber-analytics?period=30d");
    assert(sa.status === 200, "subscriber-analytics (30d) HTTP 200", `HTTP ${sa.status}`);
    const s = sa.json ?? {};
    assert(s.demo === true, "subscriber-analytics flags demo:true", JSON.stringify(s).slice(0, 300));
    assert(Number(s.grossAdds?.current) > 0, `subscriber-analytics grossAdds.current > 0 (${s.grossAdds?.current})`);
    assert(Number(s.activeBase?.total) > 0, `subscriber-analytics activeBase.total > 0 (${s.activeBase?.total})`);
    assert(
      Number(s.churn?.current) > 0,
      `subscriber-analytics churn.current > 0 (${s.churn?.current})`,
    );

    // --- Sanity: seeded rows are actually in the DB ---------------------------
    const seededResidue = await demoResidue(pool);
    assert(
      Object.values(seededResidue).every((n) => n > 0),
      "all demo-tagged datasets (incl. alerts, invoices, campaign templates) present in DB after seed",
      JSON.stringify(seededResidue),
    );

    // --- Clear -----------------------------------------------------------------
    const clear = await api("POST", "/api/wnoc/intelligence/clear-demo");
    assert(
      clear.status === 200 && clear.json?.success === true,
      "POST /api/wnoc/intelligence/clear-demo returned success",
      `HTTP ${clear.status}: ${JSON.stringify(clear.json)}`,
    );
    const cleared = clear.json?.kpi ?? {};
    assert(
      Number(cleared.users) > 0 && Number(cleared.subscriptions) > 0 && Number(cleared.payments) > 0,
      `clear retired demo users/subscriptions and removed payments (${cleared.users}/${cleared.subscriptions}/${cleared.payments})`,
      JSON.stringify(cleared),
    );
    assert(Number(clear.json?.deleted) > 0, `clear removed demo alerts (${clear.json?.deleted})`);
    assert(Number(clear.json?.invoices) > 0, `clear removed demo wholesale invoices (${clear.json?.invoices})`);
    assert(
      Number(clear.json?.campaignTemplates) > 0,
      `clear removed demo campaign templates (${clear.json?.campaignTemplates})`,
    );
    assert(Number(clear.json?.reportingFacts) > 0, `clear removed BrandIQ reporting facts (${clear.json?.reportingFacts})`);
    assert(Number(clear.json?.lithelp) > 0, `clear removed LitHelp demo tasks + reports (${clear.json?.lithelp})`);
    const statusAfterFinalClear = await api("GET", "/api/admin/demo-data/status");
    assert(
      statusAfterFinalClear.status === 200 && statusAfterFinalClear.json?.present === false,
      "status endpoint reports demo data absent after clear",
      `HTTP ${statusAfterFinalClear.status}: ${JSON.stringify(statusAfterFinalClear.json)}`,
    );

    // --- Baseline restored ------------------------------------------------------
    const residue = await demoResidue(pool);
    assert(
      Object.values(residue).every((n) => n === 0),
      "zero live demo-tagged rows remain after clear",
      JSON.stringify(residue),
    );
    const retainedAudit = await pool.query(
      `SELECT COUNT(*)::int AS n
         FROM catalog_assignment_history history
         JOIN catalog_assignments assignment ON assignment.id = history.assignment_id
         JOIN user_subscriptions subscription ON subscription.id = assignment.subscription_id
         JOIN users owner ON owner.id = subscription.user_id
        WHERE owner.email LIKE $1
          AND owner.enabled = false
          AND subscription.status = 'cancelled'
          AND assignment.status = 'ended'`,
      [`%@${DEMO_EMAIL_DOMAIN}`],
    );
    assert(
      retainedAudit.rows[0].n > 0,
      `canonical demo assignment audit history was retained (${retainedAudit.rows[0].n})`,
      "clear must retire, not delete, canonical assignment evidence",
    );
    const after = await totalCounts(pool);
    for (const t of SEEDED_TABLES) {
      // A clear retires subscription/assignment evidence rather than deleting
      // it. Users were already excluded because the dev test-login owner can
      // be created during the check.
      if (t === "users" || t === "user_subscriptions") continue;
      assert(
        after[t] === baseline[t],
        `${t} row count back to baseline (${after[t]} == ${baseline[t]})`,
        "row count drifted — clear did not remove exactly what seed inserted (or unrelated writes occurred mid-run)",
      );
    }
    const authenticatedUser = await pool.query(`SELECT id FROM users WHERE id = $1`, [authenticatedUserId]);
    assert(
      authenticatedUser.rowCount === 1,
      "the pre-existing authenticated live user remains after clear",
      "clear removed the non-demo user used to run this validation",
    );
  } finally {
    await lockClient.query("ROLLBACK").catch(() => undefined);
    lockClient.release();
    await pool.end();
  }

  if (failures > 0) {
    console.error(`\ndemo-seed-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("\ndemo-seed-check: PASS — seed/clear round-trip is healthy.");
}

main().catch((err) => {
  console.error("demo-seed-check: fatal error:", err);
  process.exit(1);
});
