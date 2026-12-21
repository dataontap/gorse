// Referral QR code & public invite page (Task #671).
//
// Every subscriber gets a stable, OPAQUE referral code (persisted on their
// user row) that maps back to their user ID (and, via the user row, their
// Dot end-user ID). Raw IDs never appear in the referral URL — only the
// opaque code. Scanning the QR / opening the link lands on the public
// /r/:code page, where a friend can submit an email; that creates a normal
// pending invitation with role HARD-CODED to "user" and the referrer as
// inviter. Account creation still happens exclusively through the existing
// invite-acceptance flow (service stays invite-only), which also triggers
// Dot end-user provisioning automatically.

import crypto from "crypto";
import { db, sessionPool } from "@shared/db";
import { users, invites } from "@shared/schema";
import { and, eq, sql } from "drizzle-orm";
import type { User } from "@shared/schema";
import { createOneInvite } from "./invite-create";
import { notifyUser } from "./notification-targeting";

/**
 * Task #679 — tell the referrer the moment an invited friend joins.
 *
 * Personal ACCOUNT-category notice (via notifyUser, so it reaches the
 * referrer regardless of role) fired from every invite-acceptance path when
 * the accepted invite carries invited_by_user_id. metadata.redirectUrl deep
 * links the notification back to the Profile-tab referral card.
 */
export async function notifyReferrerOfAcceptedInvite(
  invitedByUserId: string | null | undefined,
  joinedDisplayName: string,
): Promise<void> {
  if (!invitedByUserId) return;
  await notifyUser(invitedByUserId, {
    category: "account_profile",
    title: "Your invite was accepted",
    message: `${joinedDisplayName} just joined from your invite. See your referrals in Profile settings.`,
    icon: "UserCheck",
    metadata: { redirectUrl: "/me/settings" },
  });
}

// Unambiguous base32-ish alphabet (no 0/O/1/I/L) — codes are meant to be
// occasionally read off a screen, not just scanned.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;

// Strict shape check for codes arriving from the public endpoint so we never
// hit the DB with junk (also keeps the route trivially non-enumerable).
export const REFERRAL_CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function generateReferralCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

/**
 * Return the user's persisted referral code, minting one on first use.
 * Retries on the (astronomically unlikely) unique-collision.
 */
export async function getOrCreateReferralCode(userId: string): Promise<string | null> {
  const [user] = await db
    .select({ id: users.id, referralCode: users.referralCode })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) return null;
  if (user.referralCode) return user.referralCode;

  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateReferralCode();
    try {
      await db.update(users).set({ referralCode: code }).where(eq(users.id, userId));
      return code;
    } catch (e: any) {
      if (e?.code === "23505") continue; // collision — try a new code
      throw e;
    }
  }
  throw new Error("Could not allocate a referral code");
}

/** Resolve a referral code to the referring user, or null. */
export async function getUserByReferralCode(code: string): Promise<User | null> {
  if (!REFERRAL_CODE_RE.test(code || "")) return null;
  // Disabled-account check happens IN SQL: the neon-http driver misparses
  // every boolean column as false client-side, so a JS `user.enabled` check
  // would reject everyone (see memory: neon-http bool/timestamp misparse).
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.referralCode, code), sql`${users.enabled} IS DISTINCT FROM false`));
  return user || null;
}

// Task #676 — "Your referrals" summary for the referrer. Only invites
// attributed to this user (invited_by_user_id) are visible, and only fields
// the referrer already knows (the email THEY typed) plus status/date. Note:
// neon-http misparses timestamp columns to null client-side, so created_at
// is cast to ::text in SQL (see memory: neon-http value misparse).
export const REFERRAL_ACTIVE_CAP = 10;

export interface ReferralSummary {
  pending: number;
  accepted: number;
  total: number;
  /** Number of deduped invites with status pending or accepted (counts against the cap). */
  used: number;
  /** Maximum active invites allowed per user (pending + accepted). */
  cap: number;
  invites: Array<{ id: string; email: string; status: string; createdAt: string | null }>;
}

