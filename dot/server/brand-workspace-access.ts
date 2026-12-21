import type { Request, Response, NextFunction } from "express";
import { sessionPool } from "@shared/db";
import type { Queryable } from "./invite-create";

export const BRAND_ADMIN_ROLE = "brandadmin";
export const BRAND_WORKSPACE_DDL = [
  `CREATE TABLE IF NOT EXISTS brand_admin_assignments (
    user_id varchar PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    brand_id varchar REFERENCES brands(id) ON DELETE SET NULL,
    revision varchar NOT NULL DEFAULT gen_random_uuid()::text,
    assigned_by varchar REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now())`,
  `ALTER TABLE invites ADD COLUMN IF NOT EXISTS brand_id varchar REFERENCES brands(id) ON DELETE SET NULL`,
  `CREATE TABLE IF NOT EXISTS brand_workspace_sessions (
    session_id varchar PRIMARY KEY, user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand_id varchar REFERENCES brands(id) ON DELETE SET NULL,
    context_key varchar NOT NULL DEFAULT gen_random_uuid()::text,
    active boolean NOT NULL DEFAULT true)`,
  `CREATE TABLE IF NOT EXISTS brand_workspace_audit (
    id bigserial PRIMARY KEY, actor_id varchar NOT NULL, action text NOT NULL,
    brand_id varchar, target_user_id varchar, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS brand_workspace_threads (
    actor_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    context_key varchar NOT NULL, messages jsonb NOT NULL DEFAULT '[]',
    PRIMARY KEY(actor_id,context_key))`,
];

export type BrandAccess = {
  actorId: string; realRole: string; scoped: boolean; ownerMode: boolean;
  brand?: any; contextKey?: string;
};

export async function activeBrand(db: Queryable, id: unknown, lock = false) {
  if (typeof id !== "string" || !id) return undefined;
  return (await db.query(`SELECT b.id,b.name,b.logo_url AS "logoUrl",
    b.primary_color AS "primaryColor",b.secondary_color AS "secondaryColor",
    b.font_family AS "fontFamily", b.network_display_name AS "networkDisplayName"
    FROM brands b JOIN organizations o ON o.id=b.organization_id
    WHERE b.id=$1 AND b.status='active' AND o.status='active'
    ${lock ? "FOR SHARE OF b,o" : ""}`, [id])).rows[0];
}

// This lookup never trusts a session's role, carrier identifier or a subscription.
// Owner mode lives in a separate table so stale session saves cannot undo it.
export async function resolveBrandAccess(req: Request, db: Queryable = sessionPool): Promise<BrandAccess | undefined> {
  if (!req.user?.id) return undefined;
  const actor = (await db.query(`SELECT id,role,enabled FROM users WHERE id=$1`, [req.user.id])).rows[0];
  if (!actor?.enabled) throw new Error("Account unavailable");
  const mode = (await db.query(`SELECT brand_id,context_key FROM brand_workspace_sessions
    WHERE session_id=$1 AND user_id=$2 AND active=true`, [req.sessionID, actor.id])).rows[0];
  const scoped = actor.role === BRAND_ADMIN_ROLE || !!mode;
  const access: BrandAccess = { actorId: actor.id, realRole: actor.role, scoped, ownerMode: actor.role === "owner" && !!mode };
  if (!scoped) return access;
  const grant = actor.role === BRAND_ADMIN_ROLE
    ? (await db.query(`SELECT brand_id,revision AS context_key FROM brand_admin_assignments WHERE user_id=$1`, [actor.id])).rows[0]
    : actor.role === "owner" ? mode : undefined;
  if (grant) {
    access.brand = await activeBrand(db, grant.brand_id);
    access.contextKey = access.brand ? grant.context_key : undefined;
  }
  return access;
}

export function isBrandScopedRequest(req: Request) {
  return req.user?.role === BRAND_ADMIN_ROLE || !!(req as any).brandAccess?.scoped;
}

