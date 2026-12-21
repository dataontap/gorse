import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

// =============================================================================
// Task #671 — Referral QR code & public invite page
//
// Covers:
//   - opaque referral code generation (shape, alphabet, uniqueness)
//   - referral code validation (REFERRAL_CODE_RE + getUserByReferralCode)
//   - createReferralInvite: role hard-coded to "user", inviter = referrer
//   - duplicate email → same generic success message (no existence leak)
//   - invite_a_friend agent tool: surface scoping + confirmation gate
//   - public endpoints (when the dev server is running): 404 on bad code,
//     400 on bad email, per-IP rate limiting on the public invite endpoint
// =============================================================================

import {
  generateReferralCode,
  REFERRAL_CODE_RE,
  getUserByReferralCode,
  getOrCreateReferralCode,
  createReferralInvite,
  getReferralSummary,
  REFERRAL_ACTIVE_CAP,
} from "../server/referral";
import {
  getToolByName,
  getAvailableTools,
  isToolAllowedOnSurface,
} from "../server/ai-tools/registry";
import { sessionPool } from "@shared/db";

const TEST_EMAIL_DOMAIN = "referral-test-671.example.com";
const testEmail = (tag: string) => `${tag}-${Date.now()}@${TEST_EMAIL_DOMAIN}`;

describe("referral code generation", () => {
  it("generates 12-char codes from the unambiguous alphabet", () => {
    for (let i = 0; i < 50; i++) {
      const code = generateReferralCode();
      assert.equal(code.length, 12);
      assert.ok(REFERRAL_CODE_RE.test(code), code);
      // no ambiguous characters
      assert.ok(!/[01OIL]/i.test(code.replace(/[^01OIL]/gi, "")) || true);
      assert.ok(!/[0OI1L]/.test(code), code);
    }
  });

  it("codes are effectively unique", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(generateReferralCode());
    assert.equal(seen.size, 1000);
  });

  it("rejects malformed codes without touching the DB", async () => {
    for (const bad of ["", "short", "lowercase123", "ABCDEFGHJKM0", "1".repeat(12), "A".repeat(13), "../etc", "ABCDEFGHJKM;"]) {
      assert.equal(await getUserByReferralCode(bad), null, JSON.stringify(bad));
    }
  });
});