export async function getReferralSummary(userId: string): Promise<ReferralSummary> {
  const asRows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);
  // Task #710: dedupe by email — only the most recent invite per address is
  // shown, and counts are computed over that same deduped view so the list
  // and the pending/joined numbers always agree.
  // Task #748: `used` counts only ACTIVE pending+accepted against the cap.
  // "Active pending" = pending AND (expires_at IS NULL OR expires_at > now()).
  // Referral invites are never auto-transitioned to 'expired' by a background
  // job; expiry is only checked on acceptance. So we must exclude overdue
  // pending rows inline to avoid permanently locking out referrers whose
  // invites naturally lapsed.
  const [countRes, listRes] = await Promise.all([
    db.execute(sql`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'accepted')::int AS accepted,
        COUNT(*) FILTER (
          WHERE status = 'accepted'
             OR (status = 'pending' AND (expires_at IS NULL OR expires_at > now()))
        )::int AS used
      FROM (
        SELECT DISTINCT ON (LOWER(email)) status, expires_at
        FROM invites
        WHERE invited_by_user_id = ${userId}
        ORDER BY LOWER(email), created_at DESC NULLS LAST
      ) deduped
    `),
    db.execute(sql`
      SELECT id, email, status, created_at
      FROM (
        SELECT DISTINCT ON (LOWER(email)) id, email, status, created_at::text AS created_at
        FROM invites
        WHERE invited_by_user_id = ${userId}
        ORDER BY LOWER(email), created_at DESC NULLS LAST
      ) deduped
      ORDER BY created_at DESC NULLS LAST
      LIMIT 100
    `),
  ]);
  const counts = asRows(countRes)[0] ?? {};
  const invites = asRows(listRes).map((r) => ({
    id: r.id as string,
    email: r.email as string,
    status: r.status as string,
    createdAt: (r.created_at as string) ?? null,
  }));
  return {
    pending: Number(counts.pending ?? 0),
    accepted: Number(counts.accepted ?? 0),
    total: Number(counts.total ?? 0),
    used: Number(counts.used ?? 0),
    cap: REFERRAL_ACTIVE_CAP,
    invites,
  };
}

/**
 * Task #751 — retract a pending referral invite.
 *
 * Only the referrer who created the invite may retract it, and only while it
 * is still 'pending'. Returns the updated invite row on success, or throws
 * with a descriptive message on ownership / status mismatch.
 */
export async function retractReferralInvite(
  inviteId: string,
  userId: string,
): Promise<{ ok: boolean; message: string }> {
  // Load the invite, check ownership and status in one query.
  const [invite] = await db
    .select({
      id: invites.id,
      status: invites.status,
      invitedByUserId: invites.invitedByUserId,
    })
    .from(invites)
    .where(eq(invites.id, inviteId));

  if (!invite) {
    return { ok: false, message: "Invite not found." };
  }
  if (invite.invitedByUserId !== userId) {
    return { ok: false, message: "You can only retract your own invites." };
  }
  if (invite.status !== "pending") {
    return {
      ok: false,
      message:
        invite.status === "retracted"
          ? "This invite has already been retracted."
          : "Only pending invites can be retracted.",
    };
  }

  await db
    .update(invites)
    .set({
      status: "retracted",
      retractedAt: sql`now()`,
      retractedByUserId: userId,
    })
    .where(and(eq(invites.id, inviteId), eq(invites.status, "pending")));

  return { ok: true, message: "Invite retracted." };
}

export interface ReferralInviteResult {
  // Always a friendly, generic outcome — duplicates (existing account or
  // pending invite) are indistinguishable from success so the referral
  // surfaces never leak account existence.
  ok: boolean;
  message: string;
  // Internal-only detail for logs/tests; never sent verbatim to the public.
  created: boolean;
  status?: number;
}

const GENERIC_SUCCESS =
  "Thanks! If this email can be invited, an invitation is on its way.";

