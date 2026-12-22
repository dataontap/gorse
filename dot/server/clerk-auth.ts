// Managed Clerk authentication → local application identity bridge.
//
// Clerk verifies WHO is calling (session cookie → `getAuth(req)`), the
// application decides WHAT they may do from its own `users` row. The two are
// joined by a durable, environment-scoped `auth_identities` binding that is
// never derived from an email claim or client-supplied metadata at request
// time. See docs/auth-clerk-cutover.md for the operating model.
//
// Request contract preserved for the rest of the server:
//   * `req.user`             → the local `users` row (secrets stripped) or undefined
//   * `req.isAuthenticated()` → boolean
//   * `req.session.viewAsRole` and brand-workspace context keep living in the
//     express-session store, but that store is now ONLY app context: every
//     app session is bound to the Clerk user+session that created it and is
//     regenerated whenever the verified identity changes or disappears.
import type { Express, Request, Response, NextFunction } from "express";
import type { IncomingMessage } from "http";
import { clerkMiddleware, getAuth, clerkClient, authenticateRequest } from "@clerk/express";
import { publishableKeyFromHost, parsePublishableKey } from "@clerk/shared/keys";
import { sessionPool } from "@shared/db";
import type { User } from "@shared/schema";
import { storage } from "./storage";
import { CLERK_PROXY_PATH, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";
import { isDevTestLoginAllowed, isRecoveryMode } from "./recovery-mode";
import { isDatabaseConnectionError } from "../shared/database-errors";
import { logAuthActivity, logFailedLogin } from "./middleware/activity-logger";
import { notifyReferrerOfAcceptedInvite } from "./referral";
import { acceptBrandInvite } from "./brandadmin-invites";
import { sanitizeReturnTo, isSubscriberPortalPath } from "./return-to";
import { getEffectiveRole } from "./middleware/auth";
import { enrolConfiguredSigninRecovery } from "./clerk-signin-recovery";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export function isClerkConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.CLERK_SECRET_KEY && !!env.CLERK_PUBLISHABLE_KEY;
}

/**
 * Identity-store scope for bindings. Development and Production are separate
 * Clerk instances with separate publishable keys, so the Frontend API host
 * encoded in the key is a stable, environment-specific issuer identifier that
 * is the same for the request path and the operator CLI.
 */
export function clerkIssuer(env: NodeJS.ProcessEnv = process.env): string {
  const parsed = parsePublishableKey(env.CLERK_PUBLISHABLE_KEY);
  if (!parsed?.frontendApi) {
    throw new Error("CLERK_PUBLISHABLE_KEY is missing or malformed; cannot determine the identity issuer");
  }
  return `https://${parsed.frontendApi}`;
}

export function clerkInstanceType(env: NodeJS.ProcessEnv = process.env): "development" | "production" | "unknown" {
  const parsed = parsePublishableKey(env.CLERK_PUBLISHABLE_KEY);
  return parsed?.instanceType === "production" ? "production" : parsed?.instanceType === "development" ? "development" : "unknown";
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AuthDenialCode =
  | "not_linked"
  | "account_disabled"
  | "account_missing"
  | "identity_revoked";

export type LinkFailureCode =
  | "no_clerk_session"
  | "unverified_email"
  | "no_email"
  | "ambiguous_identity"
  | "account_disabled"
  | "identity_conflict"
  | "not_eligible"
  | "expired_invite"
  | "invite_conflict"
  | "recovery_mode"
  | "internal_error";

interface AppSessionAuth {
  clerkUserId: string;
  clerkSessionId: string | null;
  boundAt: number;
}

declare module "express-session" {
  interface SessionData {
    /** Verified Clerk identity this app-context session was issued for. */
    clerkAuth?: AppSessionAuth;
    /** Development-only test login marker (see server/dev-test-login.ts). */
    devTestLogin?: { userId: string; at: number };
  }
}
// The request-level identity contract (req.user / isAuthenticated / clerkAuth /
// authDenied) is declared in types/express.d.ts and populated by
// clerkIdentityBridge below.

export interface ResolvedIdentity {
  identityId: string;
  userId: string;
}

// ---------------------------------------------------------------------------
// Identity lookups (pg pool — these run on every request and must be cheap)
// ---------------------------------------------------------------------------

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

export async function findActiveIdentity(
  issuer: string,
  subject: string,
  db: Queryable = sessionPool,
): Promise<(ResolvedIdentity & { revoked: boolean }) | undefined> {
  const r = await db.query(
    `SELECT id, user_id, revoked_at FROM auth_identities
      WHERE provider='clerk' AND issuer=$1 AND subject=$2
      LIMIT 1`,
    [issuer, subject],
  );
  const row = r.rows[0];
  if (!row) return undefined;
  return { identityId: row.id, userId: row.user_id, revoked: !!row.revoked_at };
}

const lastSeenTouched = new Map<string, number>();
function touchIdentityLastSeen(identityId: string) {
  const now = Date.now();
  const last = lastSeenTouched.get(identityId) ?? 0;
  if (now - last < 5 * 60_000) return;
  lastSeenTouched.set(identityId, now);
  if (lastSeenTouched.size > 5000) lastSeenTouched.clear();
  void sessionPool
    .query(`UPDATE auth_identities SET last_seen_at=now() WHERE id=$1`, [identityId])
    .catch(() => undefined);
}

/** Load the local user for authorization, with secrets stripped. */
export async function loadLocalUser(userId: string): Promise<User | undefined> {
  const user = await storage.getUser(userId);
  return user ?? undefined;
}

// ---------------------------------------------------------------------------
// App-context session management
// ---------------------------------------------------------------------------

async function deactivateBrandWorkspaceSession(sessionId: string | undefined) {
  if (!sessionId) return;
  await sessionPool
    .query(`UPDATE brand_workspace_sessions SET active=false WHERE session_id=$1`, [sessionId])
    .catch(() => undefined);
}

/** Replace the current app-context session with a fresh, empty one. */
export function regenerateAppSession(req: Request): Promise<void> {
  const previousId = req.sessionID;
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.regenerate !== "function") return resolve();
    req.session.regenerate((err) => {
      if (err) return reject(err);
      void deactivateBrandWorkspaceSession(previousId);
      resolve();
    });
  });
}

