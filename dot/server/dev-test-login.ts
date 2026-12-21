import type { Express, Request, Response } from "express";
import { sessionPool } from "@shared/db";
import { DEMO_OWNER_EMAIL, getDevTestLoginEmails } from "./special-access";
import { isDevTestLoginAllowed, isRecoveryMode, shouldSkipAutomaticJobs } from "./recovery-mode";
import "./clerk-auth"; // express-session SessionData augmentation (devTestLogin/clerkAuth)

interface SeededOwnerRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  enabled: boolean;
}

/**
 * Dev-only seeded test login (Task #161).
 *
 * Used by the Owner walkthrough recorder (`scripts/record-walkthrough.ts`) and
 * the automated check scripts to issue a real `connect.sid` app-context
 * session without going through the live Clerk sign-in flow, which the
 * recording bot can't perform.
 *
 * SECURITY:
 *   - This route is a hard-refusal 404 unless BOTH conditions are true at the
 *     time of the request:
 *       (1) NODE_ENV !== "production"
 *       (2) process.env.ENABLE_TEST_LOGIN === "1"
 *   - The guard is checked on every call, not just at registration, so even if
 *     this module is mistakenly bundled into a production build the route is
 *     still inert unless the operator has explicitly opted in.
 *   - It only ever logs in a *seeded* owner account (default
 *     `demo-owner@oxio.local`, or any address already present in the DB). It
 *     never creates an account with a non-default password / arbitrary role
 *     supplied by the caller.
 *   - The route MUST NEVER ship to production. The task readme reinforces
 *     that prerequisite.
 */
export function registerDevTestLoginRoute(app: Express) {
  app.post("/api/dev/test-login", async (req: Request, res: Response) => {
    if (!isDevTestLoginAllowed()) {
      return res.status(404).end();
    }

    if (typeof req.body?.inviteToken === "string") {
      return acceptInviteForDevTestLogin(req, res, req.body.inviteToken, req.body?.name);
    }

    const requestedEmail = (req.body?.email ?? DEMO_OWNER_EMAIL).toString().toLowerCase().trim();
    // Only ever allow the configured demo/bootstrap accounts. The allowlist is
    // env-driven (DEV_TEST_LOGIN_EMAILS / BOOTSTRAP_OWNER_EMAILS) and defaults
    // to the demo owner + bootstrap owner(s). This keeps the surface area tight
    // even when the env-var guard is on, and stops the addresses from being
    // hardcoded here. See server/special-access.ts.
    const ALLOWED = new Set(getDevTestLoginEmails());
    if (!ALLOWED.has(requestedEmail)) {
      return res.status(400).json({ message: "Email not in dev test-login allowlist" });
    }

    try {
      // Use the regular pg Pool with an explicit column list, not the
      // neon-http drizzle client and not storage.getUserByEmail / .createUser.
      // Reasons:
      //   - storage.* would do `SELECT *` and include columns from the schema
      //     (e.g. organization_id) that may not exist on every deployment.
      //   - storage.createUser would also kick off Dot end-user provisioning
      //     for the demo account, which we explicitly do not want.
      const fetchUser = async (): Promise<SeededOwnerRow | undefined> => {
        const r = await sessionPool.query<SeededOwnerRow>(
          `SELECT id, email, name, role, enabled
             FROM users
            WHERE lower(email) = lower($1)
            LIMIT 1`,
          [requestedEmail],
        );
        return r.rows[0];
      };

      let user = await fetchUser();
      if (!user) {
        // Recovery and jobs-paused boots support only an already-existing test
        // account. Do not synthesize a demo owner while validating an unknown
        // database or while automatic startup writes are disabled.
        if (shouldSkipAutomaticJobs()) {
          return res.status(404).json({
            message: isRecoveryMode()
              ? "Seeded owner not found in recovery mode"
              : "Seeded owner not found while automatic jobs are paused",
          });
        }
        if (requestedEmail !== DEMO_OWNER_EMAIL) {
          return res.status(404).json({ message: "Seeded owner not found" });
        }
        await sessionPool.query(
          `INSERT INTO users (email, name, first_name, last_name, role, oxio_sync_status, enabled)
           VALUES ($1, $2, $3, $4, 'owner', 'linked', true)
           ON CONFLICT (email) DO UPDATE SET role = 'owner'`,
          [requestedEmail, "Demo Owner", "Demo", "Owner"],
        );
        user = await fetchUser();
        if (!user) {
          return res.status(500).json({ message: "Failed to create demo owner" });
        }
      }

      const sessionUser = user;
      if (sessionUser.enabled === false) {
        return res.status(403).json({ message: "Seeded account is disabled" });
      }
      // Clerk mode: there is no Passport login. The app-context session carries
      // a development-only marker that server/clerk-auth.ts honours ONLY while
      // isDevTestLoginAllowed() is true (never in production) and only when the
      // request carries no Clerk identity. Rotate the session id first so a
      // pre-existing anonymous/other session cannot be upgraded in place.
      req.session.regenerate((regenErr) => {
        if (regenErr) {
          console.error("[dev-test-login] session regenerate failed:", regenErr);
          return res.status(500).json({ message: "Login failed" });
        }
        req.session.devTestLogin = { userId: sessionUser.id, at: Date.now() };
        delete req.session.clerkAuth;
        req.session.save((saveErr) => {
          if (saveErr) {
            console.error("[dev-test-login] session save failed:", saveErr);
            return res.status(500).json({ message: "Login failed" });
          }
          res.json({ id: sessionUser.id, email: sessionUser.email, role: sessionUser.role });
        });
      });
    } catch (err: any) {
      console.error("[dev-test-login] error:", err);
      res.status(500).json({ message: err?.message || "Internal error" });
    }
  });

  if (isDevTestLoginAllowed() && !shouldSkipAutomaticJobs()) {
    console.warn(
      "[dev-test-login] /api/dev/test-login is ENABLED. " +
        "This route MUST NEVER be reachable in production.",
    );
    void seedDemoAgentProfiles().catch((err) =>
      console.warn("[dev-test-login] demo agent seed failed:", err?.message ?? err),
    );
  }
}

