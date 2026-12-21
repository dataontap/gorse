#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * End-to-End Invite → Subscribe → Activate → eSIM Check + Event Isolation
 * ------------------------------------------------------------------------
 * Exercises the full subscriber lifecycle through the real HTTP API:
 *
 *   1. Admin creates invites for two brand-new users (A and B).
 *      A is requested through the generic ACP invitation Action; B uses the
 *      existing admin route as a control.
 *   2. Both accept their invite (account created + session established).
 *      Clerk mode: the public route refuses password bodies (410) and
 *      anonymous calls (401); the dev-only test-login fixture then runs the
 *      real transactional admission so the race can still be exercised.
 *   3. A subscribes to the GLOBAL PAYG plan and activates the subscription
 *      (validity window stamped; OXIO plan-attach outcome surfaced).
 *   4. A's eSIM/line material is simulated in the DB (fake line rows — no
 *      real OXIO calls) and revealed via the eSIM activation endpoints.
 *   5. ISOLATION: user B must NOT be able to see any of A's subscription,
 *      plan-change, eSIM, or line data/events:
 *        - B's subscription list excludes A's subscription
 *        - B gets 404 for A's subscription detail / snapshots / esim-activation
 *        - B cannot change-plan/cancel A's subscription (404)
 *        - B's line eSIM reveal does not return A's line
 *        - B's notifications contain nothing about A's subscription/plan/eSIM
 *        - B's OXIO action history is empty of A's events
 *        - DB-level: every notification about A's subscription targets ONLY A
 *          (plus operational copies to owners/admins, never to peer users)
 *
 * All created state (users, invites, subscriptions, orders, events,
 * notifications, fake lines) is removed in a finally block; a residue query
 * proves zero leftovers.
 *
 * Run: node scripts/check-e2e-invite-activation.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL.
 * Exit code 0 = pass, 1 = any assertion failed.
 */
import { randomUUID } from "node:crypto";

const BASE_URL = process.env.E2E_CHECK_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
const ADMIN_EMAIL = process.env.E2E_CHECK_ADMIN_EMAIL || "demo-owner@oxio.local";
const RUN_TAG = `e2e-check-${Date.now().toString(36)}`;
const EMAIL_A = `${RUN_TAG}-a@e2e.local`; // .local => excluded from OXIO provisioning
const EMAIL_B = `${RUN_TAG}-b@e2e.local`; // .local => excluded from OXIO provisioning
const PASSWORD = `E2e!Check-${randomUUID().slice(0, 8)}`;

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

async function waitForServer(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`).catch(() => fetch(BASE_URL));
      if (r) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server at ${BASE_URL} unreachable within ${timeoutMs / 1000}s`);
}

/** Session-scoped API caller: one cookie jar per user. */
function makeSession() {
  let cookie = "";
  return {
    setCookieFrom(res) {
      const sc = res.headers.get("set-cookie");
      if (sc) cookie = sc.split(";")[0];
    },
    async api(method, path, body) {
      const res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      this.setCookieFrom(res);
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, json };
    },
  };
}

