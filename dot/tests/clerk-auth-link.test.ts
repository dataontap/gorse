// Managed Clerk identity binding — admission and mapping rules.
//
// linkVerifiedIdentity (server/clerk-auth.ts) is the ONLY place a verified
// identity-provider subject becomes a local application user. These tests
// drive it with fabricated verified profiles against real database rows under
// a test-only issuer, so nothing here touches the real environment mapping,
// the identity provider or any carrier API.
//
// Rules locked in:
//   * database email equality alone never grants access (not_eligible)
//   * explicit cohort enrolment lets exactly one verified identity claim an
//     enabled account; claims are idempotent and bound by subject afterwards
//   * disabled accounts, case-colliding accounts, withdrawn cohort entries and
//     revoked identities are refused
//   * invitations stay the admission authority for new people (expiry, email
//     match, one-time acceptance, role/org carried verbatim, no password)
//   * concurrent first logins / invite races resolve to exactly one binding
//   * an established mapping is never reassigned by a changed email
//   * cookie-authenticated writes are origin-checked

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { sessionPool } from "@shared/db";
import { CLERK_AUTH_DDL } from "../server/clerk-auth-ddl";
import { BRAND_WORKSPACE_DDL } from "../server/brand-workspace-access";
import { enrolConfiguredSigninRecovery } from "../server/clerk-signin-recovery";
import {
  linkVerifiedIdentity,
  verifiedEmailProfile,
  enrolSigninCohort,
  withdrawSigninCohort,
  revokeSigninAccess,
  getSigninAccessStatus,
  findActiveIdentity,
  requestOriginAllowed,
  LinkError,
} from "../server/clerk-auth";

const RUN = randomUUID().slice(0, 8);
const DOMAIN = `clerk-link-${RUN}.test.invalid`;
const ISSUER = `https://clerk-link-${RUN}.test.invalid`;
const email = (tag: string) => `${tag}@${DOMAIN}`;
const subject = () => `user_test_${randomUUID().replace(/-/g, "")}`;

function profile(addr: string, sub = subject(), name = "Test Person") {
  const [firstName, ...rest] = name.split(" ");
  return { clerkUserId: sub, email: addr.toLowerCase(), firstName, lastName: rest.join(" ") || null, imageUrl: null };
}

describe("temporary exact-account recovery", () => {
  const configFor = (userId: string, addr: string, role = "owner") => JSON.stringify({
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    accounts: [{ userId, email: addr, role }],
  });
  const recover = (userId: string, addr: string, config = configFor(userId, addr), issuer = ISSUER) =>
    enrolConfiguredSigninRecovery(sessionPool, {
      issuer, configuredIssuer: ISSUER, userId, verifiedEmail: addr, config,
    });

  it("enrolls exact existing accounts and preserves Owner and User roles through normal linking", async () => {
    for (const role of ["owner", "user"]) {
      const addr = email(`recovery-${role}`);
      const id = await seedUser(addr, { role });
      assert.equal(await recover(id, addr, configFor(id, addr, role)), true);
      const result = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
      assert.equal(result.userId, id);
      assert.equal(result.via, "first_login");
      const row = await sessionPool.query("SELECT role FROM users WHERE id=$1", [id]);
      assert.equal(row.rows[0].role, role);
      assert.equal(await recover(id, addr, configFor(id, addr, role)), false);
    }
  });

  it("refuses foreign issuers, wrong IDs/emails/roles, expiry, and disabled accounts", async () => {
    const addr = email("recovery-denials");
    const id = await seedUser(addr, { role: "owner" });
    assert.equal(await recover(id, addr, configFor(id, addr), `${ISSUER}/foreign`), false);
    assert.equal(await recover(id, addr, configFor(randomUUID(), addr)), false);
    assert.equal(await recover(id, addr, configFor(id, email("wrong"))), false);
    assert.equal(await recover(id, addr, configFor(id, addr, "user")), false);
    assert.equal(await recover(id, addr, JSON.stringify({
      expiresAt: "2000-01-01T00:00:00.000Z", accounts: [{ userId: id, email: addr, role: "owner" }],
    })), false);
    await sessionPool.query("UPDATE users SET enabled=false WHERE id=$1", [id]);
    assert.equal(await recover(id, addr), false);
  });

  it("never overrides withdrawn enrollment or revoked identity history", async () => {
    const addr = email("recovery-withdrawn");
    const id = await seedUser(addr, { role: "owner" });
    await enrolSigninCohort({ issuer: ISSUER, userId: id, email: addr, enrolledBy: "test" });
    await sessionPool.query("UPDATE auth_signin_cohort SET withdrawn_at=now() WHERE user_id=$1", [id]);
    assert.equal(await recover(id, addr), false);
    const other = email("recovery-revoked");
    const otherId = await seedUser(other, { role: "owner" });
    await sessionPool.query(
      `INSERT INTO auth_identities(provider, issuer, subject, user_id, linked_via, revoked_at)
       VALUES ('clerk',$1,$2,$3,'first_login',now())`, [ISSUER, subject(), otherId]);
    assert.equal(await recover(otherId, other), false);
  });

  it("does nothing without configuration and rejects malformed configuration", async () => {
    const base = { issuer: ISSUER, configuredIssuer: ISSUER, userId: randomUUID(), verifiedEmail: email("config") };
    assert.equal(await enrolConfiguredSigninRecovery(sessionPool, { ...base, config: undefined }), false);
    await assert.rejects(enrolConfiguredSigninRecovery(sessionPool, { ...base, config: "{" }),
      /Invalid sign-in recovery configuration/);
  });
});

