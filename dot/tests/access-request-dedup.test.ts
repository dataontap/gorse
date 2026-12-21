// Demo access-request de-duplication regression.
//
// Invite-only login means visitors without an invite submit a demo access
// request via POST /api/access-requests, which lands in the Owner review
// queue (GET /api/admin/access-requests). To keep that queue clean, repeat
// submissions from the same email must NOT pile up multiple pending rows —
// instead the existing pending row is refreshed in place with the latest
// description. The de-duplication is enforced by a single SQL CTE, now
// exported as `upsertPendingAccessRequest` in server/routes.ts. There was no
// automated guard, so a future refactor could silently reintroduce duplicate
// pending rows.
//
// This suite exercises the REAL neon/pg path (via the shared sessionPool) so
// it locks the actual production behavior:
//
//   1. Submitting the same email several times leaves exactly ONE pending row,
//      carrying the LATEST description.
//   2. Once a request has been approved/rejected, submitting again creates a
//      FRESH pending row — non-pending rows are never overwritten.
//
// The test needs a live database. If DATABASE_URL is missing or unreachable it
// skips rather than failing, so it never blocks CI in an offline environment.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "access-request-dedup-test-secret";
const databaseUrl = process.env.DATABASE_URL;

const EMAIL = `demo-dedup-${randomUUID()}@example.com`;

let sessionPool: any;
let upsertPendingAccessRequest: (email: string, description: string) => Promise<void>;
let dbAvailable = false;

async function countRows(status?: string): Promise<number> {
  const params: any[] = [EMAIL];
  let where = "email = $1";
  if (status) {
    where += " AND status = $2";
    params.push(status);
  }
  const r = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM access_requests WHERE ${where}`,
    params,
  );
  return r.rows[0].n;
}

async function pendingRow(): Promise<any> {
  const r = await sessionPool.query(
    `SELECT id, email, description, status FROM access_requests
      WHERE email = $1 AND status = 'pending' LIMIT 1`,
    [EMAIL],
  );
  return r.rows[0];
}

before(async () => {
  if (!databaseUrl) return;
  try {
    ({ sessionPool } = await import("../shared/db"));
    ({ upsertPendingAccessRequest } = await import("../server/access-requests"));
    // Clean slate for this unique email (belt-and-suspenders — the email is a
    // random UUID so nothing should pre-exist).
    await sessionPool.query(`DELETE FROM access_requests WHERE email = $1`, [EMAIL]);
    dbAvailable = true;
  } catch (err) {
    console.warn(
      "[access-request-dedup.test] Skipping — database unavailable:",
      (err as Error).message,
    );
  }
});

after(async () => {
  if (!dbAvailable) return;
  try {
    await sessionPool.query(`DELETE FROM access_requests WHERE email = $1`, [EMAIL]);
  } catch {
    /* best-effort cleanup */
  }
  try {
    await sessionPool.end();
  } catch {
    /* ignore */
  }
});

describe("demo access-request de-duplication", () => {
  it("keeps exactly one pending row with the latest description across repeat submits", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    await upsertPendingAccessRequest(EMAIL, "First request — please grant access");
    await upsertPendingAccessRequest(EMAIL, "Second request — still waiting on access");
    await upsertPendingAccessRequest(EMAIL, "Third request — this is the latest description");

    assert.equal(
      await countRows("pending"),
      1,
      "repeat submissions must collapse into a single pending row",
    );
    const row = await pendingRow();
    assert.equal(
      row.description,
      "Third request — this is the latest description",
      "the surviving pending row must carry the latest description",
    );
  });

  it("normalizes the email to lowercase before de-duplicating", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    // Submitting with mixed case must still match the existing pending row
    // (stored lowercased) rather than creating a second one.
    await upsertPendingAccessRequest(EMAIL.toUpperCase(), "Mixed-case resubmission");

    assert.equal(
      await countRows("pending"),
      1,
      "a mixed-case resubmission must not create a second pending row",
    );
    const row = await pendingRow();
    assert.equal(
      row.description,
      "Mixed-case resubmission",
      "the mixed-case resubmission must refresh the existing pending row",
    );
  });

  it("creates a fresh pending row after the prior request was approved/rejected", async (t) => {
    if (!dbAvailable) return t.skip("database unavailable");

    // Simulate an Owner decision on the current pending row.
    await sessionPool.query(
      `UPDATE access_requests SET status = 'approved' WHERE email = $1 AND status = 'pending'`,
      [EMAIL],
    );
    assert.equal(await countRows("pending"), 0, "the decided request must no longer be pending");

    // A brand-new request from the same email must NOT overwrite the decided
    // (non-pending) row — it must open a fresh pending request.
    await upsertPendingAccessRequest(EMAIL, "New request after prior approval");

    assert.equal(
      await countRows("pending"),
      1,
      "a repeat request after a decision must create a fresh pending row",
    );
    assert.equal(
      await countRows("approved"),
      1,
      "the previously approved row must be preserved, not overwritten",
    );
    assert.equal(
      await countRows(),
      2,
      "there must now be exactly two rows: one approved (historical) and one fresh pending",
    );
    const row = await pendingRow();
    assert.equal(
      row.description,
      "New request after prior approval",
      "the fresh pending row must carry the new description",
    );
  });
});