/** Destroy the app-context session (no Clerk identity present any more). */
export function destroyAppSession(req: Request): Promise<void> {
  const previousId = req.sessionID;
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.destroy !== "function") return resolve();
    req.session.destroy((err) => {
      if (err) return reject(err);
      void deactivateBrandWorkspaceSession(previousId);
      resolve();
    });
  });
}

function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.save !== "function") return resolve();
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

// ---------------------------------------------------------------------------
// Request bridge
// ---------------------------------------------------------------------------

/** Mount the managed Clerk middleware with the canonical multi-host key wiring. */
export function clerkRequestMiddleware() {
  return clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
    // This server also serves the pages, so a returning visitor's document
    // request can be redirected to Clerk to refresh the session. In production
    // that must use the same proxy as the browser: clerk.<domain> has no
    // certificate for managed apps. Same gate as clerkProxyMiddleware.
    ...(process.env.NODE_ENV === "production"
      ? { proxyUrl: `https://${getClerkProxyHost(req) ?? ""}${CLERK_PROXY_PATH}` }
      : {}),
  }));
}

function readClerkAuth(req: Request): { userId: string | null; sessionId: string | null } {
  try {
    const auth: any = getAuth(req);
    return { userId: auth?.userId ?? null, sessionId: auth?.sessionId ?? null };
  } catch {
    // clerkMiddleware did not run for this request (should not happen in the
    // wired app, but never treat an unreadable state as authenticated).
    return { userId: null, sessionId: null };
  }
}

function installPassportCompat(req: Request) {
  (req as any).user = undefined;
  (req as any).isAuthenticated = function (this: Request) {
    return !!this.user;
  };
  (req as any).isUnauthenticated = function (this: Request) {
    return !this.user;
  };
}

/**
 * Express middleware: resolves the verified Clerk identity into `req.user`
 * using the durable local binding, keeps the app-context session bound to
 * that identity, and fails closed when the identity store is unavailable.
 */
export async function clerkIdentityBridge(req: Request, res: Response, next: NextFunction) {
  installPassportCompat(req);
  const issuer = clerkIssuer();
  const { userId: clerkUserId, sessionId: clerkSessionId } = readClerkAuth(req);
  (req as any).clerkAuth = clerkUserId ? { userId: clerkUserId, sessionId: clerkSessionId } : null;
  const session = req.session;

  try {
    if (clerkUserId) {
      // Bind the app-context session to exactly this verified identity. Any
      // change of Clerk user OR Clerk session (re-login) rotates the app
      // session, which clears role previews and brand-workspace context.
      const bound = session?.clerkAuth;
      if (session && (!bound || bound.clerkUserId !== clerkUserId || bound.clerkSessionId !== clerkSessionId)) {
        if (bound || session.devTestLogin || session.viewAsRole) await regenerateAppSession(req);
        req.session.clerkAuth = { clerkUserId, clerkSessionId, boundAt: Date.now() };
        delete req.session.devTestLogin;
      }

      const identity = await findActiveIdentity(issuer, clerkUserId);
      if (!identity) {
        (req as any).authDenied = "not_linked" satisfies AuthDenialCode;
      } else if (identity.revoked) {
        (req as any).authDenied = "identity_revoked" satisfies AuthDenialCode;
      } else {
        const user = await loadLocalUser(identity.userId);
        if (!user) {
          (req as any).authDenied = "account_missing" satisfies AuthDenialCode;
        } else if (user.enabled === false) {
          (req as any).authDenied = "account_disabled" satisfies AuthDenialCode;
        } else {
          (req as any).user = user;
          touchIdentityLastSeen(identity.identityId);
        }
      }
    } else if (session?.clerkAuth) {
      // Clerk session is gone (signed out / expired / revoked): the app
      // context issued for it must not outlive it.
      await destroyAppSession(req);
    } else if (session?.devTestLogin && isDevTestLoginAllowed()) {
      // Development-only. isDevTestLoginAllowed() is false in production by
      // construction, so a leaked marker can never authenticate there.
      const user = await loadLocalUser(session.devTestLogin.userId);
      if (user && user.enabled !== false) (req as any).user = user;
    } else if (session?.devTestLogin) {
      delete req.session.devTestLogin;
    }
  } catch (error) {
    if (isDatabaseConnectionError(error)) {
      return res.status(503).json({ error: "Authentication is temporarily unavailable" });
    }
    console.error("[clerk-auth] identity bridge failed:", (error as Error)?.message || error);
    return res.status(503).json({ error: "Authentication could not be verified" });
  }
  next();
}

/**
 * Resolve the local user id an app-context session is bound to, for code that
 * re-reads the stored session mid-request (e.g. long-running downloads) to make
 * sure the principal has not changed. Returns undefined when the session is
 * not bound to an admitted identity any more.
 */
export async function resolveSessionPrincipal(
  session: { clerkAuth?: AppSessionAuth; devTestLogin?: { userId: string } } | undefined | null,
): Promise<string | undefined> {
  if (!session) return undefined;
  if (session.clerkAuth?.clerkUserId) {
    const identity = await findActiveIdentity(clerkIssuer(), session.clerkAuth.clerkUserId);
    return identity && !identity.revoked ? identity.userId : undefined;
  }
  if (session.devTestLogin?.userId && isDevTestLoginAllowed()) return session.devTestLogin.userId;
  return undefined;
}

