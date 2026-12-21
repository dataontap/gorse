/**
 * Walkthrough → app-route mapping helpers (Task #768).
 *
 * Pure functions shared by the help-articles routes: normalize app paths,
 * decide whether a captured walkthrough route matches the page a user is on,
 * and mirror the client-side route guards (client/src/components/*Route.tsx)
 * so "Try it now" deep links are only offered to roles that can actually
 * open the documented feature.
 *
 * Kept dependency-free so it can be unit-tested without a DB or server.
 */

/** Strip query/hash, collapse duplicate slashes, drop trailing slash. */
export function normalizeAppPath(raw: string): string {
  if (!raw || typeof raw !== "string") return "/";
  let p = raw.trim();
  // Only same-origin relative paths are meaningful app routes.
  if (!p.startsWith("/") || p.startsWith("//")) return "/";
  const qIdx = p.search(/[?#]/);
  if (qIdx >= 0) p = p.slice(0, qIdx);
  p = p.replace(/\/{2,}/g, "/");
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p || "/";
}

/**
 * Does the page the user is currently on match a captured walkthrough route?
 * Exact match, or the current page is nested under the captured route
 * (e.g. captured "/admin/service-templates" matches
 * "/admin/service-templates/abc123"). "/" only matches exactly — otherwise
 * every page would surface the portal-tour walkthrough.
 */
export function pathMatchesRoute(currentPath: string, capturedRoute: string): boolean {
  const cur = normalizeAppPath(currentPath);
  const cap = normalizeAppPath(capturedRoute);
  if (cap === "/") return cur === "/" || cur === "/home";
  return cur === cap || cur.startsWith(cap + "/");
}

export type AppRole = "owner" | "admin" | "agent" | "partner" | "user" | "tester" | "curp" | string;

/** Audience visibility is independent from permission to launch app routes. */
export function roleCanViewWalkthroughAudience(role: AppRole, audience: string): boolean {
  if (role === "admin" || role === "owner") return true;
  if (audience === "all") return true;
  if (audience === "retail") return role === "partner";
  if (audience === "support" || audience === "engineer") return role === "agent";
  return false;
}

/**
 * Catalog readers must remain pinned to the capture referenced by the
 * published article. Only admins may inspect the newest (possibly
 * pre-publish) lifecycle run.
 */
export function selectWalkthroughCatalogCapture<T>(
  isAdmin: boolean,
  latestCapture: T,
  publishedSourceCapture: T,
): T {
  return isAdmin ? latestCapture : publishedSourceCapture;
}

/**
 * Routes that the walkthrough lifecycle may accept from an AI-authored
 * proposal. This is intentionally narrower than the application's route
 * table: proposals are data, not browser automation programs, and may only
 * navigate to reviewed, stable landing pages.
 */
export const WALKTHROUGH_APPROVED_ROUTES: ReadonlySet<string> = new Set([
  "/",
  "/activity-dashboard",
  "/help-center",
  "/admin",
  "/admin/users",
  "/admin/line-management",
  "/admin/service-templates",
  "/admin/business-planning",
  "/admin/brand-management",
  "/admin/cms",
  "/admin/walkthroughs",
  "/me/plans",
]);

export function isApprovedWalkthroughRoute(raw: string): boolean {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return false;
  const normalized = normalizeAppPath(raw);
  return raw === normalized && WALKTHROUGH_APPROVED_ROUTES.has(normalized);
}

/**
 * Mirror of the client route guards in client/src/components/*Route.tsx.
 * Used to gate "Try it now" deep links: never offer a link the reader's
 * effective role would be bounced from.
 */
export function roleCanAccessPath(role: AppRole, path: string): boolean {
  const p = normalizeAppPath(path);
  const isStaff = role === "agent" || role === "admin" || role === "owner";
  const isAdmin = role === "admin" || role === "owner";

  // Owner-only pages (OwnerRoute in client/src/App.tsx)
  const OWNER_ONLY = ["/admin/access-requests", "/admin/sso", "/admin/sso-management", "/admin/release-gate"];
  if (OWNER_ONLY.some((o) => p === o || p.startsWith(o + "/"))) {
    return role === "owner";
  }
  // AgentRoute-guarded admin pages
  if (p.startsWith("/admin/agent-console") || p.startsWith("/admin/support-ops")) {
    return isStaff;
  }
  if (p === "/admin" || p.startsWith("/admin/")) return isAdmin;
  if (p === "/me" || p.startsWith("/me/")) {
    return role !== "curp";
  }
  if (p === "/curp" || p.startsWith("/curp/")) return role === "curp";
  if (p === "/partner" || p.startsWith("/partner/")) {
    return isAdmin || role === "partner";
  }
  if (
    p === "/agent" || p.startsWith("/agent/") ||
    p === "/wnoc" || p.startsWith("/wnoc/") ||
    p === "/commons" ||
    p.startsWith("/staff/")
  ) {
    return isStaff;
  }
  // Everything else (/, /home, /help-center, /product-catalog, /activity…)
  // only requires an authenticated session.
  return true;
}

/**
 * First captured route the reader's role may open — the "Try it now" target.
 * "/" is skipped as a target unless it's the only route (deep-linking a user
 * to the home page isn't a useful "try it").
 */
export function pickTryItPath(role: AppRole, routes: string[]): string | null {
  const normalized = (routes || []).map(normalizeAppPath);
  const accessible = normalized.filter((r) => roleCanAccessPath(role, r));
  const nonRoot = accessible.filter((r) => r !== "/" && r !== "/home");
  return nonRoot[0] ?? accessible[0] ?? null;
}
