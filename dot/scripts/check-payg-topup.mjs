#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Global PAYG data top-up check (Task #713)
 * -----------------------------------------
 * CI-style gate for the top-up guarantees:
 *
 *   1. Data layer: the active-plan unique index is the v2 variant that
 *      EXEMPTS top-up rows (metadata.topUp = 'true') — ordinary duplicate
 *      subscriptions stay impossible, top-ups are allowed.
 *   2. POST /api/v1/me/subscriptions/topup creates a SECOND active
 *      subscription for the same Global PAYG plan, flagged as a top-up,
 *      with its own ~30-day validity window and its own completed order.
 *   3. A second top-up is also allowed (three active same-plan rows).
 *   4. The ordinary subscribe route stays idempotent: POST
 *      /api/v1/me/subscriptions for the same plan returns the existing
 *      subscription (200) and creates no new row.
 *   5. The line's primary subscription link is NOT overwritten by top-ups.
 *   6. Static: only the explicit top-up path may stack a carrier plan —
 *      the reconcile pass and activation route never call
 *      attachTopUpPlanToLine, and the drift guard in doAttachPlanToLineRow
 *      is intact.
 *
 * Fixture state is inserted directly in the DB and removed in a finally
 * block — the check leaves no residue. The carrier attach is a no-op here
 * (Global PAYG has no verified OXIO mapping in staging → outcome "skipped"),
 * so no OXIO API call is ever made for the fake fixture line.
 *
 * Run: node scripts/check-payg-topup.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL.
 */

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const BASE_URL =
  process.env.SUBSCRIBER_CHECK_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
const TEST_LOGIN_EMAIL = process.env.SUBSCRIBER_CHECK_EMAIL || "demo-owner@oxio.local";

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

const DAY = 24 * 60 * 60 * 1000;
const parseTs = (t) => (t ? new Date(t.replace(" ", "T") + "Z") : null);
const isAbout30Days = (fromText, toText) => {
  const from = parseTs(fromText);
  const to = parseTs(toText);
  if (!from || !to) return false;
  const days = (to.getTime() - from.getTime()) / DAY;
  return days > 29 && days < 31.1;
};

let cookie = "";

async function waitForServer(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`).catch(() => fetch(BASE_URL));
      if (r) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server at ${BASE_URL} did not become reachable within ${timeoutMs / 1000}s`);
}

async function api(method, path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

async function login() {
  const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: TEST_LOGIN_EMAIL }),
  });
  if (res.status !== 200) {
    throw new Error(`test-login failed (HTTP ${res.status}). Is the dev server running with ENABLE_TEST_LOGIN=1?`);
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("test-login returned no session cookie");
  cookie = setCookie.split(";")[0];
  return (await res.json()).id;
}

