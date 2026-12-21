import { db, sessionPool } from "@shared/db";
import {
  riskAlertConfigs,
  riskAlertDispatches,
  riskEvents,
  type RiskEvent,
  type RiskAlertConfig,
  type InsertRiskAlertConfig,
  type RiskAlertDispatch,
  type InsertRiskAlertDispatch,
} from "@shared/schema";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { storage } from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import { withDbRetry, isTransientDbError } from "./db-retry";

const SEVERITY_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const DEFAULT_CATEGORIES = [
  "fraud",
  "high_usage",
  "credit_abuse",
  "auth_anomaly",
  "restricted_destination",
  "lifecycle_anomaly",
  "network_event",
];

export async function ensureDefaultAlertConfigs(): Promise<void> {
  const client = await sessionPool.connect();
  let hasRows = false;
  try {
    const r = await client.query("SELECT 1 FROM risk_alert_configs LIMIT 1");
    hasRows = (r.rows?.length ?? 0) > 0;
  } finally {
    client.release();
  }
  if (hasRows) return;
  const rows: InsertRiskAlertConfig[] = DEFAULT_CATEGORIES.map((c) => ({
    category: c,
    enabled: true,
    minSeverity: c === "fraud" || c === "auth_anomaly" ? "high" : "critical",
    spikeCount: 5,
    spikeWindowMinutes: 15,
    financialThresholdUsd: "1000.00",
    channels: ["inapp"],
    cooldownMinutes: 30,
  }));
  await db.insert(riskAlertConfigs).values(rows);
}

export const alertConfigStorage = {
  async list(): Promise<RiskAlertConfig[]> {
    return await db.select().from(riskAlertConfigs).orderBy(riskAlertConfigs.category);
  },
  async get(category: string): Promise<RiskAlertConfig | undefined> {
    const [row] = await db
      .select()
      .from(riskAlertConfigs)
      .where(eq(riskAlertConfigs.category, category));
    return row;
  },
  async upsert(category: string, data: Partial<InsertRiskAlertConfig>): Promise<RiskAlertConfig> {
    const existing = await this.get(category);
    if (existing) {
      const [row] = await db
        .update(riskAlertConfigs)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(riskAlertConfigs.category, category))
        .returning();
      return row;
    }
    const [row] = await db
      .insert(riskAlertConfigs)
      .values({ category, ...data } as InsertRiskAlertConfig)
      .returning();
    return row;
  },
  async listDispatches(limit = 100): Promise<RiskAlertDispatch[]> {
    return await db
      .select()
      .from(riskAlertDispatches)
      .orderBy(desc(riskAlertDispatches.createdAt))
      .limit(limit);
  },
};

async function recordDispatch(d: InsertRiskAlertDispatch): Promise<void> {
  try {
    await db.insert(riskAlertDispatches).values(d);
  } catch (err) {
    console.error("[risk-alerts] failed to record dispatch", err);
  }
}

async function withinCooldown(
  category: string,
  trigger: string,
  cooldownMinutes: number,
): Promise<boolean> {
  const since = new Date(Date.now() - cooldownMinutes * 60 * 1000);
  const rows = await db
    .select({ id: riskAlertDispatches.id })
    .from(riskAlertDispatches)
    .where(
      and(
        eq(riskAlertDispatches.category, category),
        eq(riskAlertDispatches.trigger, trigger),
        eq(riskAlertDispatches.status, "sent"),
        gte(riskAlertDispatches.createdAt, since),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function dispatchInApp(
  title: string,
  message: string,
  metadata: Record<string, unknown>,
): Promise<{ delivered: number }> {
  const admins = await getOperationalRecipients();
  let delivered = 0;
  for (const admin of admins) {
    try {
      await storage.createNotification({
        userId: admin.id,
        category: "risk_alert",
        title,
        message,
        icon: "ShieldAlert",
        metadata: { ...metadata, redirectUrl: "/admin/risk-management" },
        isRead: false,
      });
      delivered++;
    } catch (err) {
      console.error(`[risk-alerts] inapp delivery failed for ${admin.id}`, err);
    }
  }
  return { delivered };
}

async function dispatchEmail(
  recipients: string[] | null | undefined,
  title: string,
  message: string,
): Promise<{ ok: boolean; reason?: string }> {
  const list = (recipients ?? []).filter(Boolean);
  if (list.length === 0) return { ok: false, reason: "no_recipients" };
  // Email delivery is not wired to a provider yet; log so operators can audit.
  console.log(`[risk-alerts][email] to=${list.join(",")} subject="${title}" body="${message}"`);
  return { ok: true };
}

async function dispatchSlack(
  webhookUrl: string | null | undefined,
  title: string,
  message: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (!webhookUrl) return { ok: false, reason: "no_webhook" };
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `*${title}*\n${message}` }),
    });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

async function fanOut(
  config: RiskAlertConfig,
  trigger: string,
  severity: string | null,
  eventId: string | null,
  title: string,
  message: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  const channels = (config.channels ?? []) as string[];
  for (const channel of channels) {
    let status: "sent" | "failed" | "skipped" = "sent";
    let extra: Record<string, unknown> = {};
    try {
      if (channel === "inapp") {
        const r = await dispatchInApp(title, message, metadata);
        extra = { delivered: r.delivered };
        status = r.delivered > 0 ? "sent" : "skipped";
      } else if (channel === "email") {
        const r = await dispatchEmail(config.emailRecipients, title, message);
        status = r.ok ? "sent" : "failed";
        if (!r.ok) extra = { reason: r.reason };
      } else if (channel === "slack") {
        const r = await dispatchSlack(config.slackWebhookUrl, title, message);
        status = r.ok ? "sent" : "failed";
        if (!r.ok) extra = { reason: r.reason };
      } else {
        status = "skipped";
        extra = { reason: "unknown_channel" };
      }
    } catch (err) {
      status = "failed";
      extra = { reason: (err as Error).message };
    }
    await recordDispatch({
      category: config.category,
      trigger,
      severity,
      channel,
      status,
      eventId,
      message: title,
      metadata: { ...metadata, ...extra },
    });
  }
}

