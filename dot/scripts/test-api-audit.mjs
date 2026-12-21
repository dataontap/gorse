#!/usr/bin/env node
/**
 * Fixture-based unit tests for the API audit reconciliation logic.
 *
 * Locks the rules for `documented` / `partial` / `undocumented` / `stale`
 * status classification so future refactors of `server/api-audit.ts`
 * cannot silently regress. Run with:
 *
 *   node scripts/test-api-audit.mjs
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

// Load the TS module via tsx in-process so we can call internals directly.
const { register } = await import("tsx/esm/api");
register();
const auditModule = await import(
  pathToFileURL(path.join(process.cwd(), "server", "api-audit.ts")).href
);
const { reconcileAudit, parseReadmeRefs, meaningfulPrefixesOf, walkExpressApp } =
  auditModule;
const auditRoutesModule = await import(
  pathToFileURL(
    path.join(process.cwd(), "server", "routes-api-audit.ts"),
  ).href
);
const { registerApiAuditRoutes } = auditRoutesModule;

let pass = 0;
let fail = 0;
const failures = [];

function assertEq(actual, expected, label) {
  if (actual === expected) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    const msg = `  ✗ ${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
    failures.push(msg);
    console.log(msg);
  }
}

function ref(p, section, methods = [], authHints = []) {
  return { path: p, section, raw: p, methods, authHints };
}

function route(method, p, authLabel = "session", capability = "Test", auth = []) {
  return {
    method,
    path: p,
    auth,
    authLabel,
    source: "fixture",
    capability,
    description: `${method} ${p}`,
    handler: "fixture",
  };
}

console.log("\nFixture: status classification");

// 1. Exact path + method + auth match → documented
{
  const routes = [route("POST", "/api/foo", "admin")];
  const refs = [ref("/api/foo", "Foo", ["POST"], ["admin"])];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "documented", "exact path + method + auth → documented");
}

// 2. Path matches, method differs → partial with method-mismatch note
{
  const routes = [route("DELETE", "/api/foo", "admin")];
  const refs = [ref("/api/foo", "Foo", ["POST"], ["admin"])];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "partial", "method mismatch → partial");
  assertEq(
    /method/i.test(r.entries[0].notes),
    true,
    "method-mismatch note mentions 'method'",
  );
}

// 3. Path matches, auth differs → partial with auth-mismatch note
{
  const routes = [route("GET", "/api/foo", "public")];
  const refs = [ref("/api/foo", "Foo", ["GET"], ["admin"])];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "partial", "auth mismatch → partial");
  assertEq(
    /auth/i.test(r.entries[0].notes),
    true,
    "auth-mismatch note mentions 'auth'",
  );
}

// 4. Path matches and ref has no method/auth hints → documented (lenient)
{
  const routes = [route("GET", "/api/foo", "session")];
  const refs = [ref("/api/foo", "Foo")];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "documented", "path-only ref → documented");
}

// 5. Wildcard parent ref → partial for sub-paths
{
  const routes = [route("GET", "/api/help/public/articles", "basic-auth")];
  const refs = [ref("/api/help/public/*", "Help")];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "partial", "wildcard parent → partial sub-path");
}

// 6. No README mention at all → undocumented
{
  const routes = [route("GET", "/api/secret", "admin")];
  const refs = [];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "undocumented", "missing from README → undocumented");
}

// 7. README ref with no matching code route → stale
{
  const routes = [route("GET", "/api/foo", "admin")];
  const refs = [ref("/api/ghost", "Ghost", ["GET"], ["admin"])];
  const r = reconcileAudit(routes, refs);
  assertEq(r.staleEntries.length, 1, "ref without route → 1 stale entry");
  assertEq(r.staleEntries[0].status, "stale", "stale entry has status=stale");
}

// 8. /api-docs/* mount matches /api-docs ref → documented (trailing /* normalisation)
{
  const routes = [route("STATIC", "/api-docs/*", "basic-auth", "Documentation")];
  const refs = [ref("/api-docs", "Documentation")];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "documented", "/api-docs/* matches /api-docs");
}

// 9. Owner role satisfies session-level README hint
{
  const routes = [route("GET", "/api/me", "owner")];
  const refs = [ref("/api/me", "Me", ["GET"], ["session"])];
  const r = reconcileAudit(routes, refs);
  assertEq(r.entries[0].status, "documented", "owner satisfies session hint");
}

console.log("\nFixture: README parser extracts methods and auth hints");
{
  const tmp = path.join(os.tmpdir(), `audit-readme-${Date.now()}.md`);
  fs.writeFileSync(
    tmp,
    [
      "## Admin tooling",
      "",
      "Use `POST /api/admin/foo` to trigger the foo job (admin only).",
      "",
      "## Public",
      "",
      "Anyone can call `GET /api/public/health` (public).",
    ].join("\n"),
  );
  const refs = parseReadmeRefs(tmp);
  fs.unlinkSync(tmp);
  const adminRef = refs.find((r) => r.path === "/api/admin/foo");
  const publicRef = refs.find((r) => r.path === "/api/public/health");
  assertEq(!!adminRef, true, "admin ref extracted");
  assertEq(adminRef?.methods.includes("POST"), true, "admin ref captured POST");
  assertEq(adminRef?.authHints.includes("admin"), true, "admin ref captured 'admin' hint");
  assertEq(!!publicRef, true, "public ref extracted");
  assertEq(publicRef?.methods.includes("GET"), true, "public ref captured GET");
  assertEq(publicRef?.authHints.includes("public"), true, "public ref captured 'public' hint");
}

console.log("\nFixture: meaningful prefix derivation");
{
  const a = meaningfulPrefixesOf("/api/admin/foo/bar");
  assertEq(a.includes("/api"), true, "/api/admin/foo/bar yields /api");
  assertEq(a.includes("/api/admin"), true, "/api/admin/foo/bar yields /api/admin");
  const b = meaningfulPrefixesOf("/api/v1/subscribers/123");
  assertEq(b.includes("/api/v1"), true, "/api/v1/* yields /api/v1");
  const c = meaningfulPrefixesOf("/ws");
  assertEq(c.length === 1 && c[0] === "/ws", true, "/ws yields only /ws");
  const d = meaningfulPrefixesOf("/api/:id");
  assertEq(d.includes("/api/:id"), false, "param segment is not used as prefix");
}

console.log("\nFixture: walker deduplicates identical routes");
{
  const express = (await import("express")).default;
  const app = express();
  // Register the same route twice — walker must collapse it.
  app.get("/api/dup", (_req, res) => res.json({}));
  app.get("/api/dup", (_req, res) => res.json({}));
  const routes = walkExpressApp(app);
  const dupCount = routes.filter((r) => r.path === "/api/dup" && r.method === "GET").length;
  assertEq(dupCount, 1, "duplicate GET /api/dup collapsed to single entry");
}

console.log("\nFixture: every audit endpoint is admin-protected");
{
  const express = (await import("express")).default;
  const app = express();
  registerApiAuditRoutes(app);
  const routes = walkExpressApp(app);
  const auditRoutes = routes.filter((r) => r.path.startsWith("/api/admin/api-audit"));
  assertEq(auditRoutes.length >= 3, true, "registered at least 3 audit endpoints");
  const adminGated = auditRoutes.every((r) => r.authLabel === "admin");
  assertEq(adminGated, true, "every audit endpoint requires admin auth");
  const paths = auditRoutes.map((r) => r.path).sort();
  assertEq(
    paths.includes("/api/admin/api-audit/routes"),
    true,
    "exposes /api/admin/api-audit/routes",
  );
  assertEq(
    paths.includes("/api/admin/api-audit/readme-refs"),
    true,
    "exposes /api/admin/api-audit/readme-refs",
  );
  assertEq(
    paths.includes("/api/admin/api-audit/report"),
    true,
    "exposes /api/admin/api-audit/report",
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.error("\nFailures:");
  for (const f of failures) console.error(f);
  process.exit(1);
}
process.exit(0);
