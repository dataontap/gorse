import { Router, type Request } from "express";
import { requireAdmin } from "./middleware/auth";
import { riskStorage, reevaluateRisk, seedRiskDataIfEmpty, triggerReevaluate } from "./storage-risk";
import {
  alertConfigStorage,
  ensureDefaultAlertConfigs,
  evaluateSpikeAlerts,
} from "./risk-alerts";
import {
  insertRiskEventSchema,
  insertRiskRuleSchema,
  insertRiskWatchlistEntrySchema,
  insertRiskEventNoteSchema,
  insertRiskAlertConfigSchema,
  type User,
} from "@shared/schema";
import { z } from "zod";
import { logUserActivity } from "./middleware/activity-logger";
import * as storage from "./storage";

function adminUser(req: Request): User | undefined {
  return (req as Request & { user?: User }).user;
}

export const riskRouter = Router();
riskRouter.use(requireAdmin);

let seedAttempted = false;
async function ensureSeeded() {
  if (seedAttempted) return;
  seedAttempted = true;
  try {
    await seedRiskDataIfEmpty();
  } catch (e) {
    console.error("[risk] seed failed", e);
  }
}

const filtersSchema = z.object({
  severity: z.string().optional(),
  category: z.string().optional(),
  status: z.string().optional(),
  country: z.string().optional(),
  region: z.string().optional(),
  planId: z.string().optional(),
  subjectId: z.string().optional(),
  minImpact: z.coerce.number().optional(),
  search: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

riskRouter.get("/events", async (req, res) => {
  try {
    await ensureSeeded();
    const filters = filtersSchema.parse(req.query);
    const events = await riskStorage.listEvents(filters);
    res.json({ events, total: events.length });
  } catch (err: unknown) {
    console.error("[risk] list events", err);
    res.status(400).json({ error: (err instanceof Error ? err.message : "Failed to list risk events") });
  }
});

riskRouter.get("/events/export", async (req, res) => {
  try {
    await ensureSeeded();
    const filters = filtersSchema.parse(req.query);
    const events = await riskStorage.listEvents({ ...filters, limit: 5000 });
    const header = [
      "id",
      "detectedAt",
      "category",
      "severity",
      "status",
      "title",
      "financialImpactUsd",
      "subjectType",
      "subjectId",
      "subjectLabel",
      "planId",
      "country",
      "isp",
      "ipAddress",
      "ruleName",
    ];
    const escape = (v: unknown) => {
      if (v == null) return "";
      const s = String(v).replace(/"/g, '""');
      return /[",\n]/.test(s) ? `"${s}"` : s;
    };
    const rows = events.map((e) =>
      [
        e.id,
        e.detectedAt ? new Date(e.detectedAt as Date | string).toISOString() : "",
        e.category,
        e.severity,
        e.status,
        e.title,
        e.financialImpactUsd,
        e.subjectType ?? "",
        e.subjectId ?? "",
        e.subjectLabel ?? "",
        e.planId ?? "",
        e.country ?? "",
        e.isp ?? "",
        e.ipAddress ?? "",
        e.ruleName ?? "",
      ]
        .map(escape)
        .join(","),
    );
    const csv = [header.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="risk-events-${Date.now()}.csv"`);
    res.send(csv);
  } catch (err: unknown) {
    res.status(400).json({ error: (err instanceof Error ? err.message : "Failed to export") });
  }
});

riskRouter.get("/events/:id", async (req, res) => {
  try {
    const event = await riskStorage.getEvent(req.params.id);
    if (!event) return res.status(404).json({ error: "Not found" });
    const [notes, related] = await Promise.all([
      riskStorage.listNotes(event.id),
      riskStorage.getRelatedForSubject(event.subjectId ?? null),
    ]);
    const breakdown = (() => {
      const ctx = (event.context ?? {}) as Record<string, unknown>;
      const items: { label: string; amountUsd: number }[] = [];
      const total = Number(event.financialImpactUsd ?? 0);
      if (event.category === "high_usage") {
        items.push({ label: "Overage / FUP burst", amountUsd: total * 0.7 });
        items.push({ label: "Roaming surcharge", amountUsd: total * 0.3 });
      } else if (event.category === "fraud") {
        items.push({ label: "Chargeback exposure", amountUsd: total * 0.6 });
        items.push({ label: "Mitigation cost", amountUsd: total * 0.4 });
      } else if (event.category === "credit_abuse") {
        items.push({ label: "Wallet drain", amountUsd: total * 0.8 });
        items.push({ label: "Recovery cost", amountUsd: total * 0.2 });
      } else if (event.category === "auth_anomaly") {
        items.push({ label: "Service disruption", amountUsd: total * 0.5 });
        items.push({ label: "Investigation cost", amountUsd: total * 0.5 });
      } else if (event.category === "network_event") {
        items.push({ label: "SLA credit exposure", amountUsd: total * 0.65 });
        items.push({ label: "Operational cost", amountUsd: total * 0.35 });
      } else {
        items.push({ label: "Estimated impact", amountUsd: total });
      }
      return { total, items, source: ctx };
    })();
    res.json({ event, notes, related, breakdown });
  } catch (err: unknown) {
    res.status(500).json({ error: (err instanceof Error ? err.message : "Failed to fetch event") });
  }
});

const updateEventSchema = z.object({
  status: z.enum(["open", "investigating", "mitigated", "dismissed"]).optional(),
  assignedTo: z.string().optional().nullable(),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
});

riskRouter.patch("/events/:id", async (req, res) => {
  try {
    const data = updateEventSchema.parse(req.body);
    const updated = await riskStorage.updateEvent(req.params.id, data);
    const actor = adminUser(req);
    if (actor?.id) {
      await logUserActivity(
        actor.id,
        "risk_event_updated",
        "admin",
        `Updated risk event ${req.params.id}`,
        req,
        "risk_event",
        req.params.id,
        data,
      ).catch(() => {});
    }
    res.json(updated);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/events/:id/notes", async (req, res) => {
  try {
    const notes = await riskStorage.listNotes(req.params.id);
    res.json({ notes });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.post("/events/:id/notes", async (req, res) => {
  try {
    const user = adminUser(req);
    const data = insertRiskEventNoteSchema.parse({
      ...req.body,
      eventId: req.params.id,
      authorId: user?.id ?? null,
      authorName: user?.email ?? user?.name ?? "admin",
    });
    const note = await riskStorage.addNote(data);
    res.status(201).json(note);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

const actionSchema = z.object({
  action: z.enum([
    "suspend_subscriber",
    "force_lifecycle",
    "block_destination",
    "throttle_plan",
    "freeze_wallet",
    "escalate_lawful_intercept",
  ]),
  details: z.string().optional(),
});

async function executeAction(
  action: z.infer<typeof actionSchema>["action"],
  event: Awaited<ReturnType<typeof riskStorage.getEvent>>,
  details: string | undefined,
  user: User | undefined,
): Promise<{ ok: boolean; effect: string; warning?: string }> {
  if (!event) return { ok: false, effect: "no_event" };
  const ctx = (event.context ?? {}) as Record<string, unknown>;
  switch (action) {
    case "suspend_subscriber": {
      if (!event.subjectId) return { ok: false, effect: "no_subject", warning: "Event has no subject id" };
      try {
        await storage.updateUser(event.subjectId, { status: "inactive" } as Partial<User>);
        return { ok: true, effect: `User ${event.subjectId} marked inactive` };
      } catch (err) {
        return { ok: false, effect: "suspend_failed", warning: (err as Error).message };
      }
    }
    case "force_lifecycle": {
      if (!event.subjectId) return { ok: false, effect: "no_subject" };
      try {
        const subs = await storage.getUserSubscriptions(event.subjectId);
        const target = subs.find((s) => s.status === "active");
        if (!target) return { ok: false, effect: "no_active_subscription" };
        await storage.transitionSubscriptionState(
          target.id,
          "suspended",
          { userId: user?.id ?? "system", role: user?.role ?? "system" },
          "risk_suspended",
          { riskEventId: event.id },
        );
        return { ok: true, effect: `Subscription ${target.id} suspended` };
      } catch (err) {
        return { ok: false, effect: "lifecycle_failed", warning: (err as Error).message };
      }
    }
    case "block_destination": {
      const destination =
        (typeof ctx.destination === "string" && ctx.destination) ||
        (event.subjectType === "destination" ? event.subjectId ?? undefined : undefined);
      if (!destination) return { ok: false, effect: "no_destination" };
      try {
        await storage.createRestrictedDestination({
          name: typeof ctx.destinationName === "string" ? ctx.destinationName : `Risk-blocked ${destination}`,
          value: destination,
          restrictionType: "country_code",
          reason: details ?? `Auto-blocked from risk event ${event.id}`,
          countryCode: typeof ctx.countryCode === "string" ? ctx.countryCode : null,
          createdBy: user?.id ?? null,
          isActive: true,
        });
        return { ok: true, effect: `Destination ${destination} added to restricted list` };
      } catch (err) {
        return { ok: false, effect: "block_failed", warning: (err as Error).message };
      }
    }
    case "throttle_plan": {
      if (!event.planId) return { ok: false, effect: "no_plan" };
      try {
        await storage.updatePlan(event.planId, { status: "inactive" });
        return { ok: true, effect: `Plan ${event.planId} marked inactive (throttled)` };
      } catch (err) {
        return { ok: false, effect: "throttle_failed", warning: (err as Error).message };
      }
    }
    case "freeze_wallet": {
      if (!event.subjectId) return { ok: false, effect: "no_subject" };
      try {
        await riskStorage.addWatchlistEntry({
          type: "subscriber",
          value: event.subjectId,
          label: `Wallet frozen (${event.id})`,
          reason: details ?? `Wallet frozen via risk event ${event.id}`,
          createdBy: user?.id ?? null,
        });
        return { ok: true, effect: `Subscriber ${event.subjectId} added to wallet-freeze watchlist` };
      } catch (err) {
        return { ok: false, effect: "freeze_failed", warning: (err as Error).message };
      }
    }
    case "escalate_lawful_intercept": {
      return { ok: true, effect: "Escalation logged for lawful-intercept review" };
    }
    default:
      return { ok: false, effect: "unknown_action" };
  }
}

riskRouter.post("/events/:id/action", async (req, res) => {
  try {
    const event = await riskStorage.getEvent(req.params.id);
    if (!event) return res.status(404).json({ error: "Not found" });
    const { action, details } = actionSchema.parse(req.body);
    const user = adminUser(req);
    const result = await executeAction(action, event, details, user);
    const note = await riskStorage.addNote({
      eventId: event.id,
      authorId: user?.id ?? null,
      authorName: user?.email ?? user?.name ?? "admin",
      body: details ? `${details} — ${result.effect}` : `Performed action: ${action} (${result.effect})`,
      action,
    });
    let nextStatus = event.status;
    if (result.ok && (action === "suspend_subscriber" || action === "freeze_wallet" || action === "throttle_plan" || action === "block_destination" || action === "force_lifecycle")) {
      nextStatus = "mitigated";
    } else if (event.status === "open") {
      nextStatus = "investigating";
    }
    const updated = await riskStorage.updateEvent(event.id, { status: nextStatus });
    if (user?.id) {
      await logUserActivity(
        user.id,
        `risk_action_${action}`,
        "admin",
        `Risk action ${action} on event ${event.id}: ${result.effect}`,
        req,
        "risk_event",
        event.id,
        { action, details, result },
      ).catch(() => {});
    }
    res.json({ event: updated, note, action: result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Action failed";
    res.status(400).json({ error: message });
  }
});

riskRouter.post("/reevaluate", async (req, res) => {
  try {
    await ensureSeeded();
    const result = await reevaluateRisk();
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/rules", async (_req, res) => {
  try {
    await ensureSeeded();
    const rules = await riskStorage.listRules();
    res.json({ rules });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

const csvEscape = (v: unknown) => {
  if (v == null) return "";
  const s = String(v).replace(/"/g, '""');
  return /[",\n]/.test(s) ? `"${s}"` : s;
};

riskRouter.get("/rules/export", async (_req, res) => {
  try {
    await ensureSeeded();
    const rules = await riskStorage.listRules();
    const header = ["id", "name", "category", "severity", "action", "enabled", "financialImpactPerEvent", "description", "definition", "updatedAt"];
    const rows = rules.map((r) =>
      [r.id, r.name, r.category, r.severity, r.action, r.enabled, r.financialImpactPerEvent, r.description ?? "", JSON.stringify(r.definition ?? {}), r.updatedAt ? new Date(r.updatedAt as Date | string).toISOString() : ""]
        .map(csvEscape)
        .join(","),
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="risk-rules-${Date.now()}.csv"`);
    res.send([header.join(","), ...rows].join("\n"));
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/watchlist/export", async (req, res) => {
  try {
    await ensureSeeded();
    const type = typeof req.query.type === "string" ? req.query.type : undefined;
    const entries = await riskStorage.listWatchlist(type);
    const header = ["id", "type", "value", "label", "reason", "createdAt"];
    const rows = entries.map((e) =>
      [e.id, e.type, e.value, e.label ?? "", e.reason ?? "", e.createdAt ? new Date(e.createdAt as Date | string).toISOString() : ""]
        .map(csvEscape)
        .join(","),
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="risk-watchlist-${Date.now()}.csv"`);
    res.send([header.join(","), ...rows].join("\n"));
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/network-events/export", async (_req, res) => {
  try {
    await ensureSeeded();
    const events = await riskStorage.listEvents({ category: "network_event", limit: 5000 });
    const header = ["id", "detectedAt", "severity", "status", "title", "country", "region", "financialImpactUsd", "context"];
    const rows = events.map((e) =>
      [
        e.id,
        e.detectedAt ? new Date(e.detectedAt as Date | string).toISOString() : "",
        e.severity,
        e.status,
        e.title,
        e.country ?? "",
        e.region ?? "",
        e.financialImpactUsd,
        JSON.stringify(e.context ?? {}),
      ]
        .map(csvEscape)
        .join(","),
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="risk-network-${Date.now()}.csv"`);
    res.send([header.join(","), ...rows].join("\n"));
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.post("/rules", async (req, res) => {
  try {
    const data = insertRiskRuleSchema.parse(req.body);
    const rule = await riskStorage.createRule(data);
    res.status(201).json(rule);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.patch("/rules/:id", async (req, res) => {
  try {
    const data = insertRiskRuleSchema.partial().parse(req.body);
    const rule = await riskStorage.updateRule(req.params.id, data);
    res.json(rule);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.delete("/rules/:id", async (req, res) => {
  try {
    await riskStorage.deleteRule(req.params.id);
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/watchlist", async (req, res) => {
  try {
    await ensureSeeded();
    const type = typeof req.query.type === "string" ? req.query.type : undefined;
    const entries = await riskStorage.listWatchlist(type);
    res.json({ entries });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.post("/watchlist", async (req, res) => {
  try {
    const user = adminUser(req);
    const data = insertRiskWatchlistEntrySchema.parse({
      ...req.body,
      createdBy: user?.id ?? null,
    });
    const entry = await riskStorage.addWatchlistEntry(data);
    triggerReevaluate("watchlist_added");
    res.status(201).json(entry);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.delete("/watchlist/:id", async (req, res) => {
  try {
    await riskStorage.deleteWatchlistEntry(req.params.id);
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/summary/kpis", async (_req, res) => {
  try {
    await ensureSeeded();
    const kpis = await riskStorage.getKpis();
    res.json(kpis);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

const alertConfigUpdateSchema = insertRiskAlertConfigSchema.partial().omit({ category: true });

riskRouter.get("/alert-configs", async (_req, res) => {
  try {
    await ensureDefaultAlertConfigs();
    const configs = await alertConfigStorage.list();
    res.json({ configs });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.put("/alert-configs/:category", async (req, res) => {
  try {
    const data = alertConfigUpdateSchema.parse(req.body);
    const config = await alertConfigStorage.upsert(req.params.category, data);
    const actor = adminUser(req);
    if (actor?.id) {
      await logUserActivity(
        actor.id,
        "risk_alert_config_updated",
        "admin",
        `Updated risk alert config for ${req.params.category}`,
        req,
        "risk_alert_config",
        config.id,
        data,
      ).catch(() => {});
    }
    res.json(config);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/alert-dispatches", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit ?? 100), 500);
    const dispatches = await alertConfigStorage.listDispatches(limit);
    res.json({ dispatches });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.post("/alerts/evaluate-spikes", async (_req, res) => {
  try {
    await ensureDefaultAlertConfigs();
    const result = await evaluateSpikeAlerts();
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});

riskRouter.get("/summary/network-health", async (_req, res) => {
  try {
    await ensureSeeded();
    const health = await riskStorage.getNetworkHealth();
    res.json(health);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Request failed" });
  }
});
