// Task #545: Unified "User 360" routes.
//
// Two variants over the same payload builder (server/user360.ts):
//
//   GET /api/user360/me            → self-view; any authenticated user, own
//                                    data only, line identifiers revealed
//                                    (it's their own line).
//   GET /api/user360/users/:id     → staff view (admin/owner/agent). Reuses
//                                    the agent-CRM CPNI acknowledgement: line
//                                    identifiers stay masked until the actor
//                                    holds a fresh ack for the target
//                                    (POST /api/agent-crm/users/:id/cpni-ack).
//
// Both routes are in SENSITIVE_LOG_PATH_RE (server/index.ts) so response
// bodies never hit the request log.
import { Router, type Request } from "express";
import { requireAuth, requireStaff, getEffectiveRole } from "./middleware/auth";
import { buildUser360 } from "./user360";
import { hasCpniAck } from "./routes-agent-crm";
import * as storage from "./storage";
import type { User } from "@shared/schema";

import { staffScopeAllows } from "./user360-scope";
import { getUserPlanBalances } from "./oxio-plan-balances";
import { staffPlanBalancesHandler } from "./plan-balances-handlers";
import { recordCpniAccess } from "./cpni-audit";

export const user360Router = Router();

user360Router.get("/users/:id/plan-balances", requireStaff, staffPlanBalancesHandler({
  read: getUserPlanBalances,
  getUser: storage.getUser,
  effectiveRole: getEffectiveRole,
  hasAck: hasCpniAck,
  audit: recordCpniAccess,
}));

user360Router.get("/me", requireAuth, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const payload = await buildUser360(actor.id, { revealSensitive: true });
    if (!payload) return res.status(404).json({ message: "User not found" });
    res.json({ ...payload, viewer: "self" });
  } catch (e) {
    console.error("[user360] self view failed:", e);
    res.status(500).json({ message: "Failed to load User 360" });
  }
});

// Task #548: user-level D2C observability — the SAME per-user slice the
// subscriber sees on their own Network page (quality, attach events, data
// sessions), exposed to staff from the WNOC drill-down / staff User 360.
// Org-scoped like the main staff view; contains no line identifiers, so no
// CPNI ack is required.
user360Router.get("/users/:id/observability", requireStaff, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const targetId = req.params.id as string;
    const target = await storage.getUser(targetId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const role = getEffectiveRole(req) ?? "user";
    if (!staffScopeAllows(role, (actor as any).organizationId ?? null, (target as any).organizationId ?? null)) {
      return res.status(403).json({ message: "Subscriber is outside your organization scope" });
    }
    const { getMyObservability } = await import("./network360-user");
    res.json(await getMyObservability(targetId));
  } catch (e) {
    console.error("[user360] observability view failed:", e);
    res.status(500).json({ message: "Failed to load subscriber observability" });
  }
});

user360Router.get("/users/:id", requireStaff, async (req: Request, res) => {
  try {
    const actor = req.user as User;
    const targetId = req.params.id;
    // Org scoping: resolve the target's organization BEFORE building the
    // payload so an out-of-scope agent gets a 403 (not a data leak).
    const target = await storage.getUser(targetId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const role = getEffectiveRole(req) ?? "user";
    if (!staffScopeAllows(role, (actor as any).organizationId ?? null, (target as any).organizationId ?? null)) {
      return res.status(403).json({ message: "Subscriber is outside your organization scope" });
    }
    const acked = hasCpniAck(actor.id, targetId);
    const payload = await buildUser360(targetId, { revealSensitive: acked });
    if (!payload) return res.status(404).json({ message: "User not found" });
    res.json({ ...payload, viewer: "staff", cpniAck: acked });
  } catch (e) {
    console.error("[user360] staff view failed:", e);
    res.status(500).json({ message: "Failed to load User 360" });
  }
});