async function seedUser(addr: string, opts: { role?: string; enabled?: boolean; name?: string } = {}) {
  const r = await sessionPool.query(
    `INSERT INTO users (email, name, role, enabled) VALUES ($1, $2, $3, $4) RETURNING id`,
    [addr, opts.name ?? "Seeded User", opts.role ?? "user", opts.enabled ?? true],
  );
  return r.rows[0].id as string;
}

async function seedInvite(addr: string, opts: { role?: string; expiresIn?: string; status?: string; organizationId?: string | null } = {}) {
  const token = `tkn-${RUN}-${randomUUID()}`;
  await sessionPool.query(
    `INSERT INTO invites (email, role, status, token, expires_at, organization_id)
     VALUES ($1, $2, $3, $4, now() + $5::interval, $6)`,
    [addr, opts.role ?? "user", opts.status ?? "pending", token, opts.expiresIn ?? "1 day", opts.organizationId ?? null],
  );
  return token;
}

async function expectLinkError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof LinkError, `expected LinkError, got ${String(err)}`);
    assert.equal(err.code, code);
    return err;
  }
  assert.fail(`expected LinkError(${code}) but the call succeeded`);
}

before(async () => {
  // Both DDL sets are idempotent startup migrations; applying them here keeps
  // the suite independent of whether the dev server has booted on this DB.
  for (const stmt of [...BRAND_WORKSPACE_DDL, ...CLERK_AUTH_DDL]) await sessionPool.query(stmt);
});

