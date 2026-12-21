// Shared invite-creation helper (Task #671).
//
// Extracted from server/routes.ts registerRoutes() so both the admin invite
// endpoints and the referral flows (public referral page + subscriber agent
// tool) reuse ONE code path: token generation, expiry, duplicate protection
// (app-level check + uniq_invites_pending_email race guard), in-app
// notification for existing users, and best-effort email delivery.

import crypto from "crypto";
import { sessionPool } from "@shared/db";
import { sendInviteEmail, buildInviteAcceptUrl } from "./mailer";
import type { User } from "@shared/schema";
import { activeBrand, resolveBrandAccess } from "./brand-workspace-access";
import type { Request } from "express";

// Minimal queryable interface satisfied by both the pg Pool and a checked-out
// PoolClient, so callers holding a transaction/lock client can run the whole
// invite creation on it (Task #678 — avoids needing a second pool client
// while an advisory lock is held, which could exhaust the pool).
export interface Queryable {
  query: (text: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export interface CreateInviteOpts {
  actor: User;
  // Required for privileged brand invitations: a real Owner row alone is
  // insufficient when the request is operating in a restricted preview.
  request?: Request;
  // Optional DB handle; defaults to the shared sessionPool. Pass a checked-out
  // client when calling under a transaction-scoped lock.
  client?: Queryable;
  email: string;
  role: string;
  organizationId?: string | null;
  brandId?: string | null;
  message?: string | null;
  expiresInHours: number;
  sendEmail: boolean;
  bulkBatchId?: string | null;
}

export type CreateInviteResult =
  | { ok: true; row: any }
  | { ok: false; status: number; error: string };

// Create an invite + (optionally) send the real email. Returns the inserted
// invite row already merged with the email-delivery result, so single + bulk
// callers stay consistent.
export async function createOneInvite(opts: CreateInviteOpts): Promise<CreateInviteResult> {
  const { actor, role, message, expiresInHours, sendEmail, bulkBatchId, organizationId } = opts;
  const dbc: Queryable = opts.client ?? sessionPool;
  const emailLower = opts.email.toLowerCase().trim();
  if (role === "brandadmin") {
    if (!opts.request || opts.request.user?.id !== actor.id || opts.request.session?.viewAsRole) {
      return {ok:false,status:403,error:"Only an unrestricted Owner may invite BrandAdmins"};
    }
    const access = await resolveBrandAccess(opts.request,dbc);
    if (access?.realRole !== "owner" || access.scoped) {
      return {ok:false,status:403,error:"Only an unrestricted Owner may invite BrandAdmins"};
    }
    const authority = (await dbc.query(`SELECT id FROM users WHERE id=$1 AND role='owner' AND enabled=true`,[actor.id])).rows[0];
    if (!authority) return {ok:false,status:403,error:"Only Owners may invite BrandAdmins"};
    if (!await activeBrand(dbc,opts.brandId)) return {ok:false,status:400,error:"An active brand assignment is required"};
    const recipient = (await dbc.query(`SELECT role FROM users WHERE lower(email)=$1`,[emailLower])).rows[0];
    if (recipient && !["user","tester","brandadmin"].includes(recipient.role)) {
      return {ok:false,status:409,error:"Cannot replace an existing privileged account"};
    }
  }
  if (!emailLower) return { ok: false, status: 400, error: "Email is required" };
  // Super-light email shape check — Zod handles deep validation upstream.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailLower)) {
    return { ok: false, status: 400, error: "Invalid email" };
  }

  // Duplicate pending check (case-insensitive — pairs with the
  // uniq_invites_pending_email partial unique index for concurrency safety).
  const existingCheck = await dbc.query(
    `SELECT id FROM invites WHERE lower(email) = $1 AND status = 'pending' LIMIT 1`,
    [emailLower],
  );
  if (existingCheck.rows.length > 0) {
    return { ok: false, status: 409, error: "A pending invite for this email already exists" };
  }

  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);
  const inviterName = actor.name || actor.email;

  let invite: any;
  try {
    const insertResult = await dbc.query(
      `INSERT INTO invites
         (email, invited_by_user_id, invited_by_name, role, status, message, token, expires_at, bulk_batch_id, organization_id, email_delivery_status, brand_id)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        emailLower,
        actor.id,
        inviterName,
        role,
        message || null,
        token,
        expiresAt,
        bulkBatchId || null,
        role === "partner" ? organizationId || null : null,
        sendEmail ? "pending" : "skipped",
        role === "brandadmin" ? opts.brandId : null,
      ],
    );
    invite = insertResult.rows[0];
  } catch (e: any) {
    // Partial unique index race — another caller created the same pending invite.
    if (e?.code === "23505") {
      return { ok: false, status: 409, error: "A pending invite for this email already exists" };
    }
    throw e;
  }

  // If invited email belongs to an existing user, send them an in-app notification too.
  const existingUserResult = await dbc.query(
    `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
    [emailLower],
  );
  if (existingUserResult.rows.length > 0) {
    await dbc.query(
      `INSERT INTO notifications (user_id, category, title, message, icon, is_read)
       VALUES ($1, 'invite', 'You''ve been invited', $2, 'Mail', false)`,
      [
        existingUserResult.rows[0].id,
        `${inviterName} has invited you to the platform with role ${role}`,
      ],
    );
  }

  // Real email delivery (best-effort; failures don't roll back the invite —
  // admins can resend, and the status column tells them why).
  if (sendEmail) {
    const acceptUrl = buildInviteAcceptUrl(token);
    const result = await sendInviteEmail({
      to: emailLower,
      inviterName,
      role,
      message: message || null,
      acceptUrl,
      expiresAt,
    });
    // No-provider configured -> "skipped" (operationally meaningful);
    // real transport failure -> "failed".
    const status = result.sent
      ? "sent"
      : result.source === "none"
        ? "skipped"
        : "failed";
    const updated = await dbc.query(
      `UPDATE invites
          SET email_delivery_status = $1,
              email_last_sent_at = $2,
              email_last_error = $3,
              email_provider = $4
        WHERE id = $5
        RETURNING *`,
      [
        status,
        result.sent ? new Date() : null,
        result.error || null,
        result.source,
        invite.id,
      ],
    );
    return { ok: true, row: updated.rows[0] };
  }

  return { ok: true, row: invite };
}
