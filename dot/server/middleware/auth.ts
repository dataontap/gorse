import type { Request, Response, NextFunction } from "express";

/**
 * Returns the role the rest of the stack should treat this request as having.
 *
 * Admin/Owner can opt into a session-scoped lower-privilege role preview from
 * Role Management. That override:
 *   - Lives only on the session (`req.session.viewAsRole`), never on the user row
 *   - Can ONLY downgrade — Tester remains distinct while matching User access
 *   - Is read here so every authz middleware (`requireAdmin`, `requireOwner`,
 *     `requireStaff`) and `/api/auth/user` see the same effective role
 *
 * The DB column on `users.role` is the real role and is never modified by this.
 */
export function getEffectiveRole(req: Request): string | undefined {
  if ((req as any).brandAccess?.scoped || req.user?.role === "brandadmin") return "brandadmin";
  const realRole = req.user?.role;
  const override = req.session.viewAsRole;
  if (
    override === "agent" ||
    override === "user" ||
    override === "tester" ||
    override === "partner" ||
    override === "curp"
  ) {
    if (realRole === "admin" || realRole === "owner") {
      return override;
    }
  }
  // The `admin` override is a downgrade only for an Owner — it lets an Owner
  // preview the Admin experience. It must never elevate any other real role.
  if (override === "admin" && realRole === "owner") {
    return override;
  }
  return realRole;
}

export function requireBasicAuth(req: Request, res: Response, next: NextFunction) {
  if (req.isAuthenticated()) {
    return next();
  }

  const password = process.env.API_BASIC_AUTH_PASSWORD;
  if (!password) {
    console.error("API_BASIC_AUTH_PASSWORD is not set — blocking access to protected endpoint");
    return res.status(503).json({ message: "Service configuration error" });
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Basic ")) {
    const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf-8");
    const [user, pass] = decoded.split(":");
    if (pass === password) {
      return next();
    }
  }

  res.set("WWW-Authenticate", 'Basic realm="Dot API"');
  return res.status(401).json({ message: "Authentication required" });
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (req.isAuthenticated()) {
    return next();
  }
  res.status(401).json({ message: "Authentication required" });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const role = getEffectiveRole(req);
  if (req.isAuthenticated() && (role === "admin" || role === "owner")) {
    return next();
  }
  res.status(403).json({ message: "Admin access required" });
}

export function requireOwner(req: Request, res: Response, next: NextFunction) {
  const role = getEffectiveRole(req);
  if (req.isAuthenticated() && role === "owner") {
    return next();
  }
  res.status(403).json({ message: "Owner access required" });
}

/**
 * CURP self-service middleware (Task #413).
 *
 * Allows the self-service `curp` role plus staff (admin/owner) — staff need
 * access so they can preview the CURP lookup and so the same endpoints back
 * the admin CURP Management tooling. Agents are intentionally excluded.
 */
export function requireCurp(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Authentication required" });
  }
  const role = getEffectiveRole(req);
  if (role === "curp" || role === "admin" || role === "owner") {
    return next();
  }
  res.status(403).json({ message: "CURP self-service access required" });
}

export function requireStaff(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Authentication required" });
  }
  const role = getEffectiveRole(req);
  if (role === "admin" || role === "owner" || role === "agent") {
    return next();
  }
  res.status(403).json({ message: "Staff access required (admin, owner, or agent)" });
}

/**
 * User Lookup middleware (Task #420).
 *
 * Gates the WNOC "Search for anything..." subscriber-lookup surface: the
 * search endpoint, the CPNI acknowledgement endpoint, and the full-reveal
 * network-profile endpoint. Owner, Admin, Agent, and Partner may use it;
 * Partner reads are org-scoped downstream via `getPartnerOrgScope`. The
 * self-service `curp`, `user`, and `tester` roles are explicitly denied.
 *
 * Uses `getEffectiveRole()`, so the session-scoped view-as override can only
 * ever downgrade — a curp/user/tester effective role can never reach this surface.
 */
export function requireUserLookup(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Authentication required" });
  }
  const role = getEffectiveRole(req);
  if (role === "owner" || role === "admin" || role === "agent" || role === "partner") {
    return next();
  }
  res.status(403).json({ message: "User Lookup access required" });
}

