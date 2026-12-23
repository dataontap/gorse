// Agent-facing CRM lookup with CPNI gating (follow-up to Task #218).
//
// Agents need to find a specific subscriber while working a ticket, but the
// full Admin "User Management & CRM" surface is too broad and exposes PII
// (CPNI: phone numbers, addresses, ICCID/IMSI, billing). This router exposes a
// narrow, search-and-drill flow:
//
//   GET  /api/agent-crm/users/search?q=…       → minimal results, never PII
//   POST /api/agent-crm/users/:id/cpni-ack     → record acknowledgement, grant
//   GET  /api/agent-crm/users/:id              → full detail; requires fresh
//                                                ack (recorded in user_logs).
//
// Acks are recorded in the user_logs activity stream (so they show up in the
// audit trail) and additionally cached in-memory with a 30-minute TTL keyed
// on (actorId, targetUserId). When the cache misses or has expired the
// detail endpoint returns 428 Precondition Required, prompting the agent to
// re-acknowledge.
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import * as storage from "./storage";
import { getEffectiveRole, requireStaff } from "./middleware/auth";
import { staffScopeAllows } from "./user360-scope";
import { createOffer, OfferError, offerStatus } from "./checkout/offers";
import { notifyUser } from "./notification-targeting";
import { sessionPool } from "@shared/db";
import type { User } from "@shared/schema";
import { GLOBAL_PAYG_PATH } from "@shared/agent-links";
import { activationOptions, activateStaff } from "./staff-activation";

export const agentCrmRouter = Router();
agentCrmRouter.use(requireStaff);

const ACK_TTL_MS = 30 * 60 * 1000;
const ackCache = new Map<string, number>();
function ackKey(actorId: string, targetId: string) {
  return `${actorId}::${targetId}`;
}
// Exported so the User 360 staff route (Task #545) can honour the same
// acknowledgement instead of running a parallel CPNI gate.
export function hasCpniAck(actorId: string, targetId: string): boolean {
  return ackValid(actorId, targetId);
}
function ackValid(actorId: string, targetId: string): boolean {
  const exp = ackCache.get(ackKey(actorId, targetId));
  if (!exp) return false;
  if (exp < Date.now()) {
    ackCache.delete(ackKey(actorId, targetId));
    return false;
  }
  return true;
}

function getActor(req: Request): User {
  return req.user as User;
}

agentCrmRouter.get("/users/:id/activation-options", async (req, res) => {
  try {
    const actor = getActor(req);
    if (!ackValid(actor.id, req.params.id)) return res.status(428).json({ message: "CPNI acknowledgement required", code: "CPNI_REQUIRED" });
    res.json(await activationOptions(req.params.id, req.user, "agent_crm"));
  } catch (e: any) { res.status(e.statusCode || 500).json({ message: e.message }); }
});

agentCrmRouter.get("/users/:id/activation-area-codes", async (req, res) => {
  try {
    const actor = getActor(req);
    if (!ackValid(actor.id, req.params.id)) {
      return res.status(428).json({ message: "CPNI acknowledgement required", code: "CPNI_REQUIRED" });
    }
    const { suggestNearestAreaCodes } = await import("./oxio-line-provisioning");
    res.json(await suggestNearestAreaCodes(req));
  } catch (e: any) {
    res.status(e.statusCode || 500).json({ message: e.message });
  }
});

agentCrmRouter.post("/users/:id/activate", async (req, res) => {
  try {
    const actor = getActor(req);
    if (!ackValid(actor.id, req.params.id)) return res.status(428).json({ message: "CPNI acknowledgement required", code: "CPNI_REQUIRED" });
    const result = await activateStaff(req, req.params.id, "agent_crm");
    res.status(result.status === "pending" ? 202 : 201).json(result);
  } catch (e: any) { res.status(e.statusCode || 400).json({ message: e.message, status: e.status || "failed" }); }
});