after(async () => {
  await sessionPool.query(`DELETE FROM invites WHERE lower(email) LIKE $1`, [`%@${DOMAIN}`]);
  await sessionPool.query(`DELETE FROM brand_workspace_audit WHERE brand_id IN (SELECT id FROM brands WHERE name LIKE $1)`, [`clerk-link-${RUN}%`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM brands WHERE name LIKE $1`, [`clerk-link-${RUN}%`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM organizations WHERE name LIKE $1`, [`clerk-link-${RUN}%`]).catch(() => undefined);
  await sessionPool.query(`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE lower(email) LIKE $1)`, [`%@${DOMAIN}`]).catch(() => undefined);
  // auth_identities / auth_signin_cohort rows cascade from users.
  await sessionPool.query(`DELETE FROM users WHERE lower(email) LIKE $1`, [`%@${DOMAIN}`]);
  await sessionPool.end().catch(() => undefined);
});

describe("admission: database email alone is never enough", () => {
  it("a fresh verified Dot account gets only subscriber access", async () => {
    const visitor=profile(email("stranger"));
    const created=await linkVerifiedIdentity(visitor,{issuer:ISSUER});
    const result=await sessionPool.query("SELECT role FROM users WHERE id=$1",[created.userId]);
    assert.equal(result.rows[0].role,"user");
    assert.equal((await linkVerifiedIdentity(visitor,{issuer:ISSUER})).userId,created.userId);
  });

  it("an existing account that was never enrolled or invited is refused", async () => {
    const addr = email("legacy-unenrolled");
    const userId = await seedUser(addr, { role: "admin" });
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "not_eligible");
    const ids = await sessionPool.query(`SELECT 1 FROM auth_identities WHERE user_id=$1`, [userId]);
    assert.equal(ids.rows.length, 0);
  });

  it("case-colliding local accounts can never be resolved automatically", async () => {
    const lower = email("Collide").toLowerCase();
    await seedUser(lower);
    await seedUser(`Collide@${DOMAIN}`);
    await enrolSigninCohort({ issuer: ISSUER, userId: (await sessionPool.query(`SELECT id FROM users WHERE email=$1`, [lower])).rows[0].id, email: lower, enrolledBy: "test" });
    await expectLinkError(linkVerifiedIdentity(profile(lower), { issuer: ISSUER }), "ambiguous_identity");
  });
});

describe("explicit sign-in cohort (existing accounts)", () => {
  it("an enrolled, enabled account is claimed once and then bound by subject", async () => {
    const addr = email("cohort-ok");
    const userId = await seedUser(addr, { role: "agent" });
    assert.equal(await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" }), "enrolled");
    const sub = subject();

    const first = await linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER });
    assert.deepEqual(first, { userId, via: "first_login" });

    const again = await linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER });
    assert.deepEqual(again, { userId, via: "existing" });

    const status = await getSigninAccessStatus(ISSUER, userId);
    assert.equal(status.linked, true);
    assert.equal(status.identities.length, 1);
    assert.equal(status.identities[0].linkedVia, "first_login");
    assert.ok(status.cohort?.claimedAt, "cohort entry must be marked claimed");
    assert.equal(await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" }), "already_claimed");

    // Role / id untouched by the binding.
    const u = await sessionPool.query(`SELECT id, role FROM users WHERE id=$1`, [userId]);
    assert.equal(u.rows[0].role, "agent");
  });

  it("a second, different identity for the same email cannot take over a claimed account", async () => {
    const addr = email("cohort-claimed");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
    await expectLinkError(linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER }), "not_eligible");
    const ids = await sessionPool.query(`SELECT count(*)::int AS n FROM auth_identities WHERE user_id=$1 AND revoked_at IS NULL`, [userId]);
    assert.equal(ids.rows[0].n, 1);
  });

  it("the cohort email must match the verified email exactly", async () => {
    const addr = email("cohort-mismatch");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    // Operator changed the account email after enrolment: the stale cohort
    // row no longer matches the account, so it is not claimable.
    await sessionPool.query(`UPDATE users SET email=$1 WHERE id=$2`, [email("cohort-mismatch-renamed"), userId]);
    await expectLinkError(linkVerifiedIdentity(profile(email("cohort-mismatch-renamed")), { issuer: ISSUER }), "not_eligible");
  });

  it("a disabled account is refused even when enrolled", async () => {
    const addr = email("cohort-disabled");
    const userId = await seedUser(addr, { enabled: false });
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "account_disabled");
  });

  it("a withdrawn cohort entry is no longer claimable", async () => {
    const addr = email("cohort-withdrawn");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    assert.equal(await withdrawSigninCohort({ issuer: ISSUER, userId, actorId: "owner", reason: "left company" }), true);
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "not_eligible");
    // Re-enrolling re-opens the entry.
    assert.equal(await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" }), "enrolled");
    const ok = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
    assert.equal(ok.via, "first_login");
  });

  it("the cohort is environment-scoped: an enrolment for another issuer does not count", async () => {
    const addr = email("cohort-other-env");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: `${ISSUER}-production`, userId, email: addr, enrolledBy: "test" });
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "not_eligible");
  });

  it("recovery mode allows cohort claims but never invitation-based activation", async () => {
    const addr = email("recovery-cohort");
    const userId = await seedUser(addr, { role: "owner" });
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const ok = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER, recoveryMode: true });
    assert.equal(ok.via, "first_login");

    const invited = email("recovery-invited");
    await seedInvite(invited);
    const err = await expectLinkError(linkVerifiedIdentity(profile(invited), { issuer: ISSUER, recoveryMode: true }), "recovery_mode");
    assert.equal(err!.status, 503);
  });
});

