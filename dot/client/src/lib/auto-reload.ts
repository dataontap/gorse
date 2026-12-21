import type { AutoReloadPolicyEdit, AutoReloadState } from "@shared/auto-reload";

export const AUTO_RELOAD_ENDPOINT = "/api/v1/me/auto-reload";
export const AUTO_RELOAD_LIVE_STATUS_ENDPOINT = `${AUTO_RELOAD_ENDPOINT}/live-status`;

export interface AutoReloadLiveStatus {
  available: boolean;
  state: string;
  reason: string | null;
  thresholdRemainingPercent: 10;
  maxTopUpsPerLine: null;
  paymentMode: "mock";
  carrierMode: "live";
  expiresAt?: string | null;
  cohortCount: number;
  eligibleCount: number;
  completedCount: number;
  pendingCount: number;
  blockedCount: number;
  lastCallbackAt: string | null;
  lastEvaluationAt: string | null;
  canEvaluate: false;
  canCancel: false;
  globalAutomaticPurchasesEnabled: false;
  items: Array<{
    reference: string;
    state: string;
    reason: string | null;
    amount: string | null;
    currency: string | null;
    orderId: string | null;
  }>;
}

export class AutoReloadRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "AutoReloadRequestError";
  }
}

/** Account identity is part of the cache key; never reuse another account's policy. */
export function autoReloadQueryKey(userId?: string) {
  return [AUTO_RELOAD_ENDPOINT, userId ?? "signed-out"] as const;
}

export function autoReloadLiveStatusQueryKey(userId?: string) {
  return [AUTO_RELOAD_LIVE_STATUS_ENDPOINT, userId ?? "signed-out"] as const;
}

/** Self-scoped status only: no user or line parameter may select another account. */
export async function requestAutoReloadLiveStatus(signal?: AbortSignal): Promise<AutoReloadLiveStatus> {
  const response = await fetch(AUTO_RELOAD_LIVE_STATUS_ENDPOINT, { credentials: "include", signal });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AutoReloadRequestError(
      typeof body?.message === "string" ? body.message : "Live automatic top-up status could not be loaded.",
      response.status,
    );
  }
  if (
    typeof body?.available !== "boolean" || typeof body?.state !== "string" ||
    body?.thresholdRemainingPercent !== 10 || body?.maxTopUpsPerLine !== null ||
    body?.paymentMode !== "mock" || body?.carrierMode !== "live" ||
    body?.canEvaluate !== false || body?.canCancel !== false ||
    body?.globalAutomaticPurchasesEnabled !== false || !Array.isArray(body?.items) ||
    !body.items.every((item: AutoReloadLiveStatus["items"][number]) =>
      item && typeof item.reference === "string" && typeof item.state === "string") ||
    !["cohortCount", "eligibleCount", "completedCount", "pendingCount", "blockedCount"].every(
      (key) => Number.isSafeInteger(body[key]) && body[key] >= 0,
    )
  ) {
    throw new AutoReloadRequestError("Live automatic top-up status returned an unsupported response.", 502);
  }
  return body;
}

export async function requestAutoReload(
  edit?: AutoReloadPolicyEdit,
  signal?: AbortSignal,
): Promise<AutoReloadState> {
  const response = await fetch(AUTO_RELOAD_ENDPOINT, {
    method: edit ? "PATCH" : "GET",
    credentials: "include",
    signal,
    ...(edit ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(edit) } : {}),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body?.message === "string" ? body.message :
      typeof body?.error === "string" ? body.error : "Auto-reload settings could not be loaded.";
    throw new AutoReloadRequestError(message, response.status);
  }
  if (!body?.policy || !body?.funding || !Array.isArray(body?.history)) {
    throw new AutoReloadRequestError("Auto-reload returned an unsupported response. Please try again.", 502);
  }
  return body as AutoReloadState;
}

export function optionalReloadLimit(value: string, label: string): number | null {
  if (!value.trim()) return null;
  if (!/^\d+$/.test(value.trim())) throw new Error(`${label} must be a positive whole number, or blank for no cap.`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${label} must be a positive whole number, or blank for no cap.`);
  }
  return number;
}

export function formatReloadAmount(minor: number, currency: string | null): string {
  if (!currency) return `${minor.toLocaleString()} minor units`;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}