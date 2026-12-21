// Regression tests for Owner approval of demo access requests:
//   1. listAccessRequests enriches pending rows with case-insensitive existing-user context.
//   2. Approving a brand-new email creates the user, enrols the sign-in cohort, and marks approved.
//   3. Approving an existing unlinked active user updates their role, enrols the cohort,
//      marks the request approved, and notifies the user of the role change.
//   4. Approving an existing user with an active linked identity updates their role,
//      preserves the active identity without creating a new cohort row, and returns tailored instructions.
//   5. Approving a disabled existing user is rejected with 409 and leaves both user & request unchanged.
//   6. Demoting the last active Owner is rejected with 400 and leaves both user & request unchanged.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "access-request-approval-test-secret";
const databaseUrl = process.env.DATABASE_URL;

const RUN_ID = randomUUID().slice(0, 8);
const ACTOR_EMAIL = `ar-approve-actor-${RUN_ID}@example.com`;
const NEW_USER_EMAIL = `ar-approve-new-${RUN_ID}@example.com`;
const UNLINKED_USER_EMAIL = `ar-approve-unlinked-${RUN_ID}@example.com`;
const LINKED_USER_EMAIL = `ar-approve-linked-${RUN_ID}@example.com`;
const DISABLED_USER_EMAIL = `ar-approve-disabled-${RUN_ID}@example.com`;
const OWNER_USER_EMAIL = `ar-approve-owner-${RUN_ID}@example.com`;

let sessionPool: any;
let storage: any;
let clerkIssuer: () => string;
let listAccessRequests: any;
let approveAccessRequest: any;
let AccessRequestApprovalError: any;
let dbAvailable = false;

let actorId: string;
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function createPendingRequest(email: string, description: string): Promise<string> {
  const res = await sessionPool.query(
    `INSERT INTO access_requests (email, description, status)
     VALUES ($1, $2, 'pending')
     RETURNING id`,
    [email, description],
  );
  const id = res.rows[0].id as string;
  createdRequestIds.push(id);
  return id;
}

async function createTestUser(opts: {
  email: string;
  name: string;
  role: string;
  enabled?: boolean;
}): Promise<string> {
  const res = await sessionPool.query(
    `INSERT INTO users (email, name, role, enabled, must_change_password)
     VALUES ($1, $2, $3, $4, false)
     RETURNING id`,
    [opts.email, opts.name, opts.role, opts.enabled ?? true],
  );
  const id = res.rows[0].id as string;
  createdUserIds.push(id);
  return id;
}

before(async () => {
  if (!databaseUrl) return;
  try {
    ({ sessionPool } = await import("../shared/db"));
    ({ storage } = await import("../server/storage"));
    ({ clerkIssuer } = await import("../server/clerk-auth"));
    ({
      listAccessRequests,
      approveAccessRequest,
      AccessRequestApprovalError,
    } = await import("../server/access-requests"));

    actorId = await createTestUser({
      email: ACTOR_EMAIL,
      name: "Test Owner Actor",
      role: "owner",
      enabled: true,
    });
    dbAvailable = true;
  } catch (err) {
    console.warn(
      "[access-request-approval.test] Skipping — database unavailable:",
      (err as Error).message,
    );
  }
});

after(async () => {
  if (!dbAvailable) return;
  try {
    // Also clean up any user created by the new-user approval test.
    const extraUsers = await sessionPool.query(
      `SELECT id FROM users WHERE lower(email) = ANY($1::text[])`,
      [[NEW_USER_EMAIL.toLowerCase()]],
    );
    for (const row of extraUsers.rows) {
      if (!createdUserIds.includes(row.id)) createdUserIds.push(row.id);
    }

    if (createdRequestIds.length > 0) {
      await sessionPool.query(
        `DELETE FROM access_requests WHERE id = ANY($1::varchar[])`,
        [createdRequestIds],
      );
    }
    if (createdUserIds.length > 0) {
      await sessionPool.query(
        `DELETE FROM auth_signin_cohort WHERE user_id = ANY($1::varchar[])`,
        [createdUserIds],
      );
      await sessionPool.query(
        `DELETE FROM auth_identities WHERE user_id = ANY($1::varchar[])`,
        [createdUserIds],
      );
      await sessionPool.query(
        `DELETE FROM notifications WHERE user_id = ANY($1::varchar[])`,
        [createdUserIds],
      );
      await sessionPool.query(
        `DELETE FROM users WHERE id = ANY($1::varchar[])`,
        [createdUserIds],
      );
    }
  } catch {
    /* best-effort cleanup */
  }
  try {
    await sessionPool.end();
  } catch {
    /* ignore */
  }
});

