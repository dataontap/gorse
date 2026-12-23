import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Globe,
  Satellite,
  SignalHigh,
  History,
  Check,
  X,
  Loader2,
  RotateCcw,
  Wifi,
  Phone,
  MessageSquare,
  Router,
  PhoneCall,
  Voicemail,
  Plane,
  GitBranch,
  Settings2,
} from "lucide-react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useNetworkSections } from "@/hooks/use-portal";
import { SubscriberOverview } from "./user360";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { NetworkCoverageOverview } from "@/components/coverage/NetworkCoverageOverview";
import { SatelliteOrbitMap } from "@/components/wnoc/satellite-orbit-map";
import { SATELLITE_USAGE_MOCK } from "@/lib/satellite-usage-mock";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { MetricInfo } from "@/components/metric-info";
import {
  Network360ConnectivityCard,
  Network360CarriersCard,
  Network360ObservabilityCard,
} from "@/components/my-network360";
import { MyNetworkAgentChat } from "@/components/scoped-agents";
import { ConnectivityEventTiles } from "@/components/connectivity-event-tiles";
import { TesterNetworkBeta } from "@/components/tester-network-beta";
import type { SubscriptionSnapshot } from "@shared/schema";
import CommunicationsSettings from "@/components/communications/communications-settings";

type ServiceItem = {
  key: string;
  provisioned: boolean;
  unlimited?: boolean;
  amount?: number | null;
  unit?: string | null;
  minutes?: number | null;
  count?: number | null;
  roamingType?: string | null;
};

type NetworkServices = {
  hasSubscription: boolean;
  subscription: { id: number; status: string; planName: string | null } | null;
  provisioning?: { serviceStatus: string; lineStatus: string } | null;
  services: ServiceItem[];
};

function statusLabel(t: (k: string) => string, status: string): string {
  const key = `subscriber.network.status.${String(status).toLowerCase()}`;
  const label = t(key);
  return label === key ? status : label;
}

const SERVICE_ICONS: Record<string, typeof Wifi> = {
  data: SignalHigh,
  voice: Phone,
  sms: MessageSquare,
  hotspot: Router,
  wifiCalling: PhoneCall,
  voicemail: Voicemail,
  roaming: Plane,
  lte: Wifi,
  "5g": Wifi,
  advancedRouting: GitBranch,
};

// Fields excluded from the change-history diff: internal bookkeeping plus the
// columns the restore flow never touches (so they can't read as "changes").
const DIFF_EXCLUDE = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "userId",
  "status",
  "cancelledAt",
  "activatedAt",
]);

