// User role persistence regression.
//
// Changing a user's role (e.g. admin -> owner) is persisted correctly to the
// DB, but the role-change routes returned a false 404 "User not found" and
// never handed the updated user back to the client. Root cause is a known
// project-wide neon-http quirk: `db.update(...).returning()` can come back
// EMPTY even when the UPDATE actually persisted (see
// .agents/memory/neon-http-empty-returning.md). `storage.updateUser` returned
// that empty result as `undefined`, so both PATCH /api/admin/role-management/
// users/:id/role and PUT /api/crm/users/:id replied `!updated -> 404`, making a
// successful role change look like it did not stick.
//
// This test exercises the REAL neon-http `db` path (no stub) to lock the fix:
//
//   1. It first proves the quirk still exists: a raw db.update().returning()
//      comes back empty even though the row is updated. If a future driver
//      upgrade fixes this, that sub-assertion flips and tells us the workaround
//      is no longer strictly required.
//   2. It then asserts storage.updateUser returns the persisted row (never
//      undefined) after an admin -> owner change, that the new role is actually
//      readable back from the DB, and that the returned record carries no
//      password hash (secret stripping is preserved on the re-read path).
//
// The test needs a live database. If DATABASE_URL is missing or unreachable it
// skips rather than failing, so it never blocks CI in an offline environment.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "user-role-persistence-test-secret";
const databaseUrl = process.env.DATABASE_URL;

const EMAIL = `role-persist-${randomUUID()}@oxio.io`;

let db: any;
let users: any;
let eq: any;
let sql: any;
let updateUser: (id: string, data: any) => Promise<any>;
let getUser: (id: string) => Promise<any>;
let userId = "";
let dbAvailable = false;

before(async () => {
  if (!databaseUrl) return;
  try {
    ({ db } = await import("../shared/db"));
    ({ users } = await import("../shared/schema"));
    ({ eq, sql } = await import("drizzle-orm"));
    ({ updateUser, getUser } = await import("../server/storage"));

    // Insert directly (not via createUser) so we don't trigger OXIO
    // provisioning side effects. Start as an admin with a password hash so we
    // can also assert the hash is stripped from the returned record.
    await db.insert(users).values({
      email: EMAIL,
      name: "Role Persistence Probe",
      role: "admin",
      enabled: true,
      passwordHash: "argon2-placeholder-not-verified-here",
    });
    const [row] = await db.select().from(users).where(eq(users.email, EMAIL));
    userId = row.id;
    dbAvailable = true;
  } catch (err) {
    console.warn(
      "[user-role-persistence.test] Skipping — database unavailable:",
      (err as Error).message,
    );
  }
});

after(async () => {
  if (!dbAvailable) return;
  try {
    await db.delete(users).where(eq(users.email, EMAIL));
  } catch {
    /* best-effort cleanup */
  }
  try {
    const { sessionPool } = await import("../shared/db");
    await sessionPool.end();
  } catch {
    /* ignore */
  }
});

describe("user role persistence (admin -> owner)", () => {
  it("documents the neon-http empty-RETURNING quirk on a raw update", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const ret = await db
      .update(users)
      .set({ role: "admin", updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(users.id, userId))
      .returning();
    // The row IS updated, but neon-http returns an empty RETURNING set. If this
    // ever returns a non-empty array, the driver quirk was fixed upstream and
    // the re-read fallback in storage.updateUser is no longer strictly needed.
    assert.equal(
      ret.length,
      0,
      "expected the known neon-http quirk: .returning() comes back empty",
    );
  });

  it("returns the persisted user (never undefined) after a role change", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const updated = await updateUser(userId, { role: "owner" });
    assert.ok(
      updated,
      "updateUser must return the persisted row, not undefined (false-404 guard)",
    );
    assert.equal(updated.role, "owner", "returned record must reflect the new role");
    assert.equal(updated.id, userId);
  });

  it("actually persists the new role to the database", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const fresh = await getUser(userId);
    assert.ok(fresh, "user should be readable after the role change");
    assert.equal(fresh.role, "owner", "new role must be persisted and read back from the DB");
  });

  it("does not leak the password hash on the re-read path", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const updated = await updateUser(userId, { role: "admin" });
    assert.ok(updated, "updateUser must return the persisted row");
    assert.equal(
      (updated as any).passwordHash,
      undefined,
      "password hash must be stripped from the returned record",
    );
  });

  it("persists Tester distinctly and clears former Partner organization scope", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    await updateUser(userId, { role: "partner", organizationId: "former-partner-org" });

    const updated = await updateUser(userId, { role: "tester" });
    assert.ok(updated, "Tester role update must return the persisted row");
    assert.equal(updated.role, "tester", "Tester must remain a distinct stored role");
    assert.equal(
      updated.organizationId,
      null,
      "moving from Partner to Tester must clear Partner-only organization scope",
    );

    const fresh = await getUser(userId);
    assert.equal(fresh?.role, "tester");
    assert.equal(fresh?.organizationId, null);
  });
});