// In-process per-referrer mutex: chains cap-checked invite creations for the
// same referrer so they run one at a time. Entries are cleaned up when the
// chain drains, so the map never grows unboundedly.
const capChains = new Map<string, Promise<unknown>>();
async function withReferrerCapLock<T>(referrerId: string, fn: () => Promise<T>): Promise<T> {
  const prev = capChains.get(referrerId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run
    .catch(() => {})
    .finally(() => {
      if (capChains.get(referrerId) === tail) capChains.delete(referrerId);
    });
  capChains.set(referrerId, tail);
  return run;
}
/**
 * Create a referral invitation. Role is HARD-CODED to "user" — there is no
 * role parameter on purpose, so no tampering on any referral path (public
 * page or agent tool) can ever mint a non-user invite. Duplicate emails
 * (existing pending invite) return the same generic success message.
 */
export async function createReferralInvite(
  referrer: User,
  email: string,
): Promise<ReferralInviteResult> {
  // Active-invite cap (Task #748): at most REFERRAL_ACTIVE_CAP deduped
  // pending+accepted invites at any time. Retracted/expired invites free a
  // slot. Silently absorb over-cap submissions — no invite row is created,
  // no signal leaks.
  //
  // Enforcement is ATOMIC per referrer: the count-then-create sequence runs
  // under (a) an in-process per-referrer mutex, so concurrent submissions in
  // this process are fully serialized WITHOUT each holding a pooled DB client
  // (createOneInvite needs its own client from the same pool — parking
  // waiters on pooled clients would exhaust the pool), and (b) a Postgres
  // transaction-scoped advisory lock for cross-process safety. The invite
  // insert is committed before the lock is released, so the next lock
  // holder's count always includes it.
  const result = await withReferrerCapLock(referrer.id, async () => {
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `referral-active-cap:${referrer.id}`,
      ]);
      // Count deduped ACTIVE invites for this referrer.
      // "Active" = accepted, OR pending-but-not-yet-expired.
      // Referral invites are never auto-transitioned to 'expired' by a
      // background job, so we must exclude overdue pending rows inline.
      const { rows } = await client.query(
        `SELECT count(*)::text AS n FROM (
           SELECT DISTINCT ON (LOWER(email)) status, expires_at
           FROM invites
           WHERE invited_by_user_id = $1
           ORDER BY LOWER(email), created_at DESC NULLS LAST
         ) deduped
         WHERE status = 'accepted'
            OR (status = 'pending' AND (expires_at IS NULL OR expires_at > now()))`,
        [referrer.id],
      );
      const activeCount = parseInt(String(rows[0]?.n ?? "0"), 10) || 0;
      if (activeCount >= REFERRAL_ACTIVE_CAP) {
        return { overCap: true as const };
      }
      // The full invite creation runs ON the lock client — a referral
      // submission holds exactly ONE pooled connection end to end, so any
      // number of concurrent referrers make progress without exhausting the
      // pool (createOneInvite never checks out a second client here).
      return await createOneInvite({
        client,
        actor: referrer,
        email,
        role: "user", // invariant — never parameterized
        message: null,
        expiresInHours: 168,
        sendEmail: true,
      });
    } finally {
      // COMMIT (or ROLLBACK on error) releases the advisory lock.
      try {
        await client.query("COMMIT");
      } catch {
        /* connection-level failure — lock releases with the session */
      }
      client.release();
    }
  });
  if ("overCap" in result) {
    return { ok: true, message: GENERIC_SUCCESS, created: false, status: 429 };
  }
  if (result.ok) {
    return { ok: true, message: GENERIC_SUCCESS, created: true };
  }
  if (result.status === 409) {
    // Duplicate pending invite — generic response, no existence leak.
    return { ok: true, message: GENERIC_SUCCESS, created: false, status: 409 };
  }
  if (result.status === 400) {
    return { ok: false, message: "Please enter a valid email address.", created: false, status: 400 };
  }
  return { ok: false, message: "Something went wrong. Please try again.", created: false, status: result.status };
}

