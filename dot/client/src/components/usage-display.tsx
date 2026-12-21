import { Progress } from "@/components/ui/progress";
import {
  getUsageDisplayState,
  isUsageMetricAvailable,
  usageQueryErrorMessage,
  type UsageAllowance,
  type UsageRefresh,
  type UsageRemaining,
} from "@/lib/usage-display";

interface UsageMetersProps {
  usage: Pick<UsageRemaining, "data" | "voice" | "sms"> &
    Partial<Pick<UsageRemaining, "dataObserved" | "voiceObserved" | "smsObserved" | "dataAvailable" | "voiceAvailable" | "smsAvailable">>;
  labels: { data: string; voice: string; sms: string };
  /** Home uses a compact one-decimal format; detail shows percentages. */
  compact?: boolean;
}

function MeterRow({
  label,
  allowance,
  compact,
}: {
  label: string;
  allowance: UsageAllowance;
  compact: boolean;
}) {
  const { used, limit, unit, unlimited } = allowance;
  // Metric support/observation and the local plan allowance are independent.
  // In particular, a missing metric with a zero local allowance is unavailable
  // rather than evidence of zero consumption.
  const unavailable = !isUsageMetricAvailable(allowance);
  const disabled = !unavailable && !unlimited && limit === 0;
  const displayedUsed = disabled ? 0 : used;
  const pct = unlimited || disabled ? 0 : Math.min(100, (displayedUsed / limit) * 100);
  const precision = compact ? 1 : 2;

  return (
    <div className={`space-y-1.5 ${disabled ? "opacity-50" : ""}`} data-disabled={disabled || undefined}>
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {unavailable
            ? "Not available"
            : unlimited
              ? "Unlimited"
              : `${displayedUsed.toFixed(precision)} / ${limit} ${unit}`}
        </span>
      </div>
      {!unavailable && <Progress value={unlimited || disabled ? 0 : pct} className="h-2" />}
      {!compact && !unlimited && !disabled && !unavailable && (
        <div className="text-xs text-muted-foreground text-right">{pct.toFixed(0)}%</div>
      )}
    </div>
  );
}

export function UsageMeters({ usage, labels, compact = false }: UsageMetersProps) {
  // Accept both shapes while the endpoint rolls out: current responses put
  // flags on each metric, while a few older adapters exposed top-level flags.
  const data = {
    ...usage.data,
    observed: usage.data.observed ?? usage.dataObserved,
    available: usage.data.available ?? usage.dataAvailable,
  };
  const voice = {
    ...usage.voice,
    observed: usage.voice.observed ?? usage.voiceObserved,
    available: usage.voice.available ?? usage.voiceAvailable,
  };
  const sms = {
    ...usage.sms,
    observed: usage.sms.observed ?? usage.smsObserved,
    available: usage.sms.available ?? usage.smsAvailable,
  };

  return (
    <div className="space-y-4" data-testid="usage-meters">
      <MeterRow label={labels.data} allowance={data} compact={compact} />
      <MeterRow label={labels.voice} allowance={voice} compact={compact} />
      <MeterRow label={labels.sms} allowance={sms} compact={compact} />
    </div>
  );
}

export function UsageQueryErrorNotice({
  resource = "usage",
  hasPriorData = false,
}: {
  resource?: "usage" | "history";
  hasPriorData?: boolean;
}) {
  return (
    <p
      className="text-sm text-destructive"
      data-testid={resource === "history" ? "text-history-query-error" : "text-usage-query-error"}
      role="alert"
    >
      {usageQueryErrorMessage(resource, hasPriorData)}
    </p>
  );
}

/**
 * Render the provider observation state. This is intentionally separate from
 * query errors: a reachable application can still have an unavailable
 * carrier, and a query can fail while retaining valid prior data.
 */
export function UsageRefreshNotice({
  refresh,
  testId = "text-usage-freshness",
}: {
  refresh: UsageRefresh | null | undefined;
  testId?: string;
}) {
  const state = getUsageDisplayState(refresh);

  if (state.mode === "unavailable") {
    return (
      <p className="text-sm text-muted-foreground" data-testid="text-usage-unavailable">
        {refresh?.refreshFailed
          ? "Carrier usage is unavailable. No saved usage."
          : "Usage has not been retrieved yet. No saved usage."}
      </p>
    );
  }

  if (state.mode === "stale") {
    return (
      <p className="text-xs text-amber-700" data-testid={testId}>
        {state.hasSavedUsage
          ? "Usage is stale. Showing saved usage."
          : "Usage is stale. The last successful check recorded no usage."}
      </p>
    );
  }

  if (state.mode === "fresh" && refresh?.lastUpdatedAt) {
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        Updated {new Date(refresh.lastUpdatedAt).toLocaleString()}
      </p>
    );
  }

  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      Saved usage
    </p>
  );
}