describe("access-request approval with existing-user role update", () => {
  it("enriches listAccessRequests with case-insensitive existing-user context", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const unlinkedId = await createTestUser({
      email: UNLINKED_USER_EMAIL.toUpperCase(),
      name: "Unlinked Tester",
      role: "user",
      enabled: true,
    });
    const disabledId = await createTestUser({
      email: DISABLED_USER_EMAIL,
      name: "Disabled Account",
      role: "tester",
      enabled: false,
    });

    const reqExisting = await createPendingRequest(
      UNLINKED_USER_EMAIL,
      "Please upgrade me to tester",
    );
    const reqDisabled = await createPendingRequest(
      DISABLED_USER_EMAIL.toUpperCase(),
      "Trying to get back in",
    );
    const reqNew = await createPendingRequest(
      NEW_USER_EMAIL,
      "Brand new visitor",
    );

    const items = await listAccessRequests("pending");
    const byId = new Map(items.map((item: any) => [item.id, item]));

    const existingItem: any = byId.get(reqExisting);
    assert.ok(existingItem, "existing-user request must appear in pending list");
    assert.deepEqual(existingItem.existingUser, {
      id: unlinkedId,
      name: "Unlinked Tester",
      role: "user",
      enabled: true,
    });

    const disabledItem: any = byId.get(reqDisabled);
    assert.ok(disabledItem, "disabled-user request must appear in pending list");
    assert.deepEqual(disabledItem.existingUser, {
      id: disabledId,
      name: "Disabled Account",
      role: "tester",
      enabled: false,
    });

    const newItem: any = byId.get(reqNew);
    assert.ok(newItem, "new-user request must appear in pending list");
    assert.equal(newItem.existingUser, null);
  });

  it("creates a brand-new account and enrols cohort for an unmatched email", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const reqRows = await sessionPool.query(
      `SELECT id FROM access_requests WHERE lower(email) = $1 AND status = 'pending' LIMIT 1`,
      [NEW_USER_EMAIL],
    );
    const requestId = reqRows.rows[0].id as string;

    const result = await approveAccessRequest({
      requestId,
      role: "tester",
      actor: { id: actorId, name: "Test Owner Actor" },
    });

    assert.equal(result.ok, true);
    assert.equal(result.accountAction, "created");
    assert.equal(result.created, true);
    assert.equal(result.role, "tester");
    assert.equal(result.previousRole, null);
    assert.equal(result.cohortEnrolled, true);

    const createdUser = await storage.getUserByEmail(NEW_USER_EMAIL);
    assert.ok(createdUser, "new user must exist in users table");
    assert.equal(createdUser.role, "tester");

    const cohort = await sessionPool.query(
      `SELECT email_lower FROM auth_signin_cohort WHERE issuer = $1 AND user_id = $2`,
      [clerkIssuer(), createdUser.id],
    );
    assert.equal(cohort.rows.length, 1, "new user must be enrolled in sign-in cohort");
    assert.equal(cohort.rows[0].email_lower, NEW_USER_EMAIL);

    const reqAfter = await sessionPool.query(
      `SELECT status, assigned_role, created_user_id FROM access_requests WHERE id = $1`,
      [requestId],
    );
    assert.equal(reqAfter.rows[0].status, "approved");
    assert.equal(reqAfter.rows[0].assigned_role, "tester");
    assert.equal(reqAfter.rows[0].created_user_id, createdUser.id);
  });

  it("updates an existing unlinked user's role, enrols cohort, marks approved, and notifies user", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const reqRows = await sessionPool.query(
      `SELECT id FROM access_requests WHERE lower(email) = $1 AND status = 'pending' LIMIT 1`,
      [UNLINKED_USER_EMAIL],
    );
    const requestId = reqRows.rows[0].id as string;

    const result = await approveAccessRequest({
      requestId,
      role: "admin",
      actor: { id: actorId, name: "Test Owner Actor" },
    });

    assert.equal(result.ok, true);
    assert.equal(result.accountAction, "updated");
    assert.equal(result.created, false);
    assert.equal(result.previousRole, "user");
    assert.equal(result.role, "admin");
    assert.equal(result.roleChanged, true);
    assert.equal(result.linkedIdentityPreserved, false);
    assert.equal(result.cohortEnrolled, true);

    const updatedUser = await storage.getUserByEmail(UNLINKED_USER_EMAIL);
    assert.equal(updatedUser.role, "admin");

    const cohort = await sessionPool.query(
      `SELECT email_lower FROM auth_signin_cohort WHERE issuer = $1 AND user_id = $2`,
      [clerkIssuer(), updatedUser.id],
    );
    assert.equal(cohort.rows.length, 1, "unlinked existing user must be enrolled in sign-in cohort");

    const reqAfter = await sessionPool.query(
      `SELECT status, assigned_role, created_user_id FROM access_requests WHERE id = $1`,
      [requestId],
    );
    assert.equal(reqAfter.rows[0].status, "approved");
    assert.equal(reqAfter.rows[0].assigned_role, "admin");
    assert.equal(reqAfter.rows[0].created_user_id, updatedUser.id);

    const notif = await sessionPool.query(
      `SELECT title, message FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [updatedUser.id],
    );
    assert.equal(notif.rows.length, 1, "role-changed notification must be sent");
    assert.equal(notif.rows[0].title, "Your role changed");
    assert.match(notif.rows[0].message, /admin/i);
  });

  it("preserves an active linked identity without creating a cohort row when updating an existing user", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const linkedUserId = await createTestUser({
      email: LINKED_USER_EMAIL,
      name: "Linked User",
      role: "user",
      enabled: true,
    });
    const issuer = clerkIssuer();
    const subject = `clerk-sub-${RUN_ID}`;
    await sessionPool.query(
      `INSERT INTO auth_identities (issuer, subject, user_id, verified_email, linked_via)
       VALUES ($1, $2, $3, $4, 'first_login')`,
      [issuer, subject, linkedUserId, LINKED_USER_EMAIL],
    );

    const requestId = await createPendingRequest(
      LINKED_USER_EMAIL,
      "Need tester access on my existing account",
    );

    const result = await approveAccessRequest({
      requestId,
      role: "tester",
      actor: { id: actorId, name: "Test Owner Actor" },
    });

    assert.equal(result.ok, true);
    assert.equal(result.accountAction, "updated");
    assert.equal(result.created, false);
    assert.equal(result.previousRole, "user");
    assert.equal(result.role, "tester");
    assert.equal(result.roleChanged, true);
    assert.equal(result.linkedIdentityPreserved, true);
    assert.equal(result.cohortEnrolled, false);
    assert.match(result.signInInstructions, /existing account/i);

    const updatedUser = await storage.getUserByEmail(LINKED_USER_EMAIL);
    assert.equal(updatedUser.role, "tester");

    const identities = await sessionPool.query(
      `SELECT subject, revoked_at FROM auth_identities WHERE issuer = $1 AND user_id = $2`,
      [issuer, linkedUserId],
    );
    assert.equal(identities.rows.length, 1);
    assert.equal(identities.rows[0].subject, subject);
    assert.equal(identities.rows[0].revoked_at, null, "active identity must remain unrevoked");

    const cohort = await sessionPool.query(
      `SELECT user_id FROM auth_signin_cohort WHERE issuer = $1 AND user_id = $2`,
      [issuer, linkedUserId],
    );
    assert.equal(cohort.rows.length, 0, "linked user must not be enrolled in cohort");
  });

  it("rejects approving a pending request for a disabled existing user", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const reqRows = await sessionPool.query(
      `SELECT id FROM access_requests WHERE lower(email) = $1 AND status = 'pending' LIMIT 1`,
      [DISABLED_USER_EMAIL],
    );
    const requestId = reqRows.rows[0].id as string;

    await assert.rejects(
      () =>
        approveAccessRequest({
          requestId,
          role: "admin",
          actor: { id: actorId, name: "Test Owner Actor" },
        }),
      (err: any) => {
        assert.ok(err instanceof AccessRequestApprovalError);
        assert.equal(err.status, 409);
        assert.match(err.message, /disabled/i);
        return true;
      },
    );

    const userAfter = await storage.getUserByEmail(DISABLED_USER_EMAIL);
    assert.equal(userAfter.role, "tester", "disabled user's role must remain unchanged");

    const reqAfter = await sessionPool.query(
      `SELECT status FROM access_requests WHERE id = $1`,
      [requestId],
    );
    assert.equal(reqAfter.rows[0].status, "pending", "request must remain pending");
  });

  it("blocks demoting the last active Owner and leaves user and request unchanged", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    const ownerUserId = await createTestUser({
      email: OWNER_USER_EMAIL,
      name: "Sole Owner Test",
      role: "owner",
      enabled: true,
    });
    const requestId = await createPendingRequest(
      OWNER_USER_EMAIL,
      "Accidental demotion attempt",
    );

    await assert.rejects(
      () =>
        approveAccessRequest({
          requestId,
          role: "admin",
          actor: { id: actorId, name: "Test Owner Actor" },
          // Simulate being the last active Owner without modifying other users in the DB.
          countOtherActiveOwners: async () => 0,
        }),
      (err: any) => {
        assert.ok(err instanceof AccessRequestApprovalError);
        assert.equal(err.status, 400);
        assert.match(err.message, /last owner/i);
        return true;
      },
    );

    const ownerAfter = await storage.getUser(ownerUserId);
    assert.equal(ownerAfter.role, "owner", "owner role must remain unchanged");

    const reqAfter = await sessionPool.query(
      `SELECT status FROM access_requests WHERE id = $1`,
      [requestId],
    );
    assert.equal(reqAfter.rows[0].status, "pending", "request must remain pending");
  });
});
