/** This is a narrowly authorized mock-payment/live-carrier feature, not a
 * verification of the general Dot webhook contract. All inputs fail closed. */
export const LIVE_RELOAD_THRESHOLD = 10;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export interface LiveReloadConfig {
  key: string; brandId: string; triggerId: string; usageTriggerId: string;
  expiresAt: string | null; evaluateOnStart: boolean;
  localBrandId?: string | null;
  managed?: boolean;
}
/** Default-on is product policy, not evidence that a carrier integration works. */
export function automaticReloadRuntimeBlocker(env: NodeJS.ProcessEnv): string | null {
  if (env.NODE_ENV !== "production" || env.OXIO_ENV !== "production") return "Production deployment and carrier environment required";
  if (env.APP_RECOVERY_MODE === "1") return "Recovery mode pauses purchases";
  if (env.APP_SKIP_AUTOMATIC_JOBS === "1") return "Automatic jobs are paused";
  return null;
}
export function liveReloadConfiguration(env: NodeJS.ProcessEnv, now = Date.now()):
  { config: LiveReloadConfig | null; reason: string | null } {
  const off = (reason: string) => ({ config: null, reason });
  if (env.NODE_ENV !== "production" || env.OXIO_ENV !== "production") return off("Production deployment and carrier environment required");
  if (env.OXIO_AUTO_RELOAD_LIVE_TEST_ENABLED !== "1") return off("Live automatic reload is disabled");
  if (env.APP_RECOVERY_MODE === "1") return off("Recovery mode blocks live automatic reload");
  if (env.APP_SKIP_AUTOMATIC_JOBS === "1" && env.OXIO_AUTO_RELOAD_LIVE_TEST_RUN_WHILE_JOBS_PAUSED !== "1") {
    return off("The scoped paused-jobs exception is not authorized");
  }
  const values = ["KEY", "BRAND_ID", "TRIGGER_ID", "USAGE_TRIGGER_ID"].map(k => env[`OXIO_AUTO_RELOAD_LIVE_TEST_${k}`]);
  if (values.some(v => !v || !uuid.test(v))) return off("Explicit approval key, actual carrier brand and both trigger identities are required");
  const expiry = env.OXIO_AUTO_RELOAD_LIVE_TEST_EXPIRES_AT || null;
  if (expiry && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(expiry) ||
      !Number.isFinite(Date.parse(expiry)) || Date.parse(expiry) <= now ||
      new Date(expiry).toISOString() !== expiry.replace(/Z$/, expiry.includes(".") ? "Z" : ".000Z"))) return off("Live automatic reload authorization has expired or its deadline is invalid");
  return { config: { key: values[0]!, brandId: values[1]!, triggerId: values[2]!, usageTriggerId: values[3]!,
    expiresAt: expiry, evaluateOnStart: env.OXIO_AUTO_RELOAD_LIVE_TEST_EVALUATE_ON_START === "1" }, reason: null };
}
export class LiveReloadBlocked extends Error {}
function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LiveReloadBlocked("Carrier evidence is malformed");
  return value as Record<string, any>;
}
export interface BalanceProof { remainingPercent: number; activeIds: string[]; allIds: string[] }
/** KiB, not decimal GB. Only one homogeneous general-data bucket per active
 * verified 1GB allocation is safe; no summing overlapping traffic labels. */
