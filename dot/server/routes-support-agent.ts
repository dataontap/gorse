import { Router, type Request } from "express";
import { z } from "zod";
import * as storage from "./storage";
import { requireStaff, requireAdmin, getEffectiveRole } from "./middleware/auth";
import { notifyUser } from "./notification-targeting";
import { wsManager } from "./websocket";
import {
  AGENT_TICKET_CATEGORIES,
  AGENT_PRESENCE_STATUSES,
  TICKET_EVENT_KINDS,
  insertAgentProfileSchema,
  insertTicketCommentSchema,
  supportTickets,
  users,
  type AgentPresenceStatus,
  type InsertTicketEvent,
  type SupportTicket,
  type UpdateSupportTicket,
  type TicketEventKind,
  type User,
} from "@shared/schema";
import { db, sessionPool } from "@shared/db";
import { eq, inArray } from "drizzle-orm";

export const supportAgentRouter = Router();
supportAgentRouter.use(requireStaff);

function getActor(req: Request): User {
  return req.user as User;
}
function isAdmin(req: Request): boolean {
  const r = getEffectiveRole(req);
  return r === "admin" || r === "owner";
}

async function logTicketEvent(
  ticketId: number,
  actorId: string | null,
  eventType: TicketEventKind,
  opts: {
    fromValue?: string | null;
    toValue?: string | null;
    note?: string | null;
    payload?: Record<string, unknown> | null;
  } = {},
): Promise<void> {
  const data: InsertTicketEvent = {
    ticketId,
    actorId: actorId ?? null,
    eventType,
    fromValue: opts.fromValue ?? null,
    toValue: opts.toValue ?? null,
    note: opts.note ?? null,
    ...(opts.payload ? { payload: opts.payload } : {}),
  };
  await storage.createTicketEvent(data);
}

async function isAdminUser(userId: string): Promise<boolean> {
  const u = await storage.getUser(userId);
  return !!u && (u.role === "admin" || u.role === "owner");
}

async function agentHasSkill(userId: string, category: string): Promise<boolean> {
  const profile = await storage.getAgentProfile(userId);
  if (!profile || !profile.active) return false;
  return (profile.skills ?? []).includes(category);
}

// Centralized authorization for state-changing ticket actions performed by
// staff. Admin/owner may always act. An agent may act only if the ticket is
// assigned to them. This prevents drive-by replies, status flips, and
// escalations on tickets the agent doesn't own.
async function authorizeTicketAction(
  req: Request,
  ticket: SupportTicket,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (isAdmin(req)) return { ok: true };
  const actor = getActor(req);
  if (ticket.assignedTo === actor.id) return { ok: true };
  if (!ticket.assignedTo) {
    return {
      ok: false,
      status: 409,
      message: "Ticket is unassigned. Claim it first before acting on it.",
    };
  }
  return {
    ok: false,
    status: 403,
    message: "Only the assigned agent or an admin can act on this ticket.",
  };
}

function broadcastTicket(
  ticketId: number,
  kind: string,
  payload: Record<string, unknown> = {},
) {
  wsManager.broadcastToTopic(`ticket:${ticketId}`, {
    type: "ticket_event",
    data: { ticketId, kind, ...payload, ts: Date.now() },
  });
  wsManager.broadcastToTopic("agent:queue", {
    type: "queue_event",
    data: { ticketId, kind, ts: Date.now() },
  });
}

// ===== Presence & profile =====================================================