// A payment link for 10 GB more, with an optional discount. The customer always
// pays; nothing here adds data or charges a card.
async function assertOfferAccess(req: Request): Promise<string> {
  const actor = getActor(req);
  const role = getEffectiveRole(req) ?? "user";
  const target = await storage.getUser(req.params.id);
  if (!target) throw new OfferError("User not found", 404);
  if (!staffScopeAllows(role, actor.organizationId, target.organizationId)) {
    throw new OfferError("Subscriber is outside your organization scope", 403);
  }
  if (!ackValid(actor.id, target.id)) throw new OfferError("CPNI acknowledgement required", 428);
  return role;
}
function offerFailure(res: Response, error: unknown) {
  if (error instanceof OfferError) return res.status(error.statusCode).json({ message: error.message });
  console.error("[agent-crm] data offer failed:", error instanceof Error ? error.message : "unknown");
  return res.status(500).json({ message: "The payment link is not available right now." });
}

agentCrmRouter.get("/users/:id/data-offer", async (req, res) => {
  try {
    await assertOfferAccess(req);
    res.json(await offerStatus(req.params.id));
  } catch (e) { offerFailure(res, e); }
});

agentCrmRouter.post("/users/:id/data-offer", async (req, res) => {
  try {
    const role = await assertOfferAccess(req);
    const actor = getActor(req);
    const { price, ...status } = await createOffer({ id: actor.id, role }, req.params.id, req.body?.percent);
    const percent = status.offer?.percent ?? 0;
    // The offer row is the permanent record of who gave what; this puts it in the activity feed too.
    await storage.createUserLog({
      userId: req.params.id,
      action: `DATA_OFFER by ${actor.email ?? actor.id} (role=${role}): 10 GB at ${price}, ${percent}% off`,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
      status: "success",
    }).catch(() => console.warn("[agent-crm] data offer activity log failed"));
    await notifyUser(req.params.id, {
      category: "account_subscription",
      title: "Add 10 GB of data",
      message: `Dot support sent you a link to buy 10 GB for ${price}${percent ? ` (${percent}% off)` : ""}. This price is good for 7 days.`,
      icon: "Smartphone",
      metadata: { redirectUrl: GLOBAL_PAYG_PATH },
    });
    res.status(201).json(status);
  } catch (e) { offerFailure(res, e); }
});

// Returns only id/name/email + masked phone so the search list itself is
// not a CPNI exposure surface. Phone numbers are masked unless ack'd.
function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "•••";
  return `••• ••• ${digits.slice(-4)}`;
}

// =============================================================================
// Search
// =============================================================================