function prettyField(key: string): string {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

function prettyValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function networkPath(tab: string) {
  const params = new URLSearchParams(window.location.search);
  params.set("tab", tab);
  return `/me/network?${params}`;
}

export function LegacyOverviewRedirect() {
  return <Redirect replace to={networkPath("overview") + window.location.hash} />;
}

export default function MeNetwork() {
  return <SubscriberLayout><Network360 /></SubscriberLayout>;
}

function Network360() {
  const { t } = useLanguage();
  const { overview, settings } = useNetworkSections();
  const [, navigate] = useLocation();
  const requested = new URLSearchParams(useSearch()).get("tab");
  const active = settings && (!overview || requested === "settings") ? "settings" : "overview";
  const both = overview && settings;
  const agentLink = typeof window !== "undefined" && window.location.hash === "#my-network-agent";

  useEffect(() => {
    if (agentLink) document.getElementById("my-network-agent")?.scrollIntoView({ block: "start" });
  }, [agentLink]);

  return (
    <div className="space-y-5">
      <h1 className="flex items-center gap-2 text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-network">
        <Globe className="h-6 w-6 text-primary" />
        {t("subscriber.network.title")}
      </h1>
      <Tabs value={active} onValueChange={tab => navigate(networkPath(tab))} className="space-y-5">
        {both && (
          <TabsList aria-label={t("subscriber.network.title")} className="grid grid-cols-2 w-full sm:max-w-md h-auto items-stretch">
            <TabsTrigger value="overview" className="whitespace-normal px-2 min-h-10">{t("subscriber.network.overview")}</TabsTrigger>
            <TabsTrigger value="settings" className="whitespace-normal px-2 min-h-10">{t("subscriber.network.settings")}</TabsTrigger>
          </TabsList>
        )}
        <div id="my-network-agent" className="scroll-mt-24">
          <MyNetworkAgentChat initiallyExpanded={agentLink} />
        </div>
        {both ? (
          <>
            <NetworkPanel value="overview" active={active}><SubscriberOverview /></NetworkPanel>
            <NetworkPanel value="settings" active={active}><NetworkSettings /></NetworkPanel>
          </>
        ) : overview ? <SubscriberOverview /> : <NetworkSettings />}
      </Tabs>
      {/* The portal boundary gates the shared observability feed on network. */}
      {settings && <Network360ObservabilityCard />}
    </div>
  );
}

// Load on first visit and preserve edits while moving between tabs.
function NetworkPanel({ value, active, children }: { value: string; active: string; children: React.ReactNode }) {
  const [visited, setVisited] = useState(value === active);
  useEffect(() => {
    if (value === active) setVisited(true);
  }, [value, active]);
  return (
    <TabsContent value={value} forceMount className="data-[state=inactive]:hidden">
      {(visited || value === active) && children}
    </TabsContent>
  );
}

function NetworkSettings() {
  const { t } = useLanguage();
  const { toast } = useToast();

  const [compareA, setCompareA] = useState<number | null>(null);
  const [compareB, setCompareB] = useState<number | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<SubscriptionSnapshot | null>(null);

  const servicesQuery = useQuery<NetworkServices>({
    queryKey: ["/api/v1/me/network/services"],
  });

  const subscriptionId = servicesQuery.data?.subscription?.id ?? null;

  const snapshotsQuery = useQuery<SubscriptionSnapshot[]>({
    queryKey: ["/api/v1/me/subscriptions", subscriptionId, "snapshots"],
    queryFn: async () => {
      const res = await fetch(
        `/api/v1/me/subscriptions/${subscriptionId}/network-snapshots`,
        { credentials: "include" },
      );
      if (!res.ok) return [];
      return res.json();
    },
    enabled: subscriptionId != null,
  });

  const snapshots = snapshotsQuery.data ?? [];

  const rollbackMutation = useMutation({
    mutationFn: async (snapshotId: number) =>
      apiRequest(
        "POST",
        `/api/v1/me/subscriptions/${subscriptionId}/snapshots/${snapshotId}/restore`,
      ),
    onSuccess: async () => {
      toast({ title: t("subscriber.network.history.rollbackSuccess") });
      setRollbackTarget(null);
      await queryClient.invalidateQueries({
        queryKey: ["/api/v1/me/subscriptions", subscriptionId, "snapshots"],
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/network/services"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
    },
    onError: (err: any) => {
      toast({
        title: t("common.error"),
        description: err?.message || "",
        variant: "destructive",
      });
    },
  });

  const diff = useMemo(() => {
    if (compareA == null || compareB == null || compareA === compareB) return null;
    const a = snapshots.find((s) => s.id === compareA);
    const b = snapshots.find((s) => s.id === compareB);
    if (!a || !b) return null;
    const da = (a.snapshotData ?? {}) as Record<string, unknown>;
    const db = (b.snapshotData ?? {}) as Record<string, unknown>;
    const keys = Array.from(new Set([...Object.keys(da), ...Object.keys(db)]))
      .filter((k) => !DIFF_EXCLUDE.has(k))
      .sort();
    const rows = keys
      .filter((k) => JSON.stringify(da[k] ?? null) !== JSON.stringify(db[k] ?? null))
      .map((k) => ({ field: k, a: da[k], b: db[k] }));
    return { a, b, rows };
  }, [compareA, compareB, snapshots]);

  function formatServiceValue(s: ServiceItem): string {
    if (s.unlimited) return t("subscriber.network.svc.unlimited");
    if (s.key === "data" && s.amount != null) return `${s.amount} ${s.unit || "GB"}`;
    if (s.key === "voice" && s.minutes != null)
      return `${s.minutes} ${t("subscriber.network.svc.minutes")}`;
    if (s.key === "sms" && s.count != null)
      return `${s.count} ${t("subscriber.network.svc.texts")}`;
    return "";
  }

  return (
    <>
      <div className="space-y-6">
        <CommunicationsSettings />
        <ConnectivityEventTiles alwaysShowEmpty />

        {/* Tester-only network beta. Its own role gate prevents ordinary users
            from rendering the card or querying the dedicated endpoint. */}
        <TesterNetworkBeta />

        {/* 3 — Network coverage & quality */}
        <section>
          <NetworkCoverageOverview subscriberMode />
        </section>

        {/* 4 — Satellite coverage (locked preset) */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-indigo-500 to-violet-600 rounded-lg">
                <Satellite className="h-5 w-5 text-white" />
              </div>
              <div>
                <CardTitle className="text-lg">
                  {t("subscriber.network.satellite.title")}
                </CardTitle>
                <CardDescription>
                  {t("subscriber.network.satellite.subtitle")}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <SatelliteOrbitMap satellites={SATELLITE_USAGE_MOCK.topSatellites} lockedPreset />
          </CardContent>
        </Card>

        {/* 5 — Your network services */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-emerald-500 to-green-600 rounded-lg">
                <SignalHigh className="h-5 w-5 text-white" />
              </div>
              <div>
                <CardTitle className="text-lg flex items-center gap-1.5">
                  {t("subscriber.network.services.title")}
                  <MetricInfo metricId="me-network-services" />
                </CardTitle>
                <CardDescription>
                  {t("subscriber.network.services.subtitle")}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {servicesQuery.isLoading ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-lg" />
                ))}
              </div>
            ) : servicesQuery.isError ? (
              <div role="alert" data-testid="network-services-error" className="space-y-3">
                <p className="text-sm text-destructive">
                  Could not load your network services. This does not mean your services are unavailable.
                </p>
                <Button variant="outline" disabled={servicesQuery.isFetching}
                  onClick={() => void servicesQuery.refetch()} data-testid="retry-network-services">
                  {servicesQuery.isFetching ? "Retrying…" : "Try again"}
                </Button>
              </div>
            ) : !servicesQuery.data?.hasSubscription ? (
              <p className="text-sm text-muted-foreground">
                {t("subscriber.network.services.none")}
              </p>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  {servicesQuery.data.subscription?.planName && (
                    <span>
                      {t("subscriber.network.services.plan")}:{" "}
                      <span className="font-medium text-foreground">
                        {servicesQuery.data.subscription.planName}
                      </span>
                    </span>
                  )}
                  {servicesQuery.data.provisioning && (
                    <>
                      <span>
                        {t("subscriber.network.services.serviceStatus")}:{" "}
                        <span className="font-medium text-foreground">
                          {statusLabel(t, servicesQuery.data.provisioning.serviceStatus)}
                        </span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        {t("subscriber.network.services.lineStatus")}:{" "}
                        <Badge
                          variant="outline"
                          className={
                            servicesQuery.data.provisioning.lineStatus === "provisioned"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : servicesQuery.data.provisioning.lineStatus === "failed"
                                ? "border-red-200 bg-red-50 text-red-700"
                                : "border-amber-200 bg-amber-50 text-amber-700"
                          }
                          data-testid="line-status"
                        >
                          {statusLabel(t, servicesQuery.data.provisioning.lineStatus)}
                        </Badge>
                      </span>
                    </>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {servicesQuery.data.services.map((s) => {
                    const Icon = SERVICE_ICONS[s.key] || Wifi;
                    const value = formatServiceValue(s);
                    return (
                      <div
                        key={s.key}
                        className="flex items-center justify-between gap-3 rounded-lg border p-3"
                        data-testid={`service-${s.key}`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              s.provisioned ? "text-emerald-600" : "text-muted-foreground"
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-sm font-medium truncate">
                              {t(`subscriber.network.svc.${s.key}`)}
                            </div>
                            {s.provisioned && value && (
                              <div className="text-xs text-muted-foreground">{value}</div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {s.key === "advancedRouting" ? (
                            <Badge
                              variant="outline"
                              className={
                                s.provisioned
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "text-muted-foreground"
                              }
                              data-testid="badge-advanced-routing"
                            >
                              {s.provisioned
                                ? t("subscriber.network.services.on")
                                : "Not verified"}
                            </Badge>
                          ) : s.provisioned ? (
                            <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">
                              <Check className="h-3 w-3 mr-1" />
                              {t("subscriber.network.services.provisioned")}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-muted-foreground">
                              <X className="h-3 w-3 mr-1" />
                              {t("subscriber.network.services.notProvisioned")}
                            </Badge>
                          )}
                          {s.key === "advancedRouting" && (
                            <Link href="/me/advanced-routing">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                title={t("subscriber.network.services.configure")}
                                data-testid="button-configure-advanced-routing"
                              >
                                <Settings2 className="h-4 w-4" />
                              </Button>
                            </Link>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* 6 — Network 360: programmable connectivity (Task #548) */}
        <Network360ConnectivityCard />

        {/* 7 — Networks by country (steering config × live carrier status) */}
        <Network360CarriersCard />

        {/* 9 — Change history (compare + roll back) */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-amber-500 to-orange-600 rounded-lg">
                <History className="h-5 w-5 text-white" />
              </div>
              <div>
                <CardTitle className="text-lg flex items-center gap-1.5">
                  {t("subscriber.network.history.title")}
                  <MetricInfo metricId="me-network-history" />
                </CardTitle>
                <CardDescription>
                  {t("subscriber.network.history.subtitle")}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {snapshotsQuery.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-14 w-full rounded-lg" />
                ))}
              </div>
            ) : snapshots.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("subscriber.network.history.empty")}
              </p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {t("subscriber.network.history.selectTwo")}
                </p>
                <div className="space-y-2">
                  {snapshots.map((snap) => {
                    const isA = compareA === snap.id;
                    const isB = compareB === snap.id;
                    return (
                      <div
                        key={snap.id}
                        className="flex items-center justify-between gap-3 rounded-lg border p-3"
                        data-testid={`snapshot-${snap.id}`}
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{snap.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {snap.createdAt
                              ? new Date(snap.createdAt).toLocaleString()
                              : ""}
                            {snap.description ? ` · ${snap.description}` : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            size="sm"
                            variant={isA ? "default" : "outline"}
                            className="h-7 text-xs px-2"
                            onClick={() => setCompareA(isA ? null : snap.id)}
                            data-testid={`select-a-${snap.id}`}
                          >
                            A
                          </Button>
                          <Button
                            size="sm"
                            variant={isB ? "default" : "outline"}
                            className="h-7 text-xs px-2"
                            onClick={() => setCompareB(isB ? null : snap.id)}
                            data-testid={`select-b-${snap.id}`}
                          >
                            B
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs gap-1 text-amber-700"
                            onClick={() => setRollbackTarget(snap)}
                            data-testid={`rollback-${snap.id}`}
                          >
                            <RotateCcw className="h-3 w-3" />
                            {t("subscriber.network.history.rollback")}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {compareA != null && compareB != null && compareA !== compareB && diff && (
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <div className="mb-2 text-sm font-medium">
                      {t("subscriber.network.history.changes")}
                    </div>
                    {diff.rows.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {t("subscriber.network.history.noChanges")}
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-left text-muted-foreground">
                              <th className="py-1 pr-3 font-medium">
                                {t("subscriber.network.history.field")}
                              </th>
                              <th className="py-1 pr-3 font-medium truncate">{diff.a.name}</th>
                              <th className="py-1 font-medium truncate">{diff.b.name}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {diff.rows.map((r) => (
                              <tr key={r.field} className="border-t">
                                <td className="py-1.5 pr-3 font-medium">
                                  {prettyField(r.field)}
                                </td>
                                <td className="py-1.5 pr-3 text-muted-foreground">
                                  {prettyValue(r.a)}
                                </td>
                                <td className="py-1.5 text-foreground">{prettyValue(r.b)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Roll-back confirmation */}
      <Dialog
        open={rollbackTarget != null}
        onOpenChange={(open) => !open && setRollbackTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("subscriber.network.history.rollbackConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("subscriber.network.history.rollbackConfirmBody")}
              {rollbackTarget ? ` "${rollbackTarget.name}".` : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRollbackTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => rollbackTarget && rollbackMutation.mutate(rollbackTarget.id)}
              disabled={rollbackMutation.isPending}
              data-testid="confirm-rollback"
            >
              {rollbackMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              {t("subscriber.network.history.rollback")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