describe("revocation and owner-controlled relink", () => {
  it("a revoked identity is denied and kept as history; re-enrolment lets a new identity claim the account", async () => {
    const addr = email("revoke");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const oldSub = subject();
    await linkVerifiedIdentity(profile(addr, oldSub), { issuer: ISSUER });

    const result = await revokeSigninAccess({ issuer: ISSUER, userId, actorId: "owner-1", reason: "lost device", reenrol: true });
    assert.deepEqual(result, { revoked: 1, reenrolled: true });

    const revoked = await findActiveIdentity(ISSUER, oldSub);
    assert.equal(revoked?.revoked, true, "revoked row is kept, not deleted");
    await expectLinkError(linkVerifiedIdentity(profile(addr, oldSub), { issuer: ISSUER }), "identity_conflict");

    const fresh = await linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER });
    assert.deepEqual(fresh, { userId, via: "first_login" });
    const status = await getSigninAccessStatus(ISSUER, userId);
    assert.equal(status.identities.length, 2);
    assert.equal(status.identities.filter((i) => !i.revokedAt).length, 1);
  });

  it("revoking without re-enrolment leaves the account unreachable until an operator acts", async () => {
    const addr = email("revoke-noreenrol");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
    await revokeSigninAccess({ issuer: ISSUER, userId, actorId: "owner-1", reason: "offboarded", reenrol: false });
    await expectLinkError(linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER }), "not_eligible");
  });
});