const searchQuery = z.object({
  q: z.string().min(2).max(120),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

agentCrmRouter.get("/users/search", async (req, res) => {
  try {
    const { q, limit } = searchQuery.parse(req.query);
    const lim = limit ?? 25;
    const like = `%${q.toLowerCase()}%`;
    const phoneDigits = q.replace(/\D/g, "");
    const params: any[] = [like, like, like];
    let phoneClause = "";
    if (phoneDigits.length >= 4) {
      params.push(`%${phoneDigits}%`);
      phoneClause = `OR regexp_replace(COALESCE(oxio_phone_number, ''), '\\D', '', 'g') LIKE $${params.length}`;
    }
    params.push(lim);
    const r = await sessionPool.query(
      `SELECT id, email, first_name, last_name, name, role, enabled,
              oxio_phone_number, oxio_line_status, last_seen_at, created_at
       FROM users
       WHERE LOWER(email) LIKE $1
          OR LOWER(COALESCE(name, '')) LIKE $2
          OR LOWER(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) LIKE $3
          ${phoneClause}
       ORDER BY last_seen_at DESC NULLS LAST
       LIMIT $${params.length}`,
      params,
    );
    res.json(
      (r.rows ?? []).map((row: any) => ({
        id: row.id,
        email: row.email,
        firstName: row.first_name,
        lastName: row.last_name,
        name: row.name,
        role: row.role,
        enabled: row.enabled,
        phoneMasked: maskPhone(row.oxio_phone_number),
        lineStatus: row.oxio_line_status,
        lastSeenAt: row.last_seen_at,
      })),
    );
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// =============================================================================
// CPNI acknowledgement
// =============================================================================

const ackSchema = z.object({
  reason: z.string().min(3).max(500),
  ticketId: z.number().int().positive().optional(),
});

agentCrmRouter.post("/users/:id/cpni-ack", async (req, res) => {
  try {
    const actor = getActor(req);
    const targetId = req.params.id;
    const { reason, ticketId } = ackSchema.parse(req.body ?? {});
    const target = await storage.getUser(targetId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const expiresAt = Date.now() + ACK_TTL_MS;
    ackCache.set(ackKey(actor.id, targetId), expiresAt);
    // Persist to the audit trail. Using a verbose action string so it's
    // unmistakable in the activity feed.
    try {
      await storage.createUserLog({
        userId: targetId,
        action: `CPNI_ACK by ${actor.email ?? actor.id} (role=${actor.role}) — reason: ${reason}` + (ticketId ? ` — ticket #${ticketId}` : ""),
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
        status: "success",
      });
    } catch { /* audit best-effort */ }
    res.json({ ok: true, expiresAt: new Date(expiresAt).toISOString() });
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// =============================================================================
// Detail (CPNI-gated)
// =============================================================================

agentCrmRouter.get("/users/:id", async (req, res) => {
  try {
    const actor = getActor(req);
    const targetId = req.params.id;
    if (!ackValid(actor.id, targetId)) {
      return res.status(428).json({
        message: "CPNI acknowledgement required. POST /cpni-ack with a reason first.",
        code: "CPNI_REQUIRED",
      });
    }
    const user = await storage.getUser(targetId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const [profile, addresses, preferences, tickets, subscriptions, paymentMethods, logs] = await Promise.all([
      storage.getUserProfile(targetId).catch(() => null),
      storage.getUserAddresses(targetId).catch(() => []),
      storage.getUserPreferencesData(targetId).catch(() => null),
      storage.getUserSupportTickets(targetId).catch(() => []),
      storage.getUserSubscriptionsWithPlans(targetId).catch(() => []),
      storage.getUserPaymentMethods(targetId).catch(() => []),
      storage.getUserLogs(targetId).catch(() => []),
    ]);
    // Task #655: env-gate the denormalized line fields so archived/stale-env
    // credentials never surface as the active line.
    const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
    const safeLine = await getEnvSafeUserLineFields(user);
    // Task #717: kick a background Dot refresh when the served line is
    // missing its phone number or stale, so agent CRM stays in step with
    // User Management. Fire-and-forget; never blocks or changes this response.
    const { maybeBackgroundRefreshUserLines } = await import("./oxio-line-refresh");
    maybeBackgroundRefreshUserLines({
      id: user.id,
      oxioEndUserId: user.oxioEndUserId,
      phoneNumber: safeLine.phoneNumber,
      updatedAt: safeLine.updatedAt,
    });
    // Strip raw card numbers / secrets — keep last4/brand only.
    const safePaymentMethods = (paymentMethods ?? []).map((p: any) => ({
      id: p.id,
      brand: p.brand ?? p.cardBrand ?? null,
      last4: p.last4 ?? p.cardLast4 ?? null,
      expMonth: p.expMonth ?? null,
      expYear: p.expYear ?? null,
      isDefault: p.isDefault ?? false,
      type: p.type ?? null,
    }));
    res.json({
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        name: user.name,
        role: user.role,
        enabled: user.enabled,
        phone: safeLine.phoneNumber,
        iccid: safeLine.iccid,
        lineId: safeLine.lineId,
        lineStatus: safeLine.status,
        lineCountry: safeLine.countryCode,
        endUserId: user.oxioEndUserId ?? null,
        lastSeenAt: user.lastSeenAt,
        lastIp: user.lastIp,
        lastCity: user.lastCity,
        lastCountry: user.lastCountry,
      },
      profile,
      addresses,
      preferences,
      tickets,
      subscriptions,
      paymentMethods: safePaymentMethods,
      recentActivity: (logs ?? []).slice(0, 25),
      ackExpiresAt: new Date(ackCache.get(ackKey(actor.id, targetId))!).toISOString(),
    });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});
