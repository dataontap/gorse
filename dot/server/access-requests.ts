import { sessionPool } from "@shared/db";
import { storage } from "./storage";
import { notifyUser } from "./notification-targeting";

export const ACCESS_REQUEST_APPROVABLE_ROLES = [
  "user",
  "tester",
  "agent",
  "admin",
  "owner",
] as const;

export type AccessRequestApprovableRole =
  (typeof ACCESS_REQUEST_APPROVABLE_ROLES)[number];

export interface AccessRequestExistingUser {
  id: string;
  name: string | null;
  role: string;
  enabled: boolean;
}

export interface AccessRequestListItem {
  id: string;
  email: string;
  description: string;
  status: string;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  assignedRole: string | null;
  createdUserId: string | null;
  createdAt: string | null;
  suspicious: boolean;
  existingUser: AccessRequestExistingUser | null;
}

export class AccessRequestApprovalError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AccessRequestApprovalError";
  }
}

export interface ApproveAccessRequestResult {
  ok: true;
  accountAction: "created" | "updated";
  created: boolean;
  userId: string;
  email: string;
  role: AccessRequestApprovableRole;
  previousRole: string | null;
  roleChanged: boolean;
  linkedIdentityPreserved: boolean;
  cohortEnrolled: boolean;
  signInInstructions: string;
}

// Curated list of well-known disposable / throwaway email domains. An attacker
// rotating emails to flood the Owner review queue overwhelmingly uses these
// services, so flagging them lets Owners triage (filter + bulk-dismiss) obvious
// spam without touching legitimate corporate/consumer addresses. This is a
// heuristic hint only — it never blocks a submission, and Owners always make
// the final call.
const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.info",
  "sharklasers.com",
  "grr.la",
  "10minutemail.com",
  "10minutemail.net",
  "temp-mail.org",
  "tempmail.com",
  "tempmailo.com",
  "throwawaymail.com",
  "yopmail.com",
  "yopmail.net",
  "getnada.com",
  "nada.email",
  "dispostable.com",
  "trashmail.com",
  "trashmail.net",
  "maildrop.cc",
  "mohmal.com",
  "fakeinbox.com",
  "spamgourmet.com",
  "mailnesia.com",
  "mytemp.email",
  "emailondeck.com",
  "moakt.com",
  "tempr.email",
  "discard.email",
  "burnermail.io",
  "mailcatch.com",
  "inboxbear.com",
  "tempinbox.com",
  "tmpmail.org",
  "tmpmail.net",
  "33mail.com",
  "spam4.me",
]);

// Returns true when the email's domain matches a known disposable-email
// provider. Case-insensitive; tolerant of surrounding whitespace. Any input
// without a parseable domain is treated as non-disposable (not our job to
// re-validate the address here — the route already validates format).
export function isDisposableEmailDomain(email: string): boolean {
  const at = String(email || "").trim().toLowerCase().lastIndexOf("@");
  if (at < 0) return false;
  const domain = String(email).trim().toLowerCase().slice(at + 1);
  return DISPOSABLE_EMAIL_DOMAINS.has(domain);
}

// De-duplicate demo access requests on email for PENDING rows only. If a
// pending request already exists for this email, refresh it in place (latest
// description + timestamp) instead of piling up a new row in the Owner review
// queue. Non-pending rows (approved/rejected) are never touched, so a repeat
// request after a decision correctly creates a fresh pending row. This is the
// single source of truth for the POST /api/access-requests dedup behavior; the
// guarding test in tests/access-request-dedup.test.ts exercises this helper.
//
// Returns `{ created }`: `true` when a brand-new pending row was inserted,
// `false` when an existing pending row was refreshed in place. The public UI
// uses this so a returning submitter can be told their existing pending
// request was updated (not lost).
export async function upsertPendingAccessRequest(
  email: string,
  description: string,
): Promise<{ created: boolean }> {
  const emailLower = email.toLowerCase();
  const result = await sessionPool.query(
    `WITH updated AS (
       UPDATE access_requests
          SET description = $2, created_at = NOW()
        WHERE email = $1 AND status = 'pending'
       RETURNING id
     ), inserted AS (
       INSERT INTO access_requests (email, description, status)
       SELECT $1, $2, 'pending'
       WHERE NOT EXISTS (SELECT 1 FROM updated)
       RETURNING id
     )
     SELECT EXISTS (SELECT 1 FROM inserted) AS created`,
    [emailLower, description],
  );
  return { created: result.rows[0]?.created !== false };
}