describe("invitations remain the admission authority", () => {
  it("a valid invitation creates the account with the invited role and binds the identity atomically", async () => {
    const addr = email("invited-new");
    const token = await seedInvite(addr, { role: "tester" });
    const result = await linkVerifiedIdentity(profile(addr, subject(), "New Tester"), { issuer: ISSUER, inviteToken: token });
    assert.equal(result.via, "invite");
    assert.equal(result.inviteRole, "tester");
    const u = await sessionPool.query(`SELECT id, role, name, first_name, last_name, password_hash FROM users WHERE id=$1`, [result.userId]);
    assert.equal(u.rows[0].role, "tester");
    assert.equal(u.rows[0].name, "New Tester");
    assert.equal(u.rows[0].first_name, "New");
    assert.equal(u.rows[0].last_name, "Tester");
    assert.equal(u.rows[0].password_hash, null, "no password is ever created");
    const inv = await sessionPool.query(`SELECT status::text AS status, accepted_by_user_id FROM invites WHERE token=$1`, [token]);
    assert.equal(inv.rows[0].status, "accepted");
    assert.equal(inv.rows[0].accepted_by_user_id, result.userId);
    const ident = await sessionPool.query(`SELECT linked_via FROM auth_identities WHERE user_id=$1`, [result.userId]);
    assert.equal(ident.rows[0].linked_via, "invite");
  });

  it("a pending invitation for the verified email is honoured without a token (first sign-in)", async () => {
    const addr = email("invited-notoken");
    await seedInvite(addr, { role: "user" });
    const result = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
    assert.equal(result.via, "invite");
    assert.equal(result.inviteRole, "user");
  });

  it("an expired invitation is refused and nothing is created", async () => {
    const addr = email("invited-expired");
    const token = await seedInvite(addr, { expiresIn: "-1 hour" });
    const err = await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER, inviteToken: token }), "expired_invite");
    assert.equal(err!.status, 410);
    assert.equal((await sessionPool.query(`SELECT 1 FROM users WHERE lower(email)=$1`, [addr])).rows.length, 0);
  });

  it("a token addressed to another email cannot be used by a different verified identity", async () => {
    const token = await seedInvite(email("invited-owner"));
    await expectLinkError(linkVerifiedIdentity(profile(email("invited-thief")), { issuer: ISSUER, inviteToken: token }), "invite_conflict");
    const inv = await sessionPool.query(`SELECT status::text AS status FROM invites WHERE token=$1`, [token]);
    assert.equal(inv.rows[0].status, "pending");
  });

  it("an already-used invitation is refused", async () => {
    const addr = email("invited-used");
    const token = await seedInvite(addr);
    await linkVerifiedIdentity(profile(addr), { issuer: ISSUER, inviteToken: token });
    await expectLinkError(linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER, inviteToken: token }), "invite_conflict");
  });

  it("an unknown token is an explicit 404", async () => {
    const err = await expectLinkError(linkVerifiedIdentity(profile(email("invited-unknown-token")), { issuer: ISSUER, inviteToken: "nope" }), "not_eligible");
    assert.equal(err!.status, 404);
  });

  it("re-inviting an existing account keeps its database role", async () => {
    const addr = email("invited-existing");
    const userId = await seedUser(addr, { role: "admin" });
    await seedInvite(addr, { role: "user" });
    const result = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER });
    assert.equal(result.userId, userId);
    const u = await sessionPool.query(`SELECT role FROM users WHERE id=$1`, [userId]);
    assert.equal(u.rows[0].role, "admin");
  });

  it("protected BrandAdmin accounts are never re-bound through an ordinary invitation", async () => {
    const addr = email("invited-brandadmin");
    await seedUser(addr, { role: "brandadmin" });
    await seedInvite(addr, { role: "user" });
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "invite_conflict");
  });

  it("a disabled account cannot be revived by an invitation", async () => {
    const addr = email("invited-disabled");
    await seedUser(addr, { enabled: false });
    await seedInvite(addr);
    await expectLinkError(linkVerifiedIdentity(profile(addr), { issuer: ISSUER }), "account_disabled");
  });
});

