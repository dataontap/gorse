/** Mock enrollment is NOT authorization for future real payment collection. */
export const AUTO_RELOAD_THRESHOLDS = [10, 20, 30] as const;
export type AutoReloadThreshold = typeof AUTO_RELOAD_THRESHOLDS[number];
export type AutoReloadReadiness = "disabled" | "ineligible" | "awaiting_provider_setup" | "ready";
export type AutoReloadResetPeriod = "day" | "month";
export interface AutoReloadPolicy {
  version: number;
  enabled: boolean;
  thresholdPercent: AutoReloadThreshold;
  reloadGB: 1;
  maxReloads: number | null;
  maxSpendMinor: number | null;
  resetPeriod: AutoReloadResetPeriod;
  updatedAt: string;
}
export interface AutoReloadPolicyEdit {
  version: number;
  enabled?: boolean;
  thresholdPercent?: AutoReloadThreshold;
  maxReloads?: number | null;
  maxSpendMinor?: number | null;
  resetPeriod?: AutoReloadResetPeriod;
}
export interface AutoReloadHistory {
  id: string;
  createdAt: string;
  status: "reserved" | "submitted" | "simulated" | "pending_reconciliation" | "failed" | "paused" | "limit_reached";
  reason: string | null;
  priceMinor: number;
  currency: string;
  paymentMode: "test";
  carrierMode: "simulated";
  reloadGB: 1;
}
export interface AutoReloadState {
  policy: AutoReloadPolicy;
  readiness: AutoReloadReadiness;
  blockedReason: string | null;
  providerContract: "unverified";
  receiver: { authenticationConfigured: boolean; receiptReady: false; automaticPurchaseReady: false };
  funding: { mode: "mock"; status: "ready"; label: string; collectsRealMoney: false };
  history: AutoReloadHistory[];
  limits: { periodStart: string; reloadsReserved: number; spendReservedMinor: number; currency: string | null };
  lastEligibility: string | null;
  nextEligibility: string;
}