/**
 * Evaluate alert rules for a single risk event that was just created.
 * - Fires "critical_event" alert if severity meets the configured threshold.
 * - Fires "financial_threshold" alert if financial impact exceeds the configured cap.
 */
export async function evaluateAlertsForEvent(event: RiskEvent): Promise<void> {
  try {
    const config = await alertConfigStorage.get(event.category);
    if (!config || !config.enabled) return;
    const sevRank = SEVERITY_RANK[event.severity] ?? 0;
    const minRank = SEVERITY_RANK[config.minSeverity] ?? 4;
    const impact = Number(event.financialImpactUsd ?? 0);
    const threshold = Number(config.financialThresholdUsd ?? 0);
    const subject = event.subjectLabel ?? event.subjectId ?? "n/a";

    if (sevRank >= minRank) {
      const trigger = "critical_event";
      if (!(await withinCooldown(event.category, trigger, config.cooldownMinutes))) {
        const title = `[Risk] ${event.severity.toUpperCase()} ${event.category}: ${event.title}`;
        const message = `Subject ${subject} — impact $${impact.toFixed(2)}. Rule: ${event.ruleName ?? "n/a"}.`;
        await fanOut(config, trigger, event.severity, event.id, title, message, {
          eventId: event.id,
          subjectId: event.subjectId,
          impactUsd: impact,
        });
      }
    }

    if (threshold > 0 && impact >= threshold) {
      const trigger = "financial_threshold";
      if (!(await withinCooldown(event.category, trigger, config.cooldownMinutes))) {
        const title = `[Risk] Financial exposure $${impact.toFixed(2)} (${event.category})`;
        const message = `${event.title} on subject ${subject} crossed the $${threshold.toFixed(2)} threshold.`;
        await fanOut(config, trigger, event.severity, event.id, title, message, {
          eventId: event.id,
          impactUsd: impact,
          thresholdUsd: threshold,
        });
      }
    }
  } catch (err) {
    console.error("[risk-alerts] evaluateAlertsForEvent error", err);
  }
}

/**
 * Periodically check whether high-risk events spiked per category over the
 * configured window. Fires a "spike" alert when count exceeds the threshold.
 */
export async function evaluateSpikeAlerts(): Promise<{ fired: number }> {
  let fired = 0;
  try {
    const configs = await withDbRetry("risk-alerts", () => alertConfigStorage.list());
    for (const cfg of configs) {
      if (!cfg.enabled) continue;
      const since = new Date(Date.now() - cfg.spikeWindowMinutes * 60 * 1000);
      const minRank = SEVERITY_RANK[cfg.minSeverity] ?? 4;
      const minSeverityList = Object.entries(SEVERITY_RANK)
        .filter(([, rank]) => rank >= minRank)
        .map(([name]) => name);
      if (minSeverityList.length === 0) continue;
      const rows = await db
        .select({ count: sql<number>`count(*)::int`.as("count") })
        .from(riskEvents)
        .where(
          and(
            eq(riskEvents.category, cfg.category),
            gte(riskEvents.detectedAt, since),
            inArray(riskEvents.severity, minSeverityList),
          ),
        );
      const count = Number(rows[0]?.count ?? 0);
      if (count < cfg.spikeCount) continue;
      const trigger = "spike";
      if (await withinCooldown(cfg.category, trigger, cfg.cooldownMinutes)) continue;
      const title = `[Risk] Spike: ${count} ${cfg.category} events in ${cfg.spikeWindowMinutes}m`;
      const message = `${count} events at severity ${cfg.minSeverity}+ exceeded the threshold of ${cfg.spikeCount} for ${cfg.category}.`;
      await fanOut(cfg, trigger, cfg.minSeverity, null, title, message, {
        count,
        windowMinutes: cfg.spikeWindowMinutes,
        threshold: cfg.spikeCount,
      });
      fired++;
    }
  } catch (err) {
    if (!isTransientDbError(err)) {
      console.error("[risk-alerts] evaluateSpikeAlerts error", err);
    }
  }
  return { fired };
}

let spikeInterval: ReturnType<typeof setInterval> | null = null;
let spikeTimeout: ReturnType<typeof setTimeout> | null = null;

export function startRiskAlertScheduler(intervalMs = 5 * 60 * 1000): void {
  if (spikeInterval) return;
  console.log("[risk-alerts] starting spike scheduler (5m)");
  spikeTimeout = setTimeout(() => {
    spikeTimeout = null;
    withDbRetry("risk-alerts", () => ensureDefaultAlertConfigs())
      .then(() => evaluateSpikeAlerts())
      .catch((err) => {
        if (!isTransientDbError(err)) {
          console.error("[risk-alerts] initial spike check failed", err);
        }
      });
  }, 30_000);
  spikeInterval = setInterval(() => {
    evaluateSpikeAlerts().catch((err) => {
      if (!isTransientDbError(err)) {
        console.error("[risk-alerts] spike check failed", err);
      }
    });
  }, intervalMs);
}

export function stopRiskAlertScheduler(): void {
  if (spikeTimeout) {
    clearTimeout(spikeTimeout);
    spikeTimeout = null;
  }
  if (spikeInterval) {
    clearInterval(spikeInterval);
    spikeInterval = null;
  }
}