describe("BrandAdmin invitations through the identity bridge", () => {
  // A brand assignment is Owner authority (acceptBrandInvite). The bridge must
  // never let it land on an account the accepting identity cannot sign in to,
  // and consumption + grant + binding must stand or fall together.
  let ownerId: string;
  let brandId: string;

  async function seedBrandInvite(addr: string) {
    const token = `tkn-${RUN}-${randomUUID()}`;
    await sessionPool.query(
      `INSERT INTO invites (email, role, status, token, expires_at, brand_id, invited_by_user_id)
       VALUES ($1, 'brandadmin', 'pending', $2, now() + interval '1 day', $3, $4)`,
      [addr, token, brandId, ownerId],
    );
    return token;
  }

  async function snapshot(addr: string, token: string) {
    const u = await sessionPool.query(`SELECT id, role FROM users WHERE lower(email)=$1`, [addr]);
    const inv = await sessionPool.query(`SELECT status FROM invites WHERE token=$1`, [token]);
    const grant = u.rows[0]
      ? await sessionPool.query(`SELECT brand_id FROM brand_admin_assignments WHERE user_id=$1`, [u.rows[0].id])
      : { rows: [] as any[] };
    const idents = u.rows[0]
      ? await sessionPool.query(`SELECT subject FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL ORDER BY subject`, [ISSUER, u.rows[0].id])
      : { rows: [] as any[] };
    return {
      role: u.rows[0]?.role ?? null,
      inviteStatus: inv.rows[0]?.status ?? null,
      brandId: grant.rows[0]?.brand_id ?? null,
      subjects: idents.rows.map((r: any) => r.subject as string),
    };
  }

  before(async () => {
    ownerId = await seedUser(email("brand-owner"), { role: "owner" });
    const org = await sessionPool.query(`INSERT INTO organizations (name, status) VALUES ($1, 'active') RETURNING id`, [`clerk-link-${RUN} org`]);
    const brand = await sessionPool.query(
      `INSERT INTO brands (name, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`,
      [`clerk-link-${RUN} brand`, org.rows[0].id],
    );
    brandId = brand.rows[0].id;
  });

  it("a new person accepting a BrandAdmin invitation gets account, grant and binding in one transaction", async () => {
    const addr = email("brand-new");
    const token = await seedBrandInvite(addr);
    const sub = subject();
    const result = await linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER, inviteToken: token });
    assert.equal(result.via, "invite");
    assert.equal(result.brandWorkspace, true);
    assert.deepEqual(await snapshot(addr, token), { role: "brandadmin", inviteStatus: "accepted", brandId, subjects: [sub] });
  });

  it("two Clerk subjects for one local user: the unbound subject cannot push a brand grant onto the bound account", async () => {
    const addr = email("brand-two-subjects");
    const userId = await seedUser(addr, { role: "user" });
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const boundSubject = subject();
    await linkVerifiedIdentity(profile(addr, boundSubject), { issuer: ISSUER });
    const token = await seedBrandInvite(addr);
    const before = await snapshot(addr, token);
    assert.deepEqual(before, { role: "user", inviteStatus: "pending", brandId: null, subjects: [boundSubject] });

    // A different verified identity presenting the same (invited) email.
    const intruder = subject();
    await expectLinkError(linkVerifiedIdentity(profile(addr, intruder), { issuer: ISSUER, inviteToken: token }), "identity_conflict");
    // Nothing moved: no role change, no grant, invitation still pending, the
    // intruder is not bound and the original binding is untouched.
    assert.deepEqual(await snapshot(addr, token), before);
    assert.equal(await findActiveIdentity(ISSUER, intruder), undefined);
    const audit = await sessionPool.query(`SELECT count(*)::int AS n FROM brand_workspace_audit WHERE target_user_id=$1`, [userId]);
    assert.equal(audit.rows[0].n, 0);

    // The bound identity accepts the same invitation: grant lands on the right
    // account, and the intruder still cannot take it afterwards either.
    const accepted = await linkVerifiedIdentity(profile(addr, boundSubject), { issuer: ISSUER, inviteToken: token });
    assert.equal(accepted.via, "existing");
    assert.equal(accepted.inviteRole, "brandadmin");
    assert.equal(accepted.brandWorkspace, true);
    assert.deepEqual(await snapshot(addr, token), { role: "brandadmin", inviteStatus: "accepted", brandId, subjects: [boundSubject] });
    // The spent token is refused for the intruder as well (consumed invitation
    // is reported first); the account state does not move.
    await expectLinkError(linkVerifiedIdentity(profile(addr, intruder), { issuer: ISSUER, inviteToken: token }), "invite_conflict");
    assert.deepEqual(await snapshot(addr, token), { role: "brandadmin", inviteStatus: "accepted", brandId, subjects: [boundSubject] });
    assert.equal(await findActiveIdentity(ISSUER, intruder), undefined);
  });

  it("a cohort first sign-in that carries an invitation token applies the invitation too", async () => {
    const addr = email("brand-cohort-token");
    const userId = await seedUser(addr, { role: "tester" });
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const token = await seedBrandInvite(addr);
    const sub = subject();
    const result = await linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER, inviteToken: token });
    assert.equal(result.userId, userId);
    assert.equal(result.via, "first_login");
    assert.equal(result.inviteRole, "brandadmin");
    assert.equal(result.inviteError, undefined);
    assert.deepEqual(await snapshot(addr, token), { role: "brandadmin", inviteStatus: "accepted", brandId, subjects: [sub] });
  });

  it("a cohort first sign-in with an unusable token is still admitted and reports the invitation failure", async () => {
    const addr = email("brand-cohort-badtoken");
    const userId = await seedUser(addr, { role: "user" });
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const token = await seedBrandInvite(addr);
    await sessionPool.query(`UPDATE invites SET expires_at = now() - interval '1 hour' WHERE token=$1`, [token]);
    const result = await linkVerifiedIdentity(profile(addr), { issuer: ISSUER, inviteToken: token });
    assert.equal(result.userId, userId);
    assert.equal(result.via, "first_login");
    assert.equal(result.inviteError?.code, "expired_invite");
    assert.deepEqual(await snapshot(addr, token), { role: "user", inviteStatus: "pending", brandId: null, subjects: (await snapshot(addr, token)).subjects });
    assert.equal((await getSigninAccessStatus(ISSUER, userId)).linked, true);
  });

  it("a linked account whose verified email differs from the invited address cannot accept for it", async () => {
    const invited = email("brand-invited-other");
    const acceptor = email("brand-acceptor");
    await seedUser(invited, { role: "user" });
    const acceptorId = await seedUser(acceptor, { role: "user" });
    await enrolSigninCohort({ issuer: ISSUER, userId: acceptorId, email: acceptor, enrolledBy: "test" });
    const sub = subject();
    await linkVerifiedIdentity(profile(acceptor, sub), { issuer: ISSUER });
    const token = await seedBrandInvite(invited);
    // The acceptor's identity presents the INVITED email (changed at the provider).
    await expectLinkError(linkVerifiedIdentity(profile(invited, sub), { issuer: ISSUER, inviteToken: token }), "invite_conflict");
    assert.deepEqual(await snapshot(invited, token), { role: "user", inviteStatus: "pending", brandId: null, subjects: [] });
    assert.equal((await snapshot(acceptor, token)).role, "user");
  });
});

