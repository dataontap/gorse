// Validation: invitation acceptance through the Clerk identity bridge, over HTTP.
//
// Drives the running development server with REAL Clerk identities created in
// the Development identity store through the Backend API (users + sessions),
// so /api/auth/link is exercised exactly as the browser bridge calls it — the
// managed Express middleware verifies the session token, the bridge resolves
// the durable local binding, and application admission rules decide.
//
// Locks in:
//   [A] an ALREADY-LINKED account accepting a BrandAdmin invitation link gets
//       the brand grant on ITS OWN account (one request, role flips, invite
//       consumed once, replay refused, workspace reachable)
//   [B] two Clerk subjects for one local user: a different Clerk account that
//       now carries the invited email cannot push the brand grant onto the
//       bound account — refused BEFORE anything is written (role, grant,
//       invitation, bindings and audit all unchanged), and cannot claim the
//       account without the token either
//   [C] a cohort first sign-in that carries an invitation token is admitted
//       AND has the invitation applied in the same request
//
// Only development data is touched: Clerk Development users (deleted at the
// end) and rows under a unique @example.com run domain in the dev database.
// No carrier call, no production access.
//
// Run (dev server on :5000 with the managed Clerk keys): npx tsx scripts/check-clerk-invite-link.ts

import { randomUUID } from "node:crypto";
import { clerkClient } from "@clerk/express";
import { sessionPool } from "@shared/db";
import { clerkIssuer, enrolSigninCohort, isClerkConfigured } from "../server/clerk-auth";

const BASE = process.env.CHECK_BASE_URL || "http://localhost:5000";
const RUN = randomUUID().slice(0, 8);
const TAG = `clerk-invite-check-${RUN}`;
const email = (tag: string) => `${TAG}-${tag}@example.com`;
let failures = 0;