async function main() {
  console.log(`payg-topup-check: base URL ${BASE_URL}`);

  console.log("\n[0] static source checks");
  const attachSrc = readFileSync("server/oxio-plan-attach.ts", "utf8");
  assert(
    /ANY other live user-plan means the line is already provisioned/.test(attachSrc) &&
      /refusing to stack another/.test(attachSrc),
    "drift guard (never stack on non-top-up paths) is intact in doAttachPlanToLineRow",
  );
  assert(
    !/attachTopUpPlanToLine/.test(readFileSync("server/oxio-line-status-sync.ts", "utf8")),
    "the periodic reconcile never calls the top-up stacking path",
  );
  const subscriberSrc = readFileSync("server/routes-subscriber.ts", "utf8");
  assert(
    !/attachTopUpPlanToLine/.test(subscriberSrc.replace(/\/me\/subscriptions\/topup[\s\S]{0,900}/, "")),
    "no non-top-up subscriber route calls the top-up stacking path",
  );

  let userId;
  try {
    await waitForServer();
    userId = await login();
    ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL} (${userId})`);
  } catch (err) {
    fail("sign in via dev test-login", err.message);
    process.exit(1);
  }

  if (!databaseUrl) {
    fail("DATABASE_URL is not set");
    process.exit(1);
  }
  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const q = (text, params) => pool.query(text, params);

  // Serialize with the other DB-mutating checks (same lock as check-662).
  await q(`SELECT pg_advisory_lock(662001)`);
  ok("acquired cross-check advisory lock (662001)");

  const marker = `check-713-${randomUUID().slice(0, 8)}`;
  let savedEndUserId;
  let paygId = null;
  let baseSubCreated = false;
  let baseSubId = null;
  const fakeLineIds = [];
  let preSubIds = [];

  try {
    console.log("\n[1] v2 unique index exempts top-up rows");
    const idx = await q(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE tablename = 'user_subscriptions' AND indexname LIKE 'user_subscriptions_active_plan_uniq%'`,
    );
    const v2 = idx.rows.find((r) => r.indexname === "user_subscriptions_active_plan_uniq_v2");
    assert(!!v2, "user_subscriptions_active_plan_uniq_v2 exists");
    assert(
      !!v2 && /topUp/.test(v2.indexdef) && /cancelled/.test(v2.indexdef),
      "v2 index predicate excludes cancelled rows AND exempts topUp rows",
      v2?.indexdef,
    );
    assert(
      !idx.rows.some((r) => r.indexname === "user_subscriptions_active_plan_uniq"),
      "old (top-up-blocking) unique index was dropped",
    );
    const guard = await q(
      `SELECT indexdef FROM pg_indexes
        WHERE tablename = 'user_subscriptions' AND indexname = 'user_subscriptions_topup_reservation_uniq'`,
    );
    assert(
      guard.rows.length === 1 && /created/.test(guard.rows[0].indexdef) && /topUp/.test(guard.rows[0].indexdef),
      "DB-enforced reservation guard index exists (one pending top-up reservation per user+plan)",
      guard.rows[0]?.indexdef,
    );

    console.log("\n[2] fixture: active PAYG subscription + current-env line");
    const planRes = await q(
      `SELECT id FROM plans
        WHERE plan_identifier = 'PLAN-PAYG-GLOBAL-001' OR UPPER(COALESCE(name,'')) = 'GLOBAL PAYG'
        ORDER BY (plan_identifier = 'PLAN-PAYG-GLOBAL-001') DESC LIMIT 1`,
    );
    paygId = planRes.rows[0]?.id;
    assert(!!paygId, "Global PAYG plan resolvable");
    if (!paygId) throw new Error("Global PAYG plan missing");

    preSubIds = (
      await q(`SELECT id FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2`, [userId, paygId])
    ).rows.map((r) => r.id);

    // Base subscription: reuse an existing active non-top-up PAYG sub, else
    // insert one (tracked for cleanup).
    const baseRes = await q(
      `SELECT id FROM user_subscriptions
        WHERE user_id = $1 AND plan_id = $2 AND status = 'active'
          AND (metadata->>'topUp') IS DISTINCT FROM 'true'
        LIMIT 1`,
      [userId, paygId],
    );
    if (baseRes.rows.length) {
      baseSubId = baseRes.rows[0].id;
      ok(`reusing existing active PAYG subscription ${baseSubId}`);
    } else {
      const ins = await q(
        `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, expires_at, billing_cycle_start, billing_cycle_end, metadata)
         VALUES ($1, $2, 'active', NOW(), NOW() + interval '30 days', NOW(), NOW() + interval '30 days', $3::jsonb)
         RETURNING id`,
        [userId, paygId, JSON.stringify({ fixture: marker })],
      );
      baseSubId = ins.rows[0].id;
      baseSubCreated = true;
      ok(`inserted fixture active PAYG subscription ${baseSubId}`);
    }

    const saved = await q(`SELECT oxio_end_user_id FROM users WHERE id = $1`, [userId]);
    savedEndUserId = saved.rows[0]?.oxio_end_user_id;
    await q(`UPDATE users SET oxio_end_user_id = COALESCE(oxio_end_user_id, $2) WHERE id = $1`, [
      userId, `${marker}-enduser`,
    ]);
    // A fake non-archived line in BOTH environments, linked to the base sub
    // so the top-up target resolution is unambiguous even if the user has
    // other lines. The carrier attach is skipped (unverified plan in
    // staging), so these fake IDs never reach the OXIO API.
    for (const env of ["staging", "production"]) {
      const lineId = `${marker}-line-${env}`;
      fakeLineIds.push(lineId);
      await q(
        `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, status, oxio_environment, country_code, subscription_id)
         VALUES ($1, $2, $3, 'ACTIVATED', $4, 'US', $5)`,
        [userId, `${marker}-enduser`, lineId, env, baseSubId],
      );
    }
    ok("inserted fixture lines (both envs) linked to the base subscription");

    console.log("\n[3] guards: inactive line refused; rapid duplicate refused");
    await q(`UPDATE oxio_lines SET status = 'PENDING' WHERE line_id = ANY($1)`, [fakeLineIds]);
    const inactive = await api("POST", "/api/v1/me/subscriptions/topup");
    assert(inactive.status === 409, `top-up on a non-active line refused with 409 (${inactive.status})`,
      JSON.stringify(inactive.json).slice(0, 200));
    await q(`UPDATE oxio_lines SET status = 'ACTIVATED' WHERE line_id = ANY($1)`, [fakeLineIds]);

    console.log("\n[3b] POST /api/v1/me/subscriptions/topup");
    const t1 = await api("POST", "/api/v1/me/subscriptions/topup");
    assert(t1.status === 201, `first top-up returned 201 (${t1.status})`, JSON.stringify(t1.json).slice(0, 300));
    const topSub1 = t1.json?.subscription;
    assert(topSub1?.id != null && topSub1.id !== baseSubId, "top-up created a NEW subscription row");
    assert(t1.json?.oxioPlan?.outcome != null, `carrier outcome reported (${t1.json?.oxioPlan?.outcome}: ${t1.json?.oxioPlan?.detail})`);

    const row1 = await q(
      `SELECT status, metadata, activated_at::text AS a, expires_at::text AS e,
              (SELECT COUNT(*)::int FROM orders o WHERE o.subscription_id = user_subscriptions.id AND o.status = 'completed') AS orders
         FROM user_subscriptions WHERE id = $1`,
      [topSub1?.id],
    );
    const r1 = row1.rows[0];
    assert(r1?.status === "active", "top-up subscription is active");
    assert(r1?.metadata?.topUp === true, "top-up row flagged with metadata.topUp");
    assert(r1?.metadata?.topUpOf === baseSubId, "top-up row references the base subscription");
    assert(r1 && isAbout30Days(r1.a, r1.e), "top-up has its own ~30-day validity", r1 && `${r1.a} → ${r1.e}`);
    assert(r1?.orders === 1, "top-up has its own completed order");

    console.log("\n[4] duplicate protection; second top-up allowed; plain subscribe idempotent");
    // Immediate retry (double-click / client retry) is a duplicate, not a
    // second purchase.
    const dup = await api("POST", "/api/v1/me/subscriptions/topup");
    assert(dup.status === 409, `immediate duplicate top-up refused with 409 (${dup.status})`,
      JSON.stringify(dup.json).slice(0, 200));
    // Two simultaneous requests: the purchase flow is serialized, so at
    // most one can succeed — here both fall in the dedupe window → both 409.
    const [c1, c2] = await Promise.all([
      api("POST", "/api/v1/me/subscriptions/topup"),
      api("POST", "/api/v1/me/subscriptions/topup"),
    ]);
    assert(
      [c1, c2].filter((r) => r.status === 201).length === 0 && c1.status === 409 && c2.status === 409,
      "concurrent duplicate top-ups both refused (409/409)",
      `${c1.status}/${c2.status}`,
    );
    // Past the dedupe window a deliberate second top-up IS allowed.
    await new Promise((r) => setTimeout(r, 6000));
    const t2 = await api("POST", "/api/v1/me/subscriptions/topup");
    assert(t2.status === 201, `second (deliberate) top-up returned 201 (${t2.status})`, JSON.stringify(t2.json).slice(0, 300));
    const plain = await api("POST", "/api/v1/me/subscriptions", { planId: paygId });
    assert(
      plain.status === 200,
      `plain subscribe to the same plan returned the existing subscription (200, got ${plain.status})`,
    );
    const counts = await q(
      `SELECT COUNT(*)::int AS n,
              COUNT(*) FILTER (WHERE (metadata->>'topUp') = 'true')::int AS topups
         FROM user_subscriptions
        WHERE user_id = $1 AND plan_id = $2 AND status <> 'cancelled' AND id <> ALL($3::int[])`,
      [userId, paygId, preSubIds.filter((id) => id !== baseSubId)],
    );
    assert(
      counts.rows[0].topups === 2,
      `exactly two top-up rows exist (${counts.rows[0].topups})`,
    );

    console.log("\n[4b] crash recovery: interrupted purchases are resumed/repaired, never resold");
    // The cross-instance purchase guard persists through the dedupe window;
    // expire it between steps so each recovery scenario runs immediately.
    const expireGuard = () =>
      q(`UPDATE topup_purchase_guards SET claimed_at = to_timestamp(0), held = FALSE WHERE user_id = $1 AND plan_id = $2`, [userId, paygId]);
    const guardTbl = await q(
      `SELECT COUNT(*)::int AS n FROM information_schema.table_constraints
        WHERE table_name = 'topup_purchase_guards' AND constraint_type = 'PRIMARY KEY'`,
    );
    assert(guardTbl.rows[0].n === 1, "cross-instance purchase guard table exists with a PK (user_id, plan_id)");
    const orderIdx = await q(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_topup_activated_uniq'`,
    );
    assert(
      orderIdx.rows.length === 1 && /UNIQUE/.test(orderIdx.rows[0].indexdef),
      "DB enforces exactly one completed topup_activated order per subscription",
    );
    await expireGuard();
    // (i) Reservation whose carrier attach WAS confirmed (marker persisted)
    // but which crashed before activation → next attempt must resume THAT
    // row, not sell a new one.
    const resv1 = await q(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, metadata)
       VALUES ($1, $2, 'created', NULL, $3::jsonb) RETURNING id`,
      [userId, paygId, JSON.stringify({ topUp: true, fixture: marker, lineId: fakeLineIds[0], attachOutcome: "skipped" })],
    );
    const r1id = resv1.rows[0].id;
    const resume1 = await api("POST", "/api/v1/me/subscriptions/topup");
    assert(
      resume1.status === 201 && resume1.json?.subscription?.id === r1id,
      `marked interrupted reservation resumed as the SAME subscription (${resume1.status}, id ${resume1.json?.subscription?.id} == ${r1id})`,
    );
    const resumed1 = await q(
      `SELECT status, expires_at::text AS e,
              (SELECT COUNT(*)::int FROM orders o WHERE o.subscription_id = user_subscriptions.id AND o.status='completed') AS orders
         FROM user_subscriptions WHERE id = $1`, [r1id],
    );
    assert(resumed1.rows[0]?.status === "active" && resumed1.rows[0]?.orders === 1 && resumed1.rows[0]?.e != null,
      "resumed reservation is active with validity and exactly one order");

    // (ii) Reservation interrupted BEFORE the carrier baseline write (no
    // marker, no baseline): the missing baseline proves no POST was sent, so
    // recovery may cancel it. Its recent timestamp still enforces the normal
    // duplicate window, so the same request must not create a replacement.
    const resv2 = await q(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, metadata)
       VALUES ($1, $2, 'created', NULL, $3::jsonb) RETURNING id`,
      [userId, paygId, JSON.stringify({ topUp: true, fixture: marker, lineId: fakeLineIds[0] })],
    );
    const r2id = resv2.rows[0].id;
    await expireGuard();
    const resume2 = await api("POST", "/api/v1/me/subscriptions/topup");
    const recovered2 = await q(
      `SELECT status, metadata->>'voidReason' AS reason
         FROM user_subscriptions WHERE id = $1`,
      [r2id],
    );
    assert(
      resume2.status === 409 &&
        recovered2.rows[0]?.status === "cancelled" &&
        /before carrier baseline/i.test(recovered2.rows[0]?.reason || ""),
      `proven pre-POST reservation cancelled without an immediate replacement (${resume2.status}, ${recovered2.rows[0]?.status})`,
    );

    // (iii) Active top-up that crashed between activation and order
    // creation → the missing order is repaired before any new purchase.
    const act = await q(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, expires_at, metadata)
       VALUES ($1, $2, 'active', NOW(), NOW() + interval '30 days', $3::jsonb) RETURNING id`,
      [userId, paygId, JSON.stringify({ topUp: true, fixture: marker, lineId: fakeLineIds[0], attachOutcome: "skipped" })],
    );
    const actId = act.rows[0].id;
    await expireGuard();
    await api("POST", "/api/v1/me/subscriptions/topup"); // any outcome; recovery runs first
    const repaired = await q(
      `SELECT COUNT(*)::int AS n FROM orders
        WHERE subscription_id = $1 AND order_type = 'topup_activated' AND status = 'completed'
          AND (metadata->>'repaired') = 'true'`, [actId],
    );
    assert(repaired.rows[0].n === 1, "orphaned active top-up got its missing order repaired");

    // (iv) TRUE multi-connection race: two separate DB connections run the
    // reservation insert concurrently (as two app instances would). The
    // partial unique index must let exactly ONE through — read-committed
    // NOT EXISTS snapshots alone cannot prevent this.
    {
      const reservationInsert = `
        INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, metadata)
        SELECT $1::varchar, $2::varchar, 'created', NULL::timestamp, $3::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM user_subscriptions
            WHERE user_id = $1::varchar AND plan_id = $2::varchar AND (metadata->>'topUp') = 'true'
              AND (status = 'created' OR created_at > NOW() - interval '5 seconds')
         )
        RETURNING id`;
      const meta = (n) => JSON.stringify({ topUp: true, fixture: marker, race: n });
      // Age out earlier fixture top-ups so the dedupe window doesn't block
      // BOTH racers — this test targets the unique-index race specifically.
      await q(
        `UPDATE user_subscriptions SET created_at = NOW() - interval '1 minute'
          WHERE user_id = $1 AND plan_id = $2 AND (metadata->>'topUp') = 'true'`,
        [userId, paygId],
      );
      const cA = new Pool({ connectionString: databaseUrl, max: 1 });
      const cB = new Pool({ connectionString: databaseUrl, max: 1 });
      const clA = await cA.connect();
      const clB = await cB.connect();
      let raceIds = [];
      try {
        // Hold A's insert open in an uncommitted transaction (invisible to
        // B's NOT EXISTS snapshot), then race B against it.
        await clA.query("BEGIN");
        const insA = await clA.query(reservationInsert, [userId, paygId, meta("A")]);
        const pB = clB.query(reservationInsert, [userId, paygId, meta("B")]).then(
          (r) => ({ ok: true, rows: r.rows }),
          (e) => ({ ok: false, code: e.code }),
        );
        await new Promise((r) => setTimeout(r, 300)); // B is now blocked on the index
        await clA.query("COMMIT");
        const resB = await pB;
        assert(
          insA.rows.length === 1 && resB.ok === false && resB.code === "23505",
          "concurrent reservations from two DB connections: exactly one wins, loser gets 23505",
          `A rows=${insA.rows.length}, B=${JSON.stringify(resB)}`,
        );
        raceIds = insA.rows.map((r) => r.id);
      } finally {
        clA.release();
        clB.release();
        await cA.end();
        await cB.end();
      }
      if (raceIds.length) {
        await q(`DELETE FROM user_subscriptions WHERE id = ANY($1::int[])`, [raceIds]);
      }
    }

    // (v) Guard-claim race: two connections upsert the guard concurrently —
    // exactly one may win, and the claim persists (dedupe window is
    // DB-enforced even after the winner's sale completes and its
    // reservation leaves the pending-reservation index).
    {
      const claimSql = `
        INSERT INTO topup_purchase_guards (user_id, plan_id, claimed_at, claim_token, held)
        VALUES ($1, $2, NOW(), $3, TRUE)
        ON CONFLICT (user_id, plan_id) DO UPDATE
          SET claimed_at = NOW(), claim_token = EXCLUDED.claim_token, held = TRUE
          WHERE (topup_purchase_guards.held IS NOT TRUE
                 AND topup_purchase_guards.claimed_at < NOW() - interval '5 seconds')
             OR topup_purchase_guards.claimed_at < NOW() - interval '10 minutes'
        RETURNING claim_token`;
      await expireGuard();
      const cA = new Pool({ connectionString: databaseUrl, max: 1 });
      const cB = new Pool({ connectionString: databaseUrl, max: 1 });
      try {
        const [rA, rB] = await Promise.all([
          cA.query(claimSql, [userId, paygId, "race-A"]),
          cB.query(claimSql, [userId, paygId, "race-B"]),
        ]);
        const wins = rA.rows.length + rB.rows.length;
        assert(wins === 1, `concurrent guard claims from two DB connections: exactly one wins (${wins})`);
        // A third claim inside the window must lose even though no
        // reservation row exists — the guard row itself enforces the window.
        const again = await q(claimSql, [userId, paygId, "race-C"]);
        assert(again.rows.length === 0, "guard claim persists through the dedupe window (immediate re-claim refused)");
        // Ownership/fencing: a HELD guard cannot be taken over even after
        // the dedupe window — only a long-stale (crashed) holder can.
        await q(
          `UPDATE topup_purchase_guards SET held = TRUE, claimed_at = NOW() - interval '30 seconds'
            WHERE user_id = $1 AND plan_id = $2`, [userId, paygId],
        );
        const heldSteal = await q(claimSql, [userId, paygId, "race-D"]);
        assert(heldSteal.rows.length === 0, "a live (held) guard cannot be overtaken after the dedupe window");
        await q(
          `UPDATE topup_purchase_guards SET held = TRUE, claimed_at = NOW() - interval '11 minutes'
            WHERE user_id = $1 AND plan_id = $2`, [userId, paygId],
        );
        const staleSteal = await q(claimSql, [userId, paygId, "race-E"]);
        assert(staleSteal.rows.length === 1, "a crashed holder's guard (stale past the takeover horizon) can be reclaimed");
      } finally {
        await cA.end();
        await cB.end();
      }
      await expireGuard();
    }

    // Static: the purchase persists the carrier baseline BEFORE the
    // non-idempotent POST, and recovery reconciles by count in live mode.
    const topupSrc = readFileSync("server/topup.ts", "utf8");
    assert(/onBeforeAttach/.test(topupSrc) && /attachBaseline/.test(topupSrc) && /countLiveUserPlans/.test(topupSrc),
      "purchase records a pre-POST carrier baseline and recovery reconciles by live count");
    // Post-POST fault handling: once the non-idempotent POST may have been
    // sent, ambiguity must surface as outcome "unknown" and the reservation
    // must be PRESERVED (never voided) for baseline reconciliation.
    const attachSrc = readFileSync("server/oxio-plan-attach.ts", "utf8");
    assert(
      /"unknown"/.test(attachSrc) &&
        /POST failed and the confirming read also failed/.test(attachSrc) &&
        /POST accepted but the confirming read failed/.test(attachSrc) &&
        /did not increase yet/.test(attachSrc),
      'post-POST confirmation failures return outcome "unknown", never "failed"',
    );
    {
      const fnBody = attachSrc.slice(attachSrc.indexOf("export async function attachTopUpPlanToLine"));
      const confirmedAt = fnBody.indexOf("await opts.onAttachConfirmed");
      const localWriteAt = fnBody.indexOf(".update(oxioLines)");
      assert(
        confirmedAt > -1 && localWriteAt > -1 && confirmedAt < localWriteAt,
        "the durable attached marker is persisted before fallible post-attach local writes",
      );
    }
    {
      const unknownBlock = topupSrc.slice(topupSrc.indexOf('outcome === "unknown"'), topupSrc.indexOf('outcome === "failed"'));
      assert(
        unknownBlock.length > 0 && !/voidReservation/.test(unknownBlock),
        'an "unknown" carrier outcome preserves the reservation (no voidReservation) for later reconcile',
      );
      assert(
        /topUpReservationRecoveryDecision/.test(topupSrc) &&
          !/UNKNOWN_RECONCILE_GRACE_MS/.test(topupSrc) &&
          !/withinGrace/.test(topupSrc) &&
          !/attachMode\.live/.test(topupSrc),
        "unknown-outcome reservations remain unresolved without positive carrier evidence, regardless of age or current carrier mode",
      );
      assert(
        /GUARD_TAKEOVER_MS/.test(topupSrc) && /held = TRUE/.test(topupSrc) && /held = FALSE/.test(topupSrc),
        "guard uses held-ownership with a long takeover horizon, not a short expiring lease",
      );
      assert(
        /assertOrderUniqIndex\(\)/.test(topupSrc),
        "purchases verify the DB one-order constraint exists before selling",
      );
      assert(
        !/TOPUP_ALLOW_UNPROVISIONED/.test(topupSrc),
        "production carrier gating is unconditional — no env-var bypass exists",
      );
      // Fault injection (static): a marker-persist failure AFTER the carrier
      // count is confirmed must surface as "unknown" (reservation preserved),
      // never fall through to the outer catch as "failed" (which voids it).
      {
        const fnBody = attachSrc.slice(attachSrc.indexOf("export async function attachTopUpPlanToLine"));
        const confirmedRegion = fnBody.slice(fnBody.indexOf("await opts.onAttachConfirmed"));
        const catchIdx = confirmedRegion.indexOf("catch (markerErr)");
        assert(
          catchIdx > -1 && /return unknown\(/.test(confirmedRegion.slice(catchIdx, catchIdx + 400)),
          'a post-confirmation marker-write failure returns "unknown" (recoverable), never "failed" (voided)',
        );
      }
    }

    console.log("\n[5] line's primary subscription link untouched");
    const lineRow = await q(`SELECT subscription_id FROM oxio_lines WHERE line_id = $1`, [fakeLineIds[0]]);
    assert(
      lineRow.rows[0]?.subscription_id === baseSubId,
      "fixture line still linked to the ORIGINAL subscription (top-ups never overwrite it)",
      `subscription_id = ${lineRow.rows[0]?.subscription_id}, expected ${baseSubId}`,
    );
  } catch (err) {
    fail("unexpected error", err.stack || err.message);
  } finally {
    try {
      if (fakeLineIds.length) await q(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [fakeLineIds]);
      if (paygId) {
        await q(`DELETE FROM topup_purchase_guards WHERE user_id = $1 AND plan_id = $2`, [userId, paygId]);
      }
      if (savedEndUserId !== undefined) {
        await q(`UPDATE users SET oxio_end_user_id = $2 WHERE id = $1`, [userId, savedEndUserId]);
      }
      if (paygId) {
        // Everything for this user+plan that did not exist before the test
        // (top-ups + optional fixture base sub) was created by this run.
        const keep = preSubIds;
        const created = await q(
          `SELECT id FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2 AND id <> ALL($3::int[])`,
          [userId, paygId, keep],
        );
        const ids = created.rows.map((r) => r.id);
        if (ids.length) {
          await q(`DELETE FROM orders WHERE subscription_id = ANY($1::int[])`, [ids]);
          await q(`DELETE FROM subscription_events WHERE subscription_id = ANY($1::int[])`, [ids]);
          await q(`DELETE FROM user_subscriptions WHERE id = ANY($1::int[])`, [ids]);
        }
      }
      const residue = await q(
        `SELECT (SELECT COUNT(*)::int FROM oxio_lines WHERE line_id LIKE $1) +
                (SELECT COUNT(*)::int FROM user_subscriptions WHERE metadata->>'fixture' = $2) AS n`,
        [`${marker}%`, marker],
      );
      assert(Number(residue.rows[0].n) === 0, "cleanup left zero test residue");
      void baseSubCreated;
    } catch (e) {
      fail("cleanup", e.stack || e.message);
    }
    try { await q(`SELECT pg_advisory_unlock(662001)`); } catch { /* pool.end releases */ }
    await pool.end();
  }

  if (failures > 0) {
    console.error(`\npayg-topup-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("\npayg-topup-check: PASS — Global PAYG top-up guarantees hold.");
}

main().catch((err) => {
  console.error("payg-topup-check: fatal error:", err);
  process.exit(1);
});