describe("races and identity changes", () => {
  it("concurrent first logins with one identity produce exactly one account and one binding", async () => {
    const addr = email("race-same-subject");
    await seedInvite(addr);
    const sub = subject();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER })),
    );
    const ok = results.filter((r): r is PromiseFulfilledResult<any> => r.status === "fulfilled");
    assert.equal(ok.length, 6, JSON.stringify(results.filter((r) => r.status === "rejected").map((r: any) => String(r.reason))));
    const ids = new Set(ok.map((r) => r.value.userId));
    assert.equal(ids.size, 1);
    const users = await sessionPool.query(`SELECT count(*)::int AS n FROM users WHERE lower(email)=$1`, [addr]);
    assert.equal(users.rows[0].n, 1);
    const idents = await sessionPool.query(`SELECT count(*)::int AS n FROM auth_identities WHERE issuer=$1 AND subject=$2`, [ISSUER, sub]);
    assert.equal(idents.rows[0].n, 1);
  });

  it("two different identities racing for one invitation: exactly one wins", async () => {
    const addr = email("race-two-subjects");
    const token = await seedInvite(addr);
    const results = await Promise.allSettled([
      linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER, inviteToken: token }),
      linkVerifiedIdentity(profile(addr, subject()), { issuer: ISSUER, inviteToken: token }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.equal(ok.length, 1);
    assert.equal(failed.length, 1);
    assert.ok(failed[0].reason instanceof LinkError);
    const users = await sessionPool.query(`SELECT count(*)::int AS n FROM users WHERE lower(email)=$1`, [addr]);
    assert.equal(users.rows[0].n, 1);
  });

  it("an established mapping follows the subject, never a changed email", async () => {
    const a = email("mapping-a");
    const b = email("mapping-b");
    const userA = await seedUser(a, { role: "user" });
    const userB = await seedUser(b, { role: "owner" });
    await enrolSigninCohort({ issuer: ISSUER, userId: userA, email: a, enrolledBy: "test" });
    await enrolSigninCohort({ issuer: ISSUER, userId: userB, email: b, enrolledBy: "test" });
    const subA = subject();
    await linkVerifiedIdentity(profile(a, subA), { issuer: ISSUER });

    // A's identity now presents B's email (changed at the provider): still A.
    const hijack = await linkVerifiedIdentity(profile(b, subA), { issuer: ISSUER });
    assert.deepEqual(hijack, { userId: userA, via: "existing" });
    // B's cohort entry stays unclaimed and B's account has no binding.
    const statusB = await getSigninAccessStatus(ISSUER, userB);
    assert.equal(statusB.linked, false);
    assert.equal(statusB.cohort?.claimedAt, null);
  });

  it("the same subject in another environment (issuer) is a separate identity", async () => {
    const addr = email("env-scoped");
    const userId = await seedUser(addr);
    await enrolSigninCohort({ issuer: ISSUER, userId, email: addr, enrolledBy: "test" });
    const sub = subject();
    await linkVerifiedIdentity(profile(addr, sub), { issuer: ISSUER });
    await expectLinkError(linkVerifiedIdentity(profile(addr, sub), { issuer: `${ISSUER}-production` }), "not_eligible");
    assert.equal(await findActiveIdentity(`${ISSUER}-production`, sub), undefined);
  });
});

