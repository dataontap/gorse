import { db, sessionPool } from "@shared/db";
import {
  investigationSlaConfigs,
  investigations,
  INVESTIGATION_SEVERITIES,
  type Investigation,
  type InvestigationSlaConfig,
  type InsertInvestigationSlaConfig,
  type InvestigationSeverity,
} from "@shared/schema";
import { eq } from "drizzle-orm";
import { storage } from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import {
  createInvestigationActivity,
  touchInvestigationActivity,
} from "./storage";

/**
 * Default SLA budgets per severity (minutes). Tuned for ops:
 * - critical: 4h, high: 24h, medium: 72h, low: 7d.
 * Operators can override these via PUT /api/investigations/sla-configs/:severity.
 */
const DEFAULT_BUDGETS: Record<InvestigationSeverity, number> = {
  critical: 4 * 60,
  high: 24 * 60,
  medium: 72 * 60,
  low: 7 * 24 * 60,
};

const EVAL_INTERVAL_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 45_000;
// Re-notify if the previous SLA notification for an investigation is older
// than this. Prevents endless duplicate alerts on every cron tick.
const RENOTIFY_AFTER_MS = 24 * 60 * 60 * 1000;

let inFlight = false;
let intervalHandle: ReturnType<typeof setInterval> | null = null;
let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

export async function ensureDefaultInvestigationSlaConfigs(): Promise<void> {
  // Use the raw pool here so we can handle a freshly-created (empty) table
  // even when the Neon HTTP driver is mid-warmup. Mirrors the pattern in
  // risk-alerts.ts/ensureDefaultAlertConfigs.
  const client = await sessionPool.connect();
  let have = new Set<string>();
  try {
    const r = await client.query("SELECT severity FROM investigation_sla_configs");
    for (const row of r.rows ?? []) {
      if (row?.severity) have.add(String(row.severity));
    }
  } finally {
    client.release();
  }
  const missing: InsertInvestigationSlaConfig[] = INVESTIGATION_SEVERITIES
    .filter((s) => !have.has(s))
    .map((s) => ({ severity: s, budgetMinutes: DEFAULT_BUDGETS[s], enabled: true }));
  if (missing.length === 0) return;
  await db.insert(investigationSlaConfigs).values(missing);
}

export async function listInvestigationSlaConfigs(): Promise<InvestigationSlaConfig[]> {
  const client = await sessionPool.connect();
  try {
    const r = await client.query(
      `SELECT severity, budget_minutes AS "budgetMinutes", enabled, updated_at AS "updatedAt"
         FROM investigation_sla_configs
         ORDER BY severity`,
    );
    return (r.rows ?? []).map((row: any) => ({
      severity: row.severity,
      budgetMinutes: Number(row.budgetMinutes),
      enabled: !!row.enabled,
      updatedAt: row.updatedAt ? new Date(row.updatedAt) : null,
    })) as InvestigationSlaConfig[];
  } finally {
    client.release();
  }
}

