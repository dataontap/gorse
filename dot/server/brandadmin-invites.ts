import type { PoolClient } from "pg";
import { sessionPool } from "@shared/db";
import { activeBrand } from "./brand-workspace-access";
import type { Queryable } from "./invite-create";

export async function canUseLegacyInvitePasswordReset(db: Queryable, userId: string) {
  // Retained grants remain security-sensitive after demotion or revocation.
  // An ordinary invite must never become a back door to their identity.
  const result = await db.query(`SELECT id FROM users WHERE id=$1 AND
    (role='brandadmin' OR EXISTS(SELECT 1 FROM brand_admin_assignments WHERE user_id=users.id))`,[userId]);
  return result.rows.length === 0;
}

export async function validateBrandInvite(db: Queryable, invite: any) {
  if (invite.role !== "brandadmin") return;
  if (!await activeBrand(db,invite.brand_id,true)) throw new Error("The invited brand is unavailable");
  const inviter = (await db.query(`SELECT id FROM users WHERE id=$1 AND role='owner' AND enabled=true FOR SHARE`,[invite.invited_by_user_id])).rows[0];
  if (!inviter) throw new Error("The invitation authority is no longer valid");
}

// Both verified-email (Clerk) and legacy token acceptance use this transaction.
// For existing accounts a token alone is never authority to replace a password
// or a privileged role: a verified identity or an authenticated matching user is
// required, and an authenticated acceptor must BE the invited account.
// `beforeCommit` runs inside the same transaction (after the grant and the
// invitation consumption are written) so callers can bind the accepting
// identity atomically: if it throws, role change, grant, invitation state and
// audit row all roll back together.
export async function acceptBrandInvite(options: {
  token?: string; verifiedEmail?: string; authenticatedUserId?: string;
  passwordHash?: string; name?: string;
  beforeCommit?: (db: PoolClient, userId: string) => Promise<void>;
}) {
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    const invite = (await db.query(`SELECT * FROM invites WHERE ${
      options.token ? "token=$1" : "lower(email)=$1 AND status='pending'"
    } ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,[options.token || options.verifiedEmail?.toLowerCase()])).rows[0];
    if (!invite || invite.role !== "brandadmin" || invite.status !== "pending" ||
      !invite.expires_at || new Date(invite.expires_at) <= new Date()) throw new Error("Invitation expired, revoked or unavailable");
    await validateBrandInvite(db,invite);
    const email = invite.email.toLowerCase().trim();
    if (options.verifiedEmail && options.verifiedEmail.toLowerCase() !== email) throw new Error("Recipient mismatch");
    const existing = (await db.query(`SELECT id,role,enabled FROM users WHERE lower(email)=$1 FOR UPDATE`,[email])).rows[0];
    let userId: string;
    if (existing) {
      if (!existing.enabled || !["user","tester","brandadmin"].includes(existing.role)) throw new Error("Existing privileged or disabled account cannot accept this role");
      if (!options.verifiedEmail && options.authenticatedUserId !== existing.id) throw new Error("Sign in to the invited account before accepting");
      if (options.authenticatedUserId && options.authenticatedUserId !== existing.id) throw new Error("The signed-in account is not the invited account");
      const grant = (await db.query(`SELECT brand_id FROM brand_admin_assignments WHERE user_id=$1 FOR UPDATE`,[existing.id])).rows[0];
      if (existing.role === "brandadmin" && grant?.brand_id !== invite.brand_id) throw new Error("An Owner must reassign this account explicitly");
      userId = existing.id;
      await db.query(`UPDATE users SET role='brandadmin',updated_at=now() WHERE id=$1`,[userId]);
      // Never reset an existing user's password as an invitation side effect.
    } else {
      // An authenticated acceptor whose account does not carry the invited
      // email must never mint a second account for it.
      if (options.authenticatedUserId) throw new Error("The signed-in account is not the invited account");
      userId = (await db.query(`INSERT INTO users(email,name,role,password_hash)
        VALUES($1,$2,'brandadmin',$3) RETURNING id`,
        [email,options.name || email.split("@")[0],options.passwordHash || null])).rows[0].id;
    }
    await db.query(`INSERT INTO brand_admin_assignments(user_id,brand_id,assigned_by)
      VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET brand_id=EXCLUDED.brand_id,
      assigned_by=EXCLUDED.assigned_by,revision=gen_random_uuid()::text,updated_at=now()`,
      [userId,invite.brand_id,invite.invited_by_user_id]);
    await db.query(`UPDATE invites SET status='accepted',accepted_at=now(),accepted_by_user_id=$1
      WHERE id=$2 AND status='pending'`,[userId,invite.id]);
    await db.query(`INSERT INTO brand_workspace_audit(actor_id,action,brand_id,target_user_id)
      VALUES($1,'invite_accepted',$2,$1)`,[userId,invite.brand_id]);
    if (options.beforeCommit) await options.beforeCommit(db, userId);
    await db.query("COMMIT");
    return userId;
  } catch(error) {await db.query("ROLLBACK");throw error;}
  finally {db.release();}
}
