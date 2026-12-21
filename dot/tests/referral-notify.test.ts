import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

// =============================================================================
// Task #683 — Confirm referrer notifications fire on every sign-up path.
//
// Task #679 added notifyReferrerOfAcceptedInvite (server/referral.ts). Since
// the move to managed Clerk sign-in there is exactly ONE acceptance path for
// browser users: a verified identity is bound to a local account by
// linkVerifiedIdentity (server/clerk-auth.ts), which consumes the pending
// invitation for that verified email (existing account or brand-new account).
// POST /api/invites/accept is a thin token-addressed wrapper over the same
// function that requires a live Clerk session.
//
// Coverage here:
//   - Helper level (DB-backed): the notification row is created with the
//     right category/title/icon and metadata.redirectUrl=/me/settings, and
//     NO row is created when invited_by_user_id is null/undefined.
//   - Binding branches (behavioral): both the existing-account and new-account
//     branches of linkVerifiedIdentity invoke the helper with the invite's
//     invited_by_user_id, driven with a fabricated verified profile against
//     real DB rows under a test-only issuer.
//   - End-to-end gate: POST /api/invites/accept without a Clerk session is
//     refused (401) and a legacy password body is refused (410) — nothing is
//     created and nobody is notified (requires the dev server).
// =============================================================================

import { notifyReferrerOfAcceptedInvite, getReferralSummary } from "../server/referral";
import { linkVerifiedIdentity } from "../server/clerk-auth";
import { sessionPool } from "@shared/db";

const TEST_EMAIL_DOMAIN = "referral-notify-683.example.com";
const testEmail = (tag: string) => `${tag}-${Date.now()}@${TEST_EMAIL_DOMAIN}`;

async function fetchNotifications(userId: string) {
  // neon-http misparses booleans/timestamps client-side; the raw pg pool
  // (sessionPool) reads everything faithfully.
  const r = await sessionPool.query(
    `SELECT category, title, message, icon, metadata
     FROM notifications
     WHERE user_id = $1 AND title = 'Your invite was accepted'
     ORDER BY created_at DESC`,
    [userId],
  );
  return r.rows;
}

describe("notifyReferrerOfAcceptedInvite (helper, DB-backed)", () => {
  let referrerId: string | null = null;

  before(async () => {
    const r = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Notify Referrer', 'user') RETURNING id`,
      [testEmail("referrer")],
    );
    referrerId = r.rows[0].id;
  });

  after(async () => {
    if (referrerId) {
      await sessionPool.query(`DELETE FROM notifications WHERE user_id = $1`, [referrerId]);
      await sessionPool.query(`DELETE FROM users WHERE id = $1`, [referrerId]);
    }
  });

  it("creates an account_profile notification with the /me/settings deep link", async () => {
    await notifyReferrerOfAcceptedInvite(referrerId!, "Fran Friend");
    const rows = await fetchNotifications(referrerId!);
    assert.equal(rows.length, 1);
    const n = rows[0];
    assert.equal(n.category, "account_profile");
    assert.equal(n.icon, "UserCheck");
    assert.ok(String(n.message).includes("Fran Friend"), n.message);
    assert.equal(n.metadata?.redirectUrl, "/me/settings");
  });

  it("does nothing when invited_by_user_id is null or undefined", async () => {
    const beforeCount = (await fetchNotifications(referrerId!)).length;
    await notifyReferrerOfAcceptedInvite(null, "Nobody");
    await notifyReferrerOfAcceptedInvite(undefined, "Nobody");
    // Also assert no orphan rows were created platform-wide for this title +
    // name (a null recipient must be a no-op, not a misdirected insert).
    const orphan = await sessionPool.query(
      `SELECT count(*)::text AS n FROM notifications
       WHERE title = 'Your invite was accepted' AND message LIKE 'Nobody%'`,
    );
    assert.equal(orphan.rows[0].n, "0");
    assert.equal((await fetchNotifications(referrerId!)).length, beforeCount);
  });

  it("swallows delivery failures (never breaks a sign-in path)", async () => {
    // Non-existent user id → notifyUser logs and returns; must not throw.
    await assert.doesNotReject(
      notifyReferrerOfAcceptedInvite("00000000-0000-0000-0000-000000000000", "Ghost"),
    );
  });
});

