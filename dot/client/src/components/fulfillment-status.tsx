import { AlertCircle, CheckCircle2, Clock3, Loader2, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useLanguage } from "@/components/LanguageProvider";

/**
 * The only revision information exposed to a subscriber is the identity of
 * the catalog revision.  Fulfillment projections must not put request or
 * carrier snapshots in this shape.
 */
export interface FulfillmentRevisions {
  commercial: string | null;
  technical: string | null;
  compatibility: string | null;
}

export interface FulfillmentRemediation {
  code: string;
  message: string | null;
}

export interface FulfillmentFreshness {
  state?: string | null;
  ageSeconds?: number | null;
  observedAt?: string | null;
  updatedAt?: string | null;
  lastUpdatedAt?: string | null;
}

export interface FulfillmentOperationStatus {
  target: string;
  status: string;
  retryable: boolean;
  remediation: FulfillmentRemediation | null;
}

/**
 * Customer-safe GET /me/fulfillment-orders projection.
 *
 * Keep this interface deliberately limited to status metadata.  In
 * particular, requestSnapshot, confirmedSnapshot, resources, correlation
 * identifiers, and external operation identifiers do not belong here.
 */
export interface FulfillmentOrderStatus {
  id: string;
  subscriptionId: number | null;
  status: string;
  requestedRevisions: FulfillmentRevisions;
  confirmedRevisions: FulfillmentRevisions | null;
  currentStage: string | null;
  freshness: FulfillmentFreshness | string | null;
  remediation: FulfillmentRemediation | null;
  operations: FulfillmentOperationStatus[];
  acknowledgedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
}

// Keep the name available to callers that describe the API response as an
// order projection rather than a status object.
export type FulfillmentOrderProjection = FulfillmentOrderStatus;

export const PENDING_FULFILLMENT_STATUSES = new Set([
  "acknowledged",
  "in_progress",
  "pending",
  "queued",
  "accepted",
  "processing",
]);

export function isFulfillmentPending(order: FulfillmentOrderStatus): boolean {
  return PENDING_FULFILLMENT_STATUSES.has(order.status) ||
    order.operations.some((operation) => PENDING_FULFILLMENT_STATUSES.has(operation.status));
}

const revisionLabels: Array<{ key: keyof FulfillmentRevisions; label: string }> = [
  { key: "commercial", label: "Commercial" },
  { key: "technical", label: "Technical" },
  { key: "compatibility", label: "Compatibility" },
];