/**
 * Partner middleware (Task #193).
 *
 * Allows admin, owner, and partner roles through. Partner is a wholesale
 * customer scope: they can hit the same /api/admin/* endpoints used to back
 * the 8 wholesale pages (brands, contracts, payment methods, network configs,
 * business plans, etc.) but every read is filtered to their own
 * `users.organizationId`. Cross-org reads/writes are rejected with 403 by the
 * route handlers via `getPartnerOrgScope`.
 *
 * Owner/admin still get full access; the org-scope helper returns null for
 * them which the routes interpret as "no scope filter, see everything".
 */
export function requirePartner(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Authentication required" });
  }
  const role = getEffectiveRole(req);
  if (role === "admin" || role === "owner" || role === "partner") {
    return next();
  }
  res.status(403).json({ message: "Partner, admin, or owner access required" });
}

/**
 * Returns the org-id a Partner request is scoped to, or null when the caller
 * is admin/owner (no filter). When a partner has no organizationId set, we
 * return an explicit "" sentinel via the bool — the helper returns null and
 * the route should treat that as 403 (mis-provisioned partner).
 *
 * Usage:
 *   const scope = getPartnerOrgScope(req);
 *   if (scope === "__BLOCKED__") return res.status(403).json(...);
 *   const items = scope ? await getBrandsByOrganization(scope) : await getBrands();
 */
/**
 * Returns the set of Partner Billing roles assigned to the current user
 * (Task #442). Billing roles are an additive capability layer (ops_admin,
 * finance, rev_assurance, engineering) stored in `billing_role_assignments`,
 * orthogonal to the platform role. Owners get all roles implicitly
 * (god-mode); the lookup is best-effort and returns [] on any error.
 */
export async function getBillingRoles(req: Request): Promise<string[]> {
  const userId = (req.user as any)?.id;
  if (!userId) return [];
  const effective = getEffectiveRole(req);
  if (effective === "owner") {
    return ["ops_admin", "finance", "rev_assurance", "engineering"];
  }
  try {
    const { db } = await import("@shared/db");
    const { billingRoleAssignments } = await import("@shared/schema");
    const { eq } = await import("drizzle-orm");
    const rows = await db
      .select({ billingRole: billingRoleAssignments.billingRole })
      .from(billingRoleAssignments)
      .where(eq(billingRoleAssignments.userId, userId));
    return rows.map((r) => r.billingRole);
  } catch (err) {
    console.error("[auth] getBillingRoles failed:", err);
    return [];
  }
}

/**
 * Partner Billing role middleware (Task #442).
 *
 * Gates the staff-only Partner Billing surface. Uses `getEffectiveRole()` so
 * the session-scoped view-as override can only ever downgrade. Access is
 * granted when the caller is:
 *   - an Owner (god-mode), OR
 *   - an Admin (admins administer Partner Billing and assign billing roles), OR
 *   - a user holding one of the `allowed` billing-role assignments.
 *
 * Self-service roles (user/tester/curp/partner) are always denied. When `allowed` is
 * empty the middleware simply requires any staff/owner billing access.
 */
export function requireBillingRole(...allowed: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Authentication required" });
    }
    const role = getEffectiveRole(req);
    if (role === "owner" || role === "admin") {
      return next();
    }
    // Non-admin staff (e.g. agent) may still operate Partner Billing if they
    // hold a matching billing-role assignment.
    if (role === "agent") {
      const billingRoles = await getBillingRoles(req);
      const ok = allowed.length === 0
        ? billingRoles.length > 0
        : billingRoles.some((r) => allowed.includes(r));
      if (ok) return next();
    }
    res.status(403).json({ message: "Partner Billing access required" });
  };
}

export function getPartnerOrgScope(req: Request): string | null | "__BLOCKED__" {
  const role = getEffectiveRole(req);
  if (role === "admin" || role === "owner") return null;
  if (role === "partner") {
    // Admin/Owner previewing as Partner have no organizationId of their own.
    // Rather than 403-ing the entire preview, treat it as an unscoped view
    // (see across all orgs) — the same breadth they'd have as admin/owner.
    // This preview never elevates: the effective role is still "partner", so
    // partner-only navigation/route guards apply.
    const realRole = req.user?.role;
    if (realRole === "admin" || realRole === "owner") return null;
    const orgId = (req.user as any)?.organizationId;
    if (!orgId) return "__BLOCKED__";
    return orgId;
  }
  return "__BLOCKED__";
}