export function brandRouteAllowed(method: string, path: string) {
  // Public website reads are identical for all visitors. This exception never
  // includes editorial preview, source import, draft, audit or mutation routes.
  if (["GET", "HEAD"].includes(method) && (
    path === "/api/website/capabilities" || path === "/api/website/developer-sections" ||
    path === "/api/website/pages" || /^\/api\/website\/pages\/[a-z0-9-]+(?:\/download|\/assets\/[a-f0-9-]+\/(?:file|thumbnail))?$/.test(path)
  )) return true;
  return (method === "GET" && ["/api/auth/user", "/api/brand-workspace/context", "/api/brand-workspace/brands",
    "/api/brand-workspace/overview", "/api/brand-workspace/agent", "/api/brand-workspace/notifications"].includes(path))
    || (method === "POST" && ["/api/auth/logout", "/api/auth/link", "/api/brand-workspace/switch", "/api/brand-workspace/agent"].includes(path))
    || (method === "DELETE" && ["/api/brand-workspace/switch", "/api/brand-workspace/agent"].includes(path))
    || (method === "PATCH" && ["/api/brand-workspace/branding", "/api/brand-workspace/notifications"].includes(path));
}

// The subject of a management request matters as much as the acting role.
// Protect even revoked grants (and grants retained after a role change), so
// legacy CRM identity/password routes cannot transfer an Owner-issued grant.
export async function protectBrandAdminManagement(req: Request, access: BrandAccess, db: Queryable = sessionPool) {
  if (["GET","HEAD","OPTIONS"].includes(req.method)) return true;
  const path = req.path.replace(/^\/api\/v1\//, "/api/");
  const userMatch = path.match(/^\/api\/crm\/users\/([^/]+)(?:\/|$)/)
    || path.match(/^\/api\/admin\/role-management\/users\/([^/]+)\/role$/);
  const inviteMatch = path.match(/^\/api\/admin\/invites\/([^/]+)(?:\/|$)/);
  let protectedSubject = false;
  if (userMatch) {
    const id = decodeURIComponent(userMatch[1]);
    protectedSubject = (await db.query(`SELECT id FROM users WHERE id=$1 AND
      (role='brandadmin' OR EXISTS(SELECT 1 FROM brand_admin_assignments WHERE user_id=users.id))`,[id])).rows.length > 0;
  }
  if (inviteMatch) {
    protectedSubject ||= (await db.query(`SELECT id FROM invites WHERE id=$1 AND role='brandadmin'`,
      [decodeURIComponent(inviteMatch[1])])).rows.length > 0;
  }
  return !protectedSubject || (access.realRole === "owner" && !access.scoped && !req.session?.viewAsRole);
}

// Installed immediately after Passport, BEFORE any route/router, including /v1
// aliases, global chat, downloads, notifications and real-role safety hatches.
export async function brandWorkspaceBoundary(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.id) return next();
  try {
    const access = await resolveBrandAccess(req);
    (req as any).brandAccess = access;
    if (access && !await protectBrandAdminManagement(req,access)) {
      return res.status(403).json({error:"Only an unrestricted Owner may manage BrandAdmin accounts or invitations"});
    }
    if (!access?.scoped) return next();
    res.set("Cache-Control", "private, no-store");
    if (brandRouteAllowed(req.method, req.path)) return next();
    // Only the SPA and its static dependencies are available outside the API.
    if (req.method === "GET" && (
      ["/", "/brand-workspace", "/sign-in", "/sign-up", "/login"].includes(req.path) ||
      req.path === "/website" || req.path.startsWith("/website/") ||
      (process.env.NODE_ENV !== "production" && req.path === "/@react-refresh") ||
      /^\/(?:src|assets|@vite|@fs|@id|node_modules)\//.test(req.path) ||
      /^\/[^/]+\.(?:png|ico|svg|woff2?)$/.test(req.path)
    )) return next();
    return res.status(403).json({ error: "This capability is not available in the BrandAdmin workspace" });
  } catch {
    return res.status(503).json({ error: "Access could not be verified" });
  }
}

export async function assertBrandContext(req: Request, db: Queryable = sessionPool) {
  const access = await resolveBrandAccess(req, db);
  if (!access?.scoped || !access.brand || !access.contextKey ||
      req.get("X-Brand-Context") !== access.contextKey) {
    throw new Error("Brand access changed or is unavailable. Reload the workspace.");
  }
  return access as BrandAccess & { brand: any; contextKey: string };
}