/**
 * Development-only invitation acceptance WITHOUT a Clerk session, for the
 * automated lifecycle checks (e.g. scripts/check-e2e-invite-activation.mjs)
 * that need HTTP sessions for brand-new invited users. It runs the exact same
 * transactional admission as a verified Clerk sign-in (linkVerifiedIdentity):
 * the invitation is the authority (role/org/brand/expiry/retraction checks,
 * one-time acceptance, race protection). The caller supplies only the token;
 * the email comes from the invitation, never from the request body.
 *
 * The synthetic identity lives under its own issuer that can never be a Clerk
 * identity store, so it can neither bind nor shadow a real Clerk subject.
 * Same hard gate as the seeded login: 404 unless isDevTestLoginAllowed().
 */
export const DEV_TEST_LOGIN_ISSUER = "dev-test-login";

async function acceptInviteForDevTestLogin(req: Request, res: Response, rawToken: string, rawName: unknown) {
  const token = rawToken.trim();
  if (!token || token.length > 256) return res.status(400).json({ message: "Invalid invite token" });
  const name = typeof rawName === "string" ? rawName.trim().slice(0, 120) : "";
  try {
    const invite = await sessionPool.query<{ email: string }>(`SELECT email FROM invites WHERE token=$1 LIMIT 1`, [token]);
    if (!invite.rows[0]) return res.status(404).json({ code: "not_eligible", error: "Invite not found." });
    const email = invite.rows[0].email.toLowerCase().trim();
    const [firstName, ...rest] = name.split(/\s+/).filter(Boolean);
    const { linkVerifiedIdentity, LinkError } = await import("./clerk-auth");
    let result: Awaited<ReturnType<typeof linkVerifiedIdentity>>;
    try {
      result = await linkVerifiedIdentity(
        { clerkUserId: `${DEV_TEST_LOGIN_ISSUER}:${email}`, email, firstName: firstName ?? null, lastName: rest.join(" ") || null },
        { issuer: DEV_TEST_LOGIN_ISSUER, req, recoveryMode: isRecoveryMode(), inviteToken: token },
      );
    } catch (error: any) {
      if (error instanceof LinkError) return res.status(error.status).json({ code: error.code, error: error.message });
      throw error;
    }
    const user = (await sessionPool.query<SeededOwnerRow>(
      `SELECT id, email, name, role, enabled FROM users WHERE id=$1 LIMIT 1`,
      [result.userId],
    )).rows[0];
    if (!user || user.enabled === false) return res.status(403).json({ code: "account_disabled", error: "Account unavailable" });
    req.session.regenerate((regenErr) => {
      if (regenErr) return res.status(500).json({ message: "Login failed" });
      req.session.devTestLogin = { userId: user.id, at: Date.now() };
      delete req.session.clerkAuth;
      req.session.save((saveErr) => {
        if (saveErr) return res.status(500).json({ message: "Login failed" });
        res.status(201).json({
          id: user.id,
          email: user.email,
          role: result.brandWorkspace ? "brandadmin" : result.inviteRole ?? user.role,
          returnTo: result.brandWorkspace ? "/brand-workspace" : "/me",
        });
      });
    });
  } catch (err: any) {
    console.error("[dev-test-login] invite acceptance error:", err);
    res.status(500).json({ message: err?.message || "Internal error" });
  }
}

// Seed a few distinct demo agent profiles so skill-based routing has
// out-of-the-box data. Idempotent and dev-only (gated by ENABLE_TEST_LOGIN).
async function seedDemoAgentProfiles(): Promise<void> {
  const demos: Array<{
    email: string;
    firstName: string;
    lastName: string;
    skills: string[];
    tier: number;
  }> = [
    { email: "agent-billing@oxio.local", firstName: "Billie", lastName: "Bills", skills: ["billing", "general"], tier: 1 },
    { email: "agent-network@oxio.local", firstName: "Nick", lastName: "Network", skills: ["network", "technical", "device"], tier: 2 },
    { email: "agent-activation@oxio.local", firstName: "Alex", lastName: "Activator", skills: ["activation", "account"], tier: 1 },
  ];
  for (const d of demos) {
    const u = await sessionPool.query<{ id: string }>(
      `INSERT INTO users (email, name, first_name, last_name, role, oxio_sync_status, enabled)
       VALUES ($1, $2, $3, $4, 'agent', 'linked', true)
       ON CONFLICT (email) DO UPDATE SET role = 'agent', enabled = true
       RETURNING id`,
      [d.email, `${d.firstName} ${d.lastName}`, d.firstName, d.lastName],
    );
    const userId = u.rows[0]?.id;
    if (!userId) continue;
    await sessionPool.query(
      `INSERT INTO agent_profiles (user_id, skills, tier, max_concurrent, active)
       VALUES ($1, $2::text[], $3, 10, true)
       ON CONFLICT (user_id) DO UPDATE
         SET skills = EXCLUDED.skills, tier = EXCLUDED.tier, active = true`,
      [userId, d.skills, d.tier],
    );
  }
}