// ---------------------------------------------------------------------------
// Origin / CSRF protection for cookie-authenticated writes
// ---------------------------------------------------------------------------

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requestOriginAllowed(req: {
  method: string;
  headers: IncomingMessage["headers"];
}, env: NodeJS.ProcessEnv = process.env): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite === "cross-site") return false;
  const origin = req.headers.origin;
  if (!origin || origin === "null") return true; // same-origin form posts/non-browser clients carry no Origin
  let originHost: string;
  try {
    originHost = new URL(String(origin)).host.toLowerCase();
  } catch {
    return false;
  }
  const expected = new Set<string>();
  const forwarded = req.headers["x-forwarded-host"];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  for (const h of [rawForwarded?.split(",")[0], req.headers.host]) {
    if (h) expected.add(String(h).trim().toLowerCase());
  }
  for (const extra of String(env.AUTH_ALLOWED_ORIGINS || "").split(",")) {
    const v = extra.trim().toLowerCase();
    if (v) expected.add(v.replace(/^https?:\/\//, ""));
  }
  return expected.has(originHost);
}

/**
 * Cookie-authenticated mutating API requests must come from this site. Only
 * requests that are authenticated by a browser cookie (Clerk session or the
 * dev test-login marker) are subject to the check; machine clients that use
 * API keys, HMAC, bearer or Basic credentials are unaffected because they
 * carry no browser identity.
 */
export function cookieWriteOriginGuard(req: Request, res: Response, next: NextFunction) {
  if (!req.user && !(req as any).clerkAuth) return next();
  if (!req.path.startsWith("/api")) return next();
  if (requestOriginAllowed(req)) return next();
  return res.status(403).json({ error: "Cross-site request rejected" });
}

// ---------------------------------------------------------------------------
// Identity binding (first verified sign-in, invitations, owner relink)
// ---------------------------------------------------------------------------

export class LinkError extends Error {
  constructor(public code: LinkFailureCode, message: string, public status = 403) {
    super(message);
  }
}

export interface VerifiedClerkProfile {
  clerkUserId: string;
  email: string; // lower-cased verified primary email
  firstName?: string | null;
  lastName?: string | null;
  imageUrl?: string | null;
}

/** Fetch the Clerk user and return its verified primary email (lower-cased). */
export async function loadVerifiedClerkProfile(clerkUserId: string): Promise<VerifiedClerkProfile> {
  const cu: any = await clerkClient.users.getUser(clerkUserId);
  return verifiedEmailProfile(clerkUserId, cu);
}

export function verifiedEmailProfile(clerkUserId: string, cu: any): VerifiedClerkProfile {
  const addresses: any[] = cu?.emailAddresses ?? [];
  const primary = addresses.find((a) => a.id === cu.primaryEmailAddressId) ?? addresses[0];
  if (!primary?.emailAddress) throw new LinkError("no_email", "Your sign-in provider did not supply an email address.");
  if (cu?.externalAccounts?.length || cu?.samlAccounts?.length ||
      !["email_code", "email_link"].includes(primary.verification?.strategy)) {
    throw new LinkError("unverified_email", "Sign in with email and verify your address through Clerk. Social sign-in is not supported.");
  }
  if (primary.verification?.status !== "verified") {
    throw new LinkError("unverified_email", "Verify your email address with your sign-in provider, then try again.");
  }
  return {
    clerkUserId,
    email: String(primary.emailAddress).toLowerCase().trim(),
    firstName: cu.firstName ?? null,
    lastName: cu.lastName ?? null,
    imageUrl: cu.imageUrl ?? null,
  };
}

async function insertIdentity(
  db: Queryable,
  params: { issuer: string; subject: string; userId: string; email: string; via: "first_login" | "invite" | "owner_relink" | "migration"; linkedBy?: string | null },
) {
  await db.query(
    `INSERT INTO auth_identities(provider, issuer, subject, user_id, verified_email, linked_via, linked_by_user_id)
     VALUES ('clerk', $1, $2, $3, $4, $5, $6)`,
    [params.issuer, params.subject, params.userId, params.email, params.via, params.linkedBy ?? null],
  );
}

/**
 * Bind a verified Clerk identity to a local account. Admission authority is
 * (in order): an existing binding, an explicit eligible legacy cohort entry
 * whose email matches exactly, or a valid application invitation. Database
 * email equality alone never grants access. Everything runs in one
 * transaction with row locks so concurrent first logins or invite races
 * resolve to exactly one binding.
 */
export interface LinkResult {
  userId: string;
  via: "existing" | "first_login" | "invite";
  inviteRole?: string;
  brandWorkspace?: boolean;
  /**
   * Set when the identity was admitted (cohort claim) but the invitation
   * token presented alongside could not be applied. Admission stands; the
   * invitation stays in whatever state it was and the caller surfaces why.
   */
  inviteError?: { code: LinkFailureCode; message: string; status: number };
}

export async function linkVerifiedIdentity(
  profile: VerifiedClerkProfile,
  opts: { issuer: string; req?: Request; recoveryMode?: boolean; inviteToken?: string | null },
): Promise<LinkResult> {
  const { issuer } = opts;
  const email = profile.email;
  const inviteToken = typeof opts.inviteToken === "string" && opts.inviteToken.trim() ? opts.inviteToken.trim() : null;

  // Fast path: already bound.
  const existingIdentity = await findActiveIdentity(issuer, profile.clerkUserId);
  if (existingIdentity?.revoked) {
    throw new LinkError("identity_conflict", "This sign-in identity was revoked. Ask an Dot admin to review your account.");
  }
  if (existingIdentity) {
    if (inviteToken && !opts.recoveryMode) {
      return acceptInviteForLinkedUser(existingIdentity.userId, profile, inviteToken);
    }
    return { userId: existingIdentity.userId, via: "existing" };
  }

  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    // Serialize all binding attempts for this email (and this subject).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`clerk-link:${issuer}:${email}`]);

    const again = await findActiveIdentity(issuer, profile.clerkUserId, client);
    if (again && !again.revoked) {
      await client.query("COMMIT");
      return { userId: again.userId, via: "existing" };
    }

    // Case-insensitive collision: two distinct local accounts for one address
    // can never be resolved automatically.
    const candidates = await client.query(
      `SELECT id, email, role, enabled FROM users WHERE lower(email)=$1 ORDER BY created_at ASC FOR UPDATE`,
      [email],
    );
    if (candidates.rows.length > 1) {
      throw new LinkError("ambiguous_identity", "More than one account matches this email. Ask an Dot admin to resolve it before signing in.");
    }
    const candidate = candidates.rows[0] as { id: string; email: string; role: string; enabled: boolean } | undefined;

    // 1) Explicit legacy cohort (operator-enrolled, exact lower-cased email).
    if (candidate) {
      // Narrow, expiring operator enrollment for an incomplete production
      // cutover. It only stages the normal cohort claim below, preserving all
      // existing admission gates and the account's original role and data.
      if (process.env.CLERK_SIGNIN_RECOVERY_ACCOUNTS) {
        await enrolConfiguredSigninRecovery(client, {
          issuer,
          configuredIssuer: clerkIssuer(),
          userId: candidate.id,
          verifiedEmail: email,
          config: process.env.CLERK_SIGNIN_RECOVERY_ACCOUNTS,
        });
      }
      const cohort = await client.query(
        `SELECT user_id FROM auth_signin_cohort
          WHERE issuer=$1 AND user_id=$2 AND email_lower=$3 AND claimed_at IS NULL AND withdrawn_at IS NULL
          FOR UPDATE`,
        [issuer, candidate.id, email],
      );
      if (cohort.rows.length) {
        if (candidate.enabled === false) throw new LinkError("account_disabled", "Your account has been disabled. Contact an Dot admin for assistance.");
        const other = await client.query(
          `SELECT 1 FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL`,
          [issuer, candidate.id],
        );
        if (other.rows.length) {
          throw new LinkError("identity_conflict", "This account is already connected to a different sign-in identity. Ask an Dot admin to review it.");
        }
        await insertIdentity(client, { issuer, subject: profile.clerkUserId, userId: candidate.id, email, via: "first_login" });
        await client.query(
          `UPDATE auth_signin_cohort SET claimed_at=now() WHERE issuer=$1 AND user_id=$2`,
          [issuer, candidate.id],
        );
        await client.query("COMMIT");
        if (inviteToken && !opts.recoveryMode) {
          // The account is admitted; a token presented with this first sign-in
          // (e.g. a BrandAdmin assignment) is applied through the linked-user
          // path so it is not left pending. Failure is reported, not fatal.
          try {
            const accepted = await acceptInviteForLinkedUser(candidate.id, profile, inviteToken);
            return { ...accepted, via: "first_login" };
          } catch (error) {
            if (error instanceof LinkError) {
              return { userId: candidate.id, via: "first_login", inviteError: { code: error.code, message: error.message, status: error.status } };
            }
            throw error;
          }
        }
        return { userId: candidate.id, via: "first_login" };
      }
    }

    // 2) Application invitation (the admission authority for new people).
    if (opts.recoveryMode) {
      throw new LinkError("recovery_mode", "New account activation is unavailable while the application is in recovery mode.", 503);
    }
    const inviteRes = inviteToken
      ? await client.query(
          `SELECT id, role, invited_by_user_id, expires_at, status, organization_id, brand_id, lower(email) AS email_lower
             FROM invites WHERE token=$1 LIMIT 1 FOR UPDATE`,
          [inviteToken],
        )
      : await client.query(
          `SELECT id, role, invited_by_user_id, expires_at, status, organization_id, brand_id, lower(email) AS email_lower
             FROM invites WHERE lower(email)=$1 AND status='pending'
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [email],
        );
    const invite = inviteRes.rows[0];
    if (inviteToken) {
      // Token-addressed acceptance: the link must belong to the verified email
      // and still be pending, otherwise it is an explicit, non-silent failure.
      if (!invite) throw new LinkError("not_eligible", "Invite not found.", 404);
      if (invite.email_lower !== email) {
        throw new LinkError("invite_conflict", "This invitation was sent to a different email address. Sign in with the invited address.", 409);
      }
      if (invite.status !== "pending") throw new LinkError("invite_conflict", "This invite has already been used or revoked.", 409);
    }
    const inviteExpired = !!(invite && invite.expires_at && new Date(invite.expires_at) <= new Date());
    if (invite && inviteExpired) {
      throw new LinkError("expired_invite", "Your invite has expired. Ask an Dot admin to send you a new one.", 410);
    }
    if (!invite) {
      if (!candidate && !inviteToken) {
        const created = await client.query(`INSERT INTO users(email, first_name, last_name, role) VALUES ($1,$2,$3,'user') RETURNING id`, [email,profile.firstName,profile.lastName]);
        const userId = created.rows[0].id;
        await insertIdentity(client, {issuer, subject: profile.clerkUserId, userId, email, via: "first_login"});
        await client.query("COMMIT");
        return {userId, via:"first_login"};
      }
      if (candidate) {
        throw new LinkError("not_eligible", "This account is not yet enabled for the new sign-in. Ask an Dot admin to enable it or send you an invitation.");
      }
      throw new LinkError("not_eligible", "You do not have an invite. Ask an Dot admin to send you one before signing in.");
    }

    if (invite.role === "brandadmin") {
      // An existing account that is already bound to a different sign-in
      // identity is refused BEFORE any grant is touched: a brand assignment
      // must never land on an account this subject cannot sign in to.
      if (candidate) {
        if (candidate.enabled === false) throw new LinkError("account_disabled", "Your account has been disabled. Contact an Dot admin for assistance.");
        const other = await client.query(
          `SELECT 1 FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL`,
          [issuer, candidate.id],
        );
        if (other.rows.length) {
          throw new LinkError("identity_conflict", "This account is already connected to a different sign-in identity. Ask an Dot admin to review it.", 409);
        }
      }
      // BrandAdmin acceptance keeps its own Owner-authority transaction; the
      // identity binding is written INSIDE that transaction (beforeCommit) so
      // role change, grant, invitation consumption and binding are atomic.
      await client.query("ROLLBACK");
      let userId: string;
      try {
        userId = await acceptBrandInvite({
          ...(inviteToken ? { token: inviteToken } : {}),
          verifiedEmail: email,
          name: [profile.firstName, profile.lastName].filter(Boolean).join(" ") || undefined,
          beforeCommit: async (db, acceptedUserId) => {
            const same = await findActiveIdentity(issuer, profile.clerkUserId, db);
            if (same && !same.revoked && same.userId === acceptedUserId) return;
            if (same && !same.revoked) {
              throw new LinkError("identity_conflict", "This sign-in identity is already connected to another account.", 409);
            }
            const bound = await db.query(
              `SELECT 1 FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL`,
              [issuer, acceptedUserId],
            );
            if (bound.rows.length) {
              throw new LinkError("identity_conflict", "This account is already connected to a different sign-in identity. Ask an Dot admin to review it.", 409);
            }
            await insertIdentity(db, { issuer, subject: profile.clerkUserId, userId: acceptedUserId, email, via: "invite" });
          },
        });
      } catch (error) {
        if (error instanceof LinkError) throw error;
        if ((error as { code?: string })?.code === "23505") {
          // Unique-index race on the binding: everything rolled back.
          throw new LinkError("identity_conflict", "This sign-in identity is already connected to another account.", 409);
        }
        throw new LinkError("invite_conflict", "Brand invitation cannot be accepted. Ask an Owner to review the assignment.", 409);
      }
      return { userId, via: "invite", inviteRole: "brandadmin", brandWorkspace: true };
    }

    let userId: string;
    let newAccount = false;
    const displayName = [profile.firstName, profile.lastName].filter(Boolean).join(" ") || email.split("@")[0];
    if (candidate) {
      if (candidate.enabled === false) throw new LinkError("account_disabled", "Your account has been disabled. Contact an Dot admin for assistance.");
      await client.query(`SELECT id FROM users WHERE id=$1 FOR UPDATE`, [candidate.id]);
      const protectedSubject = await client.query(
        `SELECT 1 FROM users WHERE id=$1 AND (role='brandadmin' OR EXISTS(SELECT 1 FROM brand_admin_assignments WHERE user_id=users.id))`,
        [candidate.id],
      );
      if (protectedSubject.rows.length) {
        throw new LinkError("invite_conflict", "BrandAdmin accounts require administrator-controlled assignment changes.", 409);
      }
      const other = await client.query(
        `SELECT 1 FROM auth_identities WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL`,
        [issuer, candidate.id],
      );
      if (other.rows.length) {
        throw new LinkError("identity_conflict", "This account is already connected to a different sign-in identity. Ask an Dot admin to review it.", 409);
      }
      // Existing account re-invited: keep the DB role exactly as is.
      userId = candidate.id;
    } else {
      // New account: role/org come verbatim from the invitation. Created on
      // the binding transaction so account, identity and invite consumption
      // are atomic (mirrors storage.createUser's name split; the Dot
      // end-user provisioning it schedules runs after COMMIT below).
      const parts = displayName.trim().split(/\s+/);
      const inserted = await client.query(
        `INSERT INTO users(email, name, first_name, last_name, profile_image, role, organization_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          email,
          displayName,
          parts[0] || null,
          parts.slice(1).join(" ") || null,
          profile.imageUrl ?? null,
          invite.role,
          invite.role === "partner" && invite.organization_id ? invite.organization_id : null,
        ],
      );
      userId = inserted.rows[0].id;
      newAccount = true;
    }

    await insertIdentity(client, { issuer, subject: profile.clerkUserId, userId, email, via: "invite" });
    const consumed = await client.query(
      `UPDATE invites SET status='accepted', accepted_at=now(), accepted_by_user_id=$1 WHERE id=$2 AND status='pending' RETURNING id`,
      [userId, invite.id],
    );
    if (!consumed.rows.length) throw new LinkError("invite_conflict", "This invite has already been used or revoked.", 409);
    await client.query("COMMIT");
    if (newAccount && invite.role !== "owner") {
      try {
        const { provisionUserAsync } = await import("./oxio-provisioning");
        provisionUserAsync(userId);
      } catch (err) {
        console.error("[Dot] Failed to schedule provisioning:", err);
      }
    }
    await notifyReferrerOfAcceptedInvite(invite.invited_by_user_id, displayName).catch(() => undefined);
    return { userId, via: "invite", inviteRole: invite.role };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Token-addressed invitation accepted by an identity that is already linked.
 * Mirrors the legacy "courtesy accept" for re-invited members: the invite is
 * consumed without changing the account's role. A BrandAdmin invitation keeps
 * its Owner-authority transaction (acceptBrandInvite) which may legitimately
 * change the role of an ordinary user/tester account.
 */
async function acceptInviteForLinkedUser(
  userId: string,
  profile: VerifiedClerkProfile,
  inviteToken: string,
): Promise<{ userId: string; via: "existing"; inviteRole?: string; brandWorkspace?: boolean }> {
  const client = await sessionPool.connect();
  let invite: any;
  try {
    await client.query("BEGIN");
    invite = (await client.query(
      `SELECT id, role, invited_by_user_id, expires_at, status, lower(email) AS email_lower
         FROM invites WHERE token=$1 LIMIT 1 FOR UPDATE`,
      [inviteToken],
    )).rows[0];
    if (!invite) throw new LinkError("not_eligible", "Invite not found.", 404);
    if (invite.email_lower !== profile.email) {
      throw new LinkError("invite_conflict", "This invitation was sent to a different email address. Sign in with the invited address.", 409);
    }
    if (invite.status !== "pending") throw new LinkError("invite_conflict", "This invite has already been used or revoked.", 409);
    if (invite.expires_at && new Date(invite.expires_at) <= new Date()) {
      throw new LinkError("expired_invite", "Your invite has expired. Ask an Dot admin to send you a new one.", 410);
    }
    if (invite.role === "brandadmin") {
      await client.query("ROLLBACK");
      try {
        // authenticatedUserId makes acceptBrandInvite refuse (inside its own
        // transaction, before any grant) unless the invited account IS the
        // signed-in account; nothing is consumed on mismatch.
        const acceptedId = await acceptBrandInvite({ token: inviteToken, verifiedEmail: profile.email, authenticatedUserId: userId });
        if (acceptedId !== userId) throw new Error("mismatch");
      } catch {
        throw new LinkError("invite_conflict", "Brand invitation cannot be accepted. Ask an Owner to review the assignment.", 409);
      }
      return { userId, via: "existing", inviteRole: "brandadmin", brandWorkspace: true };
    }
    const owner = (await client.query(`SELECT id FROM users WHERE id=$1 AND lower(email)=$2 AND enabled IS DISTINCT FROM false`, [userId, profile.email])).rows[0];
    if (!owner) throw new LinkError("invite_conflict", "This invitation does not belong to the signed-in account.", 409);
    await client.query(
      `UPDATE invites SET status='accepted', accepted_at=now(), accepted_by_user_id=$1 WHERE id=$2 AND status='pending'`,
      [userId, invite.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  await notifyReferrerOfAcceptedInvite(invite.invited_by_user_id, [profile.firstName, profile.lastName].filter(Boolean).join(" ") || profile.email).catch(() => undefined);
  return { userId, via: "existing", inviteRole: invite.role };
}

/**
 * Enrol an existing local account in the explicit sign-in cohort: the person
 * who proves ownership of exactly this email at the identity provider may
 * claim the account on first sign-in in THIS environment. Idempotent; a
 * withdrawn entry is re-enrolled, a claimed one is left untouched.
 */
export async function enrolSigninCohort(
  params: { issuer: string; userId: string; email: string; enrolledBy: string },
  db: Queryable = sessionPool,
): Promise<"enrolled" | "already_claimed"> {
  const email = params.email.toLowerCase().trim();
  const r = await db.query(
    `INSERT INTO auth_signin_cohort(issuer, user_id, email_lower, enrolled_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (issuer, user_id) DO UPDATE
       SET email_lower = EXCLUDED.email_lower,
           enrolled_by = EXCLUDED.enrolled_by,
           enrolled_at = now(),
           withdrawn_at = NULL,
           withdrawn_reason = NULL
       WHERE auth_signin_cohort.claimed_at IS NULL
     RETURNING user_id`,
    [params.issuer, params.userId, email, params.enrolledBy],
  );
  return r.rows.length ? "enrolled" : "already_claimed";
}

// ---------------------------------------------------------------------------
// Administrative sign-in access tools (replace password administration)
// ---------------------------------------------------------------------------

export interface SigninAccessStatus {
  issuer: string;
  linked: boolean;
  identities: Array<{
    linkedVia: string;
    linkedAt: string | null;
    lastSeenAt: string | null;
    verifiedEmail: string | null;
    revokedAt: string | null;
    revokedReason: string | null;
  }>;
  cohort: {
    emailLower: string;
    enrolledAt: string | null;
    enrolledBy: string;
    claimedAt: string | null;
    withdrawnAt: string | null;
    withdrawnReason: string | null;
  } | null;
}

/** Read-only view of a member's sign-in binding in the current environment. */
export async function getSigninAccessStatus(issuer: string, userId: string, db: Queryable = sessionPool): Promise<SigninAccessStatus> {
  const idents = await db.query(
    `SELECT linked_via, linked_at::text AS linked_at, last_seen_at::text AS last_seen_at, verified_email,
            revoked_at::text AS revoked_at, revoked_reason
       FROM auth_identities WHERE issuer=$1 AND user_id=$2
      ORDER BY (revoked_at IS NULL) DESC, linked_at DESC LIMIT 20`,
    [issuer, userId],
  );
  const cohort = await db.query(
    `SELECT email_lower, enrolled_at::text AS enrolled_at, enrolled_by, claimed_at::text AS claimed_at,
            withdrawn_at::text AS withdrawn_at, withdrawn_reason
       FROM auth_signin_cohort WHERE issuer=$1 AND user_id=$2`,
    [issuer, userId],
  );
  const identities = idents.rows.map((r: any) => ({
    linkedVia: r.linked_via,
    linkedAt: r.linked_at,
    lastSeenAt: r.last_seen_at,
    verifiedEmail: r.verified_email,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
  }));
  const c = cohort.rows[0];
  return {
    issuer,
    linked: identities.some((i) => !i.revokedAt),
    identities,
    cohort: c
      ? { emailLower: c.email_lower, enrolledAt: c.enrolled_at, enrolledBy: c.enrolled_by, claimedAt: c.claimed_at, withdrawnAt: c.withdrawn_at, withdrawnReason: c.withdrawn_reason }
      : null,
  };
}

/**
 * Revoke the member's active sign-in binding in this environment. The row is
 * kept as history (never deleted); the person is denied on their next request
 * and any sockets fail revalidation. Optionally re-enrol the account so the
 * person can claim it again with a (new) verified identity for the same email.
 */
export async function revokeSigninAccess(params: {
  issuer: string; userId: string; actorId: string; reason: string; reenrol: boolean;
}, db: Queryable = sessionPool): Promise<{ revoked: number; reenrolled: boolean }> {
  const r = await db.query(
    `UPDATE auth_identities SET revoked_at=now(), revoked_reason=$3
      WHERE issuer=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`,
    [params.issuer, params.userId, `${params.reason} (by user:${params.actorId})`.slice(0, 500)],
  );
  let reenrolled = false;
  if (params.reenrol) {
    const user = await loadLocalUser(params.userId);
    if (user?.email && user.enabled !== false) {
      // A revoked binding frees the (issuer,user) slot; the cohort row must be
      // re-opened so the next verified sign-in with this email can claim it.
      await db.query(`UPDATE auth_signin_cohort SET claimed_at=NULL WHERE issuer=$1 AND user_id=$2`, [params.issuer, params.userId]);
      await enrolSigninCohort({ issuer: params.issuer, userId: params.userId, email: user.email, enrolledBy: `user:${params.actorId}` }, db);
      reenrolled = true;
    }
  }
  return { revoked: r.rows.length, reenrolled };
}

/** Withdraw an unclaimed cohort entry (the account can no longer be claimed on first sign-in). */
export async function withdrawSigninCohort(params: { issuer: string; userId: string; actorId: string; reason: string }, db: Queryable = sessionPool): Promise<boolean> {
  const r = await db.query(
    `UPDATE auth_signin_cohort SET withdrawn_at=now(), withdrawn_reason=$3
      WHERE issuer=$1 AND user_id=$2 AND claimed_at IS NULL AND withdrawn_at IS NULL RETURNING user_id`,
    [params.issuer, params.userId, `${params.reason} (by user:${params.actorId})`.slice(0, 500)],
  );
  return r.rows.length > 0;
}

// ---------------------------------------------------------------------------
// WebSocket upgrade verification
// ---------------------------------------------------------------------------

export interface SocketIdentity {
  userId: string;
  role: string;
  clerkUserId: string | null;
  clerkSessionId: string | null;
  devTestLogin: boolean;
}

/**
 * Verify the Clerk session cookie carried by a WebSocket upgrade request and
 * resolve it to a local user through the same binding rules as HTTP requests.
 * Returns undefined for anonymous sockets. Foreign origins are rejected.
 */
export async function authenticateSocketUpgrade(
  req: IncomingMessage,
  opts: { devTestLoginUserId?: string | null } = {},
): Promise<SocketIdentity | undefined> {
  const origin = req.headers.origin;
  if (origin && origin !== "null" && !requestOriginAllowed({ method: "POST", headers: req.headers })) {
    throw new Error("foreign_origin");
  }
  if (isClerkConfigured()) {
    const state: any = await authenticateRequest({
      clerkClient,
      request: req as any,
      options: {
        publishableKey: publishableKeyFromHost(getClerkProxyHost(req) ?? "", process.env.CLERK_PUBLISHABLE_KEY),
      },
    });
    if (state?.status === "signed-in") {
      const auth: any = state.toAuth();
      const clerkUserId: string | null = auth?.userId ?? null;
      if (clerkUserId) {
        const identity = await findActiveIdentity(clerkIssuer(), clerkUserId);
        if (!identity || identity.revoked) return undefined;
        const user = await loadLocalUser(identity.userId);
        if (!user || user.enabled === false) return undefined;
        return { userId: user.id, role: user.role, clerkUserId, clerkSessionId: auth?.sessionId ?? null, devTestLogin: false };
      }
    }
  }
  if (opts.devTestLoginUserId && isDevTestLoginAllowed()) {
    const user = await loadLocalUser(opts.devTestLoginUserId);
    if (user && user.enabled !== false) {
      return { userId: user.id, role: user.role, clerkUserId: null, clerkSessionId: null, devTestLogin: true };
    }
  }
  return undefined;
}

/**
 * Periodic revalidation for long-lived sockets: the Clerk session must still
 * be active and the local account must still be enabled with the same role.
 * Returns false when the socket must be closed.
 */
export async function revalidateSocketIdentity(identity: SocketIdentity): Promise<boolean> {
  try {
    const user = await loadLocalUser(identity.userId);
    if (!user || user.enabled === false || user.role !== identity.role) return false;
    if (identity.devTestLogin) return isDevTestLoginAllowed();
    if (!identity.clerkSessionId || !identity.clerkUserId) return false;
    const binding = await findActiveIdentity(clerkIssuer(), identity.clerkUserId);
    if (!binding || binding.revoked || binding.userId !== identity.userId) return false;
    const session: any = await clerkClient.sessions.getSession(identity.clerkSessionId);
    if (!session || session.status !== "active") return false;
    if (session.expireAt && Number(session.expireAt) <= Date.now()) return false;
    return true;
  } catch {
    // Fail closed: an unverifiable session must not keep streaming.
    return false;
  }
}

// ---------------------------------------------------------------------------
// HTTP routes: /api/auth/user, /api/auth/link, role-view, app-context logout
// ---------------------------------------------------------------------------

const VIEW_AS_ROLES = new Set(["agent", "user", "tester", "partner", "curp", "admin"]);

export function registerClerkAuthRoutes(app: Express) {
  // Current-user contract. 204 = no application identity (anonymous OR a Clerk
  // session that is not linked yet); the client calls /api/auth/link to find
  // out which. 403 = linked but denied (disabled/revoked).
  app.get("/api/auth/user", (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const denied = (req as any).authDenied as AuthDenialCode | undefined;
    if (!req.user) {
      if (denied && denied !== "not_linked") {
        return res.status(403).json({ code: denied, message: denialMessage(denied) });
      }
      return res.status(204).end();
    }
    const realUser = req.user as User;
    const effectiveRole = getEffectiveRole(req);
    const access = (req as any).brandAccess;
    if (access?.scoped) {
      return res.json({
        id: realUser.id, email: realUser.email, name: realUser.name,
        role: "brandadmin", realRole: access.realRole, viewAsRole: null,
        mustChangePassword: false,
        brandWorkspace: access.brand ? { brand: access.brand, contextKey: access.contextKey } : { blocked: true },
      });
    }
    const sessionView = req.session?.viewAsRole;
    const viewAsRole = sessionView && VIEW_AS_ROLES.has(sessionView) ? sessionView : null;
    if (!isRecoveryMode()) {
      void import("./middleware/activity-logger").then(({ logUserActivity }) =>
        logUserActivity(realUser.id, "session_touch", "auth", "Authenticated session check", req, "session", null, { source: "/api/auth/user" }),
      ).catch(() => undefined);
    }
    res.json({ ...realUser, mustChangePassword: false, role: effectiveRole, realRole: realUser.role, viewAsRole });
  });

  // Establish (or confirm) the local binding for the verified Clerk session.
  app.post("/api/auth/link", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const clerk = (req as any).clerkAuth as { userId: string; sessionId: string | null } | null;
    if (!clerk?.userId) {
      return res.status(401).json({ code: "no_clerk_session", message: "Sign in first." });
    }
    const denied = (req as any).authDenied as AuthDenialCode | undefined;
    const inviteToken = typeof req.body?.inviteToken === "string" && req.body.inviteToken.trim()
      ? req.body.inviteToken.trim().slice(0, 256)
      : null;
    if (req.user && !inviteToken) {
      return res.json({ linked: true, via: "existing", id: (req.user as User).id, role: getEffectiveRole(req) });
    }
    if (denied && denied !== "not_linked") {
      return res.status(403).json({ code: denied, message: denialMessage(denied) });
    }
    let profile: VerifiedClerkProfile | undefined;
    try {
      profile = await loadVerifiedClerkProfile(clerk.userId);
      const result = await linkVerifiedIdentity(profile, { issuer: clerkIssuer(), req, recoveryMode: isRecoveryMode(), inviteToken });
      const user = await loadLocalUser(result.userId);
      if (!user) return res.status(500).json({ code: "internal_error", message: "Account could not be loaded." });
      if (user.enabled === false) {
        return res.status(403).json({ code: "account_disabled", message: denialMessage("account_disabled") });
      }
      // Fresh binding: start in the real role and record the login side effects
      // that the legacy callbacks performed (audit + spending reminder). An
      // accepted invitation may have changed the role, so any preview ends too.
      if (result.via !== "existing" || result.inviteRole) {
        delete req.session.viewAsRole;
      }
      if (result.via !== "existing" && !isRecoveryMode()) {
        await logAuthActivity(user.id, "login", req).catch(() => undefined);
        await resetSpendingNotificationOnLogin(user.id);
      }
      // Optional deep-link into the subscriber portal: staff auto-enter the
      // downgrade-only "View as User" preview (mirrors the legacy callbacks).
      const returnTo = sanitizeReturnTo(req.body?.returnTo);
      if (result.via !== "existing" && isSubscriberPortalPath(returnTo) && (user.role === "admin" || user.role === "owner")) {
        req.session.viewAsRole = "user";
      }
      await saveSession(req).catch(() => undefined);
      return res.status(result.via === "existing" ? 200 : 201).json({
        linked: true,
        via: result.via,
        id: user.id,
        role: result.brandWorkspace ? "brandadmin" : user.role,
        ...(result.inviteRole ? { inviteAccepted: true, inviteRole: result.inviteRole } : {}),
        ...(result.inviteError ? { inviteError: { code: result.inviteError.code, message: result.inviteError.message } } : {}),
        ...(result.brandWorkspace ? { returnTo: "/brand-workspace" } : returnTo ? { returnTo } : {}),
      });
    } catch (error) {
      if (error instanceof LinkError) {
        if (!isRecoveryMode()) await logFailedLogin(profile?.email || `clerk:${clerk.userId}`, error.code, req).catch(() => undefined);
        return res.status(error.status).json({ code: error.code, message: error.message });
      }
      if (isDatabaseConnectionError(error)) {
        return res.status(503).json({ code: "unavailable", message: "Authentication is temporarily unavailable." });
      }
      console.error("[clerk-auth] link failed:", (error as Error)?.message || error);
      if (!isRecoveryMode()) await logFailedLogin(profile?.email || `clerk:${clerk.userId}`, "internal_error", req).catch(() => undefined);
      return res.status(500).json({ code: "internal_error", message: "An unexpected error occurred." });
    }
  });

  // Clear APPLICATION context only. The browser session itself is ended by
  // Clerk's client signOut(); this endpoint is called alongside it so role
  // previews, brand-workspace context and agent presence never outlive the
  // identity, even if the Clerk cookie is already gone.
  app.post("/api/auth/logout", async (req, res) => {
    const user = req.user as User | undefined;
    if (!isRecoveryMode() && user && (user.role === "agent" || user.role === "admin" || user.role === "owner")) {
      try {
        const { upsertAgentPresence } = await import("./storage");
        await upsertAgentPresence(user.id, "offline");
      } catch (e) {
        console.warn("[auth/logout] presence cleanup failed:", (e as Error).message);
      }
    }
    try {
      await destroyAppSession(req);
    } catch {
      return res.status(500).json({ message: "Failed to clear application session" });
    }
    if (user && !isRecoveryMode()) await logAuthActivity(user.id, "logout", req).catch(() => undefined);
    res.clearCookie("connect.sid");
    res.json({ message: "Application session cleared" });
  });
}

function denialMessage(code: AuthDenialCode): string {
  switch (code) {
    case "account_disabled":
      return "Your account has been disabled. Contact an Dot admin for assistance.";
    case "identity_revoked":
      return "This sign-in identity was revoked. Ask an Dot admin to review your account.";
    case "account_missing":
      return "Your account no longer exists. Contact an Dot admin.";
    default:
      return "Your sign-in is not connected to an account yet.";
  }
}

async function resetSpendingNotificationOnLogin(userId: string) {
  try {
    const { db } = await import("@shared/db");
    const { userSpending } = await import("@shared/schema");
    const { eq } = await import("drizzle-orm");
    const [spending] = await db.select().from(userSpending).where(eq(userSpending.userId, userId));
    if (spending) {
      const totalSpent = parseFloat(spending.totalSpent || "0");
      const spendingLimit = parseFloat(spending.spendingLimit || "1000");
      if (totalSpent >= spendingLimit && spending.limitNotificationDismissed) {
        await db.update(userSpending).set({ limitNotificationDismissed: false, limitNotificationDismissedAt: null }).where(eq(userSpending.userId, userId));
      }
    }
  } catch (error) {
    console.error("Failed to reset spending notification:", error);
  }
}
