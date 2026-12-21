import { sql } from "drizzle-orm";
import { db } from "@shared/db";
import * as storage from "./storage";
import { saveSimulationTask } from "./connectivity-task-scheduling";
import { normalizeConnectivityTask } from "@shared/connectivity-task-input";

export const validateConnectivityTaskInput = normalizeConnectivityTask;

export const EVENT_KINDS = [
  "scheduled_call",
  "data_priority",
  "network_preference",
  "call_handling",
] as const;
export const TRIGGER_TYPES = ["time", "location", "both"] as const;
export const SCHEDULE_MODES = ["one_time", "recurring", "until_target"] as const;
export const RECURRENCES = ["daily", "weekly", "monthly"] as const;
export const EVENT_STATUSES = ["draft", "scheduled", "upcoming", "active", "completed", "cancelled"] as const;
export type ConnectivityEventKind = (typeof EVENT_KINDS)[number];
export type ConnectivityEventTrigger = (typeof TRIGGER_TYPES)[number];
export type ConnectivityEventScheduleMode = (typeof SCHEDULE_MODES)[number];

export type ConnectivityEventInput = {
  kind: ConnectivityEventKind;
  triggerType: ConnectivityEventTrigger;
  scheduleMode: ConnectivityEventScheduleMode;
  title: string;
  scheduleStart: Date | null;
  status?: "draft" | "scheduled";
  scheduleEnd?: Date | null;
  recurrence?: string | null;
  locationLabel?: string | null;
  targetDefinition?: Record<string, any> | null;
  targetProgress?: number;
  details?: Record<string, any> | null;
  origin?: "agent" | "manual";
};

function mapRow(row: any): any {
  const parse = (v: any) => {
    if (!v) return null;
    const text = String(v).replace(" ", "T");
    return new Date(/[zZ]|[+-]\d\d(?::?\d\d)?$/.test(text) ? text : `${text}Z`).toISOString();
  };
  return {
    id: Number(row.id),
    userId: row.user_id,
    kind: row.kind,
    triggerType: row.trigger_type,
    scheduleMode: row.schedule_mode,
    title: row.title,
    scheduleStart: parse(row.schedule_start),
    scheduleEnd: parse(row.schedule_end),
    recurrence: row.recurrence ?? null,
    locationLabel: row.location_label ?? null,
    targetDefinition: row.target_definition ?? null,
    targetProgress: Number(row.target_progress ?? 0),
    status: row.status,
    origin: row.origin,
    scheduledCallId: row.scheduled_call_id == null ? null : Number(row.scheduled_call_id),
    acrRuleKey: row.acr_rule_key ?? null,
    details: row.details ?? null,
    createdAt: parse(row.created_at),
    updatedAt: parse(row.updated_at),
  };
}

async function refreshStatuses(userId: string) {
  // Status is derived on read so there is no background worker requirement.
  // Until-target completion wins over its time window.
  await db.execute(sql`
    UPDATE connectivity_events
    SET status = CASE
      WHEN status = 'cancelled' OR status = 'completed' THEN status
      WHEN schedule_mode = 'until_target'
        AND COALESCE(target_progress, 0) >= COALESCE((target_definition->>'target')::int, 2147483647)
        THEN 'completed'
      WHEN schedule_end IS NOT NULL AND schedule_end <= CURRENT_TIMESTAMP THEN 'completed'
      WHEN schedule_start <= CURRENT_TIMESTAMP THEN 'active'
      ELSE 'upcoming'
    END,
    updated_at = CURRENT_TIMESTAMP
    WHERE user_id = ${userId}
      AND status NOT IN ('cancelled', 'completed')
      AND COALESCE(details->>'simulation', 'false') <> 'true'
  `);
}

const EVENT_SELECT = sql`
  SELECT id, user_id, kind, trigger_type, schedule_mode, title,
         schedule_start::text AS schedule_start, schedule_end::text AS schedule_end,
         recurrence, location_label, target_definition, target_progress, status,
         origin, scheduled_call_id, acr_rule_key, details,
         created_at::text AS created_at, updated_at::text AS updated_at
  FROM connectivity_events
`;

