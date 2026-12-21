/**
 * Client-side contracts and display decisions for subscriber usage.
 *
 * The usage endpoints deliberately expose provider state separately from the
 * allowance values.  An allowance object is returned for an unavailable
 * provider as well, but those zeroes are not an observation and must not be
 * presented as consumption.  Keep the decision in one place so the home and
 * detail pages cannot drift apart.
 */

export interface UsageAllowance {
  used: number;
  limit: number;
  remaining: number;
  unit: string;
  unlimited: boolean;
  /**
   * `observed` is deliberately separate from `used`.  A zero amount can be a
   * real provider record, while an absent metric is not evidence of zero
   * consumption.  These are optional for clients of older endpoint payloads;
   * live responses always include them.
   */
  observed?: boolean;
  /**
   * Whether a trustworthy value can be presented. A disabled zero service is
   * still available as a deliberate zero state; a positive/unlimited service
   * without an observed provider metric is not.
   */
  available?: boolean;
}

export interface UsageRefresh {
  status: string;
  lastUpdatedAt: string | null;
  stale: boolean;
  refreshFailed: boolean;
  /** True when at least one scoped usage row exists for this subscription. */
  hasSavedUsage: boolean;
}

export interface UsageRemaining {
  data: UsageAllowance;
  voice: UsageAllowance;
  sms: UsageAllowance;
  refresh: UsageRefresh;
  /** Legacy-compatible top-level aliases emitted by the server. */
  dataObserved?: boolean;
  voiceObserved?: boolean;
  smsObserved?: boolean;
  dataAvailable?: boolean;
  voiceAvailable?: boolean;
  smsAvailable?: boolean;
}

export interface UsageHistorySummary {
  dataUsed: number;
  dataUnit?: string;
  voiceUsed: number;
  smsUsed: number;
  totalRecords: number;
  refresh: UsageRefresh;
  /**
   * These flags must not be inferred from the numeric totals.  In particular,
   * a missing voice or SMS record must not become a confirmed zero.
   * Optional keeps pre-metric API fixtures/render tests source-compatible.
   */
  dataObserved?: boolean;
  voiceObserved?: boolean;
  smsObserved?: boolean;
  dataAvailable?: boolean;
  voiceAvailable?: boolean;
  smsAvailable?: boolean;
}

export type UsageMetric = "data" | "voice" | "sms";

/**
 * Older mocks predate metric observation flags.  Treat those payloads as
 * observed so a cached fixture does not unexpectedly disappear, while an
 * explicit false from the live endpoint always wins.
 */
export function isUsageMetricObserved(
  metric: Pick<UsageAllowance, "observed"> | null | undefined,
): boolean {
  return metric?.observed !== false;
}

/**
 * Presentation availability is stricter than observation alone. Provider
 * adapters can explicitly mark a metric unsupported even when the local plan
 * has a zero allowance, and that zero allowance is not a usage observation.
 * Missing flags remain displayable for legacy cached payloads.
 */
export function isUsageMetricAvailable(
  metric: Pick<UsageAllowance, "observed" | "available"> | null | undefined,
): boolean {
  return metric?.observed !== false && metric?.available !== false;
}

export function isUsageSummaryMetricObserved(
  summary: UsageHistorySummary | null | undefined,
  metric: UsageMetric,
): boolean {
  const observed = summary
    ? {
      data: summary.dataObserved,
      voice: summary.voiceObserved,
      sms: summary.smsObserved,
    }[metric]
    : undefined;
  return observed === undefined ? true : observed;
}

export function isUsageSummaryMetricAvailable(
  summary: UsageHistorySummary | null | undefined,
  metric: UsageMetric,
): boolean {
  if (!isUsageSummaryMetricObserved(summary, metric)) return false;
  const available = summary
    ? {
      data: summary.dataAvailable,
      voice: summary.voiceAvailable,
      sms: summary.smsAvailable,
    }[metric]
    : undefined;
  return available !== false;
}