describe("origin guard for cookie-authenticated writes", () => {
  const base = { host: "app.example.test" };
  it("safe methods are always allowed", () => {
    assert.equal(requestOriginAllowed({ method: "GET", headers: { ...base, origin: "https://evil.test" } }, {}), true);
    assert.equal(requestOriginAllowed({ method: "head", headers: { ...base, origin: "https://evil.test" } }, {}), true);
  });
  it("same-origin and origin-less requests pass; foreign origins fail", () => {
    assert.equal(requestOriginAllowed({ method: "POST", headers: { ...base, origin: "https://app.example.test" } }, {}), true);
    assert.equal(requestOriginAllowed({ method: "POST", headers: { ...base } }, {}), true);
    assert.equal(requestOriginAllowed({ method: "POST", headers: { ...base, origin: "https://evil.test" } }, {}), false);
    assert.equal(requestOriginAllowed({ method: "DELETE", headers: { ...base, origin: "not a url" } }, {}), false);
  });
  it("Sec-Fetch-Site: cross-site is refused even without an Origin header", () => {
    assert.equal(requestOriginAllowed({ method: "POST", headers: { ...base, "sec-fetch-site": "cross-site" } }, {}), false);
    assert.equal(requestOriginAllowed({ method: "POST", headers: { ...base, "sec-fetch-site": "same-origin" } }, {}), true);
  });
  it("proxied hosts and the explicit allow-list are honoured", () => {
    assert.equal(
      requestOriginAllowed({ method: "POST", headers: { host: "internal:5000", "x-forwarded-host": "public.example.test, proxy", origin: "https://public.example.test" } }, {}),
      true,
    );
    assert.equal(
      requestOriginAllowed({ method: "POST", headers: { ...base, origin: "https://partner.example.test" } }, { AUTH_ALLOWED_ORIGINS: "https://partner.example.test" }),
      true,
    );
  });
});

describe('Dot email-only enrollment', () => {
  const account = (strategy: string, status = 'verified') => ({
    primaryEmailAddressId: 'primary',
    emailAddresses: [{id:'primary', emailAddress:'Visitor@example.com', verification:{strategy,status}}],
  });
  for (const method of ['email_code','email_link']) {
    it(`accepts verified ${method}`, () => {
      assert.equal(verifiedEmailProfile('visitor',account(method)).email,'visitor@example.com');
    });
  }
  it('refuses social enrollment even when the provider verified an email', () => {
    assert.throws(() => verifiedEmailProfile('visitor',account('oauth_google')), LinkError);
    assert.throws(() => verifiedEmailProfile('visitor',{...account('email_code'),externalAccounts:[{}]}), LinkError);
  });
  it('refuses an unfinished verification', () => {
    assert.throws(() => verifiedEmailProfile('visitor',account('email_code','unverified')), LinkError);
  });
});