function humanize(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

function formatTimestamp(value: string | null | undefined, language: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(language === "en" ? undefined : language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function freshnessForOrder(
  order: FulfillmentOrderStatus,
  language: string,
): { label: string; stale: boolean } {
  const freshness = order.freshness;
  const freshnessState =
    typeof freshness === "string"
      ? freshness.toLowerCase()
      : typeof freshness === "object" && freshness
        ? freshness.state?.toLowerCase()
        : null;
  const ageSeconds = typeof freshness === "object" && freshness ? freshness.ageSeconds : null;
  const timestamp =
    (typeof freshness === "object" && freshness
      ? freshness.observedAt ?? freshness.updatedAt ?? freshness.lastUpdatedAt
      : null) ??
    order.updatedAt ??
    order.completedAt ??
    order.acknowledgedAt;
  const formattedTimestamp = formatTimestamp(timestamp, language);
  const stale = freshnessState === "stale" || (typeof ageSeconds === "number" && ageSeconds > 120);

  if (stale) return { label: "Stale", stale: true };
  if (freshnessState === "fresh" || freshnessState === "current") return { label: "Fresh", stale: false };
  if (formattedTimestamp) return { label: `Updated ${formattedTimestamp}`, stale: false };
  return { label: "Freshness unavailable", stale: false };
}

function statusVariant(status: string): "default" | "secondary" | "outline" | "destructive" {
  if (["failed", "remediation_required"].includes(status)) return "destructive";
  if (status === "confirmed") return "default";
  if (status === "partial") return "secondary";
  return "outline";
}

export function FulfillmentStatus({
  fulfillment,
  isRefreshing = false,
}: {
  fulfillment: FulfillmentOrderStatus;
  isRefreshing?: boolean;
}) {
  const { t, language } = useLanguage();
  const freshness = freshnessForOrder(fulfillment, language);
  const pending = isFulfillmentPending(fulfillment);
  const hasConfirmedRevisions = Boolean(fulfillment.confirmedRevisions) || fulfillment.status === "confirmed";
  const orderRemediation = fulfillment.remediation;

  return (
    <div
      className="mt-2 rounded-md border bg-muted/20 p-3 text-xs"
      data-testid={`fulfillment-status-${fulfillment.subscriptionId ?? "unlinked"}`}
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center gap-2">
        {pending ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
        ) : fulfillment.status === "confirmed" ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-green-600 dark:text-green-400" aria-hidden="true" />
        ) : (
          <AlertCircle className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
        )}
        <span className="font-medium">{t("subscriber.plans.fulfillmentTitle")}</span>
        <Badge variant={statusVariant(fulfillment.status)} className="capitalize" data-testid="fulfillment-order-status">
          {humanize(fulfillment.status)}
        </Badge>
        <span className="text-muted-foreground" data-testid="fulfillment-current-stage">
          {t("subscriber.plans.fulfillmentStage")}: {humanize(fulfillment.currentStage || fulfillment.status)}
        </span>
        {isRefreshing && pending && (
          <span className="inline-flex items-center gap-1 text-muted-foreground" data-testid="fulfillment-polling">
            <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
            {t("subscriber.plans.fulfillmentUpdating")}
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground" data-testid="fulfillment-freshness">
        <span className={freshness.stale ? "text-amber-700 dark:text-amber-400" : ""}>
          <Clock3 className="mr-1 inline-block h-3 w-3" aria-hidden="true" />
          {t("subscriber.plans.fulfillmentFreshness")}: {freshness.label}
        </span>
        {!hasConfirmedRevisions && (
          <span>{t("subscriber.plans.fulfillmentAwaitingConfirmation")}</span>
        )}
      </div>

      <div className="mt-3 overflow-x-auto" data-testid="fulfillment-revisions">
        <table className="w-full min-w-[26rem] text-left">
          <caption className="mb-1 text-left font-medium">{t("subscriber.plans.fulfillmentRevisions")}</caption>
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">{t("subscriber.plans.fulfillmentRevisionType")}</th>
              <th className="py-1 pr-3 font-normal">{t("subscriber.plans.fulfillmentRequested")}</th>
              <th className="py-1 font-normal">{t("subscriber.plans.fulfillmentConfirmed")}</th>
            </tr>
          </thead>
          <tbody>
            {revisionLabels.map(({ key, label }) => (
              <tr key={key} className="border-t">
                <th className="py-1 pr-3 font-normal">{label}</th>
                <td className="py-1 pr-3 font-mono text-[11px]">{fulfillment.requestedRevisions[key] || "—"}</td>
                <td className="py-1 font-mono text-[11px]">
                  {fulfillment.confirmedRevisions?.[key] || t("subscriber.plans.fulfillmentPending")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {fulfillment.operations.length > 0 && (
        <div className="mt-3 space-y-2" data-testid="fulfillment-targets">
          <p className="font-medium">{t("subscriber.plans.fulfillmentTargets")}</p>
          {fulfillment.operations.map((operation) => (
            <div
              key={operation.target}
              className="rounded border bg-background/60 p-2"
              data-testid={`fulfillment-target-${operation.target}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{humanize(operation.target)}</span>
                <Badge variant={statusVariant(operation.status)} className="capitalize">
                  {humanize(operation.status)}
                </Badge>
                <Badge variant={operation.retryable ? "secondary" : "outline"}>
                  {operation.retryable
                    ? t("subscriber.plans.fulfillmentRetryable")
                    : t("subscriber.plans.fulfillmentNoRetry")}
                </Badge>
              </div>
              {operation.remediation && (
                <p className="mt-1 text-muted-foreground" data-testid={`fulfillment-remediation-${operation.target}`}>
                  <span className="font-medium">{t("subscriber.plans.fulfillmentRemediation")}:</span>{" "}
                  {operation.remediation.code}
                  {operation.remediation.message ? ` — ${operation.remediation.message}` : ""}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {orderRemediation && (
        <p className="mt-2 text-muted-foreground" data-testid="fulfillment-order-remediation">
          <span className="font-medium">{t("subscriber.plans.fulfillmentRemediation")}:</span>{" "}
          {orderRemediation.code}
          {orderRemediation.message ? ` — ${orderRemediation.message}` : ""}
        </p>
      )}
    </div>
  );
}