export async function upsertInvestigationSlaConfig(
  severity: InvestigationSeverity,
  data: Partial<InsertInvestigationSlaConfig>,
): Promise<InvestigationSlaConfig> {
  const [existing] = await db
    .select()
    .from(investigationSlaConfigs)
    .where(eq(investigationSlaConfigs.severity, severity));
  if (existing) {
    const [row] = await db
      .update(investigationSlaConfigs)
      .set({
        budgetMinutes: data.budgetMinutes ?? existing.budgetMinutes,
        enabled: data.enabled ?? existing.enabled,
        updatedAt: new Date(),
      })
      .where(eq(investigationSlaConfigs.severity, severity))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(investigationSlaConfigs)
    .values({
      severity,
      budgetMinutes: data.budgetMinutes ?? DEFAULT_BUDGETS[severity],
      enabled: data.enabled ?? true,
    })
    .returning();
  return row;
}

export interface SlaStatus {
  budgetMinutes: number | null;
  deadlineAt: string | null;
  breached: boolean;
  ageMinutes: number;
  enabled: boolean;
}

export function computeSlaStatus(
  inv: Pick<Investigation, "status" | "severity" | "createdAt">,
  configsBySeverity: Map<string, InvestigationSlaConfig>,
  now: Date = new Date(),
): SlaStatus {
  const cfg = configsBySeverity.get(inv.severity);
  const created = inv.createdAt ? new Date(inv.createdAt) : now;
  const ageMs = Math.max(0, now.getTime() - created.getTime());
  const ageMinutes = Math.floor(ageMs / 60_000);
  if (!cfg) {
    return { budgetMinutes: null, deadlineAt: null, breached: false, ageMinutes, enabled: false };
  }
  const deadline = new Date(created.getTime() + cfg.budgetMinutes * 60_000);
  const isOpen = inv.status !== "closed";
  const breached = !!cfg.enabled && isOpen && now.getTime() >= deadline.getTime();
  return {
    budgetMinutes: cfg.budgetMinutes,
    deadlineAt: deadline.toISOString(),
    breached,
    ageMinutes,
    enabled: cfg.enabled,
  };
}

export async function getSlaConfigsBySeverity(): Promise<Map<string, InvestigationSlaConfig>> {
  let rows = await listInvestigationSlaConfigs();
  if (rows.length === 0) {
    // Self-heal if the first list/evaluation request hits before the
    // post-listen seeder has run.
    try {
      await ensureDefaultInvestigationSlaConfigs();
      rows = await listInvestigationSlaConfigs();
    } catch (err) {
      console.error("[investigations-sla] lazy seed failed", err);
    }
  }
  return new Map(rows.map((r) => [r.severity, r] as const));
}

async function recentlyNotified(investigationId: string): Promise<boolean> {
  try {
    const cutoff = new Date(Date.now() - RENOTIFY_AFTER_MS);
    const result = await sessionPool.query(
      `SELECT 1 FROM notifications
        WHERE category = 'investigation_sla_breach'
          AND metadata->>'investigationId' = $1
          AND created_at >= $2
        LIMIT 1`,
      [investigationId, cutoff.toISOString()],
    );
    return (result.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

function pickRecipients(
  inv: Investigation,
  admins: { id: string; role: string }[],
): string[] {
  // SLA breaches are operational/broadcast notifications: Owners + Admins only.
  // The investigation owner is included ONLY when they are themselves an
  // operational recipient (already present in `admins`); we never widen the
  // audience to a non-operational owner.
  const ids = new Set<string>();
  for (const u of admins) ids.add(u.id);
  return Array.from(ids);
}

/**
 * Find every open investigation whose age has crossed the configured SLA
 * budget for its severity, emit one in-app notification per recipient (owner
 * + admins/owners) and append an `sla_breach` activity entry. Re-fires after
 * RENOTIFY_AFTER_MS so persistent breaches keep nudging until closed.
 */
export async function evaluateInvestigationSlaBreaches(): Promise<{
  checked: number;
  breaching: number;
  notified: number;
}> {
  if (inFlight) return { checked: 0, breaching: 0, notified: 0 };
  inFlight = true;
  let checked = 0;
  let breaching = 0;
  let notified = 0;
  try {
    const configs = await getSlaConfigsBySeverity();
    if (configs.size === 0) return { checked: 0, breaching: 0, notified: 0 };

    const client = await sessionPool.connect();
    let openRows: Investigation[] = [];
    try {
      const r = await client.query(
        `SELECT id, title, status, severity, brand_id AS "brandId",
                owner_user_id AS "ownerUserId",
                subscriber_id AS "subscriberId",
                subscriber_label AS "subscriberLabel",
                ticket_id AS "ticketId",
                ticket_label AS "ticketLabel",
                created_at AS "createdAt",
                last_activity_at AS "lastActivityAt"
           FROM investigations
          WHERE status <> 'closed'`,
      );
      openRows = (r.rows ?? []).map((row: any) => ({
        ...row,
        createdAt: row.createdAt ? new Date(row.createdAt) : null,
        lastActivityAt: row.lastActivityAt ? new Date(row.lastActivityAt) : null,
      })) as Investigation[];
    } finally {
      client.release();
    }
    checked = openRows.length;
    if (checked === 0) return { checked, breaching, notified };

    const now = new Date();
    const breached: { inv: Investigation; sla: SlaStatus }[] = [];
    for (const inv of openRows) {
      const sla = computeSlaStatus(inv, configs, now);
      if (sla.breached) breached.push({ inv, sla });
    }
    breaching = breached.length;
    if (breaching === 0) return { checked, breaching, notified };

    const admins = await getOperationalRecipients();

    for (const { inv, sla } of breached) {
      if (await recentlyNotified(inv.id)) continue;
      const overdueMin = Math.max(
        0,
        sla.ageMinutes - (sla.budgetMinutes ?? sla.ageMinutes),
      );
      const overdueLabel = overdueMin >= 60
        ? `${(overdueMin / 60).toFixed(1)}h`
        : `${overdueMin}m`;
      const title = `[Investigation SLA] ${inv.severity.toUpperCase()} overdue: ${inv.title}`;
      const subjectLine = inv.subscriberLabel
        ? ` Subscriber: ${inv.subscriberLabel}.`
        : inv.ticketLabel
          ? ` Ticket: ${inv.ticketLabel}.`
          : "";
      const message =
        `Open ${inv.severity} investigation has exceeded its ${sla.budgetMinutes}m SLA by ${overdueLabel}.` +
        subjectLine +
        ` Status: ${inv.status}.`;

      const recipients = pickRecipients(inv, admins);
      let delivered = 0;
      for (const userId of recipients) {
        try {
          await storage.createNotification({
            userId,
            category: "investigation_sla_breach",
            title,
            message,
            icon: "Clock",
            metadata: {
              investigationId: inv.id,
              severity: inv.severity,
              status: inv.status,
              budgetMinutes: sla.budgetMinutes,
              deadlineAt: sla.deadlineAt,
              ageMinutes: sla.ageMinutes,
              overdueMinutes: overdueMin,
              redirectUrl: `/admin/investigations/${inv.id}`,
            },
            isRead: false,
          });
          delivered++;
        } catch (err) {
          console.error(
            `[investigations-sla] notify failed for user=${userId} inv=${inv.id}`,
            err,
          );
        }
      }
      if (delivered > 0) {
        notified += delivered;
        try {
          await createInvestigationActivity({
            investigationId: inv.id,
            kind: "note",
            message: `SLA breached — ${overdueLabel} past ${sla.budgetMinutes}m budget. Notified ${delivered} recipient(s).`,
            actorUserId: null,
            payload: {
              event: "sla_breach",
              budgetMinutes: sla.budgetMinutes,
              deadlineAt: sla.deadlineAt,
              ageMinutes: sla.ageMinutes,
              overdueMinutes: overdueMin,
            },
          });
          await touchInvestigationActivity(inv.id);
        } catch (err) {
          console.error("[investigations-sla] activity log failed", err);
        }
      }
    }
  } catch (err) {
    console.error("[investigations-sla] evaluation error", err);
  } finally {
    inFlight = false;
  }
  return { checked, breaching, notified };
}

export function startInvestigationSlaScheduler(intervalMs = EVAL_INTERVAL_MS): void {
  if (intervalHandle) return;
  console.log("[investigations-sla] starting SLA breach scheduler (5m)");
  timeoutHandle = setTimeout(() => {
    timeoutHandle = null;
    ensureDefaultInvestigationSlaConfigs()
      .then(() => evaluateInvestigationSlaBreaches())
      .then((r) => {
        if (r.notified > 0) {
          console.log(
            `[investigations-sla] initial sweep: ${r.breaching} breaching, ${r.notified} notifications`,
          );
        }
      })
      .catch((err) => console.error("[investigations-sla] initial sweep failed", err));
  }, FIRST_RUN_DELAY_MS);
  intervalHandle = setInterval(() => {
    evaluateInvestigationSlaBreaches().catch((err) =>
      console.error("[investigations-sla] interval sweep failed", err),
    );
  }, intervalMs);
}

export function stopInvestigationSlaScheduler(): void {
  if (timeoutHandle) {
    clearTimeout(timeoutHandle);
    timeoutHandle = null;
  }
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