function check(name: string, ok: boolean, detail?: string) {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

if (!isClerkConfigured()) {
  console.log("clerk-invite-link-check: SKIPPED — managed Clerk keys are not configured in this environment.");
  process.exit(0);
}

const issuer = clerkIssuer();
const clerkUserIds: string[] = [];

async function clerkSession(addr: string, name: string): Promise<{ clerkUserId: string; bearer: string }> {
  const [firstName, lastName] = name.split(" ");
  const user: any = await clerkClient.users.createUser({ emailAddress: [addr], firstName, lastName, skipPasswordRequirement: true } as any);
  clerkUserIds.push(user.id);
  const session: any = await clerkClient.sessions.createSession({ userId: user.id });
  const token: any = await clerkClient.sessions.getToken(session.id);
  return { clerkUserId: user.id, bearer: `Bearer ${token.jwt}` };
}

async function api(path: string, bearer: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: bearer, "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function seedUser(addr: string, role: string) {
  const r = await sessionPool.query(`INSERT INTO users (email, name, role, enabled) VALUES ($1, $2, $3, true) RETURNING id`, [addr, `${TAG} ${role}`, role]);
  return r.rows[0].id as string;
}

async function brandInvite(addr: string, brandId: string, ownerId: string) {
  const token = `tkn-${TAG}-${randomUUID()}`;
  await sessionPool.query(
    `INSERT INTO invites (email, role, status, token, expires_at, brand_id, invited_by_user_id)
     VALUES ($1, 'brandadmin', 'pending', $2, now() + interval '1 day', $3, $4)`,
    [addr, token, brandId, ownerId],
  );
  return token;
}

async function snapshot(userId: string, token: string) {
  const u = await sessionPool.query(`SELECT role FROM users WHERE id=$1`, [userId]);
  const inv = await sessionPool.query(`SELECT status FROM invites WHERE token=$1`, [token]);
  const grant = await sessionPool.query(`SELECT brand_id FROM brand_admin_assignments WHERE user_id=$1`, [userId]);
  const idents = await sessionPool.query(
    `SELECT subject FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL ORDER BY subject`, [issuer, userId],
  );
  const audit = await sessionPool.query(`SELECT count(*)::int AS n FROM brand_workspace_audit WHERE target_user_id=$1`, [userId]);
  return JSON.stringify({
    role: u.rows[0]?.role ?? null,
    invite: inv.rows[0]?.status ?? null,
    brandId: grant.rows[0]?.brand_id ?? null,
    subjects: idents.rows.map((r) => r.subject),
    audit: audit.rows[0].n,
  });
}

async function main() {
  const ownerId = await seedUser(email("owner"), "owner");
  const org = await sessionPool.query(`INSERT INTO organizations (name, status) VALUES ($1, 'active') RETURNING id`, [`${TAG} org`]);
  const brand = await sessionPool.query(`INSERT INTO brands (name, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [`${TAG} brand`, org.rows[0].id]);
  const brandId = brand.rows[0].id as string;

  // ---------- [A] already-linked account accepts a BrandAdmin invitation ----------
  console.log("[A] linked account accepts a BrandAdmin invitation link");
  {
    const addr = email("linked");
    const localId = await seedUser(addr, "user");
    await enrolSigninCohort({ issuer, userId: localId, email: addr, enrolledBy: `script:${TAG}` });
    const { clerkUserId, bearer } = await clerkSession(addr, "Linked Person");

    const first = await api("/api/auth/link", bearer, { method: "POST", body: {} });
    check("cohort first sign-in is admitted (201 first_login)", first.status === 201 && first.json.via === "first_login" && first.json.id === localId, `${first.status} ${JSON.stringify(first.json)}`);
    const me = await api("/api/auth/user", bearer);
    check("linked account is a plain user before the invitation", me.status === 200 && me.json.role === "user", `${me.status} ${JSON.stringify(me.json)}`);

    const token = await brandInvite(addr, brandId, ownerId);
    const noToken = await api("/api/auth/link", bearer, { method: "POST", body: {} });
    check("without the token the pending invitation stays untouched", noToken.status === 200 && noToken.json.via === "existing" && !noToken.json.inviteAccepted, `${noToken.status} ${JSON.stringify(noToken.json)}`);
    check("invitation still pending", await snapshot(localId, token) === JSON.stringify({ role: "user", invite: "pending", brandId: null, subjects: [clerkUserId], audit: 0 }), await snapshot(localId, token));

    const accept = await api("/api/auth/link", bearer, { method: "POST", body: { inviteToken: token } });
    check("linked account accepts the invitation in one request (200, brand workspace)",
      accept.status === 200 && accept.json.inviteAccepted === true && accept.json.inviteRole === "brandadmin" && accept.json.role === "brandadmin" && accept.json.returnTo === "/brand-workspace",
      `${accept.status} ${JSON.stringify(accept.json)}`);
    const after = await snapshot(localId, token);
    check("grant, role, consumption and audit landed on the SAME account, binding unchanged",
      after === JSON.stringify({ role: "brandadmin", invite: "accepted", brandId, subjects: [clerkUserId], audit: 1 }), after);
    const replay = await api("/api/auth/link", bearer, { method: "POST", body: { inviteToken: token } });
    check("replaying the spent token is refused (409 invite_conflict)", replay.status === 409 && replay.json.code === "invite_conflict", `${replay.status} ${JSON.stringify(replay.json)}`);
    check("state unchanged after replay", await snapshot(localId, token) === after, await snapshot(localId, token));
    const me2 = await api("/api/auth/user", bearer);
    check("current-user now reports the brand workspace role", me2.status === 200 && me2.json.role === "brandadmin", `${me2.status} ${JSON.stringify(me2.json)}`);
    const ctx = await api("/api/brand-workspace/context", bearer);
    check("brand workspace context is reachable for the accepted brand", ctx.status === 200 && JSON.stringify(ctx.json).includes(brandId), `${ctx.status} ${JSON.stringify(ctx.json).slice(0, 200)}`);
    const users = await sessionPool.query(`SELECT count(*)::int AS n FROM users WHERE lower(email)=$1`, [addr]);
    check("no second local account was created", users.rows[0].n === 1, `count=${users.rows[0].n}`);
  }

  // ---------- [B] two Clerk subjects for one local user ----------
  console.log("[B] a different Clerk account carrying the invited email cannot take the grant");
  {
    const addr = email("two-subjects");
    const localId = await seedUser(addr, "user");
    await enrolSigninCohort({ issuer, userId: localId, email: addr, enrolledBy: `script:${TAG}` });
    const bound = await clerkSession(addr, "Bound Person");
    const claim = await api("/api/auth/link", bound.bearer, { method: "POST", body: {} });
    check("original Clerk account claims the local account", claim.status === 201 && claim.json.id === localId, `${claim.status} ${JSON.stringify(claim.json)}`);

    // The email moves to another Clerk account (old account deleted at the
    // provider; the local binding to its subject stays, as it must).
    await clerkClient.users.deleteUser(bound.clerkUserId);
    const intruder = await clerkSession(addr, "Second Account");
    const token = await brandInvite(addr, brandId, ownerId);
    const before = await snapshot(localId, token);
    check("baseline: bound to the original subject, invitation pending",
      before === JSON.stringify({ role: "user", invite: "pending", brandId: null, subjects: [bound.clerkUserId], audit: 0 }), before);

    const attempt = await api("/api/auth/link", intruder.bearer, { method: "POST", body: { inviteToken: token } });
    check("second subject + invitation token is refused (409 identity_conflict)", attempt.status === 409 && attempt.json.code === "identity_conflict", `${attempt.status} ${JSON.stringify(attempt.json)}`);
    check("nothing written: role, grant, invitation, bindings and audit unchanged", await snapshot(localId, token) === before, await snapshot(localId, token));
    const takeover = await api("/api/auth/link", intruder.bearer, { method: "POST", body: {} });
    check("second subject cannot claim the account without the token either", takeover.status >= 400 && takeover.status < 500, `${takeover.status} ${JSON.stringify(takeover.json)}`);
    const who = await api("/api/auth/user", intruder.bearer);
    check("second subject has no application account", who.status !== 200, `${who.status} ${JSON.stringify(who.json)}`);
    check("still unchanged after the takeover attempt", await snapshot(localId, token) === before, await snapshot(localId, token));
    const intruderIdentity = await sessionPool.query(`SELECT count(*)::int AS n FROM auth_identities WHERE issuer=$1 AND subject=$2`, [issuer, intruder.clerkUserId]);
    check("no binding was created for the second subject", intruderIdentity.rows[0].n === 0, `count=${intruderIdentity.rows[0].n}`);
  }

  // ---------- [C] cohort first sign-in carrying an invitation token ----------
  console.log("[C] cohort first sign-in with an invitation token applies it in the same request");
  {
    const addr = email("cohort-token");
    const localId = await seedUser(addr, "tester");
    await enrolSigninCohort({ issuer, userId: localId, email: addr, enrolledBy: `script:${TAG}` });
    const token = await brandInvite(addr, brandId, ownerId);
    const { clerkUserId, bearer } = await clerkSession(addr, "Cohort Person");
    const res = await api("/api/auth/link", bearer, { method: "POST", body: { inviteToken: token, returnTo: "/me" } });
    check("admitted as first_login with the invitation accepted (201)",
      res.status === 201 && res.json.via === "first_login" && res.json.id === localId && res.json.inviteAccepted === true && res.json.inviteRole === "brandadmin" && res.json.returnTo === "/brand-workspace",
      `${res.status} ${JSON.stringify(res.json)}`);
    const after = await snapshot(localId, token);
    check("existing local id kept; grant + consumption + single binding", after === JSON.stringify({ role: "brandadmin", invite: "accepted", brandId, subjects: [clerkUserId], audit: 1 }), after);
  }
}

async function cleanup() {
  for (const id of clerkUserIds) await clerkClient.users.deleteUser(id).catch(() => undefined);
  await sessionPool.query(`DELETE FROM invites WHERE lower(email) LIKE $1`, [`${TAG}-%@example.com`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM brand_workspace_audit WHERE brand_id IN (SELECT id FROM brands WHERE name LIKE $1)`, [`${TAG}%`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE lower(email) LIKE $1)`, [`${TAG}-%@example.com`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM users WHERE lower(email) LIKE $1`, [`${TAG}-%@example.com`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM brands WHERE name LIKE $1`, [`${TAG}%`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM organizations WHERE name LIKE $1`, [`${TAG}%`]).catch(() => undefined);
}

try {
  await main();
} catch (err) {
  check("check script completed", false, String((err as Error)?.stack || err));
} finally {
  await cleanup();
  await sessionPool.end().catch(() => undefined);
}

if (failures > 0) {
  console.log(`\nclerk-invite-link-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log("\nclerk-invite-link-check: PASS — linked-account acceptance, two-subject refusal and cohort+token admission locked in.");
// Imported server modules keep pools/timers open; exit explicitly so the
// validation runner is never left waiting on a finished check.
process.exit(0);
