import type { AutoReloadPolicy } from "@shared/auto-reload";

export const AUTO_RELOAD_PROVIDER_CONTRACT = "unverified" as const;
export const FIXTURE_FRESH_MS = 60_000;
export function fixtureModeEnabled(): boolean {
  return process.env.AUTO_RELOAD_FIXTURES === "true" && process.env.NODE_ENV !== "production";
}
export function periodStart(period: "day" | "month", now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), period === "day" ? now.getUTCDate() : 1));
}
export function priceMinor(price: string): number | null {
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(price)) return null;
  const [whole, fraction = ""] = price.split(".");
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647 ? value : null;
}
export interface FixtureObservation {
  sequence: number;
  allocationKey: string;
  remainingPercent: number;
  usable: boolean;
  observedAt: Date;
}
export interface Episode {
  generation: number;
  armed: boolean;
  allocationKey: string | null;
  lastSequence: number;
}
/**
 * Controlled-fixture contract, NOT a candidate Dot callback/aggregation
 * parser. "allocationKey" identifies the complete currently usable simulated
 * stack. Rearm needs both a new stack and positive recovery, never low BASE.
 */
export function decideEpisode(
  policy: Pick<AutoReloadPolicy, "enabled" | "thresholdPercent">,
  episode: Episode,
  observation: FixtureObservation,
  unresolved: boolean,
  now = new Date(),
): "paused" | "stale" | "ineligible_balance" | "unresolved" | "replay" | "rearm" | "above_threshold" | "already_consumed" | "purchase" {
  if (!policy.enabled) return "paused";
  const age = now.getTime() - observation.observedAt.getTime();
  if (!Number.isFinite(age) || age < -5_000 || age > FIXTURE_FRESH_MS) return "stale";
  if (!observation.usable || !Number.isFinite(observation.remainingPercent) ||
      observation.remainingPercent < 0 || observation.remainingPercent > 100) return "ineligible_balance";
  if (unresolved) return "unresolved";
  if (observation.sequence <= episode.lastSequence) return "replay";
  if (observation.remainingPercent > policy.thresholdPercent) {
    if (!episode.armed && observation.allocationKey !== episode.allocationKey) return "rearm";
    return "above_threshold";
  }
  return episode.armed ? "purchase" : "already_consumed";
}
export function limitReason(
  policy: Pick<AutoReloadPolicy, "maxReloads" | "maxSpendMinor">,
  reserved: { count: number; spend: number; currencies: string[] },
  price: number,
  currency: string,
): string | null {
  if (policy.maxReloads !== null && reserved.count >= policy.maxReloads) return "Reload count limit reached";
  if (policy.maxSpendMinor !== null && reserved.currencies.some((item) => item !== currency)) {
    return "Currency changed; spending limit needs review";
  }
  if (policy.maxSpendMinor !== null && reserved.spend + price > policy.maxSpendMinor) return "Spending limit reached";
  return null;
}