async function main() {
  console.log(`e2e-invite-activation-check: base URL ${BASE_URL}`);
  await waitForServer();

  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const q = (text, params) => pool.query(text, params);

  // Serialize with the other DB-mutating checks (same advisory lock family).
  await q(`SELECT pg_advisory_lock(662001)`);
  ok("acquired cross-check advisory lock (662001)");

  const admin = makeSession();
  let userA = makeSession();
  const userB = makeSession();
  let userIdA = null;
  let userIdB = null;
  let acpKeyId = null;
  let invitationPolicyBackups = [];
  const fakeLineIds = [];

  try {
    // =====================================================================
    // [0] Admin sign-in
    // =====================================================================
    const loginRes = await fetch(`${BASE_URL}/api/dev/test-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL }),
    });
    if (loginRes.status !== 200) throw new Error(`test-login failed (HTTP ${loginRes.status})`);
    admin.setCookieFrom(loginRes);
    ok(`signed in as admin ${ADMIN_EMAIL}`);

    // =====================================================================
    // [1] Invitation → account creation (users A and B)
    // =====================================================================
    console.log("\n[1] Invite → accept → account + session");
    const tokens = {};
    invitationPolicyBackups = (await q(
      `SELECT environment, enabled, organization_id, brand_id, expires_in_hours,
              per_key_hourly_cap, per_key_daily_cap FROM acp_invitation_policies
       WHERE environment IN ('staging', 'production')`,
    )).rows;
    for (const environment of ["staging", "production"]) {
      const policy = await admin.api("PUT", `/api/admin/acp-activation/invitation-policy/${environment}`, {
        enabled: true, organizationId: null, brandId: null, expiresInHours: 24,
        perKeyHourlyCap: 20, perKeyDailyCap: 40,
      });
      assert(policy.status === 200, `enabled ${environment} ACP invitation policy for isolated check`,
        `HTTP ${policy.status}: ${JSON.stringify(policy.json).slice(0, 160)}`);
    }
    const key = await admin.api("POST", "/api/admin/acp-keys", {
      name: `ACP invite e2e ${RUN_TAG}`,
    });
    assert(key.status === 200 && typeof key.json?.apiKey === "string",
      "dedicated ACP invitation key created",
      `HTTP ${key.status}: ${JSON.stringify(key.json).slice(0, 160)}`);
    acpKeyId = key.json?.id;
    if (!acpKeyId || !key.json?.apiKey) throw new Error("ACP key creation returned no id/secret");
    await q(`UPDATE acp_api_keys SET permissions = '["invite:create"]'::jsonb WHERE id = $1`, [acpKeyId]);

    const callAcpInvite = async (email) => {
      const res = await fetch(`${BASE_URL}/api/acp/invitations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key.json.apiKey}`,
        },
        body: JSON.stringify({ email }),
      });
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, json };
    };
    const acpA = await callAcpInvite(`  ${EMAIL_A.toUpperCase()}  `);
    assert([200, 202].includes(acpA.status),
      "ACP accepted normalized invitation request for A",
      `HTTP ${acpA.status}: ${JSON.stringify(acpA.json).slice(0, 160)}`);
    const ack = JSON.stringify(acpA.json || {}).toLowerCase();
    assert(!["email", "token", "inviteid", "userid", "exists", "delivery", "provider", "reason"]
      .some((field) => ack.includes(`"${field}"`)),
      "ACP acknowledgement contains no token, identifiers, account state, or delivery outcome",
      ack);
    const replayA = await callAcpInvite(EMAIL_A);
    assert([200, 202].includes(replayA.status) &&
      JSON.stringify(replayA.json) === JSON.stringify(acpA.json),
      "repeated pending invitation returns the identical generic acknowledgement",
      `HTTP ${replayA.status}: ${JSON.stringify(replayA.json).slice(0, 160)}`);
    const pendingA = await q(
      `SELECT token, email, count(*) OVER ()::int AS count
         FROM invites
        WHERE lower(btrim(email)) = $1 AND status = 'pending'`,
      [EMAIL_A],
    );
    assert(pendingA.rows.length === 1 && pendingA.rows[0].email === EMAIL_A &&
      pendingA.rows[0].count === 1,
      "ACP normalized A's email and reused one pending invite",
      JSON.stringify(pendingA.rows));
    tokens.A = pendingA.rows[0]?.token;

    const adminOutcome = await admin.api(
      "GET",
      `/api/admin/acp-invitations?email=${encodeURIComponent(EMAIL_A)}`,
    );
    assert(adminOutcome.status === 200 && /sent|failed|throttled/.test(JSON.stringify(adminOutcome.json)),
      "admin-only ACP view surfaces sent/failed/throttled outcome",
      `HTTP ${adminOutcome.status}: ${JSON.stringify(adminOutcome.json).slice(0, 200)}`);
    const anonymousOutcome = await fetch(
      `${BASE_URL}/api/admin/acp-invitations?email=${encodeURIComponent(EMAIL_A)}`,
    );
    assert([401, 403].includes(anonymousOutcome.status),
      "anonymous caller cannot inspect ACP email outcome",
      `HTTP ${anonymousOutcome.status}`);

    const invB = await admin.api("POST", "/api/admin/invites", {
      email: EMAIL_B, role: "user", sendEmail: false,
    });
    assert(invB.status === 201 && typeof invB.json?.token === "string",
      `admin control invite created for user B (${EMAIL_B})`,
      `HTTP ${invB.status}: ${JSON.stringify(invB.json).slice(0, 200)}`);
    tokens.B = invB.json?.token;

    // Clerk mode: the public acceptance route needs a verified Clerk session,
    // which a script cannot obtain. It must refuse the retired password body
    // (410) and an anonymous call (401) without touching the invitation.
    const legacyAccept = await userA.api("POST", "/api/invites/accept", {
      token: tokens.A, password: PASSWORD, name: `E2E ${RUN_TAG} A`,
    });
    assert(legacyAccept.status === 410 && legacyAccept.json?.code === "legacy_login_retired",
      "password-based invite acceptance is retired (410 legacy_login_retired)",
      `HTTP ${legacyAccept.status}: ${JSON.stringify(legacyAccept.json).slice(0, 200)}`);
    const anonymousAccept = await userA.api("POST", "/api/invites/accept", { token: tokens.A });
    assert(anonymousAccept.status === 401 && anonymousAccept.json?.code === "no_clerk_session",
      "invite acceptance without a verified sign-in is refused (401 no_clerk_session)",
      `HTTP ${anonymousAccept.status}: ${JSON.stringify(anonymousAccept.json).slice(0, 200)}`);
    const stillPending = await q(`SELECT status FROM invites WHERE token = $1`, [tokens.A]);
    assert(stillPending.rows[0]?.status === "pending",
      "refused acceptance attempts leave the invitation pending");

    // Development-only acceptance through the dev test-login fixture runs the
    // same transactional admission as a verified sign-in (the invitation is the
    // authority; the email comes from the invitation, not the caller).
    const acceptInvite = (session, token, name) =>
      session.api("POST", "/api/dev/test-login", { inviteToken: token, name });
    const competingUserA = makeSession();
    const acceptanceAttempts = await Promise.all(
      [userA, competingUserA].map(async (session) => ({
        session,
        result: await acceptInvite(session, tokens.A, `E2E ${RUN_TAG} A`),
      })),
    );
    const acceptedAttempt = acceptanceAttempts.find(({ result }) => result.status === 201);
    const rejectedAttempt = acceptanceAttempts.find(({ result }) => result.status === 409);
    assert(Boolean(acceptedAttempt) && Boolean(rejectedAttempt),
      "concurrent invite acceptance has one winner and one safe conflict",
      JSON.stringify(acceptanceAttempts.map(({ result }) => ({ status: result.status, json: result.json }))));
    if (!acceptedAttempt) throw new Error("no invite acceptance attempt succeeded");
    userA = acceptedAttempt.session;
    const accA = acceptedAttempt.result;
    assert(accA.status === 201 && accA.json?.email === EMAIL_A,
      "user A accepted invite (account created, session established)",
      `HTTP ${accA.status}: ${JSON.stringify(accA.json).slice(0, 200)}`);
    assert(accA.json?.returnTo === "/me",
      "invite acceptance defaults to the subscriber portal (/me)",
      JSON.stringify(accA.json));
    userIdA = accA.json?.id;
    const identityA = await q(
      `SELECT linked_via FROM auth_identities WHERE user_id = $1 AND revoked_at IS NULL`, [userIdA],
    );
    assert(identityA.rows.length === 1 && identityA.rows[0].linked_via === "invite",
      "exactly one sign-in identity was bound for user A (linked via the invitation)",
      JSON.stringify(identityA.rows));
    const passwordA = await q(`SELECT password_hash FROM users WHERE id = $1`, [userIdA]);
    assert(passwordA.rows[0] && passwordA.rows[0].password_hash == null,
      "no password is ever assigned to an invited account");

    const accB = await acceptInvite(userB, tokens.B, `E2E ${RUN_TAG} B`);
    assert(accB.status === 201 && accB.json?.email === EMAIL_B,
      "user B accepted invite (account created, session established)",
      `HTTP ${accB.status}: ${JSON.stringify(accB.json).slice(0, 200)}`);
    assert(accB.json?.returnTo === "/me",
      "invite acceptance lands user B in the subscriber portal (/me)",
      JSON.stringify(accB.json));
    userIdB = accB.json?.id;
    if (!userIdA || !userIdB) throw new Error("invite acceptance did not yield user ids");

    const meA = await userA.api("GET", "/api/auth/user");
    assert(meA.status === 200 && meA.json?.id === userIdA, "user A session resolves to user A");

    // =====================================================================
    // [2] Subscribe to GLOBAL PAYG + activate the subscription (user A)
    // =====================================================================
    console.log("\n[2] Subscribe to GLOBAL PAYG + activate");
    const planRow = await q(
      `SELECT id, name FROM plans WHERE UPPER(name) = 'GLOBAL PAYG' ORDER BY created_at LIMIT 1`,
    );
    if (!planRow.rows.length) throw new Error("GLOBAL PAYG plan not found in catalog");
    const planId = planRow.rows[0].id;
    ok(`catalog has GLOBAL PAYG plan (${planId})`);

    const subRes = await userA.api("POST", "/api/v1/me/subscriptions", { planId });
    assert(subRes.status === 201, "user A subscribed to GLOBAL PAYG (201)",
      `HTTP ${subRes.status}: ${JSON.stringify(subRes.json).slice(0, 200)}`);
    const subId = subRes.json?.id;
    if (!subId) throw new Error("subscribe returned no subscription id");

    const actRes = await userA.api("POST", `/api/v1/me/subscriptions/${subId}/activate`, {});
    assert(actRes.status === 200, "user A activated the subscription (200)",
      `HTTP ${actRes.status}: ${JSON.stringify(actRes.json).slice(0, 300)}`);
    // OXIO plan attach outcome must be surfaced and must never silently fail:
    // in an environment without a verified OXIO mapping it reports "skipped";
    // with a line + verified mapping it reports attached/already_attached/pending.
    const oxioOutcome = actRes.json?.oxioPlan?.outcome;
    assert(["attached", "already_attached", "pending", "skipped"].includes(oxioOutcome),
      `activation surfaced the OXIO plan-attach outcome (${oxioOutcome})`,
      JSON.stringify(actRes.json?.oxioPlan));
    const subRead = await userA.api("GET", `/api/v1/me/subscriptions/${subId}`);
    assert(subRead.status === 200 && subRead.json?.status === "active",
      "subscription reads back as active for user A");

    // =====================================================================
    // [3] Simulated eSIM/line material for user A (no real OXIO calls)
    // =====================================================================
    console.log("\n[3] eSIM / line reveal (simulated line rows)");
    // Users A/B use .local emails, so server-side OXIO end-user provisioning
    // skipped them (fail-closed guard in oxio-provisioning). Confirm no real
    // end-user was minted before we install the simulated identifiers.
    const provCheck = await q(
      `SELECT id, oxio_end_user_id FROM users WHERE id = ANY($1)`, [[userIdA, userIdB]]);
    assert(provCheck.rows.every((r) => !r.oxio_end_user_id),
      "no real OXIO end-user was provisioned for the test accounts",
      JSON.stringify(provCheck.rows));
    await q(`UPDATE users SET oxio_end_user_id = $2, esim_requested_at = NOW() WHERE id = $1`,
      [userIdA, `${RUN_TAG}-enduser-a`]);
    for (const env of ["staging", "production"]) {
      const lineId = `${RUN_TAG}-line-${env}`;
      fakeLineIds.push(lineId);
      await q(
        `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, oxio_environment,
                                 country_code, status, iccid, activation_code, phone_number, subscription_id)
         VALUES ($1, $2, $3, $4, 'US', 'ACTIVATED', $5, $6, '+15550100999', $7)`,
        [userIdA, `${RUN_TAG}-enduser-a`, lineId, env,
         `8901${Date.now()}`, `LPA:1$test.example$${RUN_TAG}`, subId],
      );
    }
    const esimA = await userA.api("GET", `/api/v1/me/subscriptions/${subId}/esim-activation`);
    assert(esimA.status === 200 && esimA.json?.requested === true &&
      typeof esimA.json?.activationCode === "string",
      "user A reveals a real eSIM activation payload (requested + activation code)",
      `HTTP ${esimA.status}: ${JSON.stringify(esimA.json).slice(0, 250)}`);
    // The payload prefers a configured demo reference line; when no reference
    // line is configured it must surface A's simulated line material.
    const usedRefLine = !JSON.stringify(esimA.json).includes(RUN_TAG);
    ok(`payload source: ${usedRefLine ? "configured demo reference line" : "A's simulated line"}`);
    const lineA = await userA.api("GET", "/api/v1/me/line/esim-activation");
    assert(lineA.status === 200 && lineA.json?.requested === true &&
      typeof lineA.json?.activationCode === "string",
      "user A line-scoped eSIM reveal returns activation material",
      `HTTP ${lineA.status}: ${JSON.stringify(lineA.json).slice(0, 200)}`);

    // =====================================================================
    // [4] ISOLATION — user B must see NONE of user A's data or events
    // =====================================================================
    console.log("\n[4] Isolation: user B cannot see user A's data/events");

    const listB = await userB.api("GET", "/api/v1/me/subscriptions");
    assert(listB.status === 200 && Array.isArray(listB.json) &&
      !listB.json.some((s) => s.id === subId),
      "B's subscription list does not contain A's subscription");

    for (const [label, path] of [
      ["subscription detail", `/api/v1/me/subscriptions/${subId}`],
      ["subscription snapshots", `/api/v1/me/subscriptions/${subId}/snapshots`],
      ["eSIM activation payload", `/api/v1/me/subscriptions/${subId}/esim-activation`],
    ]) {
      const r = await userB.api("GET", path);
      assert(r.status === 404, `B gets 404 for A's ${label}`,
        `HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 150)}`);
    }
    for (const [label, path] of [
      ["change-plan", `/api/v1/me/subscriptions/${subId}/change-plan`],
      ["cancel", `/api/v1/me/subscriptions/${subId}/cancel`],
    ]) {
      const r = await userB.api("POST", path, { planId });
      assert(r.status === 404, `B cannot ${label} A's subscription (404)`,
        `HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 150)}`);
    }

    const lineB = await userB.api("GET", "/api/v1/me/line/esim-activation");
    const lineBStr = JSON.stringify(lineB.json || {});
    assert(lineB.status === 200 &&
      !lineBStr.includes(RUN_TAG) && !lineBStr.includes("+15550100999"),
      "B's line eSIM reveal (200) contains none of A's line material",
      `HTTP ${lineB.status}: ${lineBStr.slice(0, 200)}`);

    // Notifications: A sees own subscription/plan events; B sees nothing of A's.
    const notifA = await userA.api("GET", "/api/notifications");
    const notifAStr = JSON.stringify(notifA.json || []);
    assert(notifA.status === 200 &&
      Array.isArray(notifA.json) &&
      notifA.json.some((n) => JSON.stringify(n).includes(`"subscriptionId":${subId}`) ||
        /subscription/i.test(`${n.title} ${n.message}`)),
      "A's notifications include their own subscription events",
      notifAStr.slice(0, 300));
    const notifB = await userB.api("GET", "/api/notifications");
    const notifBStr = JSON.stringify(notifB.json || []);
    assert(notifB.status === 200 &&
      !notifBStr.includes(`"subscriptionId":${subId}`) &&
      !notifBStr.includes(EMAIL_A) &&
      !notifBStr.includes(RUN_TAG),
      "B's notifications contain nothing about A's subscription/plan/eSIM",
      notifBStr.slice(0, 300));

    // OXIO self-service action history is per-user.
    const histB = await userB.api("GET", "/api/v1/me/oxio/history");
    const histBStr = JSON.stringify(histB.json || {});
    assert(histB.status === 200 &&
      !histBStr.includes(RUN_TAG) && !histBStr.includes(userIdA),
      "B's OXIO action history (200) is empty of A's events",
      `HTTP ${histB.status}: ${histBStr.slice(0, 200)}`);

    // DB-level: every notification referencing A's subscription targets only
    // user A or operational staff (owner/admin) — never a peer user like B.
    const notifRows = await q(
      `SELECT n.user_id, u.role FROM notifications n
       JOIN users u ON u.id = n.user_id
       WHERE n.metadata::text LIKE $1 OR n.metadata::text LIKE $2`,
      [`%"subscriptionId":${subId}%`, `%"subscriptionId": ${subId}%`],
    );
    const badTargets = notifRows.rows.filter(
      (r) => r.user_id !== userIdA && !["owner", "admin"].includes(r.role),
    );
    assert(badTargets.length === 0,
      `DB: all ${notifRows.rows.length} notification(s) about A's subscription target A or operational staff only`,
      JSON.stringify(badTargets));

    // Session cross-check: B's own profile really is B (sanity that the two
    // cookie jars never bled into each other, which would void the test).
    const meB = await userB.api("GET", "/api/auth/user");
    assert(meB.status === 200 && meB.json?.id === userIdB,
      "user B session still resolves to user B (cookie jars independent)");
  } catch (err) {
    fail("unexpected error", err.stack || err.message);
  } finally {
    // ---- Cleanup: remove every artifact of this run, then prove it ----
    try {
      if (acpKeyId) {
        await q(`DELETE FROM acp_invitation_requests WHERE acp_api_key_id = $1`, [acpKeyId]);
        await admin.api("DELETE", `/api/admin/acp-keys/${acpKeyId}`);
        acpKeyId = null;
      }
      for (const environment of ["staging", "production"]) {
        const previous = invitationPolicyBackups.find((row) => row.environment === environment);
        if (previous) {
          await admin.api("PUT", `/api/admin/acp-activation/invitation-policy/${environment}`, {
            enabled: previous.enabled, organizationId: previous.organization_id, brandId: previous.brand_id,
            expiresInHours: previous.expires_in_hours, perKeyHourlyCap: previous.per_key_hourly_cap,
            perKeyDailyCap: previous.per_key_daily_cap,
          });
        } else {
          await q(`DELETE FROM acp_invitation_policies WHERE environment = $1`, [environment]);
        }
      }
      if (fakeLineIds.length) {
        await q(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [fakeLineIds]);
      }
      const testUserIds = [userIdA, userIdB].filter(Boolean);
      if (testUserIds.length) {
        const subs = await q(
          `SELECT id FROM user_subscriptions WHERE user_id = ANY($1)`, [testUserIds]);
        const subIds = subs.rows.map((r) => r.id);
        if (subIds.length) {
          await q(`DELETE FROM subscription_events WHERE subscription_id = ANY($1::int[])`, [subIds]);
        }
        await q(`DELETE FROM orders WHERE user_id = ANY($1)`, [testUserIds]);
        await q(`DELETE FROM user_subscriptions WHERE user_id = ANY($1)`, [testUserIds]);
        await q(`DELETE FROM notifications WHERE user_id = ANY($1)`, [testUserIds]);
      }
      // Notifications ABOUT this run delivered to other users (e.g. the
      // inviter's "invite accepted" notice) reference the test emails.
      await q(`DELETE FROM notifications WHERE message LIKE $1 OR metadata::text LIKE $1`,
        [`%${RUN_TAG}%`]);
      await q(`DELETE FROM invites WHERE email LIKE $1`, [`${RUN_TAG}%`]);
      if (testUserIds.length) {
        await q(`DELETE FROM users WHERE id = ANY($1)`, [testUserIds]);
      }
      const residue = await q(
        `SELECT
           (SELECT COUNT(*)::int FROM users WHERE email LIKE $1) AS users,
           (SELECT COUNT(*)::int FROM invites WHERE email LIKE $1) AS invites,
           (SELECT COUNT(*)::int FROM oxio_lines WHERE line_id LIKE $1) AS lines,
           (SELECT COUNT(*)::int FROM notifications WHERE message LIKE $2 OR metadata::text LIKE $2) AS notifs`,
        [`${RUN_TAG}%`, `%${RUN_TAG}%`],
      );
      const rr = residue.rows[0];
      assert(rr.users === 0 && rr.invites === 0 && rr.lines === 0 && rr.notifs === 0,
        "cleanup left zero test residue (users, invites, lines, notifications)",
        JSON.stringify(rr));
    } catch (e) {
      fail("cleanup", e.stack || e.message);
    }
    try { await q(`SELECT pg_advisory_unlock(662001)`); } catch { /* pool.end releases */ }
    await pool.end();
  }

  if (failures > 0) {
    console.error(`\ne2e-invite-activation-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("\ne2e-invite-activation-check: PASS — invite→subscribe→activate→eSIM flow works and events are strictly per-user.");
}

main().catch((err) => {
  console.error("e2e-invite-activation-check: fatal error:", err);
  process.exit(1);
});