/**
 * List demo access requests (optionally filtered by status), enriched with any
 * existing user account matching each request's email case-insensitively.
 */
export async function listAccessRequests(
  status?: string,
): Promise<AccessRequestListItem[]> {
  const params: any[] = [];
  let where = "";
  if (
    typeof status === "string" &&
    ["pending", "approved", "rejected"].includes(status)
  ) {
    params.push(status);
    where = `WHERE ar.status = $1`;
  }
  const result = await sessionPool.query(
    `SELECT ar.id, ar.email, ar.description, ar.status, ar.reviewed_by_user_id,
            ar.reviewed_by_name, ar.reviewed_at, ar.assigned_role, ar.created_user_id,
            ar.created_at,
            eu.id AS existing_user_id,
            eu.name AS existing_user_name,
            eu.role AS existing_user_role,
            eu.enabled_int AS existing_user_enabled_int
     FROM access_requests ar
     LEFT JOIN LATERAL (
       SELECT u.id, u.name, u.role, (u.enabled)::int AS enabled_int
       FROM users u
       WHERE lower(u.email) = lower(trim(ar.email))
       ORDER BY u.created_at ASC NULLS LAST
       LIMIT 1
     ) eu ON true
     ${where}
     ORDER BY ar.created_at DESC`,
    params,
  );
  return result.rows.map((r: any) => ({
    id: r.id,
    email: r.email,
    description: r.description,
    status: r.status,
    reviewedByUserId: r.reviewed_by_user_id,
    reviewedByName: r.reviewed_by_name,
    reviewedAt: r.reviewed_at,
    assignedRole: r.assigned_role,
    createdUserId: r.created_user_id,
    createdAt: r.created_at,
    // Heuristic spam hint: surfaces requests from known disposable-email
    // providers so Owners can quickly triage and bulk-dismiss junk.
    suspicious: isDisposableEmailDomain(r.email),
    existingUser: r.existing_user_id
      ? {
          id: r.existing_user_id,
          name: r.existing_user_name ?? null,
          role: r.existing_user_role,
          enabled: Number(r.existing_user_enabled_int) === 1,
        }
      : null,
  }));
}

/**
 * Approve a pending demo access request as an Owner.
 *
 * - Brand-new email: creates the user account, enrols it in the sign-in cohort
 *   for first verified sign-in, and marks the request approved.
 * - Existing email: validates that the account is enabled and that approving
 *   would not demote the last active Owner, updates the user's role if changed,
 *   preserves any active linked sign-in identity (or enrols an unlinked account
 *   in the sign-in cohort), marks the request approved, and notifies the user
 *   when their role changed.
 */
