// Task #701 regression check — enterprise SSO entry points after the Clerk
// migration.
//
// Verifies:
//   HTTP surface (against the running dev server on :5000):
//     1. POST /api/sso/lookup still resolves an active tenant by slug, domain,
//        and work email (tenant records remain the organization-assignment
//        source of truth, and the lookup contract is used by SCIM tooling).
//     2. Unknown and suspended tenants both return a generic 404 (no
//        enumeration of configured-but-disabled tenants).
//     3. Public login/callback routes enforce tenant status + protocol
//        themselves: suspended tenants and protocol-mismatched routes redirect
//        to the sign-in page with error=sso_unavailable even by direct slug.
//     4. OIDC callback without session state fails safe (error=sso_failed).
//   Session establishment (establishSsoAppSession, direct):
//     5-7. NO application session is ever issued from a tenant assertion any
//        more — unknown, disabled and enabled accounts all end in an audited
//        redirect to /sign-in?error=sso_migrated, req.logIn is never called
//        and no sso_user_sessions row is written. (Browser authentication is
//        Clerk-only; see docs/auth-clerk-cutover.md § Enterprise SSO.)
//     8-10. A sanitized returnTo is carried on that redirect; hostile values
//        are dropped.
//
// Run: npx tsx scripts/check-sso-login.ts   (dev server must be running)
import { establishSsoAppSession, SSO_MIGRATED_REDIRECT } from "../server/sso/sso-routes";
import { db } from "@shared/db";
import { enterpriseTenants, users, ssoUserSessions } from "@shared/schema";
import { eq, like, inArray } from "drizzle-orm";

const BASE = process.env.CHECK_BASE_URL || "http://localhost:5000";
const TAG = `sso701check`;
const ACTIVE_SLUG = `${TAG}-active`;
const SUSPENDED_SLUG = `${TAG}-suspended`;
const ACTIVE_DOMAIN = `${TAG}-active.example.com`;
const SUSPENDED_DOMAIN = `${TAG}-suspended.example.com`;

let failures = 0;
function check(label: string, ok: boolean, extra?: unknown) {
  if (ok) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label}`, extra ?? "");
  }
}

async function lookup(identifier: string) {
  const res = await fetch(`${BASE}/api/sso/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier }),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function redirectOf(path: string) {
  const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
  return { status: res.status, location: res.headers.get("location") || "" };
}

function makeMockReqRes(tenant: any) {
  const calls: { loggedInUser?: any; redirect?: string } = {};
  const req: any = {
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    headers: { "user-agent": "check-sso-login" },
    session: { viewAsRole: "user", returnTo: "/admin" },
    // Legacy Passport hook: must never be invoked any more.
    logIn(user: any, cb: (err?: any) => void) {
      calls.loggedInUser = user;
      cb();
    },
  };
  const res: any = {
    redirect(url: string) {
      calls.redirect = url;
    },
  };
  return { req, res, calls };
}

async function cleanup() {
  const tenants = await db
    .select({ id: enterpriseTenants.id })
    .from(enterpriseTenants)
    .where(like(enterpriseTenants.metadataUrlSlug, `${TAG}%`));
  if (tenants.length) {
    await db.delete(ssoUserSessions).where(inArray(ssoUserSessions.tenantId, tenants.map((t) => t.id)));
  }
  await db.delete(enterpriseTenants).where(like(enterpriseTenants.metadataUrlSlug, `${TAG}%`));
  await db.delete(users).where(like(users.email, `${TAG}%`));
}

