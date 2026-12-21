// Task #546 — Personalized policy & experience controls.
//
// Per-user policy store across four families (security, enforcement,
// experience, cost) plus accessibility & support-level preferences.
//
// Values are validated against what the user's PLAN and ROLE allow before
// being persisted ("clamping"): a user cannot grant themselves capabilities
// their plan excludes (e.g. roam-like-home on a plan without roaming).
// Every change is audit-logged by the calling route via logUserActivity.
//
// The enforcement family reuses the risk-rule action vocabulary
// (notify | throttle | pause) so the risk pipeline (server/storage-risk.ts)
// can evaluate spend caps / roaming alerts and produce the corresponding
// events without any new enforcement machinery (live carrier enforcement is
// out of scope — Task #78).
import { db } from "@shared/db";
import { eq, sql } from "drizzle-orm";
import {
  userPolicies,
  userSubscriptions,
  plans,
  users,
  type UserPolicy,
  type UpdateUserPolicy,
} from "@shared/schema";

// ---------------------------------------------------------------------------
// Defaults & capabilities
// ---------------------------------------------------------------------------

export const DEFAULT_POLICY: Omit<UserPolicy, "id" | "userId" | "createdAt" | "updatedAt"> = {
  blockRiskyDestinations: false,
  restrictInternational: false,
  requireVerificationHighRisk: true,
  limitAction: "notify",
  networkPriority: "standard",
  roamingMode: "blocked",
  dataSaver: false,
  spendCapUsd: null,
  roamingAlertUsd: null,
  categoryBudgets: null,
  language: "en",
  largeText: false,
  reduceMotion: false,
  supportLevel: "self_serve",
};

export interface PolicyCapabilities {
  // Roaming modes the user's plan actually supports.
  allowedRoamingModes: Array<"roam_like_home" | "payg" | "blocked">;
  // Network priorities the plan/role allows.
  allowedNetworkPriorities: Array<"standard" | "performance" | "saver">;
  // Home countries from the plan (US/Mexico surfaced first in the UI).
  homeCountries: string[];
  // Data labels available for per-category budgets (from plan traffic labels).
  budgetCategories: string[];
  planName: string | null;
  hasActivePlan: boolean;
}

/** Compute what the user's plan + role permit. */
export async function getPolicyCapabilities(userId: string): Promise<PolicyCapabilities> {
  const [userRow] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const role = userRow?.role ?? "user";

  // Most-recent active-ish subscription's plan drives plan capabilities.
  const subs = await db
    .select({ sub: userSubscriptions, plan: plans })
    .from(userSubscriptions)
    .leftJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(eq(userSubscriptions.userId, userId));
  const ranked = subs
    .filter((r) => r.plan)
    .sort((a, b) => {
      const rank = (s: string) => (s === "active" ? 0 : s === "suspended" ? 1 : 2);
      return rank(a.sub.status) - rank(b.sub.status);
    });
  const plan = ranked[0]?.plan ?? null;

  const allowedRoamingModes: PolicyCapabilities["allowedRoamingModes"] = ["blocked"];
  if (plan?.enableRoaming && plan.roamingType && plan.roamingType !== "None") {
    if (plan.roamingType === "RoamLikeHome") allowedRoamingModes.unshift("roam_like_home");
    // PAYG is available on any roaming-enabled plan (RLH plans can fall back
    // to pay-as-you-go outside the RLH country list).
    allowedRoamingModes.splice(allowedRoamingModes.length - 1, 0, "payg");
  }

  // "performance" priority is a premium hint: staff roles always may set it;
  // subscribers only when their plan carries prioritized data blocks (QCI).
  const staffRole = role === "admin" || role === "owner" || role === "agent";
  const hasPriorityBlocks = Array.isArray(plan?.dataBlocks)
    ? (plan!.dataBlocks as Array<{ qciPriority?: number }>).some(
        (b) => typeof b?.qciPriority === "number" && b.qciPriority <= 7,
      )
    : false;
  const allowedNetworkPriorities: PolicyCapabilities["allowedNetworkPriorities"] =
    staffRole || hasPriorityBlocks ? ["standard", "performance", "saver"] : ["standard", "saver"];

  const homeCountries = Array.isArray(plan?.country) ? (plan!.country as string[]) : [];
  const budgetCategories = Array.isArray(plan?.trafficLabels)
    ? (plan!.trafficLabels as Array<{ label?: string }>)
        .map((l) => l?.label)
        .filter((l): l is string => typeof l === "string" && l.length > 0)
    : [];

  return {
    allowedRoamingModes,
    allowedNetworkPriorities,
    homeCountries,
    budgetCategories,
    planName: plan?.name ?? null,
    hasActivePlan: !!plan,
  };
}

// ---------------------------------------------------------------------------
// Read / write
// ---------------------------------------------------------------------------

/**
 * Fetch the stored policy, or defaults when the user has never saved one.
 *
 * Booleans are read via `::int` casts because the neon-http driver misparses
 * boolean values (every boolean reads `false` through a typed select).
 */
