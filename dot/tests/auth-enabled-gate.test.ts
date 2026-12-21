// Password sign-in "account disabled" regression — Task #461
//
// The former Neon HTTP path misparsed enabled booleans and rejected accounts.
// The native PostgreSQL driver must preserve booleans on both raw ORM reads
// and the authentication helper, while still rejecting disabled accounts.
//
// The test needs a live database. If DATABASE_URL is missing or unreachable it
// skips rather than failing, so it never blocks CI in an offline environment.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "auth-enabled-gate-test-secret";

const ENABLED_EMAIL = `task461-enabled-${randomUUID()}@oxio.io`;
const DISABLED_EMAIL = `task461-disabled-${randomUUID()}@oxio.io`;
const databaseUrl = process.env.DATABASE_URL;

let db: any;
let users: any;
let eq: any;
let getUserAuthByEmail: (email: string) => Promise<any>;
let dbAvailable = false;

before(async () => {
  if (!databaseUrl) return;
  try {
    ({ db } = await import("../shared/db"));
    ({ users } = await import("../shared/schema"));
    ({ eq } = await import("drizzle-orm"));
    ({ getUserAuthByEmail } = await import("../server/storage"));

    // Seed one enabled and one disabled account. Insert directly (not via
    // createUser) so we don't trigger OXIO provisioning side effects.
    await db.insert(users).values([
      {
        email: ENABLED_EMAIL,
        name: "Task 461 Enabled",
        role: "user",
        enabled: true,
        passwordHash: "argon2-placeholder-not-verified-here",
      },
      {
        email: DISABLED_EMAIL,
        name: "Task 461 Disabled",
        role: "user",
        enabled: false,
        passwordHash: "argon2-placeholder-not-verified-here",
      },
    ]);
    dbAvailable = true;
  } catch (err) {
    console.warn(
      "[auth-enabled-gate.test] Skipping — database unavailable:",
      (err as Error).message,
    );
  }
});

after(async () => {
  if (!dbAvailable) return;
  try {
    await db.delete(users).where(eq(users.email, ENABLED_EMAIL));
    await db.delete(users).where(eq(users.email, DISABLED_EMAIL));
  } catch {
    /* best-effort cleanup */
  }
  // shared/db opens a pg session Pool at import time that otherwise keeps the
  // Node test runner's event loop alive; close it so the process exits cleanly.
  try {
    const { sessionPool } = await import("../shared/db");
    await sessionPool.end();
  } catch {
    /* ignore */
  }
});

describe("getUserAuthByEmail enabled kill-switch (Task #461)", () => {
  it("preserves enabled=true on a raw managed PostgreSQL db.select()", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const [raw] = await db
      .select()
      .from(users)
      .where(eq(users.email, ENABLED_EMAIL));
    assert.ok(raw, "seeded enabled user should exist");
    assert.equal(
      raw.enabled,
      true,
      "native PostgreSQL must preserve the stored enabled boolean",
    );
  });

  it("returns enabled=true for an enabled account (login must NOT be blocked)", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const account = await getUserAuthByEmail(ENABLED_EMAIL);
    assert.ok(account, "enabled account should be found");
    assert.equal(
      account.enabled,
      true,
      "enabled account must report enabled=true so the kill-switch does not reject it",
    );
    // Mirror the LocalStrategy gate: enabled account must not trip the check.
    assert.notEqual(account.enabled, false);
  });

  it("returns enabled=false for a genuinely disabled account (still refused)", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const account = await getUserAuthByEmail(DISABLED_EMAIL);
    assert.ok(account, "disabled account should still be found");
    assert.equal(
      account.enabled,
      false,
      "disabled account must report enabled=false so the kill-switch still refuses login",
    );
  });

  it("is case-insensitive on the email lookup", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");
    const account = await getUserAuthByEmail(ENABLED_EMAIL.toUpperCase());
    assert.ok(account, "lookup should match regardless of email case");
    assert.equal(account.enabled, true);
  });
});
