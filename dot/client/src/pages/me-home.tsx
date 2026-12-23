import { GLOBAL_PAYG_ID, hasLongPaygValidity } from '@shared/global-templates';
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Smartphone,
  Activity,
  Receipt,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ArrowRight,
  PauseCircle,
  XCircle,
  Wifi,
  History,
  ArrowLeftRight,
  SlidersHorizontal,
} from "lucide-react";
import { useNetworkSections } from "@/hooks/use-portal";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useLanguage } from "@/components/LanguageProvider";
import { MetricInfo } from "@/components/metric-info";
import type { UserSubscription } from "@shared/schema";
import { NpsPrompt } from "@/components/FeedbackPrompts";
import { CheckinCard } from "@/components/CheckinCard";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";
import { ConnectivityEventTiles } from "@/components/connectivity-event-tiles";
import { SubscriberPlanBalances } from "@/components/plan-balances";
import { ManualTopUp } from "@/components/ManualTopUp";
import { WalletCard } from "@/dot/Rewards";
import {
  UsageMeters,
  UsageQueryErrorNotice,
  UsageRefreshNotice,
} from "@/components/usage-display";
import {
  getUsageDisplayState,
  selectPrimaryWirelessSubscription,
  type UsageRemaining,
} from "@/lib/usage-display";

type EnrichedSub = UserSubscription & {
  effectiveExpiresAt?: string | null;
  planName: string | null;
  planPrice: string | null;
  planCurrency: string | null;
  serviceType?: string | null;
  hasCurrentOxioLine?: boolean;
};

// Task #230: shape of GET /api/v1/me/broadband/subscriptions. Only fetched
// when the wireless subscriptions list already shows the user has at least
// one broadband row, so non-opted-in users incur zero query cost and the
// page renders byte-for-byte identical for them.
type BroadbandSummary = {
  id: number;
  subscriptionId: number;
  installStatus: string;
  contractTermMonths: number;
  planName: string | null;
  planPrice: string | null;
};

// Task #364 / #368 — compact mirror of the Plans-page LineActivityCard.
// Reuses the same self-serve, caller-scoped endpoints; shows only the most
// recent event + any in-progress port-in, then links to the full view.
interface LineHistoryEvent {
  actionId: string;
  label: string;
  status: string;
  createdAt: string | null;
  phoneNumber?: string | null;
  iccid?: string | null;
  portingStatus?: string | null;
}

interface PortInStatusPayload {
  data?: {
    lineId: string | null;
    portingRequests: { portingRequestId: string | null; status: string | null; phoneNumber: string | null; type: string | null }[];
  };
}