export async function listConnectivityEvents(userId: string): Promise<any[]> {
  await refreshStatuses(userId);
  const result = await db.execute(sql`${EVENT_SELECT} WHERE user_id = ${userId} ORDER BY schedule_start ASC, id ASC`);
  return (result.rows as any[]).map(mapRow);
}

export async function getConnectivityEvent(userId: string, id: number): Promise<any | null> {
  await refreshStatuses(userId);
  const result = await db.execute(sql`${EVENT_SELECT} WHERE id = ${id} AND user_id = ${userId}`);
  return result.rows[0] ? mapRow(result.rows[0]) : null;
}

async function persistCustomPreferences(userId: string, custom: Record<string, any>) {
  // The neon-http Drizzle path can serialise an object passed to
  // upsertUserPreferences as an empty JSON value. Keep this small event-owned
  // preference update explicit so ACR metadata is durable.
  await db.execute(sql`
    INSERT INTO user_preferences (user_id, custom_preferences, updated_at)
    VALUES (${userId}, ${JSON.stringify(custom)}::jsonb, CURRENT_TIMESTAMP)
    ON CONFLICT (user_id) DO UPDATE
    SET custom_preferences = jsonb_set(
      COALESCE(user_preferences.custom_preferences, '{}'::jsonb), '{acrCallHandlingRules}',
      COALESCE(EXCLUDED.custom_preferences->'acrCallHandlingRules', '{}'::jsonb)),
      updated_at = CURRENT_TIMESTAMP
  `);
}

async function disableAcrCallHandling(userId: string, ruleKey: string, eventId: number) {
  const prefs = await storage.getUserPreferencesData(userId);
  const custom = { ...((prefs?.customPreferences as any) || {}) };
  const current = custom.acrCallHandlingRules && typeof custom.acrCallHandlingRules === "object"
    ? custom.acrCallHandlingRules
    : {};
  // Do not switch off a newer event that reused the same personal rule key.
  if (current[ruleKey]?.eventId !== eventId) return;
  custom.acrCallHandlingRules = {
    ...current,
    [ruleKey]: { ...current[ruleKey], enabled: false, updatedAt: new Date().toISOString() },
  };
  await persistCustomPreferences(userId, custom);
}

export async function createConnectivityEvent(userId: string, raw: Partial<ConnectivityEventInput>) {
  const id = await saveSimulationTask(userId, raw, raw.origin === "agent" ? "agent" : "manual");
  return id == null ? null : getConnectivityEvent(userId, id);
}

export async function updateConnectivityEvent(userId: string, id: number, patch: Partial<ConnectivityEventInput>) {
  const saved = await saveSimulationTask(userId, patch, "manual", id);
  return saved == null ? null : getConnectivityEvent(userId, saved);
}

export async function cancelConnectivityEvent(userId: string, id: number) {
  const existing = await getConnectivityEvent(userId, id);
  if (!existing) return null;
  if (existing.status === "completed" || existing.status === "cancelled") return existing;
  await db.execute(sql`
    UPDATE connectivity_events SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id} AND user_id = ${userId}
  `);
  if (existing.scheduledCallId) {
    await storage.cancelScheduledOutboundCall(userId, existing.scheduledCallId);
  }
  if (existing.kind === "call_handling" && existing.acrRuleKey) {
    await disableAcrCallHandling(userId, existing.acrRuleKey, existing.id);
  }
  return getConnectivityEvent(userId, id);
}

export async function markConnectivityTargetProgress(userId: string, id: number, progress: number) {
  await db.execute(sql`
    UPDATE connectivity_events
    SET target_progress = GREATEST(0, ${Math.floor(progress)}), updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id} AND user_id = ${userId} AND schedule_mode = 'until_target'
  `);
  const event = await getConnectivityEvent(userId, id);
  return event?.scheduleMode === "until_target" ? event : null;
}