/**
 * Keep wireless selection consistent across the subscriber pages.  A null
 * service type is the historical wireless value, and the preference order is
 * intentionally the same as the original inline selection:
 *
 *   1. active subscription attached to the current Dot line
 *   2. any active wireless subscription
 *   3. first wireless subscription
 */
export interface WirelessSubscriptionLike {
  serviceType?: string | null;
  status: string;
  hasCurrentOxioLine?: boolean;
}

export function selectPrimaryWirelessSubscription<T extends WirelessSubscriptionLike>(
  subscriptions: readonly T[] | null | undefined,
): T | undefined {
  const wireless = (subscriptions ?? []).filter(
    (subscription) => (subscription.serviceType ?? "wireless") === "wireless",
  );

  return (
    wireless.find((subscription) => subscription.status === "active" && subscription.hasCurrentOxioLine) ??
    wireless.find((subscription) => subscription.status === "active") ??
    wireless[0]
  );
}

export type UsageDisplayMode = "unavailable" | "saved" | "fresh" | "stale";

export interface UsageDisplayState {
  mode: UsageDisplayMode;
  /** Whether allowance meters represent an observation that can be shown. */
  showMeters: boolean;
  hasSavedUsage: boolean;
  hasSuccessfulProviderObservation: boolean;
}

/**
 * Decide whether the allowance values are meaningful.
 *
 * `lastUpdatedAt` is the provider success marker, including a successful
 * provider response containing no usage rows. `hasSavedUsage` is independent:
 * it lets a failed refresh retain previously imported rows. Without either
 * marker, the all-zero response is only an unobserved fallback.
 */
export function getUsageDisplayState(refresh: UsageRefresh | null | undefined): UsageDisplayState {
  const hasSavedUsage = refresh?.hasSavedUsage === true;
  const hasSuccessfulProviderObservation = Boolean(refresh?.lastUpdatedAt);
  const showMeters = hasSavedUsage || hasSuccessfulProviderObservation;

  if (!showMeters) {
    return {
      mode: "unavailable",
      showMeters: false,
      hasSavedUsage,
      hasSuccessfulProviderObservation,
    };
  }

  if (refresh?.stale === true || refresh?.refreshFailed === true) {
    return {
      mode: "stale",
      showMeters: true,
      hasSavedUsage,
      hasSuccessfulProviderObservation,
    };
  }

  return {
    mode: hasSuccessfulProviderObservation ? "fresh" : "saved",
    showMeters: true,
    hasSavedUsage,
    hasSuccessfulProviderObservation,
  };
}

export type UsageHistoryDisplayMode = "query-error" | "records" | "empty" | "stale-empty" | "unavailable";

export interface UsageHistoryDisplayState {
  mode: UsageHistoryDisplayMode;
  showRecords: boolean;
}

/**
 * History has the same provider/application distinction as the current-cycle
 * card. Query errors must not be rendered as an ordinary empty history, even
 * when React Query retained data from a previous successful response.
 */
export function getUsageHistoryDisplayState(
  summary: UsageHistorySummary | null | undefined,
  queryError = false,
): UsageHistoryDisplayState {
  const showRecords = (summary?.totalRecords ?? 0) > 0 || summary?.refresh.hasSavedUsage === true;

  if (queryError) {
    return { mode: "query-error", showRecords };
  }
  if (showRecords) {
    return { mode: "records", showRecords: true };
  }
  const refreshState = getUsageDisplayState(summary?.refresh);
  if (refreshState.hasSuccessfulProviderObservation && refreshState.mode === "stale") {
    return { mode: "stale-empty", showRecords: false };
  }
  if (refreshState.hasSuccessfulProviderObservation) {
    return { mode: "empty", showRecords: false };
  }
  return { mode: "unavailable", showRecords: false };
}

export function usageQueryErrorMessage(resource: "usage" | "history", hasPriorData: boolean): string {
  const noun = resource === "history" ? "usage history" : "usage";
  return hasPriorData
    ? `Unable to load ${noun}. Showing previously loaded data.`
    : `Unable to load ${noun}.`;
}