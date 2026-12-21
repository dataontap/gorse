import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Activity, Bell, Save, RefreshCw } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { MetricInfo } from "@/components/metric-info";
import { SubscriberPlanBalances } from "@/components/plan-balances";
import { AutoReloadSettings } from "@/components/AutoReloadSettings";
import { ManualTopUp } from "@/components/ManualTopUp";
import type { UserSubscription, UserPreferences } from "@shared/schema";
import {
  getUsageDisplayState,
  getUsageHistoryDisplayState,
  isUsageSummaryMetricAvailable,
  selectPrimaryWirelessSubscription,
  type UsageHistorySummary,
  type UsageRemaining,
} from "@/lib/usage-display";
import {
  UsageMeters,
  UsageQueryErrorNotice,
  UsageRefreshNotice,
} from "@/components/usage-display";

type EnrichedSub = UserSubscription & { planName: string | null; serviceType?: string | null; hasCurrentOxioLine?: boolean };

export default function MeUsage() {
  const { t } = useLanguage();
  const { toast } = useToast();

  const subsQuery = useQuery<EnrichedSub[]>({ queryKey: ["/api/v1/me/subscriptions"] });
  const lineQuery = useQuery<{ hasLine: boolean }>({ queryKey: ["/api/me/line"] });
  const subs = (subsQuery.data || []).filter((s) => (s.serviceType ?? "wireless") === "wireless");
  const activeSub = selectPrimaryWirelessSubscription(subs);

  const usageQuery = useQuery<UsageRemaining>({
    queryKey: ["/api/v1/me/usage", activeSub?.id, "remaining"],
    enabled: !!activeSub,
  });
  const summaryQuery = useQuery<UsageHistorySummary>({
    queryKey: ["/api/v1/me/usage", activeSub?.id],
    enabled: !!activeSub,
  });
  const refreshUsage = useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/v1/me/usage/${activeSub!.id}/remaining?refresh=1`, { credentials: "include" });
      if (!response.ok) throw new Error("Usage refresh failed");
      return response.json() as Promise<UsageRemaining>;
    },
    onSuccess: async (data) => {
      queryClient.setQueryData(["/api/v1/me/usage", activeSub?.id, "remaining"], data);
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/usage", activeSub?.id] });
    },
    onError: (error: Error) => toast({ title: "Could not refresh usage", description: error.message, variant: "destructive" }),
  });

  const prefsQuery = useQuery<UserPreferences | null>({ queryKey: ["/api/v1/me/preferences"] });

  const [usageAlerts, setUsageAlerts] = useState(true);
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [pushNotifications, setPushNotifications] = useState(true);
  const [thresholdLevel, setThresholdLevel] = useState("80");

  useEffect(() => {
    if (prefsQuery.data) {
      setUsageAlerts(prefsQuery.data.usageAlerts ?? true);
      setEmailNotifications(prefsQuery.data.emailNotifications ?? true);
      setPushNotifications(prefsQuery.data.pushNotifications ?? true);
      const stored = (prefsQuery.data.customPreferences as any)?.usageThresholdLevel;
      if (stored && ["50", "80", "100"].includes(String(stored))) {
        setThresholdLevel(String(stored));
      }
    }
  }, [prefsQuery.data]);

  const savePrefs = useMutation({
    mutationFn: async () =>
      apiRequest("PUT", "/api/v1/me/preferences", {
        usageAlerts,
        emailNotifications,
        pushNotifications,
        customPreferences: {
          ...((prefsQuery.data?.customPreferences as any) || {}),
          usageThresholdLevel: thresholdLevel,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/preferences"] });
      toast({ title: t("subscriber.usage.alertsSaved") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const formatHistoryMetric = (
    summary: UsageHistorySummary,
    metric: "data" | "voice" | "sms",
    value: number,
    precision: number,
  ) => isUsageSummaryMetricAvailable(summary, metric) ? value.toFixed(precision) : "Not available";

  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-usage">
              {t("subscriber.usage.title")}
            </h1>
            <p className="text-muted-foreground mt-1">{t("subscriber.usage.subtitle")}</p>
          </div>
          <ManualTopUp
            subscriptions={subs}
            hasLine={lineQuery.isSuccess && !lineQuery.isError && lineQuery.data?.hasLine === true}
          />
        </div>

        <SubscriberPlanBalances />
        <AutoReloadSettings />

        {!activeSub ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">
              {t("subscriber.usage.noActiveSub")}
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Current cycle */}
            <Card data-testid="card-current-cycle">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                  <Activity className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="flex items-center gap-1.5">
                    {t("subscriber.usage.currentCycle")}
                    <MetricInfo metricId="me-usage-cycle" />
                  </CardTitle>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => refreshUsage.mutate()} disabled={refreshUsage.isPending} data-testid="button-refresh-usage">
                    <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${refreshUsage.isPending ? "animate-spin" : ""}`} />
                    Refresh
                  </Button>
                </div>
                <CardDescription>
                  {t("subscriber.usage.plan")}: {activeSub.planName ?? activeSub.planId}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {usageQuery.isLoading ? (
                  <>
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-full" />
                  </>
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

            {/* Cycle history */}
            <Card data-testid="card-cycle-history">
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5">
                  {t("subscriber.usage.history")}
                  <MetricInfo metricId="me-usage-history" />
                </CardTitle>
                <CardDescription>{t("subscriber.usage.historyDesc")}</CardDescription>
              </CardHeader>
              <CardContent>
                {summaryQuery.isLoading ? (
                  <Skeleton className="h-20 w-full" />
                ) : (() => {
                  const historyState = getUsageHistoryDisplayState(summaryQuery.data, summaryQuery.isError);
                  const refreshState = getUsageDisplayState(summaryQuery.data?.refresh);
                  const showRecords = historyState.showRecords && !!summaryQuery.data;

                  return (
                    <>
                      {showRecords && (
                        <div className="grid sm:grid-cols-3 gap-4 text-center">
                          <div className="p-4 border rounded-md">
                            <div className="text-2xl font-bold" data-testid="text-total-data">
                                {formatHistoryMetric(summaryQuery.data, "data", summaryQuery.data.dataUsed, 2)}
                            </div>
                            <div className="text-xs text-muted-foreground">{t("subscriber.usage.totalData")}</div>
                          </div>
                          <div className="p-4 border rounded-md">
                            <div className="text-2xl font-bold" data-testid="text-total-voice">
                                {formatHistoryMetric(summaryQuery.data, "voice", summaryQuery.data.voiceUsed, 0)}
                            </div>
                            <div className="text-xs text-muted-foreground">{t("subscriber.usage.totalVoice")}</div>
                          </div>
                          <div className="p-4 border rounded-md">
                            <div className="text-2xl font-bold" data-testid="text-total-sms">
                                {formatHistoryMetric(summaryQuery.data, "sms", summaryQuery.data.smsUsed, 0)}
                            </div>
                            <div className="text-xs text-muted-foreground">{t("subscriber.usage.totalSms")}</div>
                          </div>
                        </div>
                      )}
                      {summaryQuery.isError ? (
                        <div className={showRecords ? "mt-4" : ""}>
                          <UsageQueryErrorNotice resource="history" hasPriorData={!!summaryQuery.data} />
                        </div>
                      ) : historyState.mode === "unavailable" ? (
                        <p className={`text-sm text-muted-foreground text-center ${showRecords ? "mt-4" : "py-6"}`} data-testid="text-history-unavailable">
                          Carrier unavailable. No saved usage.
                        </p>
                      ) : !showRecords ? (
                        <p className="text-sm text-muted-foreground text-center py-6">
                          {t("subscriber.usage.noHistory")}
                        </p>
                      ) : null}
                      {summaryQuery.data && refreshState.mode === "stale" && (
                        <div className="mt-4">
                          <UsageRefreshNotice refresh={summaryQuery.data.refresh} testId="text-history-freshness" />
                        </div>
                      )}
                    </>
                  );
                })()
                }
              </CardContent>
            </Card>
          </>
        )}

        {/* Threshold alerts */}
        <Card data-testid="card-usage-alerts">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Bell className="h-5 w-5 text-muted-foreground" />
              <CardTitle>{t("subscriber.usage.alertsTitle")}</CardTitle>
            </div>
            <CardDescription>{t("subscriber.usage.alertsDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <Label htmlFor="usage-alerts">{t("subscriber.usage.enableAlerts")}</Label>
              <Switch
                id="usage-alerts"
                checked={usageAlerts}
                onCheckedChange={setUsageAlerts}
                data-testid="switch-usage-alerts"
              />
            </div>
            <div>
              <Label htmlFor="threshold-level">{t("subscriber.usage.threshold")}</Label>
              <Select value={thresholdLevel} onValueChange={setThresholdLevel}>
                <SelectTrigger id="threshold-level" className="mt-1.5" data-testid="select-threshold">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="50">50%</SelectItem>
                  <SelectItem value="80">80%</SelectItem>
                  <SelectItem value="100">100%</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-3 pt-2">
              <div className="text-sm font-medium">{t("subscriber.usage.channels")}</div>
              <div className="flex items-center justify-between">
                <Label htmlFor="email-alerts" className="text-sm font-normal">{t("subscriber.usage.emailChannel")}</Label>
                <Switch
                  id="email-alerts"
                  checked={emailNotifications}
                  onCheckedChange={setEmailNotifications}
                  data-testid="switch-email-alerts"
                />
              </div>
              <div className="flex items-center justify-between">
                <Label htmlFor="push-alerts" className="text-sm font-normal">{t("subscriber.usage.inAppChannel")}</Label>
                <Switch
                  id="push-alerts"
                  checked={pushNotifications}
                  onCheckedChange={setPushNotifications}
                  data-testid="switch-push-alerts"
                />
              </div>
              <div className="text-xs text-muted-foreground">{t("subscriber.usage.smsDeferred")}</div>
            </div>
            <Button
              onClick={() => savePrefs.mutate()}
              disabled={savePrefs.isPending}
              data-testid="button-save-alerts"
            >
              <Save className="h-3.5 w-3.5 mr-1.5" />
              {t("common.save")}
            </Button>
          </CardContent>
        </Card>
      </div>
    </SubscriberLayout>
  );
}