supportAgentRouter.get("/me", async (req, res) => {
  try {
    const actor = getActor(req);
    const [profile, presence] = await Promise.all([
      storage.ensureAgentProfile(actor.id),
      storage.getAgentPresence(actor.id),
    ]);
    res.json({
      user: { id: actor.id, role: actor.role, email: actor.email, firstName: actor.firstName, lastName: actor.lastName },
      profile: profile ?? null,
      presence: presence ?? null,
      isAdmin: isAdmin(req),
    });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

const heartbeatSchema = z.object({ status: z.enum(AGENT_PRESENCE_STATUSES).optional() });
supportAgentRouter.post("/me/heartbeat", async (req, res) => {
  try {
    const actor = getActor(req);
    const { status } = heartbeatSchema.parse(req.body ?? {});
    await storage.ensureAgentProfile(actor.id);
    const current = await storage.getAgentPresence(actor.id);
    const next: AgentPresenceStatus = status ?? (current?.status as AgentPresenceStatus | undefined) ?? "available";
    const presence = await storage.upsertAgentPresence(actor.id, next);
    if (presence.status === "offline") {
      await storage.closeAgentWorkSession(actor.id, new Date(), "logout");
    } else {
      await storage.openAgentWorkSessionIfMissing(actor.id);
    }
    wsManager.broadcastToTopic("agent:presence", {
      type: "agent_presence",
      data: { userId: actor.id, status: presence.status, ts: Date.now() },
    });
    res.json(presence);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

const statusSchema = z.object({ status: z.enum(AGENT_PRESENCE_STATUSES) });
supportAgentRouter.put("/me/status", async (req, res) => {
  try {
    const actor = getActor(req);
    const { status } = statusSchema.parse(req.body);
    await storage.ensureAgentProfile(actor.id);
    const presence = await storage.upsertAgentPresence(actor.id, status);
    if (status === "offline") {
      await storage.closeAgentWorkSession(actor.id, new Date(), "logout");
    } else {
      await storage.openAgentWorkSessionIfMissing(actor.id);
    }
    wsManager.broadcastToTopic("agent:presence", {
      type: "agent_presence",
      data: { userId: actor.id, status: presence.status, ts: Date.now() },
    });
    res.json(presence);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// ===== Admin: worked-time review & correction =================================
//
// When an agent's browser crashes, the periodic sweep closes their session
// from the last heartbeat — anything between then and the crash is lost.
// These endpoints let an admin review and correct mis-tracked entries.

const dayQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
    .optional(),
});

function parseDayStartMs(date?: string): number {
  if (!date) {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    return d.getTime();
  }
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error("invalid date");
  return ms;
}

const workSessionUpdateSchema = z
  .object({
    startedAt: z.string().datetime(),
    endedAt: z.string().datetime().nullable().optional(),
    reason: z.string().max(64).optional(),
  });

const workSessionCreateSchema = z.object({
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  reason: z.string().max(64).optional(),
});

supportAgentRouter.get("/agents/:userId/work-sessions", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const { date } = dayQuerySchema.parse(req.query);
    const dayStartMs = parseDayStartMs(date);
    const rows = await storage.listAgentWorkSessionsForDay(req.params.userId, dayStartMs);
    res.json({ date: new Date(dayStartMs).toISOString().slice(0, 10), sessions: rows });
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.post("/agents/:userId/work-sessions", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const body = workSessionCreateSchema.parse(req.body);
    const row = await storage.createAgentWorkSessionManual(
      req.params.userId,
      new Date(body.startedAt),
      new Date(body.endedAt),
      body.reason ?? "admin_create",
    );
    res.status(201).json(row);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.patch("/work-sessions/:id", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "invalid id" });
    const body = workSessionUpdateSchema.parse(req.body);
    const row = await storage.updateAgentWorkSessionTimes(
      id,
      new Date(body.startedAt),
      body.endedAt ? new Date(body.endedAt) : null,
      body.reason,
    );
    if (!row) return res.status(404).json({ message: "Work session not found" });
    res.json(row);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.delete("/work-sessions/:id", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "invalid id" });
    const ok = await storage.deleteAgentWorkSession(id);
    if (!ok) return res.status(404).json({ message: "Work session not found" });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// Agent self-service profile read; admin-only mutation below.
supportAgentRouter.get("/me/profile", async (req, res) => {
  try {
    const actor = getActor(req);
    const profile = await storage.ensureAgentProfile(actor.id);
    res.json(profile);
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// ===== Roster (visible to all staff) ==========================================

supportAgentRouter.get("/agents", async (_req, res) => {
  try {
    const roster = await storage.listAgentRoster();
    res.json(roster);
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// Read-only routing overview. Open to all staff (Task #606) so agents can
// see queue/routing health in the Agent Console; mutations below stay admin.
supportAgentRouter.get("/routing-health", async (req, res) => {
  try {
    const health = await storage.getRoutingHealth();
    res.json(health);
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// ===== Admin-only profile management =========================================

const adminProfileSchema = insertAgentProfileSchema;

supportAgentRouter.post("/agents", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const data = adminProfileSchema.parse(req.body);
    const target = await storage.getUser(data.userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    if (target.role !== "agent" && target.role !== "admin" && target.role !== "owner") {
      return res.status(400).json({ message: "Target user must be staff (agent/admin/owner)" });
    }
    const profile = await storage.upsertAgentProfile(data);
    res.status(201).json(profile);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.put("/agents/:userId", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    const data = adminProfileSchema.parse({ ...req.body, userId: req.params.userId });
    const profile = await storage.upsertAgentProfile(data);
    res.json(profile);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.delete("/agents/:userId", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Admin role required" });
  try {
    await storage.deleteAgentProfile(req.params.userId);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// ===== Tickets ===============================================================

const queueFiltersSchema = z.object({
  status: z.string().optional(),
  priority: z.string().optional(),
  category: z.string().optional(),
  assignedTo: z.string().optional(),
  scope: z.enum(["all", "mine", "unassigned"]).optional(),
});

supportAgentRouter.get("/tickets", async (req, res) => {
  try {
    const actor = getActor(req);
    const f = queueFiltersSchema.parse(req.query);
    const filters: { status?: string; priority?: string; category?: string; assignedTo?: string } = {
      status: f.status,
      priority: f.priority,
      category: f.category,
      assignedTo: f.assignedTo,
    };
    if (f.scope === "mine") filters.assignedTo = actor.id;
    let tickets = await storage.getAllSupportTickets(filters);
    if (f.scope === "unassigned") tickets = tickets.filter((t) => !t.assignedTo);
    if (!f.status) {
      // Default queue view = open work only
      tickets = tickets.filter((t) => t.status !== "resolved" && t.status !== "closed");
    }
    res.json(tickets);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.get("/tickets/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const [comments, events, customer, assignedAgent] = await Promise.all([
      storage.getTicketComments(id),
      storage.getTicketEvents(id),
      storage.getUser(ticket.userId),
      ticket.assignedTo ? storage.getUser(ticket.assignedTo) : Promise.resolve(undefined),
    ]);
    const authorIds = Array.from(new Set(comments.map((c) => c.authorId).filter(Boolean) as string[]));
    const authorRows = authorIds.length
      ? (await sessionPool.query(
          `SELECT id, email, first_name, last_name, role FROM users WHERE id = ANY($1::varchar[])`,
          [authorIds],
        )).rows ?? []
      : [];
    const authorById = new Map<string, { id: string; email: string | null; firstName: string | null; lastName: string | null; role: string | null }>(
      authorRows.map((u) => [u.id as string, { id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name, role: u.role }]),
    );
    const commentsWithAuthor = comments.map((c) => ({ ...c, author: authorById.get(c.authorId) ?? null }));
    res.json({
      ticket,
      comments: commentsWithAuthor,
      events,
      customer: customer
        ? { id: customer.id, email: customer.email, firstName: customer.firstName, lastName: customer.lastName, role: customer.role }
        : null,
      assignedAgent: assignedAgent
        ? { id: assignedAgent.id, email: assignedAgent.email, firstName: assignedAgent.firstName, lastName: assignedAgent.lastName, role: assignedAgent.role }
        : null,
    });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

const claimSchema = z.object({ assigneeId: z.string().optional() });
supportAgentRouter.post("/tickets/:id/claim", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const { assigneeId } = claimSchema.parse(req.body ?? {});
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const target = assigneeId ?? actor.id;
    const actorIsAdmin = isAdmin(req);
    if (target !== actor.id && !actorIsAdmin) {
      return res.status(403).json({ message: "Only admins can assign to other agents" });
    }
    if (ticket.assignedTo && ticket.assignedTo !== actor.id && !actorIsAdmin) {
      return res.status(409).json({ message: "Ticket is already assigned. Use reassign with admin override." });
    }
    if (target === actor.id && !actorIsAdmin) {
      const qualified = await agentHasSkill(actor.id, ticket.category);
      if (!qualified) {
        return res.status(403).json({
          message: `You are not qualified to handle '${ticket.category}' tickets. Ask an admin to grant the skill or reassign.`,
        });
      }
    }
    const before = ticket.assignedTo;
    const nextStatus = (ticket.status === "open" ? "in_progress" : ticket.status) as UpdateSupportTicket["status"];
    const updated = await storage.updateSupportTicket(id, {
      assignedTo: target,
      status: nextStatus,
    });
    await logTicketEvent(id, actor.id, "assigned", { fromValue: before ?? null, toValue: target });
    broadcastTicket(id, "assigned", { assignedTo: target });
    res.json(updated);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

const reassignSchema = z.object({
  assigneeId: z.string().min(1),
  reason: z.string().max(1000).optional(),
});
supportAgentRouter.post("/tickets/:id/reassign", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const body = reassignSchema.parse(req.body);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const reassignAuth = await authorizeTicketAction(req, ticket);
    if (!reassignAuth.ok) return res.status(reassignAuth.status).json({ message: reassignAuth.message });
    const target = body.assigneeId;
    if (target === ticket.assignedTo) {
      return res.status(400).json({ message: "Ticket is already assigned to this agent" });
    }
    const targetUser = await storage.getUser(target);
    if (!targetUser || (targetUser.role !== "agent" && targetUser.role !== "admin" && targetUser.role !== "owner")) {
      return res.status(400).json({ message: "Target must be an agent, admin, or owner" });
    }
    const actorIsAdmin = isAdmin(req);
    const targetIsAdmin = targetUser.role === "admin" || targetUser.role === "owner";
    if (!actorIsAdmin && !targetIsAdmin) {
      const targetQualified = await agentHasSkill(target, ticket.category);
      if (!targetQualified) {
        return res.status(403).json({
          message: `Target agent is not qualified for '${ticket.category}'. Only admins can override skill requirements.`,
        });
      }
    }
    const before = ticket.assignedTo;
    const updated = await storage.updateSupportTicket(id, { assignedTo: target });
    await logTicketEvent(id, actor.id, "reassigned", {
      fromValue: before ?? null,
      toValue: target,
      note: body.reason ?? null,
    });
    if (body.reason) {
      await storage.createTicketComment({
        ticketId: id,
        authorId: actor.id,
        content: `Reassigned: ${body.reason}`,
        isInternal: true,
      });
    }
    broadcastTicket(id, "reassigned", { assignedTo: target });
    res.json(updated);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.post("/tickets/:id/auto-route", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    // Auto-route may only assign tickets that are currently unassigned.
    // Reassigning an already-owned ticket requires the explicit reassign
    // endpoint (admin override or assigned-agent transfer).
    if (ticket.assignedTo && !isAdmin(req)) {
      return res.status(409).json({
        message: "Ticket is already assigned. Use reassign instead of auto-route.",
      });
    }
    const chosen = await storage.selectAgentForTicket(ticket.category);
    if (!chosen) {
      await logTicketEvent(id, actor.id, "auto_routed", { note: "no eligible agent" });
      return res.json({ ticket, assignedTo: null, message: "No eligible agent online" });
    }
    const nextStatus = (ticket.status === "open" ? "in_progress" : ticket.status) as UpdateSupportTicket["status"];
    const updated = await storage.updateSupportTicket(id, {
      assignedTo: chosen,
      status: nextStatus,
    });
    await logTicketEvent(id, actor.id, "auto_routed", { fromValue: ticket.assignedTo ?? null, toValue: chosen });
    broadcastTicket(id, "auto_routed", { assignedTo: chosen });
    res.json({ ticket: updated, assignedTo: chosen });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

const updateSchema = z.object({
  status: z.enum(["open", "in_progress", "waiting_on_customer", "resolved", "closed"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  category: z.enum(AGENT_TICKET_CATEGORIES).optional(),
});
supportAgentRouter.patch("/tickets/:id", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const data = updateSchema.parse(req.body);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const auth = await authorizeTicketAction(req, ticket);
    if (!auth.ok) return res.status(auth.status).json({ message: auth.message });
    const updated = await storage.updateSupportTicket(id, data);
    if (data.status && data.status !== ticket.status) {
      await logTicketEvent(id, actor.id, "status_changed", { fromValue: ticket.status, toValue: data.status });
      if (data.status === "closed") await logTicketEvent(id, actor.id, "closed", {});
      if ((data.status === "resolved" || data.status === "closed") && !ticket.firstResolvedAt) {
        await db
          .update(supportTickets)
          .set({ firstResolvedAt: new Date(), updatedAt: new Date() })
          .where(eq(supportTickets.id, id));
      }
      // Account notification (Task #404): keep the ticket owner informed of
      // status changes, regardless of their role.
      const STATUS_LABEL: Record<string, string> = {
        open: "reopened",
        in_progress: "in progress",
        waiting_on_customer: "waiting on your reply",
        resolved: "resolved",
        closed: "closed",
      };
      await notifyUser(ticket.userId, {
        category: "account_support",
        title: "Support ticket updated",
        message: `Your ticket "${ticket.subject}" is now ${STATUS_LABEL[data.status] ?? data.status}.`,
        icon: "LifeBuoy",
        metadata: { ticketId: id, redirectUrl: "/me/support" },
      });
    }
    if (data.priority && data.priority !== ticket.priority) {
      await logTicketEvent(id, actor.id, "priority_changed", { fromValue: ticket.priority, toValue: data.priority });
    }
    if (data.category && data.category !== ticket.category) {
      await logTicketEvent(id, actor.id, "category_changed", { fromValue: ticket.category, toValue: data.category });
    }
    broadcastTicket(id, "updated", { status: updated?.status });
    res.json(updated);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

const replySchema = z.object({
  content: z.string().min(1).max(20000),
  isInternal: z.boolean().optional(),
});
supportAgentRouter.post("/tickets/:id/reply", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const { content, isInternal } = replySchema.parse(req.body);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const auth = await authorizeTicketAction(req, ticket);
    if (!auth.ok) return res.status(auth.status).json({ message: auth.message });
    const data = insertTicketCommentSchema.parse({
      ticketId: id,
      authorId: actor.id,
      content,
      isInternal: !!isInternal,
    });
    const comment = await storage.createTicketComment(data);
    await logTicketEvent(id, actor.id, isInternal ? "internal_note" : "customer_reply", {
      note: content.slice(0, 200),
    });
    if (!isInternal && !ticket.firstAgentResponseAt) {
      await db
        .update(supportTickets)
        .set({ firstAgentResponseAt: new Date(), updatedAt: new Date() })
        .where(eq(supportTickets.id, id));
    }
    if (!isInternal && ticket.status === "open") {
      await storage.updateSupportTicket(id, { status: "in_progress" });
    }
    // Account notification (Task #404): notify the ticket owner of a public
    // reply from staff. Internal notes never reach the subscriber.
    if (!isInternal) {
      await notifyUser(ticket.userId, {
        category: "account_support",
        title: "New reply on your ticket",
        message: `Support replied to your ticket "${ticket.subject}".`,
        icon: "LifeBuoy",
        metadata: { ticketId: id, redirectUrl: "/me/support" },
      });
    }
    broadcastTicket(id, isInternal ? "internal_note" : "customer_reply", { commentId: comment.id });
    res.status(201).json(comment);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

const escalateSchema = z.object({
  title: z.string().min(3).max(300).optional(),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
  summary: z.string().max(4000).optional(),
  assignToUserId: z.string().optional(),
  reason: z.string().max(2000).optional(),
});

async function pickEscalationTarget(): Promise<string | null> {
  const rows = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(inArray(users.role, ["admin", "owner"]));
  if (rows.length === 0) return null;
  const presences = await storage.listAgentPresence();
  const onlineByUser = new Map(
    presences
      .filter((p) => p.status !== "offline")
      .map((p) => [p.userId, p]),
  );
  const online = rows.find((u) => onlineByUser.has(u.id));
  return (online ?? rows[0]).id;
}

function bumpedPriority(p: string): string {
  if (p === "low" || p === "medium") return "high";
  if (p === "high") return "urgent";
  return p;
}

supportAgentRouter.post("/tickets/:id/escalate", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const body = escalateSchema.parse(req.body ?? {});
    const ticketForAuth = await storage.getSupportTicket(id);
    if (!ticketForAuth) return res.status(404).json({ message: "Ticket not found" });
    const escAuth = await authorizeTicketAction(req, ticketForAuth);
    if (!escAuth.ok) return res.status(escAuth.status).json({ message: escAuth.message });
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    if (ticket.escalatedInvestigationId) {
      return res.status(409).json({ message: "Ticket already escalated", investigationId: ticket.escalatedInvestigationId });
    }

    let assignTo = body.assignToUserId ?? null;
    if (assignTo) {
      const ok = await isAdminUser(assignTo);
      if (!ok) {
        return res.status(400).json({ message: "Escalation target must be an admin or owner" });
      }
    } else {
      assignTo = await pickEscalationTarget();
      if (!assignTo) {
        return res.status(409).json({ message: "No admin available to receive the escalation" });
      }
    }

    const customer = await storage.getUser(ticket.userId);
    const investigationTitle =
      body.title ?? `Escalated from ticket ${ticket.ticketNumber}: ${ticket.subject}`;
    const investigationSeverity =
      body.severity ?? (ticket.priority === "urgent" ? "high" : "medium");
    const investigationSummary = body.summary ?? ticket.description;
    const subscriberLabel = customer ? (customer.email ?? customer.id) : ticket.userId;
    const inv = await sessionPool.query(
      `INSERT INTO investigations
        (title, status, severity, ticket_id, ticket_label, subscriber_id, subscriber_label,
         summary, created_by_user_id, owner_user_id)
       VALUES ($1, 'open', $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        investigationTitle,
        investigationSeverity,
        ticket.id,
        ticket.ticketNumber,
        ticket.userId,
        subscriberLabel,
        investigationSummary,
        actor.id,
        assignTo,
      ],
    );
    const investigation = inv.rows[0] as { id: string; title: string };
    if (!investigation?.id) {
      return res.status(500).json({ message: "Failed to create investigation" });
    }

    const newPriority = bumpedPriority(ticket.priority) as UpdateSupportTicket["priority"];
    const before = { assignedTo: ticket.assignedTo, priority: ticket.priority };
    await storage.updateSupportTicket(id, {
      status: "in_progress",
      priority: newPriority,
      assignedTo: assignTo,
    });
    await db
      .update(supportTickets)
      .set({ escalatedInvestigationId: investigation.id, updatedAt: new Date() })
      .where(eq(supportTickets.id, id));
    const updated = await storage.getSupportTicket(id);

    const noteLines = [
      `Escalated to investigation ${investigation.id}.`,
      `Reassigned to admin ${assignTo}.`,
      ticket.priority !== newPriority ? `Priority bumped ${ticket.priority} → ${newPriority}.` : null,
      body.reason ? `Reason: ${body.reason}` : null,
    ].filter(Boolean);
    await storage.createTicketComment({
      ticketId: id,
      authorId: actor.id,
      content: noteLines.join("\n"),
      isInternal: true,
    });

    await storage.createInvestigationActivity({
      investigationId: investigation.id,
      kind: "ticket_linked",
      message: `Escalated from support ticket ${ticket.ticketNumber}`,
      actorUserId: actor.id,
      payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber },
    });
    if (before.assignedTo !== assignTo) {
      await logTicketEvent(id, actor.id, "reassigned", {
        fromValue: before.assignedTo ?? null,
        toValue: assignTo,
        note: "escalation",
      });
    }
    if (before.priority !== newPriority) {
      await logTicketEvent(id, actor.id, "priority_changed", {
        fromValue: before.priority,
        toValue: newPriority,
        note: "escalation",
      });
    }
    await logTicketEvent(id, actor.id, "escalated", {
      toValue: investigation.id,
      note: investigation.title,
    });
    broadcastTicket(id, "escalated", { investigationId: investigation.id, assignedTo: assignTo });
    res.status(201).json({ investigation, ticket: updated });
  } catch (e) {
    console.error("[support-agent /escalate] error", e);
    res.status(400).json({ message: (e as Error).message });
  }
});

// Reopen handled here for staff; subscriber reopen lives in routes-subscriber.
supportAgentRouter.post("/tickets/:id/reopen", async (req, res) => {
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const ticket = await storage.getSupportTicket(id);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    if (ticket.status !== "resolved" && ticket.status !== "closed") {
      return res.status(400).json({ message: "Only resolved/closed tickets can be reopened" });
    }
    const reopenAuth = await authorizeTicketAction(req, ticket);
    if (!reopenAuth.ok) return res.status(reopenAuth.status).json({ message: reopenAuth.message });
    await storage.updateSupportTicket(id, { status: "in_progress" });
    await db
      .update(supportTickets)
      .set({ reopenedAt: new Date(), resolvedAt: null, closedAt: null, updatedAt: new Date() })
      .where(eq(supportTickets.id, id));
    await logTicketEvent(id, actor.id, "reopened", { fromValue: ticket.status, toValue: "in_progress" });
    await storage.createTicketComment({
      ticketId: id,
      authorId: actor.id,
      content: "Ticket reopened by support staff.",
      isInternal: true,
    });
    broadcastTicket(id, "reopened");
    await notifyUser(ticket.userId, {
      category: "account_support",
      title: "Support ticket reopened",
      message: `Your ticket "${ticket.subject}" was reopened.`,
      icon: "LifeBuoy",
      metadata: { ticketId: id, redirectUrl: "/me/support" },
    });
    const updated = await storage.getSupportTicket(id);
    res.json(updated);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// ===== KPIs ==================================================================

const kpiQuerySchema = z.object({ windowDays: z.coerce.number().int().min(1).max(365).optional() });

supportAgentRouter.get("/me/kpis", async (req, res) => {
  try {
    const actor = getActor(req);
    const { windowDays } = kpiQuerySchema.parse(req.query);
    const kpis = await storage.getAgentKpis(actor.id, windowDays ?? 30);
    res.json(kpis);
  } catch (e) {
    console.error("[support-agent /me/kpis] error", e);
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.get("/kpis", async (req, res) => {
  try {
    const { windowDays } = kpiQuerySchema.parse(req.query);
    const all = await storage.getAllAgentKpis(windowDays ?? 30);
    // Build the leaderboard with display names.
    const userIds = all.map((k) => k.userId);
    let nameByUser = new Map<string, string>();
    if (userIds.length > 0) {
      const rows = await db
        .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName })
        .from(users)
        .where(inArray(users.id, userIds));
      nameByUser = new Map(
        rows.map((r) => [r.id, [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || r.id]),
      );
    }
    res.json(all.map((k) => ({ ...k, displayName: nameByUser.get(k.userId) ?? k.userId })));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportAgentRouter.get("/agents/:userId/kpis", async (req, res) => {
  try {
    if (!isAdmin(req) && getActor(req).id !== req.params.userId) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const { windowDays } = kpiQuerySchema.parse(req.query);
    const kpis = await storage.getAgentKpis(req.params.userId, windowDays ?? 30);
    res.json(kpis);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// Read-only proxy to the canned-reply list for any staff member; the full
// CRUD lives in routes-support-ops and is admin/owner gated. This endpoint
// powers the "Insert template" picker in the agent reply composer.
supportAgentRouter.get("/canned-replies", async (req, res) => {
  try {
    const actor = getActor(req);
    const r = await sessionPool.query(
      `SELECT id, scope, owner_user_id, category, title, body, variables, archived, created_at, updated_at
       FROM canned_replies
       WHERE archived = false
         AND (scope = 'shared' OR (scope = 'personal' AND owner_user_id = $1))
       ORDER BY scope ASC, category ASC, title ASC`,
      [actor.id],
    );
    res.json(
      (r.rows ?? []).map((row: any) => ({
        id: row.id,
        scope: row.scope,
        ownerUserId: row.owner_user_id,
        category: row.category,
        title: row.title,
        body: row.body,
        variables: row.variables ?? [],
        archived: row.archived,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    );
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// Constants exported for the client form.
supportAgentRouter.get("/meta", (_req, res) => {
  res.json({
    categories: AGENT_TICKET_CATEGORIES,
    presenceStatuses: AGENT_PRESENCE_STATUSES,
    eventKinds: TICKET_EVENT_KINDS,
  });
});

export type SupportTicketRow = SupportTicket;