export async function getEffectivePolicy(userId: string): Promise<UserPolicy> {
  const result: any = await db.execute(sql`
    SELECT
      id,
      user_id,
      (block_risky_destinations)::int AS block_risky_destinations,
      (restrict_international)::int AS restrict_international,
      (require_verification_high_risk)::int AS require_verification_high_risk,
      limit_action,
      network_priority,
      roaming_mode,
      (data_saver)::int AS data_saver,
      spend_cap_usd,
      roaming_alert_usd,
      category_budgets,
      language,
      (large_text)::int AS large_text,
      (reduce_motion)::int AS reduce_motion,
      support_level
    FROM user_policies
    WHERE user_id = ${userId}
    LIMIT 1
  `);
  const rows: any[] = Array.isArray(result) ? result : (result?.rows ?? []);
  const row = rows[0];
  if (!row) {
    return { id: 0, userId, createdAt: null, updatedAt: null, ...DEFAULT_POLICY } as UserPolicy;
  }
  const asBool = (v: unknown) => Number(v) === 1;
  return {
    id: Number(row.id),
    userId: row.user_id,
    blockRiskyDestinations: asBool(row.block_risky_destinations),
    restrictInternational: asBool(row.restrict_international),
    requireVerificationHighRisk: asBool(row.require_verification_high_risk),
    limitAction: row.limit_action ?? "notify",
    networkPriority: row.network_priority ?? "standard",
    roamingMode: row.roaming_mode ?? "blocked",
    dataSaver: asBool(row.data_saver),
    spendCapUsd: row.spend_cap_usd ?? null,
    roamingAlertUsd: row.roaming_alert_usd ?? null,
    categoryBudgets: row.category_budgets ?? null,
    language: row.language ?? "en",
    largeText: asBool(row.large_text),
    reduceMotion: asBool(row.reduce_motion),
    supportLevel: row.support_level ?? "self_serve",
    createdAt: null,
    updatedAt: null,
  } as UserPolicy;
}

export interface PolicyUpdateResult {
  policy: UserPolicy;
  // Fields whose requested value was clamped to a plan/role-allowed value.
  clamped: Array<{ field: string; requested: unknown; applied: unknown }>;
  // Field-level diff for audit logging.
  changes: Array<{ field: string; from: unknown; to: unknown }>;
}

/**
 * Clamp a requested update against plan/role capabilities and persist it.
 * Returns the saved policy plus what was clamped/changed (for auditing).
 */
export async function updateUserPolicy(
  userId: string,
  requested: UpdateUserPolicy,
): Promise<PolicyUpdateResult> {
  const caps = await getPolicyCapabilities(userId);
  const before = await getEffectivePolicy(userId);
  const clamped: PolicyUpdateResult["clamped"] = [];

  const next: Record<string, unknown> = {};
  const set = (field: string, value: unknown) => {
    next[field] = value;
  };

  for (const [field, value] of Object.entries(requested)) {
    if (value === undefined) continue;
    if (field === "roamingMode") {
      if (!caps.allowedRoamingModes.includes(value as any)) {
        clamped.push({ field, requested: value, applied: "blocked" });
        set(field, "blocked");
      } else set(field, value);
    } else if (field === "networkPriority") {
      if (!caps.allowedNetworkPriorities.includes(value as any)) {
        clamped.push({ field, requested: value, applied: "standard" });
        set(field, "standard");
      } else set(field, value);
    } else if (field === "categoryBudgets") {
      if (value === null) {
        set(field, null);
      } else {
        // Only labels the plan actually carries can be budgeted.
        const filtered: Record<string, number> = {};
        let dropped = false;
        for (const [label, usd] of Object.entries(value as Record<string, number>)) {
          if (caps.budgetCategories.includes(label)) filtered[label] = usd;
          else dropped = true;
        }
        if (dropped) clamped.push({ field, requested: value, applied: filtered });
        set(field, Object.keys(filtered).length > 0 ? filtered : null);
      }
    } else if (field === "spendCapUsd" || field === "roamingAlertUsd") {
      set(field, value === null ? null : String(value));
    } else {
      set(field, value);
    }
  }

  // Upsert (one row per user).
  const [existing] = await db
    .select()
    .from(userPolicies)
    .where(eq(userPolicies.userId, userId))
    .limit(1);
  if (existing) {
    await db
      .update(userPolicies)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(userPolicies.userId, userId));
  } else {
    await db.insert(userPolicies).values({ userId, ...next } as any);
  }
  // Re-fetch by unique key (neon-http returning() can come back empty), via
  // the cast-based reader so boolean values survive the round trip.
  const saved = await getEffectivePolicy(userId);

  const changes: PolicyUpdateResult["changes"] = [];
  for (const field of Object.keys(next)) {
    const fromVal = (before as any)[field] ?? null;
    const toVal = (saved as any)?.[field] ?? next[field] ?? null;
    if (JSON.stringify(fromVal) !== JSON.stringify(toVal)) {
      changes.push({ field, from: fromVal, to: toVal });
    }
  }

  return { policy: saved ?? ({ ...before, ...next } as UserPolicy), clamped, changes };
}

/** Support level for ticket routing — cheap read used by the ticketing path. */
export async function getSupportLevel(userId: string): Promise<"self_serve" | "assisted"> {
  try {
    const [row] = await db
      .select({ supportLevel: userPolicies.supportLevel })
      .from(userPolicies)
      .where(eq(userPolicies.userId, userId))
      .limit(1);
    return row?.supportLevel === "assisted" ? "assisted" : "self_serve";
  } catch {
    return "self_serve";
  }
}