describe("Identity binding branches (behavioral, via linkVerifiedIdentity)", () => {
  // The identity-provider handshake can't run in an automated test, but the
  // entire post-verification behavior CAN: linkVerifiedIdentity takes the
  // verified profile, so we drive it directly against real DB rows. A
  // test-only issuer keeps these bindings out of the real environment map.
  const TEST_ISSUER = `https://referral-notify-683-${Date.now()}.test.invalid`;
  let referrerId: string | null = null;
  const existingEmail = testEmail("oauth-existing").toLowerCase();
  const newEmail = testEmail("oauth-new").toLowerCase();

  const profileFor = (email: string, name: string) => ({
    clerkUserId: `user_test_${Math.random().toString(36).slice(2)}`,
    email,
    firstName: name.split(" ")[0],
    lastName: name.split(" ").slice(1).join(" ") || null,
    imageUrl: null,
  });

  const runVerify = async (profile: ReturnType<typeof profileFor>) => {
    try {
      const result = await linkVerifiedIdentity(profile, { issuer: TEST_ISSUER });
      const u = await sessionPool.query(`SELECT id, email FROM users WHERE id=$1`, [result.userId]);
      return { err: null as any, user: u.rows[0], info: result };
    } catch (err) {
      return { err, user: null as any, info: null as any };
    }
  };

  before(async () => {
    const r = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'OAuth Referrer', 'user') RETURNING id`,
      [testEmail("oauth-referrer")],
    );
    referrerId = r.rows[0].id;
  });

  after(async () => {
    await sessionPool.query(
      `DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
      [`%@${TEST_EMAIL_DOMAIN}`],
    );
    await sessionPool.query(`DELETE FROM invites WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
    // auth_identities rows cascade with the users below.
    await sessionPool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
  });

  it("EXISTING-user branch: accepting a referred pending invite notifies the referrer", async () => {
    await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Existing OAuth User', 'user')`,
      [existingEmail],
    );
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, invited_by_user_id, expires_at)
       VALUES ($1, 'user', 'pending', $2, $3, now() + interval '1 day')`,
      [existingEmail, `t683-oauth-e-${Date.now()}`, referrerId],
    );

    const { err, user, info } = await runVerify(profileFor(existingEmail, "Existing OAuth User"));
    assert.equal(err, null);
    assert.ok(user, "existing user must sign in successfully");
    assert.equal(String(user.email).toLowerCase(), existingEmail);
    assert.equal(info.via, "invite");

    const inv = await sessionPool.query(
      `SELECT status::text AS status FROM invites WHERE lower(email) = $1`,
      [existingEmail],
    );
    assert.equal(inv.rows[0].status, "accepted");

    const rows = await fetchNotifications(referrerId!);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].metadata?.redirectUrl, "/me/settings");
    assert.ok(String(rows[0].message).includes("Existing OAuth User"), rows[0].message);
  });

  it("NEW-user branch: account creation from a referred invite notifies the referrer", async () => {
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, invited_by_user_id, expires_at)
       VALUES ($1, 'user', 'pending', $2, $3, now() + interval '1 day')`,
      [newEmail, `t683-oauth-n-${Date.now()}`, referrerId],
    );

    const { err, user, info } = await runVerify(profileFor(newEmail, "Brand New OAuth User"));
    assert.equal(err, null);
    assert.ok(user, "new user must be created and signed in");
    assert.equal(String(user.email).toLowerCase(), newEmail);
    assert.equal(info.via, "invite");

    const inv = await sessionPool.query(
      `SELECT status::text AS status FROM invites WHERE lower(email) = $1`,
      [newEmail],
    );
    assert.equal(inv.rows[0].status, "accepted");

    // The referrer now has TWO notifications (one per branch), and the newest
    // one names the new user.
    const rows = await fetchNotifications(referrerId!);
    assert.equal(rows.length, 2);
    assert.ok(rows.some((r) => String(r.message).includes("Brand New OAuth User")));
    for (const r of rows) assert.equal(r.metadata?.redirectUrl, "/me/settings");
  });

  it("no referrer on the invite → sign-in works and NO notification is created", async () => {
    const plainEmail = testEmail("oauth-plain").toLowerCase();
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, invited_by_user_id, expires_at)
       VALUES ($1, 'user', 'pending', $2, NULL, now() + interval '1 day')`,
      [plainEmail, `t683-oauth-p-${Date.now()}`],
    );
    const { err, user } = await runVerify(profileFor(plainEmail, "Plain OAuth User"));
    assert.equal(err, null);
    assert.ok(user);
    const orphan = await sessionPool.query(
      `SELECT count(*)::text AS n FROM notifications
       WHERE title = 'Your invite was accepted' AND message LIKE 'Plain OAuth User%'`,
    );
    assert.equal(orphan.rows[0].n, "0");
  });
});

describe("getReferralSummary — dedupes invites per email (Task #711)", () => {
  // Task #710 made the summary dedupe by LOWER(email), latest invite wins,
  // with pending/accepted/total counted over the deduped set. This suite
  // seeds duplicate invites (mixed case, different statuses/dates) and locks
  // that behavior in so a query change can't silently reintroduce dupes.
  let referrerId: string | null = null;
  let otherReferrerId: string | null = null;
  const dupBase = `dup-${Date.now()}@${TEST_EMAIL_DOMAIN}`; // canonical lowercase
  const soloEmail = testEmail("solo").toLowerCase();
  const otherEmail = testEmail("other-ref").toLowerCase();

  async function seedInvite(
    email: string,
    status: string,
    createdAgo: string, // e.g. '3 days'
    invitedBy: string,
  ) {
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, invited_by_user_id, expires_at, created_at)
       VALUES ($1, 'user', $2, $3, $4, now() + interval '1 day', now() - $5::interval)`,
      [email, status, `t711-${Math.random().toString(36).slice(2)}-${Date.now()}`, invitedBy, createdAgo],
    );
  }

  before(async () => {
    const r1 = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Dedupe Referrer', 'user') RETURNING id`,
      [testEmail("dedupe-referrer")],
    );
    referrerId = r1.rows[0].id;
    const r2 = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Other Referrer', 'user') RETURNING id`,
      [testEmail("other-referrer")],
    );
    otherReferrerId = r2.rows[0].id;

    // Same address invited 3 times with mixed casing, different statuses and
    // dates. Latest (1 day ago) is 'accepted' — that one must win.
    await seedInvite(dupBase, "pending", "5 days", referrerId!);
    await seedInvite(dupBase.toUpperCase(), "expired", "3 days", referrerId!);
    await seedInvite(
      dupBase.replace(/^d/, "D"), // "Dup-..." — third casing variant
      "accepted",
      "1 day",
      referrerId!,
    );
    // A second, unrelated email with a single pending invite.
    await seedInvite(soloEmail, "pending", "2 days", referrerId!);
    // Another referrer's invite to the SAME duplicated address must not leak
    // into (or collapse with) this referrer's summary. Status 'expired' —
    // uniq_invites_pending_email allows only ONE pending invite per email
    // platform-wide, and the referrer above already holds it.
    await seedInvite(dupBase, "expired", "1 hour", otherReferrerId!);
  });

  after(async () => {
    await sessionPool.query(`DELETE FROM invites WHERE email ILIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
    await sessionPool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
  });

  it("returns one row per email (case-insensitive), latest status wins", async () => {
    const summary = await getReferralSummary(referrerId!);
    assert.equal(summary.invites.length, 2, JSON.stringify(summary.invites));

    const byEmail = new Map(
      summary.invites.map((i) => [i.email.toLowerCase(), i]),
    );
    assert.equal(byEmail.size, 2, "emails must be unique case-insensitively");

    const dup = byEmail.get(dupBase.toLowerCase());
    assert.ok(dup, "deduped email must appear exactly once");
    assert.equal(dup!.status, "accepted", "latest invite's status must win");
    assert.ok(dup!.createdAt, "createdAt must be present (cast to text in SQL)");

    const solo = byEmail.get(soloEmail);
    assert.ok(solo, "unrelated email must still appear");
    assert.equal(solo!.status, "pending");
  });

  it("counts match the deduped list, not the raw invite rows", async () => {
    const summary = await getReferralSummary(referrerId!);
    // Raw rows for this referrer: 4. Deduped: 2 (1 accepted + 1 pending).
    assert.equal(summary.total, 2);
    assert.equal(summary.accepted, 1);
    assert.equal(summary.pending, 1);
    // Counts agree with the returned list.
    assert.equal(summary.total, summary.invites.length);
    assert.equal(
      summary.pending,
      summary.invites.filter((i) => i.status === "pending").length,
    );
    assert.equal(
      summary.accepted,
      summary.invites.filter((i) => i.status === "accepted").length,
    );
  });

  it("does not mix invites across referrers", async () => {
    const other = await getReferralSummary(otherReferrerId!);
    assert.equal(other.invites.length, 1);
    assert.equal(other.invites[0].email.toLowerCase(), dupBase.toLowerCase());
    assert.equal(other.invites[0].status, "expired");
    assert.equal(other.total, 1);
    assert.equal(other.pending, 0);
    assert.equal(other.accepted, 0);
  });
});

describe("POST /api/invites/accept — admission gate (end-to-end)", () => {
  const BASE = process.env.REFERRAL_TEST_BASE || "http://localhost:5000";
  let referrerId: string | null = null;
  const friendEmail = testEmail("e2e-friend").toLowerCase();

  before(async () => {
    // These are the task's core end-to-end assertions — if the app server is
    // not reachable the suite must FAIL, not silently skip.
    try {
      const res = await fetch(`${BASE}/api/auth/user`, { signal: AbortSignal.timeout(5000) });
      assert.ok(res.status > 0);
    } catch (e) {
      throw new Error(
        `App server unreachable at ${BASE} — start it (npm run dev / Start application workflow) before running this suite. (${e})`,
      );
    }
    const r = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'E2E Referrer', 'user') RETURNING id`,
      [testEmail("e2e-referrer")],
    );
    referrerId = r.rows[0].id;
  });

  after(async () => {
    await sessionPool.query(
      `DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
      [`%@${TEST_EMAIL_DOMAIN}`],
    );
    await sessionPool.query(`DELETE FROM invites WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
    await sessionPool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
  });

  async function mintInvite(email: string, invitedBy: string | null): Promise<string> {
    const token = `t683-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, invited_by_user_id, expires_at)
       VALUES ($1, 'user', 'pending', $2, $3, now() + interval '1 day')`,
      [email, token, invitedBy],
    );
    return token;
  }

  it("without a verified sign-in session the invite is NOT consumed and nobody is notified (401)", async () => {
    const token = await mintInvite(friendEmail, referrerId);
    const res = await fetch(`${BASE}/api/invites/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, name: "E2E Friend" }),
    });
    assert.equal(res.status, 401, await res.text());

    const inv = await sessionPool.query(
      `SELECT status::text AS status, accepted_by_user_id FROM invites WHERE token = $1`,
      [token],
    );
    assert.equal(inv.rows[0].status, "pending");
    assert.equal(inv.rows[0].accepted_by_user_id, null);
    assert.equal((await fetchNotifications(referrerId!)).length, 0);
    const created = await sessionPool.query(`SELECT 1 FROM users WHERE lower(email)=$1`, [friendEmail]);
    assert.equal(created.rows.length, 0, "no account may be created without a verified identity");
  });

  it("a legacy password body is refused explicitly (410), never silently accepted", async () => {
    const token = await mintInvite(testEmail("e2e-legacy").toLowerCase(), null);
    const res = await fetch(`${BASE}/api/invites/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password: "s3cure-pass-683", name: "Legacy Friend" }),
    });
    const text = await res.text();
    assert.equal(res.status, 410, text);
    const body = JSON.parse(text);
    assert.equal(body.code, "legacy_login_retired");
    const inv = await sessionPool.query(`SELECT status::text AS status FROM invites WHERE token = $1`, [token]);
    assert.equal(inv.rows[0].status, "pending");
  });
});