(async () => {
  await cleanup();

  // Seed tenants (OIDC issuer is Google's public discovery doc — reachable
  // without credentials, so the login route can build a real redirect).
  await db.insert(enterpriseTenants).values({
    tenantName: "Task701 Active",
    domainName: ACTIVE_DOMAIN,
    metadataUrlSlug: ACTIVE_SLUG,
    protocol: "OIDC",
    status: "active",
    oidcIssuerUrl: "https://accounts.google.com",
    oidcClientId: "dummy-client-id",
  });
  const [activeTenant] = await db
    .select()
    .from(enterpriseTenants)
    .where(eq(enterpriseTenants.metadataUrlSlug, ACTIVE_SLUG));
  await db.insert(enterpriseTenants).values({
    tenantName: "Task701 Suspended",
    domainName: SUSPENDED_DOMAIN,
    metadataUrlSlug: SUSPENDED_SLUG,
    protocol: "OIDC",
    status: "suspended",
    oidcIssuerUrl: "https://accounts.google.com",
    oidcClientId: "dummy-client-id",
  });

  console.log("HTTP: tenant lookup");
  const bySlug = await lookup(ACTIVE_SLUG);
  check("lookup by slug returns login URL", bySlug.status === 200 && bySlug.body.loginUrl === `/api/sso/${ACTIVE_SLUG}/oidc/login`, bySlug);
  const byDomain = await lookup(ACTIVE_DOMAIN);
  check("lookup by domain returns login URL", byDomain.status === 200 && byDomain.body.loginUrl === `/api/sso/${ACTIVE_SLUG}/oidc/login`, byDomain);
  const byEmail = await lookup(`someone@${ACTIVE_DOMAIN.toUpperCase()}`);
  check("lookup by work email (case-insensitive) returns login URL", byEmail.status === 200 && byEmail.body.loginUrl === `/api/sso/${ACTIVE_SLUG}/oidc/login`, byEmail);
  const unknown = await lookup("no-such-org-xyz");
  check("unknown org returns 404", unknown.status === 404, unknown);
  const suspended = await lookup(SUSPENDED_SLUG);
  check("suspended tenant returns generic 404", suspended.status === 404 && JSON.stringify(suspended.body) === JSON.stringify(unknown.body), suspended);

  console.log("HTTP: public route gating");
  const activeLogin = await redirectOf(`/api/sso/${ACTIVE_SLUG}/oidc/login`);
  check("active tenant OIDC login redirects to IdP", activeLogin.status === 302 && activeLogin.location.startsWith("https://accounts.google.com/"), activeLogin);
  const suspLogin = await redirectOf(`/api/sso/${SUSPENDED_SLUG}/oidc/login`);
  check("suspended tenant direct-slug login rejected", suspLogin.status === 302 && suspLogin.location.includes("error=sso_unavailable"), suspLogin);
  const mismatch = await redirectOf(`/api/sso/${ACTIVE_SLUG}/saml/login`);
  check("protocol mismatch (SAML route on OIDC tenant) rejected", mismatch.status === 302 && mismatch.location.includes("error=sso_unavailable"), mismatch);
  const noState = await redirectOf(`/api/sso/${ACTIVE_SLUG}/oidc/callback?code=x&state=y`);
  check("OIDC callback without session state fails safe", noState.status === 302 && noState.location.includes("error=sso_failed"), noState);
  const suspCallback = await redirectOf(`/api/sso/${SUSPENDED_SLUG}/oidc/callback?code=x&state=y`);
  check("suspended tenant callback rejected", suspCallback.status === 302 && suspCallback.location.includes("error=sso_unavailable"), suspCallback);

  console.log("Session establishment (establishSsoAppSession) — migrated, never issues a session");
  // 5. unknown email
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: `${TAG}-missing@nowhere.example.com`,
      sessionIndex: "s1",
      nameId: "n1",
    });
    check("unknown email -> sso_migrated redirect, no login", calls.redirect === SSO_MIGRATED_REDIRECT && !calls.loggedInUser, calls);
    check("stale app context (role preview / returnTo) is cleared", !req.session.viewAsRole && !req.session.returnTo, req.session);
  }
  // 6. disabled account (re-fetch after insert — .returning() can come back
  // empty even though the row was inserted)
  await db.insert(users).values({ email: `${TAG}-disabled@example.com`, name: "Disabled", enabled: false });
  const [disabledUser] = await db.select().from(users).where(eq(users.email, `${TAG}-disabled@example.com`));
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: disabledUser.email,
      sessionIndex: "s2",
      nameId: "n2",
    });
    check("disabled account -> sso_migrated redirect, no login", calls.redirect === SSO_MIGRATED_REDIRECT && !calls.loggedInUser, calls);
  }
  // 7. enabled account — the critical one: a valid tenant assertion for a real,
  // enabled account must NOT become an application session any more.
  await db.insert(users).values({ email: `${TAG}-enabled@example.com`, name: "Enabled", enabled: true });
  const [enabledUser] = await db.select().from(users).where(eq(users.email, `${TAG}-enabled@example.com`));
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: enabledUser.email,
      sessionIndex: "s3-task701",
      nameId: "n3",
    });
    check("enabled account -> req.logIn NEVER called", !calls.loggedInUser, calls);
    check("enabled account -> redirected to the managed sign-in with error=sso_migrated", calls.redirect === SSO_MIGRATED_REDIRECT, calls);
    const rows = await db.select().from(ssoUserSessions).where(eq(ssoUserSessions.sessionIndex, "s3-task701"));
    check("no SSO session row is persisted", rows.length === 0, rows);
  }

  console.log("returnTo: deep link carried onto the migrated redirect (Task #737)");
  // 8. valid returnTo is forwarded
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: enabledUser.email,
      sessionIndex: "s4-task737",
      nameId: "n4",
    }, "/me");
    check("returnTo=/me -> carried as a query parameter", calls.redirect === `${SSO_MIGRATED_REDIRECT}&returnTo=%2Fme`, calls);
  }
  // 9. invalid returnTo is rejected
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: enabledUser.email,
      sessionIndex: "s5-task737",
      nameId: "n5",
    }, "https://evil.com");
    check("invalid returnTo (absolute URL) -> dropped", calls.redirect === SSO_MIGRATED_REDIRECT, calls);
  }
  // 10. no returnTo
  {
    const { req, res, calls } = makeMockReqRes(activeTenant);
    await establishSsoAppSession(req, res, activeTenant, {
      email: enabledUser.email,
      sessionIndex: "s6-task737",
      nameId: "n6",
    }, null);
    check("no returnTo -> plain migrated redirect", calls.redirect === SSO_MIGRATED_REDIRECT, calls);
  }

  console.log("HTTP: returnTo forwarded through OIDC login route");
  // 11. /api/sso/lookup loginUrl is used as the base; the client appends returnTo
  const bySlugForReturn = await lookup(ACTIVE_SLUG);
  check(
    "lookup loginUrl is a relative SSO path (client appends ?returnTo)",
    bySlugForReturn.status === 200 &&
      typeof bySlugForReturn.body.loginUrl === "string" &&
      bySlugForReturn.body.loginUrl.startsWith("/api/sso/"),
    bySlugForReturn,
  );
  // 12. OIDC login route stores a valid returnTo in session and ignores an invalid one
  {
    // valid returnTo: expect a 302 to the IdP (session.returnTo is set server-side)
    const withReturn = await redirectOf(`/api/sso/${ACTIVE_SLUG}/oidc/login?returnTo=%2Fme`);
    check(
      "OIDC login with valid returnTo still redirects to IdP",
      withReturn.status === 302 && withReturn.location.startsWith("https://accounts.google.com/"),
      withReturn,
    );
    // invalid returnTo: route must still proceed (redirect to IdP), just ignores the value
    const badReturn = await redirectOf(`/api/sso/${ACTIVE_SLUG}/oidc/login?returnTo=https%3A%2F%2Fevil.com`);
    check(
      "OIDC login with invalid returnTo still redirects to IdP (value ignored)",
      badReturn.status === 302 && badReturn.location.startsWith("https://accounts.google.com/"),
      badReturn,
    );
  }

  await cleanup();

  if (failures) {
    console.error(`\n${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\nAll SSO login checks passed.");
  process.exit(0);
})().catch(async (err) => {
  console.error("check-sso-login crashed:", err);
  try {
    await cleanup();
  } catch {}
  process.exit(1);
});
