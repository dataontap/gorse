#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * PAYG Global Activation Offer Check (Task #731)
 * ---------------------------------------------------------------------------
 * CI-style gate for the flagship "new number + GLOBAL PAYG" offer:
 *
 *   1. A signed-in user with NO current-env, non-archived line gets
 *      eligible:true from GET /api/v1/me/payg-offer.
 *   2. A user WITH a line never gets the offer (eligible:false) and
 *      POST /me/payg-offer/accept 409s with already_has_line BEFORE any
 *      OXIO call or subscription mutation.
 *   3. Existing-PAYG-no-line users are never given a duplicate subscription:
 *      repeated subscribes to the PAYG plan are idempotent (the accept flow
 *      uses the exact same createOrGetSubscription path — asserted statically).
 *   4. Missing prerequisites surface cleanly: accept for a user whose OXIO
 *      end user cannot be provisioned returns an explicit error and creates
 *      NO subscription rows.
 *   5. Subscriber-role catalog: /api/v1/catalog/plans returns ONLY GLOBAL
 *      PAYG as a subscribable wireless plan; /api/v1/catalog/featured entries
 *      come from global service templates, with the GLOBAL PAYG template
 *      carrying its OXIO-equivalent plan id.
 *   6. Static: both offer routes are covered by SENSITIVE_LOG_PATH_RE and the
 *      orchestration reuses provisionOxioLine + createOrGetSubscription
 *      (no parallel activation path).
 *
 * Test state is set up directly in the database and restored in a finally
 * block — the check leaves no residue. No real OXIO API call is ever made
 * (every asserted path fails/guards before reaching the carrier API).
 *
 * Run: node scripts/check-payg-offer.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL.
 */

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const BASE_URL =
  process.env.SUBSCRIBER_CHECK_BASE_URL ||
  `http://localhost:${process.env.PORT || 5000}`;
const TEST_LOGIN_EMAIL =
  process.env.SUBSCRIBER_CHECK_EMAIL || "demo-owner@oxio.local";
const PAYG_PLAN_ID = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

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
  return new Pool({ connectionString: databaseUrl, max: 1 });
}