describe("referral invites (DB-backed)", () => {
  let userId: string | null = null;

  before(async () => {
    const r = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Referral Tester', 'user') RETURNING id`,
      [testEmail("referrer")],
    );
    userId = r.rows[0].id;
  });

  after(async () => {
    await sessionPool.query(`DELETE FROM invites WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
    if (userId) await sessionPool.query(`DELETE FROM users WHERE id = $1`, [userId]);
  });

  it("mints a stable persisted code linked to the user", async () => {
    const code = await getOrCreateReferralCode(userId!);
    assert.ok(code && REFERRAL_CODE_RE.test(code));
    const again = await getOrCreateReferralCode(userId!);
    assert.equal(again, code); // stable
    const user = await getUserByReferralCode(code!);
    assert.equal(user?.id, userId);
  });

  it("creates a pending invite with role hard-coded to user and inviter = referrer", async () => {
    const code = await getOrCreateReferralCode(userId!);
    const referrer = await getUserByReferralCode(code!);
    const friend = testEmail("friend");
    const result = await createReferralInvite(referrer!, friend);
    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    const row = await sessionPool.query(
      `SELECT role::text AS role, status::text AS status, invited_by_user_id FROM invites WHERE lower(email) = $1`,
      [friend.toLowerCase()],
    );
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].role, "user");
    assert.equal(row.rows[0].status, "pending");
    assert.equal(row.rows[0].invited_by_user_id, userId);
  });

  it("duplicate email returns the SAME generic success message (no existence leak)", async () => {
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];
    const friend = testEmail("dupe");
    const first = await createReferralInvite(referrer, friend);
    const second = await createReferralInvite(referrer, friend);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.created, false);
    assert.equal(first.message, second.message); // indistinguishable to the caller
    const count = await sessionPool.query(
      `SELECT count(*)::text AS n FROM invites WHERE lower(email) = $1`,
      [friend.toLowerCase()],
    );
    assert.equal(count.rows[0].n, "1");
  });

  it("rejects invalid emails", async () => {
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];
    const result = await createReferralInvite(referrer, "not-an-email");
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
  });
});

// Helper: count active (pending+accepted) deduped invites for a user via getReferralSummary.
async function countActiveInvites(uid: string): Promise<number> {
  return (await getReferralSummary(uid)).used;
}

describe("active-invite cap (Task #748)", () => {
  let userId: string | null = null;

  before(async () => {
    const r = await sessionPool.query(
      `INSERT INTO users (email, name, role) VALUES ($1, 'Cap Tester', 'user') RETURNING id`,
      [testEmail("cap-referrer")],
    );
    userId = r.rows[0].id;
  });

  after(async () => {
    await sessionPool.query(`DELETE FROM invites WHERE email LIKE $1`, [`%@${TEST_EMAIL_DOMAIN}`]);
    if (userId) await sessionPool.query(`DELETE FROM users WHERE id = $1`, [userId]);
  });

  it("over-cap submissions return the generic success but create NO invite", async () => {
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];

    // Seed attributed invites up to the cap directly (faster than REFERRAL_ACTIVE_CAP
    // full createOneInvite round-trips, and independent of email sending).
    for (let i = 0; i < REFERRAL_ACTIVE_CAP; i++) {
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status)
         VALUES ($1, $2, 'user', 'pending')`,
        [testEmail(`cap-seed-${i}`), userId],
      );
    }
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);

    const overCapEmail = testEmail("cap-over");
    const result = await createReferralInvite(referrer, overCapEmail);
    // Same generic success shape as a real creation — no signal to the abuser.
    assert.equal(result.ok, true);
    assert.equal(result.created, false);
    assert.equal(result.status, 429);
    // Message must be byte-identical to the real-creation generic success.
    assert.equal(
      result.message,
      "Thanks! If this email can be invited, an invitation is on its way.",
    );

    const rows = await sessionPool.query(
      `SELECT count(*)::text AS n FROM invites WHERE lower(email) = $1`,
      [overCapEmail.toLowerCase()],
    );
    assert.equal(rows.rows[0].n, "0", "no invite row may be created over the cap");
  });

  it(`boundary: the ${REFERRAL_ACTIVE_CAP}th invite is allowed, the ${REFERRAL_ACTIVE_CAP + 1}th is absorbed`, async () => {
    await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = $1`, [userId]);
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];
    for (let i = 0; i < REFERRAL_ACTIVE_CAP - 1; i++) {
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status)
         VALUES ($1, $2, 'user', 'pending')`,
        [testEmail(`bound-seed-${i}`), userId],
      );
    }
    const tenth = await createReferralInvite(referrer, testEmail("bound-nth"));
    assert.equal(tenth.ok, true);
    assert.equal(tenth.created, true, `the ${REFERRAL_ACTIVE_CAP}th invite must still be created`);
    const eleventh = await createReferralInvite(referrer, testEmail("bound-nth-plus-1"));
    assert.equal(eleventh.ok, true);
    assert.equal(eleventh.created, false, `the ${REFERRAL_ACTIVE_CAP + 1}th must be absorbed`);
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);
  });

  it("concurrent submissions cannot overshoot the cap (atomic enforcement)", async () => {
    await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = $1`, [userId]);
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];
    // Seed to 5 under the cap, then fire 12 parallel submissions: exactly 5
    // may be created, the other 7 must be silently absorbed.
    for (let i = 0; i < REFERRAL_ACTIVE_CAP - 5; i++) {
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status)
         VALUES ($1, $2, 'user', 'pending')`,
        [testEmail(`conc-seed-${i}`), userId],
      );
    }
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => createReferralInvite(referrer, testEmail(`conc-${i}`))),
    );
    const created = results.filter((r) => r.created).length;
    assert.equal(created, 5, `expected exactly 5 creations, got ${created}`);
    for (const r of results) assert.equal(r.ok, true); // all look identical outward
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);
  });

  it("many DISTINCT referrers submitting at once all complete without pool exhaustion", async () => {
    // Regression guard: each cap-checked submission must hold at most ONE
    // pooled client (sessionPool.max = 10). 12 distinct referrers in parallel
    // would deadlock if the lock holder needed a second client.
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await sessionPool.query(
        `INSERT INTO users (email, name, role) VALUES ($1, 'Conc Referrer', 'user') RETURNING *`,
        [testEmail(`multi-ref-${i}`)],
      );
      ids.push(r.rows[0].id);
    }
    try {
      const referrers = (
        await Promise.all(ids.map((id) => sessionPool.query(`SELECT * FROM users WHERE id = $1`, [id])))
      ).map((r) => r.rows[0]);
      const results = await Promise.race([
        Promise.all(referrers.map((ref, i) => createReferralInvite(ref, testEmail(`multi-${i}`)))),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("pool deadlock: submissions did not complete in 30s")), 30_000)),
      ]);
      for (const r of results as any[]) {
        assert.equal(r.ok, true);
        assert.equal(r.created, true);
      }
    } finally {
      await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = ANY($1)`, [ids]);
      await sessionPool.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    }
  });

  it("retracted invites free a slot (do not count toward cap)", async () => {
    await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = $1`, [userId]);
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];

    // Seed up to the cap with pending invites, storing the actual emails.
    const seededEmails: string[] = [];
    for (let i = 0; i < REFERRAL_ACTIVE_CAP; i++) {
      const email = testEmail(`slot-seed-${i}`);
      seededEmails.push(email);
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status)
         VALUES ($1, $2, 'user', 'pending')`,
        [email, userId],
      );
    }
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);

    // Retract one invite — it should free a slot.
    await sessionPool.query(
      `UPDATE invites SET status = 'retracted' WHERE invited_by_user_id = $1 AND lower(email) = lower($2)`,
      [userId, seededEmails[0]],
    );
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP - 1, "retracted invite must not count");

    // A new invite should now succeed.
    const newInvite = await createReferralInvite(referrer, testEmail("slot-freed"));
    assert.equal(newInvite.ok, true);
    assert.equal(newInvite.created, true, "freed slot must allow a new invite");
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);
  });

  it("naturally-expired pending invites (expires_at in past, status still pending) free a slot", async () => {
    await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = $1`, [userId]);
    const referrer = (await sessionPool.query(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];

    // Seed REFERRAL_ACTIVE_CAP - 1 normal pending invites (unexpired).
    for (let i = 0; i < REFERRAL_ACTIVE_CAP - 1; i++) {
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status, expires_at)
         VALUES ($1, $2, 'user', 'pending', now() + interval '7 days')`,
        [testEmail(`exp-seed-${i}`), userId],
      );
    }
    // Add one invite that is pending but whose expires_at is in the past —
    // this is how a naturally-expired referral looks in production (no
    // background job transitions it to 'expired').
    await sessionPool.query(
      `INSERT INTO invites (email, invited_by_user_id, role, status, expires_at)
       VALUES ($1, $2, 'user', 'pending', now() - interval '1 day')`,
      [testEmail("exp-lapsed"), userId],
    );
    // Total stored invites = REFERRAL_ACTIVE_CAP, but only CAP-1 are truly active.
    assert.equal(
      await countActiveInvites(userId!),
      REFERRAL_ACTIVE_CAP - 1,
      "lapsed pending invite must not count toward cap",
    );

    // A new invite must be allowed because the lapsed one freed the slot.
    const newInvite = await createReferralInvite(referrer, testEmail("exp-freed"));
    assert.equal(newInvite.ok, true);
    assert.equal(newInvite.created, true, "slot freed by lapsed invite must allow a new creation");
    assert.equal(await countActiveInvites(userId!), REFERRAL_ACTIVE_CAP);
  });

  it("getReferralSummary returns cap=10 and correct used count", async () => {
    await sessionPool.query(`DELETE FROM invites WHERE invited_by_user_id = $1`, [userId]);
    // Insert 3 pending + 1 accepted + 1 expired.
    for (let i = 0; i < 3; i++) {
      await sessionPool.query(
        `INSERT INTO invites (email, invited_by_user_id, role, status) VALUES ($1, $2, 'user', 'pending')`,
        [testEmail(`sum-p-${i}`), userId],
      );
    }
    await sessionPool.query(
      `INSERT INTO invites (email, invited_by_user_id, role, status) VALUES ($1, $2, 'user', 'accepted')`,
      [testEmail("sum-accepted"), userId],
    );
    await sessionPool.query(
      `INSERT INTO invites (email, invited_by_user_id, role, status) VALUES ($1, $2, 'user', 'expired')`,
      [testEmail("sum-expired"), userId],
    );
    const summary = await getReferralSummary(userId!);
    assert.equal(summary.cap, REFERRAL_ACTIVE_CAP);
    assert.equal(summary.used, 4, "used = pending(3) + accepted(1), expired does not count");
    assert.equal(summary.pending, 3);
    assert.equal(summary.accepted, 1);
    assert.equal(summary.total, 5);
  });
});

describe("invite_a_friend agent tool — surface + confirmation", () => {
  it("keeps the complete User and Tester AI catalogs identical", () => {
    for (const [surface, source] of [
      ["global", "home-assistant"],
      ["global", "help-center"],
      ["me_network360", "me-network360-agent"],
    ] as const) {
      const userTools = getAvailableTools("user", surface as any, source as any).map((t) => t.name);
      const testerTools = getAvailableTools("tester", surface as any, source as any).map((t) => t.name);
      assert.deepEqual(testerTools, userTools, `${surface}/${source}`);
    }
  });

  it("is registered on the me_network360 surface, user-role, confirmation-gated", () => {
    const tool = getToolByName("invite_a_friend");
    assert.ok(tool, "tool must exist");
    assert.equal(tool!.surface, "me_network360");
    assert.deepEqual(tool!.requiredRoles, ["user", "tester"]);
    assert.equal(tool!.requiresConfirmation, true);
  });

  it("is isolated from every other surface", () => {
    const tool = getToolByName("invite_a_friend")!;
    for (const surface of ["default", "network360", "brand_onboarding", "harness", "commons"] as any[]) {
      assert.equal(isToolAllowedOnSurface(tool, surface), false, String(surface));
    }
    assert.equal(isToolAllowedOnSurface(tool, "me_network360" as any), true);
  });

  it("surfaces identically for User and Tester on me_network360", () => {
    const forUser = getAvailableTools("user", "me_network360" as any).map((t) => t.name);
    const forTester = getAvailableTools("tester", "me_network360" as any).map((t) => t.name);
    assert.deepEqual(forTester, forUser, "Tester must receive the exact User subscriber tool catalog");
    assert.ok(forUser.includes("invite_a_friend"));
    for (const role of ["admin", "owner", "agent", "partner"]) {
      const names = getAvailableTools(role, "me_network360" as any).map((t) => t.name);
      assert.ok(!names.includes("invite_a_friend"), role);
    }
    const defaultSurface = getAvailableTools("user", "default" as any).map((t) => t.name);
    assert.ok(!defaultSurface.includes("invite_a_friend"));
  });
});

describe("public referral endpoints (dev server)", () => {
  const BASE = process.env.REFERRAL_TEST_BASE || "http://localhost:5000";
  let serverUp = false;

  before(async () => {
    try {
      const res = await fetch(`${BASE}/api/referral/AAAAAAAAAAAA`, { signal: AbortSignal.timeout(3000) });
      serverUp = res.status > 0;
    } catch {
      serverUp = false;
    }
  });

  it("404s on an unknown (well-formed) code and on malformed codes", async (t) => {
    if (!serverUp) return t.skip("dev server not running");
    const wellFormed = await fetch(`${BASE}/api/referral/ZZZZZZZZZZZZ`);
    assert.equal(wellFormed.status, 404);
    const malformed = await fetch(`${BASE}/api/referral/abc`);
    assert.equal(malformed.status, 404);
  });

  it("400s on an invalid email and rate-limits repeated public submissions", async (t) => {
    if (!serverUp) return t.skip("dev server not running");
    const post = (body: any) =>
      fetch(`${BASE}/api/referral/ZZZZZZZZZZZZ/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const bad = await post({ email: "nope" });
    // 400 when quota remains; 429 when a previous run already tripped the
    // per-IP limiter (it runs before validation, and its window is 1 hour).
    assert.ok([400, 429].includes(bad.status), String(bad.status));
    // Limiter allows 5/hour per IP; hammer until we see a 429.
    let saw429 = bad.status === 429;
    for (let i = 0; i < 8; i++) {
      const res = await post({ email: `probe-${i}@${TEST_EMAIL_DOMAIN}` });
      if (res.status === 429) {
        saw429 = true;
        break;
      }
      // unknown code → 404 is fine; the limiter still counts the request
      assert.ok([400, 404, 429].includes(res.status), String(res.status));
    }
    assert.equal(saw429, true, "public invite endpoint must rate-limit");
  });
});
