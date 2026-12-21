/**
 * Task #768: unit tests for the walkthrough route-mapping helpers that back
 * the contextual "Watch how this works" hint and role-gated "Try it now"
 * deep links. Pure functions — no DB or server needed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  normalizeAppPath,
  pathMatchesRoute,
  roleCanAccessPath,
  pickTryItPath,
  roleCanViewWalkthroughAudience,
  selectWalkthroughCatalogCapture,
} from "../server/walkthrough-route-map";

test("normalizeAppPath strips query/hash, collapses slashes, drops trailing slash", () => {
  assert.equal(normalizeAppPath("/admin/users?tab=active"), "/admin/users");
  assert.equal(normalizeAppPath("/admin//line-management/"), "/admin/line-management");
  assert.equal(normalizeAppPath("/me/plans#top"), "/me/plans");
  assert.equal(normalizeAppPath("/"), "/");
  assert.equal(normalizeAppPath(""), "/");
  // Non-relative / protocol-relative inputs collapse to root (never open redirects)
  assert.equal(normalizeAppPath("https://evil.example/x"), "/");
  assert.equal(normalizeAppPath("//evil.example"), "/");
});

test("pathMatchesRoute: exact and nested matches, root only matches home", () => {
  assert.ok(pathMatchesRoute("/admin/line-management", "/admin/line-management"));
  assert.ok(pathMatchesRoute("/admin/service-templates/abc123", "/admin/service-templates"));
  assert.ok(!pathMatchesRoute("/admin/line-management-x", "/admin/line-management"));
  assert.ok(!pathMatchesRoute("/admin", "/admin/users"));
  // "/" captured route matches only the home surfaces
  assert.ok(pathMatchesRoute("/", "/"));
  assert.ok(pathMatchesRoute("/home", "/"));
  assert.ok(!pathMatchesRoute("/admin", "/"));
});

test("roleCanAccessPath mirrors the client route guards", () => {
  // Admin pages
  assert.ok(roleCanAccessPath("admin", "/admin/line-management"));
  assert.ok(roleCanAccessPath("owner", "/admin"));
  assert.ok(!roleCanAccessPath("user", "/admin/users"));
  assert.ok(!roleCanAccessPath("partner", "/admin"));
  // Agent-guarded admin pages
  assert.ok(roleCanAccessPath("agent", "/admin/agent-console"));
  assert.ok(!roleCanAccessPath("agent", "/admin/users"));
  // Owner-only
  assert.ok(roleCanAccessPath("owner", "/admin/release-gate"));
  assert.ok(!roleCanAccessPath("admin", "/admin/release-gate"));
  assert.ok(roleCanAccessPath("owner", "/admin/access-requests"));
  assert.ok(!roleCanAccessPath("admin", "/admin/access-requests"));
  assert.ok(!roleCanAccessPath("admin", "/admin/sso"));
  assert.ok(!roleCanAccessPath("admin", "/admin/sso-management"));
  // Wireless self-service is available to subscribers, staff, and partners.
  for (const role of ["user", "tester", "owner", "admin", "agent", "partner"] as const) {
    assert.ok(roleCanAccessPath(role, "/me"), `${role} should access /me`);
    assert.ok(roleCanAccessPath(role, "/me/plans"), `${role} should access /me subpages`);
  }
  assert.ok(!roleCanAccessPath("curp", "/me"));
  assert.ok(!roleCanAccessPath("curp", "/me/plans"));
  // Partner portal: partner + admin/owner
  assert.ok(roleCanAccessPath("partner", "/partner/help-center"));
  assert.ok(roleCanAccessPath("admin", "/partner"));
  assert.ok(!roleCanAccessPath("user", "/partner"));
  assert.ok(!roleCanAccessPath("tester", "/partner"));
  // Staff surfaces
  assert.ok(roleCanAccessPath("agent", "/wnoc/network"));
  assert.ok(!roleCanAccessPath("user", "/wnoc"));
  assert.ok(!roleCanAccessPath("tester", "/wnoc"));
  // CURP
  assert.ok(roleCanAccessPath("curp", "/curp"));
  assert.ok(!roleCanAccessPath("user", "/curp"));
  // Open authenticated pages
  assert.ok(roleCanAccessPath("user", "/help-center"));
  assert.ok(roleCanAccessPath("partner", "/"));
});

test("owner-only route list stays in sync with OwnerRoute usage in App.tsx", () => {
  // Derive every <Route path="..."><OwnerRoute> pairing from the real router
  // so the server-side guard mirror can't silently drift.
  const appTsx = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../client/src/App.tsx"),
    "utf8",
  );
  const ownerPaths: string[] = [];
  const re = /<Route path="([^"]+)"[^>]*>\s*<OwnerRoute>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(appTsx))) ownerPaths.push(m[1]);
  assert.ok(ownerPaths.length >= 1, "expected OwnerRoute-guarded routes in App.tsx");
  for (const p of ownerPaths) {
    assert.ok(roleCanAccessPath("owner", p), `owner should access ${p}`);
    assert.ok(!roleCanAccessPath("admin", p), `admin must NOT be offered ${p}`);
  }
});

test("pickTryItPath returns the first accessible non-home route, role-gated", () => {
  const routes = ["/", "/admin/users", "/admin/line-management"];
  assert.equal(pickTryItPath("admin", routes), "/admin/users");
  // A subscriber can't open any /admin page; "/" is a last-resort target
  assert.equal(pickTryItPath("user", routes), "/");
  assert.equal(pickTryItPath("user", ["/admin/users"]), null);
  assert.equal(pickTryItPath("user", ["/", "/me/plans"]), "/me/plans");
  assert.equal(pickTryItPath("tester", ["/", "/admin/users", "/me/plans"]), "/me/plans");
  assert.equal(pickTryItPath("partner", ["/partner/wholesale-contracts"]), "/partner/wholesale-contracts");
});

test("walkthrough audience visibility stays distinct from route launch authorization", () => {
  const expected: Record<string, string[]> = {
    owner: ["all", "retail", "support", "engineer"],
    admin: ["all", "retail", "support", "engineer"],
    partner: ["all", "retail"],
    agent: ["all", "support", "engineer"],
    user: ["all"],
    tester: ["all"],
    curp: ["all"],
  };
  for (const [role, visibleAudiences] of Object.entries(expected)) {
    for (const audience of ["all", "retail", "support", "engineer"]) {
      assert.equal(
        roleCanViewWalkthroughAudience(role, audience),
        visibleAudiences.includes(audience),
        `${role} / ${audience}`,
      );
    }
  }

  // Read visibility does not imply launch permission.
  assert.ok(roleCanViewWalkthroughAudience("user", "all"));
  assert.ok(!roleCanAccessPath("user", "/admin/users"));
});

test("walkthrough catalog readers use published source capture, not latest run", () => {
  const latest = {
    runId: "run-v3",
    status: "ready",
    videoAssetId: "private-prepublish-video",
    screenshotAssetIds: ["private-prepublish-shot"],
  };
  const publishedSource = {
    runId: "run-v2",
    status: "ready",
    videoAssetId: "published-video",
    screenshotAssetIds: ["published-shot"],
  };

  assert.equal(
    selectWalkthroughCatalogCapture(false, latest, publishedSource),
    publishedSource,
  );
  assert.equal(
    selectWalkthroughCatalogCapture(true, latest, publishedSource),
    latest,
  );
});
