// Support Operations area (Task #218, staff reads opened in Task #606):
// team rollup KPIs, SLA breach tracking, workload balancing, canned-replies
// management, and CSV/PDF exports. The router is mounted at /api/support-ops
// and gated to staff (admin/owner/agent). Reads (KPIs, SLA breach lists,
// workload, canned-reply listing, exports) are available to all staff;
// mutations (SLA ack/sweep, workload reassigns, shared-template CRUD) stay
// admin/owner-only via per-route checks. Personal canned templates remain
// owner-editable by the acting staff member.
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import * as storage from "./storage";
import { requireStaff, getEffectiveRole } from "./middleware/auth";
import { wsManager } from "./websocket";
import { sessionPool } from "@shared/db";
import {
  insertCannedReplySchema,
  CANNED_REPLY_SCOPES,
  AGENT_TICKET_CATEGORIES,
  type User,
  type CannedReply,
} from "@shared/schema";

export const supportOpsRouter = Router();
supportOpsRouter.use(requireStaff);

function getActor(req: Request): User {
  return req.user as User;
}
function isAdmin(req: Request): boolean {
  const r = getEffectiveRole(req);
  return r === "admin" || r === "owner";
}
function adminOnly(req: Request, res: Response): boolean {
  if (!isAdmin(req)) {
    res.status(403).json({ message: "Admin or owner required" });
    return false;
  }
  return true;
}

// =============================================================================
// Canned replies / macros
// =============================================================================

function rowToCanned(r: any): CannedReply {
  return {
    id: r.id,
    scope: r.scope,
    ownerUserId: r.owner_user_id,
    category: r.category,
    title: r.title,
    body: r.body,
    variables: r.variables ?? [],
    archived: r.archived,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  } as CannedReply;
}

const cannedListQuery = z.object({
  scope: z.enum([...CANNED_REPLY_SCOPES, "usable"]).optional(),
  category: z.string().optional(),
  includeArchived: z.coerce.boolean().optional(),
});