async function main() {
  console.log(`payg-offer-check: base URL ${BASE_URL}`);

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

  // Serialize with the other DB-mutating checks (same advisory-lock scheme).
  await q(`SELECT pg_advisory_lock(662001)`);
  ok("acquired cross-check advisory lock (662001)");

  // State captured for cleanup/restore.
  let savedUser = null;
  const fakeLineIds = [];
  const archivedLineIds = [];
  let preexistingPaygSubIds = [];

  try {
    // Snapshot + neutralize: role, end-user id, and any REAL non-archived
    // lines (temporarily archived so the no-line paths are exercised; the
    // archive marker is restored to NULL in the finally block).
    const saved = await q(
      `SELECT role, oxio_end_user_id FROM users WHERE id = $1`,
      [userId],
    );
    savedUser = saved.rows[0];
    const realLines = await q(
      `UPDATE oxio_lines SET archived_at = NOW(), archive_reason = 'check-731-temp'
        WHERE user_id = $1 AND archived_at IS NULL RETURNING line_id`,
      [userId],
    );
    for (const r of realLines.rows) archivedLineIds.push(r.line_id);
    if (archivedLineIds.length) ok(`temporarily archived ${archivedLineIds.length} real line(s) for the test`);

    const pre = await q(
      `SELECT id FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2`,
      [userId, PAYG_PLAN_ID],
    );
    preexistingPaygSubIds = pre.rows.map((r) => r.id);

    // =======================================================================
    // 1) No-line user: eligibility matches the environment's verified mapping
    // =======================================================================
    console.log("\n[1] GET /api/v1/me/payg-offer for a no-line user");
    const r1 = await api("GET", "/api/v1/me/payg-offer");
    // In production the PAYG plan has a verified OXIO mapping → eligible.
    // In staging the verified set is EMPTY → the offer must fail closed even
    // for a no-line user (accepting would provision a line whose carrier
    // plan attach is silently skipped).
    const verifiedEnv =
      r1.json?.prerequisites?.oxioConfigured === true &&
      r1.json?.prerequisites?.paygPlanVerified === true;
    console.log(`  (environment verified for PAYG: ${verifiedEnv})`);
    assert(
      r1.status === 200 && r1.json?.hasLine === false && r1.json?.eligible === verifiedEnv,
      `no-line user gets hasLine:false and eligible:${verifiedEnv} (fail closed unless env verified)`,
      `HTTP ${r1.status}: ${JSON.stringify(r1.json)}`,
    );
    assert(
      typeof r1.json?.prerequisites?.paygPlanVerified === "boolean" &&
        typeof r1.json?.prerequisites?.subscriptionReusable === "boolean",
      "eligibility reports paygPlanVerified + subscriptionReusable prerequisites",
      JSON.stringify(r1.json?.prerequisites),
    );
    assert(
      r1.json?.plan?.id === PAYG_PLAN_ID,
      "offer advertises the GLOBAL PAYG plan",
      JSON.stringify(r1.json?.plan),
    );
    if (!verifiedEnv) {
      const subCountBefore503 = (
        await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
      ).rows[0].c;
      const r1b = await api("POST", "/api/v1/me/payg-offer/accept", {});
      assert(
        r1b.status === 503 && r1b.json?.reason === "offer_not_available",
        "accept in an unverified environment → 503 offer_not_available (fail closed)",
        `HTTP ${r1b.status}: ${JSON.stringify(r1b.json)}`,
      );
      const subCountAfter503 = (
        await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
      ).rows[0].c;
      assert(
        subCountAfter503 === subCountBefore503,
        "503'd accept created no subscription rows",
        `${subCountBefore503} -> ${subCountAfter503}`,
      );
    }

    // =======================================================================
    // 2) User WITH a line: never eligible; accept 409s before any mutation
    // =======================================================================
    console.log("\n[2] offer is strictly gated for users with a line");
    for (const env of ["staging", "production"]) {
      const lineId = `check-731-line-${env}-${randomUUID()}`;
      fakeLineIds.push(lineId);
      await q(
        `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, oxio_environment, country_code)
         VALUES ($1, $2, $3, $4, 'US')`,
        [userId, `check-731-dummy-enduser`, lineId, env],
      );
    }
    const r2 = await api("GET", "/api/v1/me/payg-offer");
    assert(
      r2.status === 200 && r2.json?.eligible === false && r2.json?.hasLine === true,
      "user with a line gets eligible:false / hasLine:true",
      `HTTP ${r2.status}: ${JSON.stringify(r2.json)}`,
    );
    const subCountBefore409 = (
      await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
    ).rows[0].c;
    const r2b = await api("POST", "/api/v1/me/payg-offer/accept", {});
    assert(
      r2b.status === 409 && r2b.json?.reason === "already_has_line",
      "accept with existing line → 409 already_has_line",
      `HTTP ${r2b.status}: ${JSON.stringify(r2b.json)}`,
    );
    const subCountAfter409 = (
      await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
    ).rows[0].c;
    assert(
      subCountAfter409 === subCountBefore409,
      "409'd accept created no subscription rows",
      `${subCountBefore409} -> ${subCountAfter409}`,
    );
    await q(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [fakeLineIds]);
    fakeLineIds.length = 0;

    // =======================================================================
    // 3) Existing-PAYG-no-line: no duplicate subscription, still eligible
    // =======================================================================
    console.log("\n[3] existing PAYG subscription is never duplicated");
    const s1 = await api("POST", "/api/v1/me/subscriptions", { planId: PAYG_PLAN_ID });
    const s2 = await api("POST", "/api/v1/me/subscriptions", { planId: PAYG_PLAN_ID });
    assert(
      (s1.status === 200 || s1.status === 201) && s2.status === 200 && s1.json?.id === s2.json?.id,
      `repeat PAYG subscribes are idempotent (${s1.status}, ${s2.status}, same id)`,
      `${s1.status}/${s2.status}: ${JSON.stringify([s1.json?.id, s2.json?.id])}`,
    );
    const paygCount = (
      await q(
        `SELECT COUNT(*)::int AS c FROM user_subscriptions
          WHERE user_id = $1 AND plan_id = $2 AND status <> 'cancelled'
            AND (metadata IS NULL OR (metadata->>'topUp') IS DISTINCT FROM 'true')`,
        [userId, PAYG_PLAN_ID],
      )
    ).rows[0].c;
    assert(paygCount === 1, `exactly one non-cancelled, non-top-up PAYG subscription exists (${paygCount})`);
    const r3 = await api("GET", "/api/v1/me/payg-offer");
    assert(
      r3.status === 200 && r3.json?.eligible === verifiedEnv && r3.json?.hasPaygSubscription === true,
      "existing-PAYG-no-line user is routed to activation (hasPaygSubscription:true, eligibility env-gated)",
      `HTTP ${r3.status}: ${JSON.stringify(r3.json)}`,
    );

    // -----------------------------------------------------------------------
    // 3b) Reusable vs dead-end subscription states
    // -----------------------------------------------------------------------
    console.log("\n[3b] existing-subscription state handling");
    const subId = s1.json?.id;
    // Null the end-user id first so an accept that PASSES the state gate
    // stops at end-user provisioning (demo accounts are refused) — the state
    // assertions below never reach the real OXIO API, even in a verified
    // environment. (Restored from the snapshot in the finally block.)
    await q(`UPDATE users SET oxio_end_user_id = NULL WHERE id = $1`, [userId]);
    // suspended / grace_period / expired are REUSABLE: the offer stays open
    // (eligibility still env-gated) and accept is never rejected for state.
    for (const state of ["suspended", "grace_period", "expired"]) {
      await q(
        `UPDATE user_subscriptions SET status = $2, activated_at = NOW() - interval '40 days',
                expires_at = NOW() - interval '10 days' WHERE id = $1`,
        [subId, state],
      );
      const rs = await api("GET", "/api/v1/me/payg-offer");
      assert(
        rs.status === 200 &&
          rs.json?.prerequisites?.subscriptionReusable === true &&
          rs.json?.eligible === verifiedEnv,
        `${state} PAYG subscription is reusable (offer still ${verifiedEnv ? "open" : "env-gated"})`,
        `HTTP ${rs.status}: ${JSON.stringify(rs.json)}`,
      );
      const ra = await api("POST", "/api/v1/me/payg-offer/accept", {});
      assert(
        ra.json?.reason !== "subscription_not_reusable",
        `accept never rejects a ${state} subscription for state`,
        `HTTP ${ra.status}: ${JSON.stringify(ra.json)}`,
      );
    }
    // terminated is a DEAD END: offer must fail closed and accept must
    // refuse BEFORE provisioning anything.
    await q(`UPDATE user_subscriptions SET status = 'terminated' WHERE id = $1`, [subId]);
    const rt = await api("GET", "/api/v1/me/payg-offer");
    assert(
      rt.status === 200 &&
        rt.json?.eligible === false &&
        rt.json?.prerequisites?.subscriptionReusable === false,
      "terminated PAYG subscription → offer not eligible (subscriptionReusable:false)",
      `HTTP ${rt.status}: ${JSON.stringify(rt.json)}`,
    );
    const rta = await api("POST", "/api/v1/me/payg-offer/accept", {});
    assert(
      rta.status === 409 && rta.json?.reason === "subscription_not_reusable",
      "accept with terminated subscription → 409 subscription_not_reusable (before provisioning)",
      `HTTP ${rta.status}: ${JSON.stringify(rta.json)}`,
    );
    // Restore a benign state for the remaining sections.
    await q(
      `UPDATE user_subscriptions SET status = 'created', activated_at = NULL, expires_at = NULL WHERE id = $1`,
      [subId],
    );

    // -----------------------------------------------------------------------
    // 3c) Parallel accepts never create duplicate rows
    // -----------------------------------------------------------------------
    console.log("\n[3c] concurrent accepts");
    const beforeParallel = (
      await q(
        `SELECT (SELECT COUNT(*)::int FROM user_subscriptions WHERE user_id = $1) AS subs,
                (SELECT COUNT(*)::int FROM oxio_lines WHERE user_id = $1 AND archived_at IS NULL) AS lines`,
        [userId],
      )
    ).rows[0];
    const parallel = await Promise.all(
      Array.from({ length: 5 }, () => api("POST", "/api/v1/me/payg-offer/accept", {})),
    );
    const afterParallel = (
      await q(
        `SELECT (SELECT COUNT(*)::int FROM user_subscriptions WHERE user_id = $1) AS subs,
                (SELECT COUNT(*)::int FROM oxio_lines WHERE user_id = $1 AND archived_at IS NULL) AS lines`,
        [userId],
      )
    ).rows[0];
    assert(
      parallel.every((p) => p.status >= 400),
      `5 parallel accepts all failed cleanly in this environment (${parallel.map((p) => p.status).join(",")})`,
    );
    assert(
      afterParallel.subs === beforeParallel.subs && afterParallel.lines === beforeParallel.lines,
      "parallel accepts created no duplicate subscription or line rows",
      `subs ${beforeParallel.subs}->${afterParallel.subs}, lines ${beforeParallel.lines}->${afterParallel.lines}`,
    );

    // -----------------------------------------------------------------------
    // 3d) Inactive PAYG plan → offer fails closed
    // -----------------------------------------------------------------------
    console.log("\n[3d] inactive PAYG plan gating");
    await q(`UPDATE plans SET status = 'inactive' WHERE id = $1`, [PAYG_PLAN_ID]);
    try {
      const ri = await api("GET", "/api/v1/me/payg-offer");
      assert(
        ri.status === 200 && ri.json?.eligible === false,
        "inactive PAYG plan → offer not eligible even with no line",
        `HTTP ${ri.status}: ${JSON.stringify(ri.json)}`,
      );
      const ria = await api("POST", "/api/v1/me/payg-offer/accept", {});
      assert(
        ria.status === 503 && ria.json?.reason === "plan_unavailable",
        "accept with inactive PAYG plan → 503 plan_unavailable",
        `HTTP ${ria.status}: ${JSON.stringify(ria.json)}`,
      );
    } finally {
      await q(`UPDATE plans SET status = 'active' WHERE id = $1`, [PAYG_PLAN_ID]);
    }

    // =======================================================================
    // 4) Missing prerequisites surface cleanly (no partial state)
    // =======================================================================
    console.log("\n[4] accept with un-provisionable end user fails explicitly");
    await q(`UPDATE users SET oxio_end_user_id = NULL WHERE id = $1`, [userId]);
    const subCountBefore = (
      await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
    ).rows[0].c;
    // demo/system accounts are refused by provisionUser, so this never
    // reaches the real OXIO API. In an unverified environment the flow fails
    // even earlier (503 offer_not_available) — either way, explicitly.
    const r4 = await api("POST", "/api/v1/me/payg-offer/accept", {});
    assert(
      verifiedEnv
        ? r4.status === 502 && r4.json?.reason === "end_user_provisioning_failed"
        : r4.status === 503 && r4.json?.reason === "offer_not_available",
      verifiedEnv
        ? "accept without a provisionable end user → 502 end_user_provisioning_failed"
        : "accept in unverified env fails closed before end-user provisioning (503)",
      `HTTP ${r4.status}: ${JSON.stringify(r4.json)}`,
    );
    const subCountAfter = (
      await q(`SELECT COUNT(*)::int AS c FROM user_subscriptions WHERE user_id = $1`, [userId])
    ).rows[0].c;
    assert(
      subCountAfter === subCountBefore,
      "failed accept created no additional subscription rows",
      `${subCountBefore} -> ${subCountAfter}`,
    );

    // =======================================================================
    // 5) Subscriber catalog: only GLOBAL PAYG subscribable + featured entries
    // =======================================================================
    console.log("\n[5] subscriber-role catalog is PAYG-only with template-driven featured entries");
    await q(`UPDATE users SET role = 'user' WHERE id = $1`, [userId]);
    const cat = await api("GET", "/api/v1/catalog/plans");
    const wireless = (cat.json || []).filter((p) => p.serviceType !== "broadband");
    assert(
      cat.status === 200 &&
        wireless.length >= 1 &&
        wireless.every(
          (p) =>
            p.planIdentifier === "PLAN-PAYG-GLOBAL-001" ||
            (p.name || "").toUpperCase() === "GLOBAL PAYG" ||
            p.id === PAYG_PLAN_ID,
        ),
      `subscriber catalog exposes only GLOBAL PAYG as subscribable wireless (${wireless.length} plan)`,
      `HTTP ${cat.status}: ${JSON.stringify(wireless.map((p) => p.name))}`,
    );
    const feat = await api("GET", "/api/v1/catalog/featured");
    const globalTemplateCount = (
      await q(`SELECT COUNT(*)::int AS c FROM templates WHERE is_global = true`)
    ).rows[0].c;
    assert(
      feat.status === 200 && Array.isArray(feat.json) && feat.json.length === globalTemplateCount,
      `featured entries come from global templates (${feat.json?.length ?? "?"} of ${globalTemplateCount})`,
      `HTTP ${feat.status}`,
    );
    const paygFeat = (feat.json || []).find((f) => (f.name || "").toUpperCase() === "GLOBAL PAYG");
    assert(
      !!paygFeat && paygFeat.oxioPlanId === PAYG_PLAN_ID,
      "GLOBAL PAYG template declares its OXIO-equivalent plan id",
      JSON.stringify(paygFeat),
    );
    assert(
      (feat.json || []).every((f) => typeof f.subscribable === "boolean" && "oxioPlanVerified" in f),
      "every featured entry carries subscribable + oxioPlanVerified gating flags",
    );
    // Restore staff role: catalog must be unfiltered again.
    await q(`UPDATE users SET role = $2 WHERE id = $1`, [userId, savedUser.role]);
    const catStaff = await api("GET", "/api/v1/catalog/plans");
    assert(
      catStaff.status === 200 && (catStaff.json || []).length >= (cat.json || []).length,
      "staff/admin catalog view is unchanged (not filtered down)",
      `subscriber=${(cat.json || []).length} staff=${(catStaff.json || []).length}`,
    );

    // =======================================================================
    // 6) Static checks: sensitive logging + no parallel activation path
    // =======================================================================
    console.log("\n[6] static checks");
    const indexSrc = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");
    const reMatch = indexSrc.match(/SENSITIVE_LOG_PATH_RE\s*=\s*\n?\s*\/(.+)\/;/);
    assert(!!reMatch, "found SENSITIVE_LOG_PATH_RE in server/index.ts");
    if (reMatch) {
      const sensitiveRe = new RegExp(reMatch[1]);
      for (const p of ["/api/v1/me/payg-offer", "/api/v1/me/payg-offer/accept"]) {
        assert(sensitiveRe.test(p), `SENSITIVE_LOG_PATH_RE matches ${p}`);
      }
    }
    const offerSrc = readFileSync(new URL("../server/payg-offer.ts", import.meta.url), "utf8");
    assert(
      /import\("\.\/oxio-line-provisioning"\)/.test(offerSrc) && /provisionOxioLine\(/.test(offerSrc),
      "offer orchestration reuses provisionOxioLine (no parallel provisioning path)",
    );
    assert(
      /createOrGetSubscription\(/.test(offerSrc) && /attachPlanForUserLines\(/.test(offerSrc),
      "offer orchestration reuses createOrGetSubscription + attachPlanForUserLines",
    );
    assert(
      /isVerifiedOxioPlanId\(/.test(offerSrc) && /offer_not_available/.test(offerSrc),
      "eligibility + accept are gated on the verified OXIO plan mapping",
    );
    assert(
      /subscription\.status !== "active"/.test(offerSrc) &&
        /SUBSCRIPTION_VALIDITY_DAYS/.test(offerSrc),
      "every reusable state is transitioned to active, with validity restamped on reactivation",
    );
    const provSrc = readFileSync(new URL("../server/oxio-line-provisioning.ts", import.meta.url), "utf8");
    assert(
      /pg_advisory_lock/.test(provSrc) && /withUserProvisionLock/.test(provSrc),
      "provisionOxioLine serializes per user with a durable advisory lock (re-checks the line guard inside)",
    );
    const routesSrc = readFileSync(new URL("../server/routes-subscriber.ts", import.meta.url), "utf8");
    assert(
      /createOrGetSubscription/.test(routesSrc),
      "POST /me/subscriptions shares the same createOrGetSubscription path",
    );
  } catch (err) {
    fail("unexpected error", err.stack || err.message);
  } finally {
    // ---- Cleanup: remove everything this check created, restore the user ----
    try {
      if (fakeLineIds.length) {
        await q(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [fakeLineIds]);
      }
      await q(`DELETE FROM oxio_lines WHERE line_id LIKE 'check-731-line-%'`);
      if (archivedLineIds.length) {
        await q(
          `UPDATE oxio_lines SET archived_at = NULL, archive_reason = NULL
            WHERE line_id = ANY($1) AND archive_reason = 'check-731-temp'`,
          [archivedLineIds],
        );
      }
      if (savedUser) {
        await q(`UPDATE users SET role = $2, oxio_end_user_id = $3 WHERE id = $1`, [
          userId,
          savedUser.role,
          savedUser.oxio_end_user_id,
        ]);
      }
      // Delete only the PAYG subscriptions (plus their orders/events) that
      // did not exist before this run.
      const nowSubs = await q(
        `SELECT id FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2`,
        [userId, PAYG_PLAN_ID],
      );
      const createdIds = nowSubs.rows
        .map((r) => r.id)
        .filter((id) => !preexistingPaygSubIds.includes(id));
      if (createdIds.length) {
        await q(`DELETE FROM orders WHERE subscription_id = ANY($1::int[])`, [createdIds]);
        await q(`DELETE FROM subscription_events WHERE subscription_id = ANY($1::int[])`, [createdIds]);
        await q(`DELETE FROM user_subscriptions WHERE id = ANY($1::int[])`, [createdIds]);
      }
      const residue = await q(
        `SELECT
           (SELECT COUNT(*)::int FROM oxio_lines WHERE line_id LIKE 'check-731-line-%') AS lines,
           (SELECT COUNT(*)::int FROM oxio_lines WHERE archive_reason = 'check-731-temp') AS temparchived`,
      );
      const rr = residue.rows[0];
      assert(
        rr.lines === 0 && rr.temparchived === 0,
        "cleanup left zero test residue (fake lines removed, real lines un-archived)",
        JSON.stringify(rr),
      );
    } catch (e) {
      fail("cleanup", e.stack || e.message);
    }
    try {
      await q(`SELECT pg_advisory_unlock(662001)`);
    } catch {
      /* pool.end() releases session locks anyway */
    }
    await pool.end();
  }

  if (failures > 0) {
    console.error(`\npayg-offer-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("\npayg-offer-check: PASS — PAYG Global activation offer gating, dedup, and catalog are healthy.");
}

main().catch((err) => {
  console.error("payg-offer-check: fatal error:", err);
  process.exit(1);
});