function formatCurrency(amount: string | number | null | undefined, currency = "USD", locale = "en") {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = typeof amount === "string" ? parseFloat(amount) : amount;
  if (Number.isNaN(n)) return "—";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

// Task #689: human-readable subscription validity ("Valid until <date> · N
// days left" or "Expired <date>") from the expires_at stamp set on activation.
function describeValidity(
  expiresAt: string | Date | null | undefined,
  language: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): { text: string; expired: boolean } | null {
  if (!expiresAt) return null;
  const exp = new Date(expiresAt);
  if (Number.isNaN(exp.getTime())) return null;
  const locale = language === "en" ? undefined : language;
  const dateStr = exp.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  const msLeft = exp.getTime() - Date.now();
  if (msLeft <= 0) {
    return { text: t("subscriber.plans.expiredOn", { date: dateStr }), expired: true };
  }
  const daysLeft = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  return {
    text: `${t("subscriber.plans.validUntil", { date: dateStr })} · ${t("subscriber.plans.daysLeft", { count: daysLeft })}`,
    expired: false,
  };
}

function statusBadge(status: string) {
  const map: Record<string, { variant: "default" | "secondary" | "destructive" | "outline"; icon: React.ReactNode }> = {
    active: { variant: "default", icon: <CheckCircle2 className="h-3 w-3 mr-1" /> },
    suspended: { variant: "secondary", icon: <PauseCircle className="h-3 w-3 mr-1" /> },
    cancelled: { variant: "destructive", icon: <XCircle className="h-3 w-3 mr-1" /> },
    created: { variant: "outline", icon: <Clock className="h-3 w-3 mr-1" /> },
  };
  const cfg = map[status] || { variant: "outline" as const, icon: null };
  return (
    <Badge variant={cfg.variant} className="capitalize" data-testid={`badge-status-${status}`}>
      {cfg.icon}
      {status.replace("_", " ")}
    </Badge>
  );
}

function LineActivitySummary() {
  const { t, language } = useLanguage();
  const historyQuery = useQuery<{ data?: { events: LineHistoryEvent[] } }>({
    queryKey: ["/api/v1/me/oxio/history"],
  });
  const portInQuery = useQuery<PortInStatusPayload>({
    queryKey: ["/api/v1/me/oxio/port-in-status"],
  });

  const events = historyQuery.data?.data?.events ?? [];
  const portingRequests = portInQuery.data?.data?.portingRequests ?? [];
  const recent = events.slice(0, 2);

  const fmtDate = (d: string | null) =>
    d ? new Date(d).toLocaleString(language === "en" ? undefined : language) : "";

  const isLoading = historyQuery.isLoading || portInQuery.isLoading;
  const hasContent = recent.length > 0 || portingRequests.length > 0;

  // Hide the card entirely once loaded with nothing to show, so it doesn't add
  // noise for users who have never had any line activity.
  if (!isLoading && !hasContent) return null;

  return (
    <Card data-testid="card-line-activity-summary">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("subscriber.line.activityTitle")}</CardTitle>
          </div>
          <Link to="/me/plans">
            <Button variant="ghost" size="sm" data-testid="button-view-all-line-activity">
              {t("subscriber.line.viewAll")} <ArrowRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <>
            {portingRequests.map((p, i) => (
              <div
                key={p.portingRequestId || i}
                className="flex items-center justify-between gap-2 p-2 border rounded-md text-sm"
                data-testid={`row-summary-port-in-${i}`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <ArrowLeftRight className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="font-mono truncate">{p.phoneNumber || t("subscriber.line.portInInProgress")}</span>
                </span>
                <Badge variant="secondary" className="shrink-0">
                  {(p.status || "").replace(/_/g, " ") || "—"}
                </Badge>
              </div>
            ))}
            {recent.map((e, i) => (
              <div
                key={`${e.actionId}-${i}`}
                className="flex items-center justify-between gap-3 p-2 border rounded-md"
                data-testid={`row-summary-line-event-${i}`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate">{e.label}</div>
                  <div className="text-xs text-muted-foreground">
                    {fmtDate(e.createdAt)}
                    {e.phoneNumber ? ` · ${e.phoneNumber}` : ""}
                  </div>
                </div>
                <Badge
                  variant={e.status === "succeeded" ? "default" : "destructive"}
                  className="capitalize shrink-0"
                >
                  {e.status}
                </Badge>
              </div>
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function MeHome() {
  const { t, language } = useLanguage();

  const { available, settings } = useNetworkSections();
  const subsQuery = useQuery<EnrichedSub[]>({ queryKey: ["/api/v1/me/subscriptions"] });
  const invoicesQuery = useQuery<any[]>({ queryKey: ["/api/v1/me/invoices"] });

  // Task #667: line details (phone number, ICCID) belong to the user's Dot
  // line, not to a subscription. Fetch them from the same lookup the Plans
  // page uses so the Active line card stays consistent with the split.
  const lineQuery = useQuery<{ hasLine: boolean; line?: { phoneNumber?: string | null; iccid?: string | null } | null }>({
    queryKey: ["/api/me/line"],
    queryFn: async () => {
      const res = await fetch("/api/me/line", { credentials: "include" });
      if (res.status === 404) return { hasLine: false };
      if (!res.ok) throw new Error(`Failed: ${res.status}`);
      const data = await res.json().catch(() => ({}));
      return { hasLine: data?.hasLine !== false, line: data?.line ?? null };
    },
  });
  const line = lineQuery.data?.hasLine === true ? lineQuery.data?.line ?? null : null;
  // Fail closed: only a confirmed "no line" state may surface activation
  // nudges — errors or pending lookups count as "has line".
  const confirmedNoLine = lineQuery.data?.hasLine === false;

  const allSubs = subsQuery.data || [];
  // Wireless lines drive the existing "active line" + usage cards exactly as
  // before. Broadband subscriptions live in their own section and never
  // affect the wireless surface, so they are filtered out here.
  const subs = allSubs.filter((s) => (s.serviceType ?? "wireless") === "wireless");
  const broadbandSubsExist = allSubs.some((s) => s.serviceType === "broadband");
  const activeSub = selectPrimaryWirelessSubscription(subs);

  // Only call the broadband endpoint when we already know one exists. This
  // keeps the page byte-for-byte identical for users who never opted in.
  const broadbandQuery = useQuery<BroadbandSummary[]>({
    queryKey: ["/api/v1/me/broadband/subscriptions"],
    enabled: broadbandSubsExist,
  });
  const usageQuery = useQuery<UsageRemaining>({
    queryKey: ["/api/v1/me/usage", activeSub?.id, "remaining"],
    enabled: !!activeSub,
  });

  const unpaid = (invoicesQuery.data || []).filter(
    (inv) => inv.status === "sent" || inv.status === "overdue"
  );
  // Task #667: a "created" subscription only needs user action when there is
  // confirmed no active line; with a line in place it activates on its own.
  const needsActivation = confirmedNoLine && subs.find((s) => s.status === "created");

  return (
    <SubscriberLayout>
      <NpsPrompt />
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-home">
            {t("subscriber.home.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("subscriber.home.subtitle")}</p>
        </div>

        <CheckinCard />

        {confirmedNoLine && <a href="/checkout" className="block rounded-lg border bg-card p-4 text-primary font-semibold">Dot no-expiry eSIM · US$1.00 — Checkout or check order status</a>}
        {/* Contextual connectivity is additive and compact; the event list
            stays hidden when empty while this entry card invites the user to
            open the prominent My Network agent. */}
        {available && <Card data-testid="card-my-network-agent-entry">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-primary/10 p-2 text-primary"><Wifi className="h-5 w-5" /></div>
              <div>
                <div className="font-semibold">My Network Agent</div>
                <div className="text-sm text-muted-foreground">Plan a call, network window, or personal call rule for your line.</div>
              </div>
            </div>
            <Link to="/me/network#my-network-agent">
              <Button variant="outline" size="sm" data-testid="button-open-my-network-agent">Open agent <ArrowRight className="ml-1.5 h-3.5 w-3.5" /></Button>
            </Link>
          </CardContent>
        </Card>}

        {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
            when the server positively confirms the user has no line. */}
        <PaygOfferBanner />

        {/* Attention panel */}
        {(unpaid.length > 0 || needsActivation) && (
          <Card className="border-amber-500/40 bg-amber-50/40 dark:bg-amber-950/20" data-testid="card-attention">
            <CardHeader>
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                <CardTitle className="text-base">{t("subscriber.home.attention")}</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {unpaid.length > 0 && (
                <div className="flex items-center justify-between text-sm">
                  <span>{t("subscriber.home.unpaidInvoices", { count: unpaid.length })}</span>
                  <Link to="/me/billing">
                    <Button size="sm" variant="outline" data-testid="button-view-billing">
                      {t("subscriber.nav.billing")} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </Link>
                </div>
              )}
              {needsActivation && (
                <div className="flex items-center justify-between text-sm">
                  <span>{t("subscriber.home.needsActivation")}</span>
                  <Link to="/me/plans">
                    <Button size="sm" variant="outline" data-testid="button-view-plans">
                      {t("subscriber.nav.plans")} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {settings && <ConnectivityEventTiles />}

        {/* Active line summary */}
        <Card data-testid="card-active-line">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-5 w-5 text-muted-foreground" />
                <CardTitle className="flex items-center gap-1.5">
                  {t("subscriber.home.activeLine")}
                  <MetricInfo metricId="me-active-line" />
                </CardTitle>
              </div>
              <Link to="/me/plans">
                <Button variant="ghost" size="sm" data-testid="button-manage-plan">
                  {t("subscriber.home.managePlan")} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                </Button>
              </Link>
            </div>
          </CardHeader>
          <CardContent>
            {subsQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-5 w-1/3" />
                <Skeleton className="h-4 w-1/4" />
              </div>
            ) : activeSub ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-lg" data-testid="text-active-plan-name">
                      {activeSub.planName ?? activeSub.planId}
                    </span>
                    {statusBadge(activeSub.status)}
                  </div>
                  {/* Task #689: subscription validity next to the status badge. */}
                  {activeSub.status === "active" && (activeSub.effectiveExpiresAt ?? activeSub.expiresAt) && (() => {
                    const v = describeValidity(activeSub.effectiveExpiresAt ?? activeSub.expiresAt, language, t);
                    return v ? (
                      <div
                        className={`text-xs mb-1 ${v.expired ? "text-destructive" : "text-muted-foreground"}`}
                        data-testid="text-active-sub-validity"
                      >
                        {hasLongPaygValidity(activeSub) && <div>{t("subscriber.plans.paygValidity")}</div>}
                        {v.text}
                      </div>
                    ) : null;
                  })()}
                  <div className="text-sm text-muted-foreground space-y-0.5">
                    {(line?.phoneNumber || activeSub.msisdn) && (
                      <div data-testid="text-msisdn">{t("subscriber.home.phone")}: {line?.phoneNumber || activeSub.msisdn}</div>
                    )}
                    {(line?.iccid || activeSub.iccid) && (
                      <div data-testid="text-iccid" className="font-mono text-xs">ICCID: {line?.iccid || activeSub.iccid}</div>
                    )}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <div className="text-right">
                    <div className="text-2xl font-bold" data-testid="text-active-plan-price">
                      {formatCurrency(activeSub.planPrice, activeSub.planCurrency || "USD", language)}
                    </div>
                    <div className="text-xs text-muted-foreground">{t(activeSub.planId === GLOBAL_PAYG_ID ? "paygOffer.payg" : "subscriber.home.perCycle")}</div>
                  </div>
                  <ManualTopUp
                    subscriptions={subs}
                    hasLine={lineQuery.isSuccess && !lineQuery.isError && lineQuery.data?.hasLine === true}
                  />
                  {activeSub.status === "active" && (
                    <Button
                      asChild
                      variant="outline"
                      size="sm"
                      data-testid="button-customize-plan"
                    >
                      <Link to={`/create-plan?id=${activeSub.planId}&source=subscriber&subscriptionId=${activeSub.id}&from=/me`}>
                        <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
                        {t("subscriber.plans.customize")}
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-muted-foreground mb-4">{t("subscriber.home.noActiveLine")}</p>
                <Link to="/me/plans">
                  <Button data-testid="button-pick-plan">{t("subscriber.home.pickPlan")}</Button>
                </Link>
              </div>
            )}
          </CardContent>
        </Card>

        <WalletCard />

        {/* eSIM & number history summary (Task #368) */}
        <LineActivitySummary />

        {/* Usage meters */}
        <SubscriberPlanBalances />

        {activeSub && (
          <Card data-testid="card-usage">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="flex items-center gap-1.5">
                    {t("subscriber.home.thisCycle")}
                    <MetricInfo metricId="me-usage-cycle" />
                  </CardTitle>
                </div>
                <Link to="/me/usage">
                  <Button variant="ghost" size="sm" data-testid="button-view-usage">
                    {t("subscriber.home.fullHistory")} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                  </Button>
                </Link>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {usageQuery.isLoading ? (
                <div className="space-y-3">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-full" />
                </div>
              ) : usageQuery.isError && !usageQuery.data ? (
                <UsageQueryErrorNotice />
              ) : usageQuery.data ? (
                <>
                  {getUsageDisplayState(usageQuery.data.refresh).showMeters ? (
                    <UsageMeters
                      usage={usageQuery.data}
                      labels={{
                        data: t("subscriber.usage.data"),
                        voice: t("subscriber.usage.voice"),
                        sms: t("subscriber.usage.sms"),
                      }}
                      compact
                    />
                  ) : null}
                  {usageQuery.isError && <UsageQueryErrorNotice hasPriorData />}
                  <UsageRefreshNotice refresh={usageQuery.data.refresh} />
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t("subscriber.usage.noData")}</p>
              )}
            </CardContent>
          </Card>
        )}

        {/* Home Internet — only rendered if the user has opted in. */}
        {broadbandSubsExist && (
          <Card data-testid="card-home-internet">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Wifi className="h-5 w-5 text-muted-foreground" />
                  <CardTitle>Home Internet</CardTitle>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {broadbandQuery.isLoading ? (
                <Skeleton className="h-12 w-full" />
              ) : (broadbandQuery.data || []).map((bb) => (
                <div
                  key={bb.id}
                  className="flex items-center justify-between gap-3"
                  data-testid={`row-broadband-${bb.id}`}
                >
                  <div>
                    <div className="font-medium">{bb.planName ?? "Home Internet"}</div>
                    <div className="text-xs text-muted-foreground capitalize">
                      Install: {bb.installStatus.replace("_", " ")}
                    </div>
                  </div>
                  <Link to={`/me/broadband/${bb.id}`}>
                    <Button size="sm" variant="outline" data-testid={`button-manage-broadband-${bb.id}`}>
                      Manage <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </Link>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Next bill estimate */}
        <div className="grid sm:grid-cols-2 gap-4">
          <Card data-testid="card-next-bill">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Receipt className="h-5 w-5 text-muted-foreground" />
                <CardTitle className="text-base flex items-center gap-1.5">
                  {t("subscriber.home.nextBill")}
                  <MetricInfo metricId="me-next-bill" />
                </CardTitle>
              </div>
            </CardHeader>
            <CardContent>
              {activeSub && !(activeSub.planId === GLOBAL_PAYG_ID && !activeSub.autoRenew) ? (
                <>
                  <div className="text-2xl font-bold" data-testid="text-next-bill-amount">
                    {formatCurrency(activeSub.planPrice, activeSub.planCurrency || "USD", language)}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {activeSub.billingCycleEnd
                      ? new Date(activeSub.billingCycleEnd).toLocaleDateString(language)
                      : t("subscriber.home.estimateOnly")}
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t("subscriber.home.noUpcomingBill")}</p>
              )}
            </CardContent>
          </Card>

          <Card data-testid="card-recent-invoices">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-1.5">
                {t("subscriber.home.recentInvoices")}
                <MetricInfo metricId="me-recent-invoices" />
              </CardTitle>
              <CardDescription>{t("subscriber.home.last30Days")}</CardDescription>
            </CardHeader>
            <CardContent>
              {invoicesQuery.isLoading ? (
                <Skeleton className="h-10 w-full" />
              ) : (invoicesQuery.data?.length ?? 0) > 0 ? (
                <div className="space-y-2">
                  {(invoicesQuery.data || []).slice(0, 3).map((inv: any) => (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between text-sm"
                      data-testid={`row-invoice-${inv.id}`}
                    >
                      <span className="font-mono text-xs">{inv.invoiceNumber}</span>
                      <span className="font-medium">
                        {formatCurrency(inv.totalAmount, inv.currency, language)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{t("subscriber.home.noInvoices")}</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </SubscriberLayout>
  );
}