// Listing rules:
//   scope=usable    → all shared (non-archived) + the actor's own personal
//   scope=personal  → actor's personal templates (admin sees all personal)
//   scope=shared    → all shared
//   default         → admin: everything; agent: usable
supportOpsRouter.get("/canned-replies", async (req, res) => {
  try {
    const actor = getActor(req);
    const q = cannedListQuery.parse(req.query);
    const conds: string[] = [];
    const params: any[] = [];
    const include = q.includeArchived === true;
    if (!include) conds.push("archived = false");
    if (q.category) {
      params.push(q.category);
      conds.push(`category = $${params.length}`);
    }
    const scope = q.scope ?? (isAdmin(req) ? undefined : "usable");
    if (scope === "shared") {
      conds.push(`scope = 'shared'`);
    } else if (scope === "personal") {
      if (!isAdmin(req)) {
        params.push(actor.id);
        conds.push(`scope = 'personal' AND owner_user_id = $${params.length}`);
      } else {
        conds.push(`scope = 'personal'`);
      }
    } else if (scope === "usable") {
      params.push(actor.id);
      conds.push(`(scope = 'shared' OR (scope = 'personal' AND owner_user_id = $${params.length}))`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = await sessionPool.query(
      `SELECT id, scope, owner_user_id, category, title, body, variables, archived, created_at, updated_at
       FROM canned_replies ${where}
       ORDER BY scope ASC, category ASC, title ASC`,
      params,
    );
    res.json((rows.rows ?? []).map(rowToCanned));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportOpsRouter.post("/canned-replies", async (req, res) => {
  try {
    const actor = getActor(req);
    const data = insertCannedReplySchema.parse(req.body ?? {});
    // Personal templates always belong to the actor; shared requires admin.
    let owner = data.ownerUserId ?? null;
    if (data.scope === "personal") {
      owner = actor.id;
    } else {
      if (!adminOnly(req, res)) return;
      owner = null;
    }
    const ins = await sessionPool.query(
      `INSERT INTO canned_replies (scope, owner_user_id, category, title, body, variables, archived)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, scope, owner_user_id, category, title, body, variables, archived, created_at, updated_at`,
      [data.scope, owner, data.category, data.title, data.body, data.variables ?? [], !!data.archived],
    );
    res.status(201).json(rowToCanned(ins.rows![0]));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

const cannedUpdateSchema = z.object({
  category: z.string().max(64).optional(),
  title: z.string().min(1).max(200).optional(),
  body: z.string().min(1).max(8000).optional(),
  variables: z.array(z.string()).optional(),
  archived: z.boolean().optional(),
});

async function loadCanned(id: number): Promise<any | null> {
  const r = await sessionPool.query(
    `SELECT id, scope, owner_user_id FROM canned_replies WHERE id = $1`,
    [id],
  );
  return r.rows?.[0] ?? null;
}

supportOpsRouter.patch("/canned-replies/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await loadCanned(id);
    if (!existing) return res.status(404).json({ message: "Not found" });
    const actor = getActor(req);
    if (existing.scope === "shared" && !isAdmin(req)) {
      return res.status(403).json({ message: "Only admin/owner can edit shared templates" });
    }
    if (existing.scope === "personal" && existing.owner_user_id !== actor.id && !isAdmin(req)) {
      return res.status(403).json({ message: "You can only edit your own personal templates" });
    }
    const data = cannedUpdateSchema.parse(req.body ?? {});
    const fields: string[] = [];
    const params: any[] = [];
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      const col =
        k === "title" ? "title" :
        k === "body" ? "body" :
        k === "category" ? "category" :
        k === "variables" ? "variables" :
        k === "archived" ? "archived" : null;
      if (!col) continue;
      params.push(v);
      fields.push(`${col} = $${params.length}`);
    }
    if (fields.length === 0) {
      const r = await sessionPool.query(
        `SELECT id, scope, owner_user_id, category, title, body, variables, archived, created_at, updated_at
         FROM canned_replies WHERE id = $1`,
        [id],
      );
      return res.json(rowToCanned(r.rows![0]));
    }
    params.push(id);
    const r = await sessionPool.query(
      `UPDATE canned_replies SET ${fields.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length}
       RETURNING id, scope, owner_user_id, category, title, body, variables, archived, created_at, updated_at`,
      params,
    );
    res.json(rowToCanned(r.rows![0]));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportOpsRouter.delete("/canned-replies/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await loadCanned(id);
    if (!existing) return res.status(404).json({ message: "Not found" });
    const actor = getActor(req);
    if (existing.scope === "shared" && !isAdmin(req)) {
      return res.status(403).json({ message: "Only admin/owner can delete shared templates" });
    }
    if (existing.scope === "personal" && existing.owner_user_id !== actor.id && !isAdmin(req)) {
      return res.status(403).json({ message: "You can only delete your own personal templates" });
    }
    await sessionPool.query(`DELETE FROM canned_replies WHERE id = $1`, [id]);
    res.status(204).end();
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// =============================================================================
// Team rollup KPIs (median + p90, breakdown by category and tier)
// =============================================================================

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

interface TeamKpiRollup {
  windowDays: number;
  totals: {
    ticketsResolved: number;
    ticketsOpened: number;
    ticketsAssigned: number;
    csatResponses: number;
    activeAgents: number;
    backlogOpen: number;
  };
  firstResponseMinutes: { avg: number | null; median: number | null; p90: number | null; count: number };
  timeToCloseMinutes: { avg: number | null; median: number | null; p90: number | null; count: number };
  csat: { average: number | null; count: number };
  firstContactResolutionRate: number | null;
  reopenRate: number | null;
  byCategory: Array<{
    category: string;
    resolved: number;
    medianMinutes: number | null;
    p90Minutes: number | null;
    csat: number | null;
  }>;
  byTier: Array<{
    tier: number;
    agents: number;
    resolved: number;
    medianMinutes: number | null;
    p90Minutes: number | null;
  }>;
}

async function computeTeamKpis(
  windowDays: number,
  filters: { category?: string; tier?: number } = {},
): Promise<TeamKpiRollup> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const sinceIso = since.toISOString();
  const tRes = await sessionPool.query(
    `SELECT id, status, category, priority, assigned_to, created_at, resolved_at,
            reopened_at, first_resolved_at, first_agent_response_at, csat_rating
     FROM support_tickets
     WHERE created_at >= $1 OR resolved_at >= $1`,
    [sinceIso],
  );
  let tickets: any[] = tRes.rows ?? [];

  const profileRes = await sessionPool.query(
    `SELECT user_id, tier, active FROM agent_profiles`,
  );
  const tierByUser = new Map<string, number>();
  let activeAgents = 0;
  for (const r of profileRes.rows ?? []) {
    tierByUser.set(r.user_id, r.tier);
    if (r.active) activeAgents++;
  }

  // Apply optional filters in-memory so the same query still drives the
  // category/tier breakdown tables — the breakdowns reflect the filtered set.
  if (filters.category) {
    tickets = tickets.filter((t) => String(t.category || "general") === filters.category);
  }
  if (filters.tier) {
    tickets = tickets.filter((t) => tierByUser.get(t.assigned_to ?? "") === filters.tier);
  }

  const closed = tickets.filter((t) => t.resolved_at);
  const opened = tickets.filter((t) => new Date(t.created_at).getTime() >= since.getTime());
  const assigned = tickets.filter((t) => t.assigned_to);

  const firstRespMins: number[] = [];
  for (const t of tickets) {
    if (t.first_agent_response_at && t.created_at) {
      firstRespMins.push((new Date(t.first_agent_response_at).getTime() - new Date(t.created_at).getTime()) / 60000);
    }
  }
  firstRespMins.sort((a, b) => a - b);

  const closeMins: number[] = [];
  for (const t of closed) {
    if (t.created_at && t.resolved_at) {
      closeMins.push((new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / 60000);
    }
  }
  closeMins.sort((a, b) => a - b);

  const csatRows = tickets.filter((t) => t.csat_rating != null);
  const csatAvg = csatRows.length === 0
    ? null
    : Math.round((csatRows.reduce((a, b) => a + Number(b.csat_rating), 0) / csatRows.length) * 10) / 10;

  const fcrEligible = closed.length;
  const fcrCount = closed.filter((t) => !t.reopened_at && t.first_resolved_at).length;
  const reopenedCount = closed.filter((t) => !!t.reopened_at).length;

  const backlogRes = await sessionPool.query(
    `SELECT COUNT(*)::int AS c FROM support_tickets WHERE status NOT IN ('resolved','closed')`,
  );
  const backlogOpen = Number(backlogRes.rows?.[0]?.c ?? 0);

  // By category
  const catMap = new Map<string, { resolved: number; mins: number[]; csat: number[] }>();
  for (const cat of AGENT_TICKET_CATEGORIES) {
    catMap.set(cat, { resolved: 0, mins: [], csat: [] });
  }
  for (const t of closed) {
    const k = String(t.category || "general");
    if (!catMap.has(k)) catMap.set(k, { resolved: 0, mins: [], csat: [] });
    const slot = catMap.get(k)!;
    slot.resolved += 1;
    if (t.created_at && t.resolved_at) {
      slot.mins.push((new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / 60000);
    }
    if (t.csat_rating != null) slot.csat.push(Number(t.csat_rating));
  }
  const byCategory = Array.from(catMap.entries()).map(([category, v]) => {
    const sorted = [...v.mins].sort((a, b) => a - b);
    return {
      category,
      resolved: v.resolved,
      medianMinutes: quantile(sorted, 0.5),
      p90Minutes: quantile(sorted, 0.9),
      csat: v.csat.length === 0 ? null : Math.round((v.csat.reduce((a, c) => a + c, 0) / v.csat.length) * 10) / 10,
    };
  });

  // By tier (1, 2, 3)
  const tierMap = new Map<number, { agents: number; resolved: number; mins: number[] }>();
  for (const tier of [1, 2, 3]) tierMap.set(tier, { agents: 0, resolved: 0, mins: [] });
  Array.from(tierByUser.values()).forEach((tier) => {
    if (!tierMap.has(tier)) tierMap.set(tier, { agents: 0, resolved: 0, mins: [] });
    tierMap.get(tier)!.agents += 1;
  });
  for (const t of closed) {
    const tier = tierByUser.get(t.assigned_to ?? "");
    if (!tier || !tierMap.has(tier)) continue;
    const slot = tierMap.get(tier)!;
    slot.resolved += 1;
    if (t.created_at && t.resolved_at) {
      slot.mins.push((new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / 60000);
    }
  }
  const byTier = Array.from(tierMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([tier, v]) => {
      const sorted = [...v.mins].sort((a, b) => a - b);
      return {
        tier,
        agents: v.agents,
        resolved: v.resolved,
        medianMinutes: quantile(sorted, 0.5),
        p90Minutes: quantile(sorted, 0.9),
      };
    });

  return {
    windowDays,
    totals: {
      ticketsResolved: closed.length,
      ticketsOpened: opened.length,
      ticketsAssigned: assigned.length,
      csatResponses: csatRows.length,
      activeAgents,
      backlogOpen,
    },
    firstResponseMinutes: {
      avg: firstRespMins.length === 0 ? null : firstRespMins.reduce((a, b) => a + b, 0) / firstRespMins.length,
      median: quantile(firstRespMins, 0.5),
      p90: quantile(firstRespMins, 0.9),
      count: firstRespMins.length,
    },
    timeToCloseMinutes: {
      avg: closeMins.length === 0 ? null : closeMins.reduce((a, b) => a + b, 0) / closeMins.length,
      median: quantile(closeMins, 0.5),
      p90: quantile(closeMins, 0.9),
      count: closeMins.length,
    },
    csat: { average: csatAvg, count: csatRows.length },
    firstContactResolutionRate: fcrEligible === 0 ? null : fcrCount / fcrEligible,
    reopenRate: fcrEligible === 0 ? null : reopenedCount / fcrEligible,
    byCategory,
    byTier,
  };
}

const kpiQuery = z.object({
  windowDays: z.coerce.number().int().min(1).max(365).optional(),
  category: z.string().max(64).optional(),
  tier: z.coerce.number().int().min(1).max(3).optional(),
});

supportOpsRouter.get("/kpis", async (req, res) => {
  try {
    const { windowDays, category, tier } = kpiQuery.parse(req.query);
    res.json(await computeTeamKpis(windowDays ?? 30, { category, tier }));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// =============================================================================
// SLA breach events
// =============================================================================

const slaQuery = z.object({
  status: z.enum(["all", "open", "acknowledged"]).optional(),
  severity: z.enum(["all", "at_risk", "breached"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

supportOpsRouter.get("/sla-breaches", async (req, res) => {
  try {
    const q = slaQuery.parse(req.query);
    const status = q.status ?? "open";
    const severity = q.severity ?? "all";
    const limit = q.limit ?? 200;
    const conds: string[] = [];
    const params: any[] = [];
    if (status === "open") {
      conds.push("e.acknowledged_at IS NULL");
      // Exclude resolved/closed tickets from "active" breach view so the list
      // and the nav badge only reflect work that still needs intervention.
      conds.push("t.status NOT IN ('resolved','closed')");
    } else if (status === "acknowledged") {
      conds.push("e.acknowledged_at IS NOT NULL");
    }
    if (severity !== "all") {
      params.push(severity);
      conds.push(`e.severity = $${params.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    params.push(limit);
    const r = await sessionPool.query(
      `SELECT e.id, e.ticket_id, e.severity, e.breached_at, e.acknowledged_at, e.acknowledged_by,
              t.ticket_number, t.subject, t.priority, t.category, t.status AS ticket_status,
              t.assigned_to, t.sla_deadline, t.created_at AS ticket_created_at,
              u.email AS assignee_email, u.first_name AS assignee_first_name,
              u.last_name AS assignee_last_name
       FROM sla_breach_events e
       JOIN support_tickets t ON t.id = e.ticket_id
       LEFT JOIN users u ON u.id = t.assigned_to
       ${where}
       ORDER BY e.breached_at DESC
       LIMIT $${params.length}`,
      params,
    );
    const now = Date.now();
    res.json(
      (r.rows ?? []).map((row: any) => {
        const breachedTs = row.breached_at ? new Date(row.breached_at).getTime() : now;
        const ageMin = Math.max(0, Math.round((now - breachedTs) / 60000));
        const assigneeName =
          [row.assignee_first_name, row.assignee_last_name].filter(Boolean).join(" ") ||
          row.assignee_email ||
          null;
        return {
          id: row.id,
          ticketId: row.ticket_id,
          ticketNumber: row.ticket_number,
          subject: row.subject,
          priority: row.priority,
          category: row.category,
          ticketStatus: row.ticket_status,
          assignedTo: row.assigned_to,
          assigneeName,
          slaDeadline: row.sla_deadline,
          severity: row.severity,
          breachedAt: row.breached_at,
          breachAgeMinutes: ageMin,
          ticketCreatedAt: row.ticket_created_at,
          acknowledgedAt: row.acknowledged_at,
          acknowledgedBy: row.acknowledged_by,
        };
      }),
    );
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportOpsRouter.post("/sla-breaches/:id/ack", async (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const actor = getActor(req);
    const id = parseInt(req.params.id, 10);
    const r = await sessionPool.query(
      `UPDATE sla_breach_events
       SET acknowledged_at = NOW(), acknowledged_by = $1
       WHERE id = $2 AND acknowledged_at IS NULL
       RETURNING id, ticket_id, severity, breached_at, acknowledged_at, acknowledged_by`,
      [actor.id, id],
    );
    if ((r.rowCount ?? 0) === 0) return res.status(404).json({ message: "Already acknowledged or not found" });
    const row = r.rows![0];
    try {
      wsManager.broadcastToTopic("support-ops", {
        type: "sla_breach_ack",
        data: { id: row.id, ticketId: row.ticket_id, acknowledgedBy: actor.id, acknowledgedAt: row.acknowledged_at },
      });
    } catch { /* swallow */ }
    res.json(row);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// Lightweight count endpoint for the admin nav badge.
supportOpsRouter.get("/sla-breaches/active-count", async (_req, res) => {
  try {
    const r = await sessionPool.query(
      `SELECT COUNT(*)::int AS c
       FROM sla_breach_events e
       JOIN support_tickets t ON t.id = e.ticket_id
       WHERE e.acknowledged_at IS NULL
         AND t.status NOT IN ('resolved','closed')`,
    );
    res.json({ count: Number(r.rows?.[0]?.c ?? 0) });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// Manual sweep — useful right after a deadline change.
supportOpsRouter.post("/sla-breaches/sweep", async (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const { sweepSlaBreaches } = await import("./support-ops-sweep");
    const inserted = await sweepSlaBreaches();
    res.json({ inserted });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

// =============================================================================
// Workload balancing — current load per agent + suggested moves
// =============================================================================

supportOpsRouter.get("/workload", async (_req, res) => {
  try {
    const roster = await storage.listAgentRoster();
    // Pull oldest-unanswered ticket age per assignee in one query so we can
    // surface stalled work alongside raw utilization.
    const oldestRes = await sessionPool.query(
      `SELECT assigned_to,
              MIN(COALESCE(first_agent_response_at, created_at)) AS oldest
       FROM support_tickets
       WHERE status NOT IN ('resolved','closed')
         AND first_agent_response_at IS NULL
         AND assigned_to IS NOT NULL
       GROUP BY assigned_to`,
    );
    const oldestByUser = new Map<string, number>();
    const now = Date.now();
    for (const row of oldestRes.rows ?? []) {
      if (row.oldest) {
        oldestByUser.set(row.assigned_to, Math.round((now - new Date(row.oldest).getTime()) / 60000));
      }
    }
    const items = roster.map((r) => {
      const max = r.profile.maxConcurrent || 10;
      const utilization = max === 0 ? 0 : Math.round((r.openTickets / max) * 1000) / 10;
      const loadStatus: "overloaded" | "balanced" | "underloaded" =
        utilization >= 90 ? "overloaded" : utilization < 60 ? "underloaded" : "balanced";
      return {
        userId: r.profile.userId,
        displayName: r.user
          ? [r.user.firstName, r.user.lastName].filter(Boolean).join(" ") || r.user.email || r.user.id
          : r.profile.userId,
        tier: r.profile.tier,
        skills: r.profile.skills ?? [],
        active: r.profile.active,
        isOnline: r.isOnline,
        presenceStatus: r.presence?.status ?? "offline",
        openTickets: r.openTickets,
        maxConcurrent: max,
        utilization,
        loadStatus,
        oldestUnansweredMinutes: oldestByUser.get(r.profile.userId) ?? null,
      };
    });
    items.sort((a, b) => b.utilization - a.utilization);

    // Suggest moves: from agents > 90% utilization to online available agents
    // < 60% utilization that share at least one skill.
    const suggestions: Array<{
      from: string;
      to: string;
      reason: string;
      sharedSkills: string[];
    }> = [];
    const overloaded = items.filter((a) => a.isOnline && a.utilization >= 90);
    const underloaded = items.filter((a) => a.isOnline && a.presenceStatus === "available" && a.utilization < 60 && a.active);
    for (const o of overloaded) {
      const candidate = underloaded
        .map((u) => ({ u, shared: u.skills.filter((s) => o.skills.includes(s)) }))
        .filter((x) => x.shared.length > 0)
        .sort((a, b) => a.u.utilization - b.u.utilization)[0];
      if (candidate) {
        suggestions.push({
          from: o.userId,
          to: candidate.u.userId,
          reason: `${o.displayName} at ${o.utilization}% load, ${candidate.u.displayName} at ${candidate.u.utilization}%`,
          sharedSkills: candidate.shared,
        });
      }
    }
    res.json({ agents: items, suggestions });
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});

const reassignSchema = z.object({
  ticketId: z.number().int().positive(),
  toUserId: z.string().min(1),
});

supportOpsRouter.post("/workload/reassign", async (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const actor = getActor(req);
    const { ticketId, toUserId } = reassignSchema.parse(req.body ?? {});
    const ticket = await storage.getSupportTicket(ticketId);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    const target = await storage.getUser(toUserId);
    if (!target) return res.status(400).json({ message: "Target user not found" });
    const before = ticket.assignedTo ?? null;
    const updated = await storage.updateSupportTicket(ticketId, { assignedTo: toUserId });
    await storage.createTicketEvent({
      ticketId,
      actorId: actor.id,
      eventType: "reassigned",
      fromValue: before,
      toValue: toUserId,
      note: "support-ops workload rebalance",
    });
    try {
      wsManager.broadcastToTopic(`ticket:${ticketId}`, {
        type: "ticket_event",
        data: { ticketId, kind: "reassigned", assignedTo: toUserId, ts: Date.now() },
      });
      wsManager.broadcastToTopic("agent:queue", {
        type: "queue_event",
        data: { ticketId, kind: "reassigned", ts: Date.now() },
      });
    } catch { /* swallow */ }
    res.json(updated);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// Quick reassign: hand off the oldest open ticket from `fromUserId` to
// `toUserId`. Useful from the workload suggestions list where we already
// recommend the pairing but don't want admins to hunt for a specific ticket.
const quickReassignSchema = z.object({
  fromUserId: z.string().min(1),
  toUserId: z.string().min(1),
});

supportOpsRouter.post("/workload/quick-reassign", async (req, res) => {
  if (!adminOnly(req, res)) return;
  try {
    const actor = getActor(req);
    const { fromUserId, toUserId } = quickReassignSchema.parse(req.body ?? {});
    if (fromUserId === toUserId) {
      return res.status(400).json({ message: "Source and target are the same agent" });
    }
    const target = await storage.getUser(toUserId);
    if (!target) return res.status(400).json({ message: "Target user not found" });
    const oldest = await sessionPool.query(
      `SELECT id FROM support_tickets
       WHERE assigned_to = $1
         AND status NOT IN ('resolved','closed')
       ORDER BY created_at ASC
       LIMIT 1`,
      [fromUserId],
    );
    const ticketId: number | undefined = oldest.rows?.[0]?.id;
    if (!ticketId) {
      return res.status(404).json({ message: "No open tickets to reassign for that agent" });
    }
    const updated = await storage.updateSupportTicket(ticketId, { assignedTo: toUserId });
    await storage.createTicketEvent({
      ticketId,
      actorId: actor.id,
      eventType: "reassigned",
      fromValue: fromUserId,
      toValue: toUserId,
      note: "support-ops quick rebalance",
    });
    try {
      wsManager.broadcastToTopic(`ticket:${ticketId}`, {
        type: "ticket_event",
        data: { ticketId, kind: "reassigned", assignedTo: toUserId, ts: Date.now() },
      });
      wsManager.broadcastToTopic("agent:queue", {
        type: "queue_event",
        data: { ticketId, kind: "reassigned", ts: Date.now() },
      });
    } catch { /* swallow */ }
    res.json({ ticketId, ticket: updated });
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

// =============================================================================
// CSV / PDF exports
// =============================================================================

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvLine(parts: unknown[]): string {
  return parts.map(csvEscape).join(",");
}

supportOpsRouter.get("/export/kpis.csv", async (req, res) => {
  try {
    const { windowDays, category, tier } = kpiQuery.parse(req.query);
    const k = await computeTeamKpis(windowDays ?? 30, { category, tier });
    const lines: string[] = [];
    const filterNote = [category ? `category=${category}` : null, tier ? `tier=${tier}` : null]
      .filter(Boolean)
      .join(", ");
    lines.push(`Support Operations KPIs - last ${k.windowDays} days${filterNote ? ` (${filterNote})` : ""}`);
    lines.push("");
    lines.push("Metric,Value");
    lines.push(csvLine(["Tickets resolved", k.totals.ticketsResolved]));
    lines.push(csvLine(["Tickets opened", k.totals.ticketsOpened]));
    lines.push(csvLine(["Tickets assigned", k.totals.ticketsAssigned]));
    lines.push(csvLine(["Open backlog", k.totals.backlogOpen]));
    lines.push(csvLine(["Active agents", k.totals.activeAgents]));
    lines.push(csvLine(["First response (avg min)", k.firstResponseMinutes.avg ?? ""]));
    lines.push(csvLine(["First response (median min)", k.firstResponseMinutes.median ?? ""]));
    lines.push(csvLine(["First response (p90 min)", k.firstResponseMinutes.p90 ?? ""]));
    lines.push(csvLine(["Time to close (avg min)", k.timeToCloseMinutes.avg ?? ""]));
    lines.push(csvLine(["Time to close (median min)", k.timeToCloseMinutes.median ?? ""]));
    lines.push(csvLine(["Time to close (p90 min)", k.timeToCloseMinutes.p90 ?? ""]));
    lines.push(csvLine(["CSAT average", k.csat.average ?? ""]));
    lines.push(csvLine(["CSAT responses", k.csat.count]));
    lines.push(csvLine(["First-contact resolution rate", k.firstContactResolutionRate ?? ""]));
    lines.push(csvLine(["Reopen rate", k.reopenRate ?? ""]));
    lines.push("");
    lines.push("Category,Resolved,Median min,P90 min,CSAT");
    for (const c of k.byCategory) {
      lines.push(csvLine([c.category, c.resolved, c.medianMinutes ?? "", c.p90Minutes ?? "", c.csat ?? ""]));
    }
    lines.push("");
    lines.push("Tier,Agents,Resolved,Median min,P90 min");
    for (const t of k.byTier) {
      lines.push(csvLine([t.tier, t.agents, t.resolved, t.medianMinutes ?? "", t.p90Minutes ?? ""]));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="support-ops-kpis-${Date.now()}.csv"`);
    res.send(lines.join("\n"));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportOpsRouter.get("/export/sla-breaches.csv", async (_req, res) => {
  try {
    const r = await sessionPool.query(
      `SELECT e.id, e.severity, e.breached_at, e.acknowledged_at, e.acknowledged_by,
              t.ticket_number, t.subject, t.priority, t.category, t.status, t.assigned_to,
              t.sla_deadline
       FROM sla_breach_events e
       JOIN support_tickets t ON t.id = e.ticket_id
       ORDER BY e.breached_at DESC
       LIMIT 5000`,
    );
    const lines: string[] = [];
    lines.push("id,ticket_number,subject,severity,priority,category,status,assigned_to,sla_deadline,breached_at,acknowledged_at,acknowledged_by");
    for (const row of r.rows ?? []) {
      lines.push(csvLine([
        row.id,
        row.ticket_number,
        row.subject,
        row.severity,
        row.priority,
        row.category,
        row.status,
        row.assigned_to ?? "",
        row.sla_deadline ?? "",
        row.breached_at ?? "",
        row.acknowledged_at ?? "",
        row.acknowledged_by ?? "",
      ]));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="support-ops-sla-${Date.now()}.csv"`);
    res.send(lines.join("\n"));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
});

supportOpsRouter.get("/export/kpis.pdf", async (req, res) => {
  try {
    const { windowDays, category, tier } = kpiQuery.parse(req.query);
    const k = await computeTeamKpis(windowDays ?? 30, { category, tier });
    const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]); // US Letter
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    let y = 760;
    const drawText = (text: string, opts?: { size?: number; bold?: boolean }) => {
      page.drawText(text, {
        x: 50,
        y,
        size: opts?.size ?? 10,
        font: opts?.bold ? bold : font,
        color: rgb(0.1, 0.1, 0.1),
      });
      y -= (opts?.size ?? 10) + 4;
    };
    drawText(`Support Operations KPIs`, { size: 18, bold: true });
    const filterNote = [category ? `category=${category}` : null, tier ? `tier=${tier}` : null]
      .filter(Boolean)
      .join(" · ");
    drawText(`Last ${k.windowDays} days · generated ${new Date().toUTCString()}${filterNote ? ` · ${filterNote}` : ""}`, { size: 10 });
    y -= 8;
    drawText("Totals", { size: 12, bold: true });
    drawText(`  Tickets resolved: ${k.totals.ticketsResolved}`);
    drawText(`  Tickets opened: ${k.totals.ticketsOpened}`);
    drawText(`  Open backlog: ${k.totals.backlogOpen}`);
    drawText(`  Active agents: ${k.totals.activeAgents}`);
    y -= 4;
    drawText("Response & resolution", { size: 12, bold: true });
    drawText(`  First response: avg ${k.firstResponseMinutes.avg?.toFixed(1) ?? "-"}, median ${k.firstResponseMinutes.median?.toFixed(1) ?? "-"}, p90 ${k.firstResponseMinutes.p90?.toFixed(1) ?? "-"} min (${k.firstResponseMinutes.count} samples)`);
    drawText(`  Time to close: avg ${k.timeToCloseMinutes.avg?.toFixed(1) ?? "-"}, median ${k.timeToCloseMinutes.median?.toFixed(1) ?? "-"}, p90 ${k.timeToCloseMinutes.p90?.toFixed(1) ?? "-"} min (${k.timeToCloseMinutes.count} samples)`);
    drawText(`  CSAT average: ${k.csat.average ?? "-"} (${k.csat.count} responses)`);
    drawText(`  First-contact resolution: ${k.firstContactResolutionRate == null ? "-" : (k.firstContactResolutionRate * 100).toFixed(1) + "%"}`);
    drawText(`  Reopen rate: ${k.reopenRate == null ? "-" : (k.reopenRate * 100).toFixed(1) + "%"}`);
    y -= 4;
    drawText("By category", { size: 12, bold: true });
    drawText(`  category    resolved   median(min)   p90(min)   csat`);
    for (const c of k.byCategory) {
      drawText(`  ${c.category.padEnd(11)} ${String(c.resolved).padStart(8)}   ${(c.medianMinutes?.toFixed(1) ?? "-").padStart(11)}   ${(c.p90Minutes?.toFixed(1) ?? "-").padStart(8)}   ${c.csat ?? "-"}`);
    }
    y -= 4;
    drawText("By tier", { size: 12, bold: true });
    drawText(`  tier   agents   resolved   median(min)   p90(min)`);
    for (const t of k.byTier) {
      drawText(`  ${String(t.tier).padStart(4)}   ${String(t.agents).padStart(6)}   ${String(t.resolved).padStart(8)}   ${(t.medianMinutes?.toFixed(1) ?? "-").padStart(11)}   ${(t.p90Minutes?.toFixed(1) ?? "-").padStart(8)}`);
    }
    const bytes = await doc.save();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="support-ops-kpis-${Date.now()}.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (e) {
    res.status(500).json({ message: (e as Error).message });
  }
});