export async function approveAccessRequest(params: {
  requestId: string;
  role: AccessRequestApprovableRole;
  actor: { id: string; name?: string | null };
  countOtherActiveOwners?: (excludeUserId: string) => Promise<number>;
}): Promise<ApproveAccessRequestResult> {
  const { requestId, role, actor, countOtherActiveOwners } = params;

  const existingReq = await sessionPool.query(
    `SELECT id, email, status FROM access_requests WHERE id = $1 LIMIT 1`,
    [requestId],
  );
  const request = existingReq.rows[0];
  if (!request) {
    throw new AccessRequestApprovalError(404, "Request not found");
  }
  if (request.status !== "pending") {
    throw new AccessRequestApprovalError(
      409,
      "This request has already been reviewed.",
    );
  }

  const emailLower = String(request.email).toLowerCase().trim();
  const existingUser = await storage.getUserByEmail(emailLower);

  const { enrolSigninCohort, getSigninAccessStatus, clerkIssuer } = await import(
    "./clerk-auth"
  );
  const issuer = clerkIssuer();

  if (existingUser) {
    if (existingUser.enabled === false) {
      throw new AccessRequestApprovalError(
        409,
        "This account is currently disabled. Re-enable the user in Role Management before approving this request.",
      );
    }

    if (existingUser.role === "owner" && role !== "owner") {
      const remaining = countOtherActiveOwners
        ? await countOtherActiveOwners(existingUser.id)
        : Number(
            (
              await sessionPool.query(
                `SELECT COUNT(*)::int AS remaining
                 FROM users
                 WHERE role = 'owner' AND id <> $1 AND enabled IS NOT FALSE`,
                [existingUser.id],
              )
            ).rows[0]?.remaining ?? 0,
          );
      if (remaining === 0) {
        throw new AccessRequestApprovalError(
          400,
          "Cannot demote the last Owner. Promote another user to Owner first.",
        );
      }
    }

    const previousRole = existingUser.role;
    const roleChanged = previousRole !== role;

    if (roleChanged) {
      const updated = await storage.updateUserRole(existingUser.id, role);
      if (!updated) {
        throw new AccessRequestApprovalError(
          500,
          "Account role could not be updated. Please try again.",
        );
      }
    }

    const accessStatus = await getSigninAccessStatus(issuer, existingUser.id);
    let cohortEnrolled = false;
    if (!accessStatus.linked) {
      const cohortResult = await enrolSigninCohort({
        issuer,
        userId: existingUser.id,
        email: emailLower,
        enrolledBy: `user:${actor.id}`,
      });
      cohortEnrolled = cohortResult === "enrolled";
    }

    const updatedReq = await sessionPool.query(
      `UPDATE access_requests
       SET status = 'approved', reviewed_by_user_id = $1, reviewed_by_name = $2,
           reviewed_at = NOW(), assigned_role = $3, created_user_id = $4
       WHERE id = $5 AND status = 'pending'
       RETURNING id`,
      [actor.id, actor.name || null, role, existingUser.id, request.id],
    );
    if (updatedReq.rows.length === 0) {
      throw new AccessRequestApprovalError(
        409,
        "This request has already been reviewed.",
      );
    }

    if (roleChanged) {
      await notifyUser(existingUser.id, {
        category: "account_profile",
        title: "Your role changed",
        message: `Your account role is now ${role}.`,
        icon: "ShieldCheck",
        metadata: { redirectUrl: "/me/settings" },
      });
    }

    const signInInstructions = accessStatus.linked
      ? roleChanged
        ? `Ask ${emailLower} to sign in as usual with their existing account — their role is now ${role}.`
        : `Ask ${emailLower} to sign in as usual with their existing account (role: ${role}).`
      : `Ask ${emailLower} to open the sign-in page and continue with Google or an email code using exactly this address to sign in as ${role}.`;

    return {
      ok: true,
      accountAction: "updated",
      created: false,
      userId: existingUser.id,
      email: emailLower,
      role,
      previousRole,
      roleChanged,
      linkedIdentityPreserved: accessStatus.linked,
      cohortEnrolled,
      signInInstructions,
    };
  }

  const created = await storage.createUser({
    email: emailLower,
    name: emailLower.split("@")[0],
    role,
    mustChangePassword: false,
  } as any);
  const createdUser = created?.id
    ? created
    : await storage.getUserByEmail(emailLower);
  if (!createdUser?.id) {
    throw new AccessRequestApprovalError(
      500,
      "Account could not be created. Please try again.",
    );
  }

  const cohortResult = await enrolSigninCohort({
    issuer,
    userId: createdUser.id,
    email: emailLower,
    enrolledBy: `user:${actor.id}`,
  });

  await sessionPool.query(
    `UPDATE access_requests
     SET status = 'approved', reviewed_by_user_id = $1, reviewed_by_name = $2,
         reviewed_at = NOW(), assigned_role = $3, created_user_id = $4
     WHERE id = $5`,
    [actor.id, actor.name || null, role, createdUser.id, request.id],
  );

  return {
    ok: true,
    accountAction: "created",
    created: true,
    userId: createdUser.id,
    email: emailLower,
    role,
    previousRole: null,
    roleChanged: false,
    linkedIdentityPreserved: false,
    cohortEnrolled: cohortResult === "enrolled",
    signInInstructions: `Ask ${emailLower} to open the sign-in page and continue with Google or an email code using exactly this address.`,
  };
}
