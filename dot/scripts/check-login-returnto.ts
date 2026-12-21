// Validation: /me deep link through sign-in + collapsed role-preview banner.
//
// Static checks lock in the code shape (sanitizer wired into every entry
// path, sign-in page /me link, banner collapsed by default). Unit checks
// exercise the server sanitizer directly. Live checks confirm the deep-link
// round-trip against the running dev server using the development test-login
// (the only non-Clerk way to obtain an application session, and only when
// ENABLE_TEST_LOGIN=1 outside production).
//
// Run: npx tsx scripts/check-login-returnto.ts

import { readFileSync } from "node:fs";
import { sanitizeReturnTo, isSubscriberPortalPath } from "../server/return-to";

const BASE = process.env.CHECK_BASE_URL || "http://localhost:5000";
let failures = 0;

function check(name: string, ok: boolean, detail?: string) {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// ---------- [0] sanitizer unit checks ----------
console.log("[0] returnTo sanitizer");
const accepted: string[] = ["/me", "/me/plans?tab=history", "/partner"];
for (const p of accepted) check(`accepts ${p}`, sanitizeReturnTo(p) === p);
const rejected: [string, unknown][] = [
  ["absolute http URL", "http://evil.com/me"],
  ["absolute https URL", "https://evil.com"],
  ["protocol-relative //", "//evil.com"],
  ["backslash trick", "/\\evil.com"],
  ["embedded scheme", "/redirect?url=https://evil.com"],
  ["newline injection", "/me\r\nSet-Cookie: x=1"],
  ["login loop", "/login?returnTo=/me"],
  ["sign-in loop", "/sign-in?returnTo=/me"],
  ["api path", "/api/auth/logout"],
  ["non-string", { path: "/me" }],
  ["empty string", ""],
  ["overlong path", "/" + "a".repeat(600)],
];
for (const [name, v] of rejected) check(`rejects ${name}`, sanitizeReturnTo(v) === null);

// Subscriber-portal path detector (drives staff auto "View as User").
for (const p of ["/me", "/me/plans", "/me?tab=usage"]) {
  check(`isSubscriberPortalPath accepts ${p}`, isSubscriberPortalPath(p) === true);
}
for (const p of ["/mesa", "/admin", "/", null as any, undefined as any]) {
  check(`isSubscriberPortalPath rejects ${String(p)}`, isSubscriberPortalPath(p) === false);
}

// ---------- [1] static source checks ----------
console.log("[1] static source checks");
const clerkAuth = readFileSync("server/clerk-auth.ts", "utf8");
{
  const linkStart = clerkAuth.indexOf('"/api/auth/link"');
  const link = clerkAuth.slice(linkStart, linkStart + 4000);
  check("identity link echoes only a sanitized returnTo",
    linkStart >= 0 && link.includes("sanitizeReturnTo(req.body?.returnTo)"));
  check("identity link auto-enters View as User on /me deep link for staff",
    /isSubscriberPortalPath\(returnTo\)[\s\S]{0,200}viewAsRole = "user"/.test(link));
}
const ssoRoutes = readFileSync("server/sso/sso-routes.ts", "utf8");
check("legacy SSO finish re-sanitizes returnTo and never issues a session",
  /const destination = sanitizeReturnTo\(returnTo\)/.test(ssoRoutes) && !/req\.logIn\(/.test(ssoRoutes));
const authRoutes = readFileSync("server/auth-routes.ts", "utf8");
check("retired google entry forwards only a sanitized returnTo",
  /sanitizeReturnTo\(req\.query\.returnTo\)/.test(authRoutes) && !/passport\.authenticate/.test(authRoutes));

const returnLib = readFileSync("client/src/lib/auth-return.ts", "utf8");
check("client sanitizer rejects auth-page loops and api paths",
  returnLib.includes('"/login", "/sign-in", "/sign-up"') && returnLib.includes('raw.startsWith("/api/")'));
check("consumeStashedReturnTo removes the stored value",
  /function consumeStashedReturnTo[\s\S]{0,300}removeItem\(RETURN_TO_KEY\)/.test(returnLib));

const signInPage = readFileSync("client/src/pages/sign-in.tsx", "utf8");
check("sign-in page stashes ?returnTo= from the URL", /sanitizeReturnTo\(params\.get\("returnTo"\)\)/.test(signInPage) && /stashReturnTo\(query\.returnTo\)/.test(signInPage));
check("sign-in page links to the subscriber portal (/me)",
  /data-testid="link-subscriber-portal"/.test(signInPage) && /\/me`\}/.test(signInPage));
check("sign-in page shows the OXIOnetwork.com/me copy",
  signInPage.includes("Open OXIOnetwork.com/me"));
check("sign-in uses the exact managed Clerk component wiring",
  /<SignIn\s[\s\S]{0,200}routing="path"[\s\S]{0,200}path=\{SIGN_IN_PATH\}/.test(signInPage));
check("legacy /login alias preserves the query string",
  /LegacyLoginRedirect[\s\S]{0,400}to=\{`\/sign-in\$\{search\}`\}/.test(signInPage));

const bridge = readFileSync("client/src/components/AuthBridge.tsx", "utf8");
check("identity bridge forwards the stashed destination to /api/auth/link",
  bridge.includes('"/api/auth/link"') && /readStashedReturnTo\(\)/.test(bridge));

const roleRoute = readFileSync("client/src/components/RoleRoute.tsx", "utf8");
check("guarded routes stash the deep link before bouncing to /sign-in",
  roleRoute.includes("stashReturnTo(here)") && roleRoute.includes('setLocation("/sign-in")'));

const appTsx = readFileSync("client/src/App.tsx", "utf8");
check("PostLoginReturn consumes the stashed deep link",
  appTsx.includes("consumeStashedReturnTo()"));
check("sign-in/sign-up routes use the optional-wildcard form",
  appTsx.includes('path="/sign-in/*?"') && appTsx.includes('path="/sign-up/*?"'));

const banner = readFileSync("client/src/components/RoleViewBanner.tsx", "utf8");
check("role-preview banner starts collapsed (minimized default true)",
  /useState\(true\);?\s*$/m.test(banner.split("setMinimized] =")[1]?.split("\n")[0] ?? "") ||
    banner.includes("[minimized, setMinimized] = useState(true)"));
check("new preview sessions reset to collapsed",
  /if \(viewAsRole\) setMinimized\(true\);/.test(banner));
check("expand (restore) button still exists",
  banner.includes('data-testid="button-restore-role-banner"'));
check("exit role view button still exists",
  banner.includes('data-testid="button-exit-role-view"'));

// ---------- [2] live checks ----------
console.log("[2] live checks");
async function live() {
  // Unauthenticated /me serves the SPA shell (client guard handles redirect).
  const me = await fetch(`${BASE}/me`, { redirect: "manual" });
  check("GET /me (logged out) serves the app shell (200)", me.status === 200, `status ${me.status}`);

  // Retired password login: explicit 410, never a session, never 500.
  const bad = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong", returnTo: "https://evil.com" }),
  });
  check("password login is retired (410)", bad.status === 410, `status ${bad.status}`);
  check("retired login sets no session cookie", !bad.headers.get("set-cookie"), bad.headers.get("set-cookie") ?? "");

  // Retired Google entry with a malicious returnTo lands on the sign-in page, never evil.com.
  const g = await fetch(`${BASE}/api/auth/google?returnTo=${encodeURIComponent("https://evil.com")}`, {
    redirect: "manual",
  });
  const loc = g.headers.get("location") || "";
  check(
    "retired google entry redirects to the in-app sign-in only",
    (g.status === 302 || g.status === 303) && loc.startsWith("/sign-in") && !loc.includes("evil.com"),
    `status ${g.status} location ${loc.slice(0, 80)}`,
  );
  const gDeep = await fetch(`${BASE}/api/auth/google?returnTo=${encodeURIComponent("/me")}`, { redirect: "manual" });
  check("retired google entry carries a safe returnTo",
    (gDeep.headers.get("location") || "").includes("returnTo=%2Fme"), gDeep.headers.get("location") || "");

  // Anonymous current-user contract: 204 (no identity), never 401 noise.
  const anon = await fetch(`${BASE}/api/auth/user`);
  check("anonymous /api/auth/user answers 204", anon.status === 204, `status ${anon.status}`);
  const linkAnon = await fetch(`${BASE}/api/auth/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  check("anonymous /api/auth/link answers 401", linkAnon.status === 401, `status ${linkAnon.status}`);

  // Development test-login still works and the session sees the user.
  const tl = await fetch(`${BASE}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "demo-owner@oxio.local" }),
  });
  check("dev test-login path unchanged (200)", tl.status === 200, `status ${tl.status}`);
  const cookie = tl.headers.get("set-cookie")?.split(";")[0] ?? "";
  const who = await fetch(`${BASE}/api/auth/user`, { headers: { cookie } });
  check("authenticated session check works after test-login", who.status === 200, `status ${who.status}`);

  // ---- Integration: staff /me deep link auto-enters "View as User" ----
  // The dev test-login only ever issues sessions for the allow-listed seeded
  // staff account (demo owner), so the role-preview round trip the banner
  // performs is exercised on that session. The Clerk first-login variant
  // (POST /api/auth/link with returnTo=/me) is covered by
  // tests/clerk-auth-link.test.ts because it needs a verified identity.
  const sWho = await (await fetch(`${BASE}/api/auth/user`, { headers: { cookie } })).json().catch(() => ({}));
  const realRole = sWho.role;
  check("plain staff session keeps the real staff role (no preview)",
    ["owner", "admin", "agent"].includes(realRole) && !sWho.viewAsRole, `role=${sWho.role} viewAsRole=${sWho.viewAsRole}`);

  // (a) enter the downgrade-only preview the /me deep link triggers.
  const enter = await fetch(`${BASE}/api/auth/role-view`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie, origin: BASE },
    body: JSON.stringify({ role: "user" }),
  });
  check("staff can enter View as User (POST /api/auth/role-view)", enter.status === 200, `status ${enter.status}`);
  const dWho = await (await fetch(`${BASE}/api/auth/user`, { headers: { cookie } })).json().catch(() => ({}));
  check("staff lands in effective User view",
    dWho.role === "user" && dWho.viewAsRole === "user" && dWho.realRole === realRole,
    `role=${dWho.role} viewAsRole=${dWho.viewAsRole} realRole=${dWho.realRole}`);

  // (b) exiting the preview (banner's "Exit role view") restores staff view
  // on the SAME session — the full round-trip the banner exercises.
  const exit = await fetch(`${BASE}/api/auth/role-view`, {
    method: "DELETE",
    headers: { cookie, origin: BASE },
  });
  check("exit role view (DELETE /api/auth/role-view) succeeds", exit.status === 200, `status ${exit.status}`);
  const xWho = await (await fetch(`${BASE}/api/auth/user`, { headers: { cookie } })).json().catch(() => ({}));
  check("after exit the same session is back in the real staff role",
    xWho.role === realRole && !xWho.viewAsRole && xWho.realRole === realRole,
    `role=${xWho.role} viewAsRole=${xWho.viewAsRole} realRole=${xWho.realRole}`);

  // (c) cookie-authenticated writes from a foreign origin are refused.
  const foreign = await fetch(`${BASE}/api/auth/role-view`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie, origin: "https://evil.example" },
    body: JSON.stringify({ role: "user" }),
  });
  check("foreign-origin cookie write is refused (403)", foreign.status === 403, `status ${foreign.status}`);
  // (d) a test-login session is app context only: it can be ended, and the
  // ended cookie no longer authenticates.
  const out = await fetch(`${BASE}/api/auth/logout`, { method: "POST", headers: { cookie, origin: BASE } });
  check("app-context logout succeeds (200)", out.status === 200, `status ${out.status}`);
  const after = await fetch(`${BASE}/api/auth/user`, { headers: { cookie } });
  check("ended session no longer authenticates (204)", after.status === 204, `status ${after.status}`);
}

await live().catch((err) => {
  check("live checks reachable", false, String(err));
});

if (failures > 0) {
  console.log(`\nlogin-returnto-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log("\nlogin-returnto-check: PASS — deep-link sign-in round-trip and collapsed banner locked in.");
