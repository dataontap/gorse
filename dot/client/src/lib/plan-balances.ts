import { z } from "zod";

const amountKB = z.number().finite().nonnegative().nullable();
const planBalancesSchema = z.object({
  unit: z.literal("KB"),
  lines: z.array(z.object({
    lineKey: z.string().min(1),
    status: z.enum(["fresh", "stale", "unavailable"]),
    updatedAt: z.string().nullable(),
    error: z.string().nullable(),
    plans: z.array(z.object({
      userPlanId: z.string().min(1),
      planId: z.string().min(1).nullable(),
      displayName: z.string().nullable(),
      status: z.string().nullable(),
      dataBalances: z.array(z.object({
        labelId: z.string().nullable(),
        initialKB: amountKB,
        remainingKB: amountKB,
        unlimited: z.boolean(),
      })),
    })),
  })),
});

export type PlanBalancesResponse = z.infer<typeof planBalancesSchema>;

export class PlanBalanceRequestError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "PlanBalanceRequestError";
  }
}

export function isPlanBalanceAccessDenied(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 401 || status === 403 || status === 428;
}

export function planBalanceEndpoint(userId?: string): string {
  return userId
    ? `/api/user360/users/${encodeURIComponent(userId)}/plan-balances`
    : "/api/v1/me/plan-balances";
}

// Both self pages and both staff surfaces share a query. Never share it across
// actors, roles or target accounts (including an actor's role-preview change).
export function planBalanceQueryKey(actorId: string | undefined, actorRole: string | undefined, userId?: string) {
  return [planBalanceEndpoint(userId), actorId, actorRole] as const;
}

export async function fetchPlanBalances(endpoint: string, refresh = false, signal?: AbortSignal): Promise<PlanBalancesResponse> {
  const response = await fetch(`${endpoint}${refresh ? "?refresh=1" : ""}`, {
    credentials: "include",
    signal,
    cache: "no-store",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const fallback = response.status === 428
      ? "CPNI acknowledgement required."
      : response.status === 401
        ? "Sign in to view data balances."
        : response.status === 403
          ? "You do not have permission to view these data balances."
          : "Unable to load carrier data balances.";
    throw new PlanBalanceRequestError(typeof body?.message === "string" ? body.message : fallback, response.status);
  }
  const parsed = planBalancesSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("The carrier balance response is invalid or its units are unknown.");
  return parsed.data;
}

// Provider allocation fields are KB, not MB. Use the user-confirmed binary
// conversion: 1,048,576 KB = 1 GB. Never derive consumption from these fields.
export function formatDataBalanceKB(value: number | null | undefined, locale = "en"): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "Unknown";
  const divisor = value >= 1024 * 1024 ? 1024 * 1024 : value >= 1024 ? 1024 : 1;
  const unit = divisor === 1024 * 1024 ? "GB" : divisor === 1024 ? "MB" : "KB";
  const amount = value / divisor;
  if (amount > 0 && amount < 0.01) return `<0.01 ${unit}`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(amount)} ${unit}`;
}

export type CarrierPlanItem = PlanBalancesResponse["lines"][number]["plans"][number];

export interface PlanBucketSummary {
  planCount: number;
  knownRemainingKB: number;
  knownCount: number;
  unknownCount: number;
  hasUnlimited: boolean;
}

export function isTerminatedPlanStatus(status: string | null): boolean {
  return /^(TERMINATED|EXPIRED|CANCELLED|CANCELED)$/.test((status ?? "").toUpperCase().replace(/^USERPLAN_/, ""));
}

export function isQueuedPlanStatus(status: string | null): boolean {
  return /^(QUEUED|PENDING)$/.test((status ?? "").toUpperCase().replace(/^USERPLAN_/, ""));
}

export function summarizePlanBucket(plans: CarrierPlanItem[]): PlanBucketSummary {
  let knownRemainingKB = 0;
  let knownCount = 0;
  let unknownCount = 0;
  let hasUnlimited = false;

  for (const plan of plans) {
    if (plan.dataBalances.length === 0) {
      unknownCount += 1;
      continue;
    }
    for (const balance of plan.dataBalances) {
      if (balance.unlimited) {
        hasUnlimited = true;
      } else if (typeof balance.remainingKB === "number" && Number.isFinite(balance.remainingKB)) {
        knownRemainingKB += balance.remainingKB;
        knownCount += 1;
      } else {
        unknownCount += 1;
      }
    }
  }

  return { planCount: plans.length, knownRemainingKB, knownCount, unknownCount, hasUnlimited };
}

export function formatBucketSummary(summary: PlanBucketSummary, unavailable: boolean, locale = "en"): string {
  if (unavailable || summary.planCount === 0) return "Unknown";
  if (summary.hasUnlimited) {
    return summary.knownCount > 0 && summary.knownRemainingKB > 0
      ? `Unlimited + ${formatDataBalanceKB(summary.knownRemainingKB, locale)}`
      : "Unlimited";
  }
  if (summary.knownCount === 0) return "Unknown";
  const formatted = formatDataBalanceKB(summary.knownRemainingKB, locale);
  return summary.unknownCount > 0 ? `${formatted} + unknown` : formatted;
}