export function liveReloadBalanceProof(lineValue: unknown, payload: unknown,
  scope: { lineId: string; brandId: string; endUserId: string; planId: string }, now = Date.now()): BalanceProof {
  const line = object(lineValue);
  if (line.lineId !== scope.lineId || line.brandId !== scope.brandId ||
      line.endUserId !== scope.endUserId || !["ACTIVE", "ACTIVATED"].includes(line.status)) {
    throw new LiveReloadBlocked("Fresh carrier line ownership, brand or active status is not verified");
  }
  const page = object(payload);
  if (!Array.isArray(page.userPlans) ||
      (page.totalCount !== undefined && Number(page.totalCount) !== page.userPlans.length) ||
      page.next || page.nextPage || page.hasMore === true ||
      (page.pagerResponse && Object.keys(object(page.pagerResponse)).length > 0)) {
    throw new LiveReloadBlocked("Complete carrier allocation pagination is not verified");
  }
  let initial = 0, remaining = 0, bucket: string | null = null;
  const allIds: string[] = [], activeIds: string[] = [];
  for (const value of page.userPlans) {
    const plan = object(value);
    if (typeof plan.userPlanId !== "string" || !plan.userPlanId || allIds.includes(plan.userPlanId) ||
        plan.lineId !== scope.lineId || plan.brandId !== scope.brandId) throw new LiveReloadBlocked("Carrier allocation scope or identity is ambiguous");
    allIds.push(plan.userPlanId);
    if (["USERPLAN_TERMINATED", "USERPLAN_EXPIRED", "USERPLAN_PENDING", "USERPLAN_QUEUED"].includes(plan.status)) continue;
    if (plan.status !== "USERPLAN_ACTIVE" || plan.planClass !== "BASE" || plan.planId !== scope.planId) {
      throw new LiveReloadBlocked("Mixed or unknown active carrier allocations");
    }
    for (const key of ["startTime", "startTs", "activatedTs", "activationTs"]) {
      if (plan[key] !== undefined && (!Number.isFinite(Date.parse(plan[key])) || Date.parse(plan[key]) > now)) throw new LiveReloadBlocked("Allocation is not demonstrably usable now");
    }
    for (const key of ["endTime", "endTs", "expiresAt", "expirationTs"]) {
      if (plan[key] !== undefined && (!Number.isFinite(Date.parse(plan[key])) || Date.parse(plan[key]) <= now)) throw new LiveReloadBlocked("Allocation validity is not current");
    }
    if (!Array.isArray(plan.dataBalances) || plan.dataBalances.length !== 1) throw new LiveReloadBlocked("Missing or ambiguous data balance buckets");
    const b = object(plan.dataBalances[0]);
    const number = (v: unknown) => typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v)) ? Number(v) : NaN;
    const i = number(b.initial);
    const c = b.consumed === undefined && b.remaining !== undefined ? i - number(b.remaining) : number(b.consumed);
    // The observed protobuf JSON omits scalar defaults. Finite known capacity
    // and consumed provide an independent denominator/remainder proof.
    const r = b.remaining === undefined ? i - c : number(b.remaining);
    if ((b.unlimited !== undefined && b.unlimited !== false) || i !== 1048576 || !Number.isFinite(r) || !Number.isFinite(c) ||
        r < 0 || r > i || c < 0 || Math.abs(r + c - i) > 1 ||
        (b.unit !== undefined && b.unit !== "KiB" && b.unit !== "KB") ||
        typeof b.trafficLabelId !== "string" || !b.trafficLabelId) throw new LiveReloadBlocked("Finite verified 1 GB data balance is unavailable");
    if (bucket !== null && bucket !== b.trafficLabelId) throw new LiveReloadBlocked("Mixed traffic balance buckets are not safe to aggregate");
    bucket = b.trafficLabelId;
    initial += i; remaining += r; activeIds.push(plan.userPlanId);
  }
  if (!activeIds.length) throw new LiveReloadBlocked("No immediately usable active allocation");
  return { remainingPercent: remaining / initial * 100, activeIds: activeIds.sort(), allIds: allIds.sort() };
}
export type CallbackClassification =
  | { code: "scoped_cue"; event: { lineId: string; eventId: string } }
  | { code: "unsupported_shape" | "unsupported_variant" | "sample_input" | "scope_mismatch"; event: null };
/** A local cue profile, NOT a provider-certified schema. Unknown variants are
 * discarded, never translated from management resources into purchase cues.
 * Reason codes contain no payload fields or values and are not arrival logs. */
export function classifyLiveReloadCallback(value: unknown, config: LiveReloadConfig): CallbackClassification {
  const blocked = (code: Exclude<CallbackClassification["code"], "scoped_cue">): CallbackClassification => ({ code, event: null });
  try {
    const root = object(value), p = object(root.eventPayload), plan = object(p.plan);
    const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
    if (!only(root, ["version", "timezone", "eventId", "retryLeft", "eventResource", "eventType", "eventTs",
      "eventPayload", "test", "sample", "isTest", "testing"]) ||
        !only(p, ["triggerId", "userPlanId", "lineId", "ownerType", "ownerId", "capacityThreshold",
          "percentCapacityThreshold", "timeThreshold", "percentTimeThreshold", "dataConsumed", "plan", "brandId"]) ||
        !only(plan, ["parentPlanId", "planId", "planClass", "duration", "capacity", "planDisplayName"]) ||
        (root.version !== undefined && root.version !== "1.0")) return blocked("unsupported_variant");
    if (["test", "sample", "isTest", "testing"].some(k => root[k] !== undefined && root[k] !== false) ||
        /sample|testing|test webhook/i.test(JSON.stringify(root)) ||
        root.eventId === "00000000-0000-0000-0000-000000000000") return blocked("sample_input");
    if (root.eventResource !== "USAGE_TRIGGER" || root.eventType !== "USAGE_TRIGGER_HIT" ||
        typeof root.eventId !== "string" || !uuid.test(root.eventId) ||
        !["LINE", "RESOURCE_TYPE_LINE"].includes(p.ownerType) ||
        typeof p.ownerId !== "string" || !p.ownerId.trim() || p.ownerId.length > 256 ||
        (p.lineId !== undefined && p.ownerId !== p.lineId) ||
        ![config.triggerId, config.usageTriggerId].includes(p.triggerId) || plan.planClass !== "BASE" ||
        (p.brandId !== undefined && p.brandId !== config.brandId)) return blocked("scope_mismatch");
    return { code: "scoped_cue", event: { lineId: p.ownerId, eventId: root.eventId } };
  } catch { return blocked("unsupported_shape"); }
}
export function liveReloadCallback(value: unknown, config: LiveReloadConfig): { lineId: string; eventId: string } | null {
  return classifyLiveReloadCallback(value, config).event;
}
/** Replenishment requires a positively confirmed purchase and its exact NEW
 * allocation becoming active. It may already be low by the next callback;
 * a transient >10% observation is not required. Removal alone never rearms. */
export function canRearmLiveReload(previous: { state: string; beforeIds: string[]; purchasedIds?: string[] }, proof: BalanceProof): boolean {
  return previous.state === "completed" && proof.activeIds.some(id =>
    !previous.beforeIds.includes(id) && (previous.purchasedIds ?? []).includes(id));
}