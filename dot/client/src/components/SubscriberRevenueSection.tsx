import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Users,
  UserPlus,
  UserMinus,
  TrendingUp,
  Layers,
  Puzzle,
  DollarSign,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip as RechartsTooltip,
  CartesianGrid,
  Legend,
} from "recharts";

export type SubscriberRevenuePeriod = "1h" | "6h" | "12h" | "24h" | "48h" | "7d" | "30d";

interface KpiCard {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null;
}

interface SubscriberAnalyticsResponse {
  demo?: boolean;
  period: SubscriberRevenuePeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  grossAdds: KpiCard;
  churn: KpiCard & { cancellations: number; portOuts: number; ratePct: number };
  netAdds: KpiCard;
  activeBase: {
    total: number;
    basePlans: number;
    boosters: number;
    addOnUsers: number;
    attachRatePct: number;
  };
  churnCohorts: Array<{ cohort: string; started: number; churned: number; churnRatePct: number; stillActive: number }>;
  serviceProfiles: Array<{ name: string; category: string; activeSubscribers: number; sharePct: number }>;
  addOns: Array<{ title: string; category: string; accepted: number; cancelled: number }>;
  recentActivity: Array<{
    at: string;
    user: string;
    email: string;
    action: "added" | "cancelled";
    item: string;
    kind: "base" | "booster" | "addon";
  }>;
  arpu: {
    current: number;
    previous: number;
    delta: number;
    deltaPct: number | null;
    mrr: number;
    trend: Array<{ start: string; end: string; arpu: number; mrr: number; active: number }>;
    cohorts: Array<{ cohort: string; activeSubscribers: number; arpu: number }>;
    byBrand: Array<{ brandId: string; brand: string; activeSubscribers: number; mrr: number; arpu: number }>;
  };
}

const periodLabel = (p: SubscriberRevenuePeriod) =>
  p === "1h" ? "hour" :
  p === "6h" ? "6 hours" :
  p === "12h" ? "12 hours" :
  p === "24h" ? "24 hours" :
  p === "48h" ? "48 hours" :
  p === "7d" ? "7 days" : "30 days";

function DeltaBadge({ card, invert = false }: { card: KpiCard; invert?: boolean }) {
  const up = card.delta > 0;
  const flat = card.delta === 0;
  const good = flat ? null : invert ? !up : up;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-xs font-medium ${
        flat ? "text-muted-foreground" : good ? "text-green-600" : "text-red-600"
      }`}
    >
      {flat ? <Minus className="h-3 w-3" /> : up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
      {card.deltaPct !== null ? `${card.deltaPct > 0 ? "+" : ""}${card.deltaPct}%` : `${card.delta > 0 ? "+" : ""}${card.delta}`}
    </span>
  );
}

function fmtTime(iso: string, period: SubscriberRevenuePeriod): string {
  const d = new Date(iso);
  if (period === "7d" || period === "30d") {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function stripOxioBrandName(label: string, fallback = "Plan"): string {
  const cleaned = String(label ?? "")
    .replace(/\boxio(?:'s|’s)?\b[\s]*[-–—:|/]?[\s]*/gi, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-–—:|/]+|[\s\-–—:|/]+$/g, "")
    .trim();
  return cleaned || fallback;
}

interface SubscriberRevenueSectionProps {
  period: SubscriberRevenuePeriod;
  brandId: string;
  onBrandChange: (brandId: string) => void;
  isLive?: boolean;
}

export function SubscriberRevenueSection({
  period,
  brandId,
  onBrandChange,
  isLive = false,
}: SubscriberRevenueSectionProps) {
  const { data: brandsList = [] } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["/api/admin/brands"],
  });

  const { data, isLoading } = useQuery<SubscriberAnalyticsResponse>({
    queryKey: ["/api/admin/subscriber-analytics", period, brandId],
    queryFn: async () => {
      const params = new URLSearchParams({ period });
      if (brandId && brandId !== "all") params.set("brandId", brandId);
      const res = await fetch(`/api/admin/subscriber-analytics?${params.toString()}`);
      if (!res.ok) throw new Error("Failed to load subscriber analytics");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const isDemo = !!data?.demo;

  return (
    <Card data-testid="card-subscriber-revenue" className="overflow-hidden">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            <Users className="h-5 w-5 shrink-0" />
            Subscribers &amp; Revenues
            {isDemo && (
              <span
                className="rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
                title="Sample data shown until real subscriptions exist"
                data-testid="badge-subscriber-revenue-demo"
              >
                Demo data
              </span>
            )}
          </CardTitle>
          <CardDescription>
            Growth, churn, and ARPU for the last {periodLabel(period)} vs the previous {periodLabel(period)}
          </CardDescription>
        </div>
        <Select value={brandId} onValueChange={onBrandChange}>
          <SelectTrigger className="w-full sm:w-[200px]" data-testid="select-subrev-brand">
            <SelectValue placeholder="All brands" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All brands</SelectItem>
            {brandsList.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="space-y-6 min-w-0">
        {isLoading || !data ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full" />
            ))}
          </div>
        ) : (
          <>
            {/* KPI cards */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-gross-adds">
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="flex items-center gap-1.5 min-w-0 truncate"><UserPlus className="h-4 w-4 shrink-0" /> Gross adds</span>
                  <DeltaBadge card={data.grossAdds} />
                </div>
                <div className="mt-1 text-2xl font-bold">{data.grossAdds.current.toLocaleString()}</div>
                <p className="text-xs text-muted-foreground">prev {data.grossAdds.previous.toLocaleString()}</p>
              </div>
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-churn">
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="flex items-center gap-1.5 min-w-0 truncate"><UserMinus className="h-4 w-4 shrink-0" /> Churn</span>
                  <DeltaBadge card={data.churn} invert />
                </div>
                <div className="mt-1 text-2xl font-bold">{data.churn.current.toLocaleString()}</div>
                <p className="text-xs text-muted-foreground">
                  {data.churn.cancellations} cancels + {data.churn.portOuts} port-outs · {data.churn.ratePct}% rate
                </p>
              </div>
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-net-adds">
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="flex items-center gap-1.5 min-w-0 truncate"><TrendingUp className="h-4 w-4 shrink-0" /> Net adds</span>
                  <DeltaBadge card={data.netAdds} />
                </div>
                <div className={`mt-1 text-2xl font-bold ${data.netAdds.current < 0 ? "text-red-600" : ""}`}>
                  {data.netAdds.current > 0 ? "+" : ""}{data.netAdds.current.toLocaleString()}
                </div>
                <p className="text-xs text-muted-foreground">prev {data.netAdds.previous.toLocaleString()}</p>
              </div>
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-arpu">
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="flex items-center gap-1.5 min-w-0 truncate"><DollarSign className="h-4 w-4 shrink-0" /> ARPU</span>
                  <DeltaBadge card={{ current: data.arpu.current, previous: data.arpu.previous, delta: data.arpu.delta, deltaPct: data.arpu.deltaPct }} />
                </div>
                <div className="mt-1 text-2xl font-bold">${data.arpu.current.toLocaleString()}</div>
                <p className="text-xs text-muted-foreground">MRR ${data.arpu.mrr.toLocaleString()}</p>
              </div>
            </div>

            {/* Active base breakdown */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-active-base">
                <h4 className="flex items-center gap-1.5 text-sm font-medium mb-3">
                  <Layers className="h-4 w-4 shrink-0" /> Active base breakdown
                </h4>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="min-w-0">
                    <div className="text-xl font-bold">{data.activeBase.total.toLocaleString()}</div>
                    <p className="text-xs text-muted-foreground">Active subs</p>
                  </div>
                  <div className="min-w-0">
                    <div className="text-xl font-bold">{data.activeBase.basePlans.toLocaleString()}</div>
                    <p className="text-xs text-muted-foreground">Base plans</p>
                  </div>
                  <div className="min-w-0">
                    <div className="text-xl font-bold">{data.activeBase.boosters.toLocaleString()}</div>
                    <p className="text-xs text-muted-foreground">Boosters</p>
                  </div>
                  <div className="min-w-0">
                    <div className="text-xl font-bold">{data.activeBase.attachRatePct}%</div>
                    <p className="text-xs text-muted-foreground">{data.activeBase.addOnUsers.toLocaleString()} add-on users</p>
                  </div>
                </div>
                <h4 className="flex items-center gap-1.5 text-sm font-medium mt-5 mb-2">
                  <Puzzle className="h-4 w-4 shrink-0" /> Service-profile usage
                </h4>
                <div className="space-y-1.5">
                  {data.serviceProfiles.slice(0, 6).map((p) => (
                    <div key={p.name} className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{p.activeSubscribers.toLocaleString()}</span>
                      <div className="h-1.5 w-16 sm:w-24 shrink-0 rounded bg-muted overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: `${Math.min(100, p.sharePct)}%` }} />
                      </div>
                      <span className="w-10 shrink-0 text-right text-xs text-muted-foreground">{p.sharePct}%</span>
                    </div>
                  ))}
                  {data.serviceProfiles.length === 0 && (
                    <p className="text-xs text-muted-foreground">No active service profiles.</p>
                  )}
                </div>
              </div>

              {/* ARPU trend */}
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-arpu-trend">
                <h4 className="text-sm font-medium mb-3">ARPU &amp; active base trend</h4>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.arpu.trend.map((t) => ({ ...t, label: fmtTime(t.end, period) }))}>
                      <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis yAxisId="arpu" tick={{ fontSize: 11 }} width={44} tickFormatter={(v) => `$${v}`} />
                      <YAxis yAxisId="active" orientation="right" tick={{ fontSize: 11 }} width={44} />
                      <RechartsTooltip formatter={(value: any, name: any) => [name === "arpu" ? `$${value}` : value, name === "arpu" ? "ARPU" : name === "active" ? "Active" : "MRR"]} />
                      <Area yAxisId="active" type="monotone" dataKey="active" stroke="#94a3b8" fill="#94a3b8" fillOpacity={0.15} />
                      <Area yAxisId="arpu" type="monotone" dataKey="arpu" stroke="#2563eb" fill="#2563eb" fillOpacity={0.25} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Cohorts */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-churn-cohorts">
                <h4 className="text-sm font-medium mb-3">Churn cohorts by activation month</h4>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.churnCohorts}>
                      <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                      <XAxis dataKey="cohort" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={40} />
                      <RechartsTooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="stillActive" name="Still active" stackId="c" fill="#22c55e" />
                      <Bar dataKey="churned" name="Churned" stackId="c" fill="#ef4444" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {data.churnCohorts.map((c) => (
                    <span key={c.cohort} className="text-xs text-muted-foreground">
                      {c.cohort}: {c.churnRatePct}%
                    </span>
                  ))}
                </div>
              </div>

              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-arpu-brand">
                <h4 className="text-sm font-medium mb-3">ARPU by brand &amp; cohort</h4>
                <div className="space-y-1.5 mb-4">
                  {data.arpu.byBrand.slice(0, 5).map((b) => (
                    <div key={b.brandId} className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">{b.brand}</span>
                      <span className="shrink-0 text-xs text-muted-foreground whitespace-nowrap">{b.activeSubscribers.toLocaleString()} subs</span>
                      <Badge variant="secondary" className="shrink-0 text-xs">${b.arpu}</Badge>
                    </div>
                  ))}
                  {data.arpu.byBrand.length === 0 && (
                    <p className="text-xs text-muted-foreground">No branded subscriptions yet.</p>
                  )}
                </div>
                <div className="h-32">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.arpu.cohorts}>
                      <XAxis dataKey="cohort" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={40} tickFormatter={(v) => `$${v}`} />
                      <RechartsTooltip formatter={(value: any) => [`$${value}`, "Cohort ARPU"]} />
                      <Bar dataKey="arpu" name="Cohort ARPU" fill="#8b5cf6" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Add-ons + activity */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-addons">
                <h4 className="text-sm font-medium mb-3">Add-on &amp; offer usage</h4>
                <div className="space-y-2">
                  {data.addOns.map((a) => {
                    const title = stripOxioBrandName(a.title, "Offer");
                    return (
                      <div
                        key={a.title}
                        className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm sm:flex-nowrap"
                      >
                        <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant="outline" className="shrink-0 text-[10px]">{a.category}</Badge>
                          <span className="text-xs text-green-600 whitespace-nowrap">+{a.accepted}</span>
                          <span className="text-xs text-red-600 whitespace-nowrap">-{a.cancelled}</span>
                        </div>
                      </div>
                    );
                  })}
                  {data.addOns.length === 0 && (
                    <p className="text-xs text-muted-foreground">No add-on activity yet.</p>
                  )}
                </div>
              </div>

              <div className="min-w-0 overflow-hidden rounded-lg border p-4" data-testid="card-subrev-activity">
                <h4 className="text-sm font-medium mb-3">Recent add / cancel activity</h4>
                <div className="space-y-2 max-h-56 overflow-y-auto overflow-x-hidden pr-0.5">
                  {data.recentActivity.map((ev, i) => {
                    const item = stripOxioBrandName(ev.item, ev.kind === "addon" ? "Offer" : "Plan");
                    return (
                      <div
                        key={i}
                        className="flex min-w-0 flex-col gap-1 border-b border-border/50 pb-2 last:border-b-0 last:pb-0 text-sm sm:flex-row sm:items-center sm:gap-2 sm:border-b-0 sm:pb-0"
                        data-testid={`row-subrev-activity-${i}`}
                      >
                        <div className="flex min-w-0 items-center gap-2 sm:contents">
                          <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${ev.action === "added" ? "bg-green-500" : "bg-red-500"}`} />
                          <span className="min-w-0 truncate font-medium sm:max-w-[130px] sm:shrink-0" title={ev.user || ev.email}>
                            {ev.user || ev.email}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">{ev.action}</span>
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground whitespace-nowrap sm:order-last sm:ml-0">
                            {fmtWhen(ev.at)}
                          </span>
                        </div>
                        <div className="flex min-w-0 items-center gap-2 pl-3.5 sm:contents">
                          <span className="min-w-0 flex-1 truncate text-xs" title={item}>{item}</span>
                          <Badge variant="outline" className="shrink-0 text-[10px]">{ev.kind}</Badge>
                        </div>
                      </div>
                    );
                  })}
                  {data.recentActivity.length === 0 && (
                    <p className="text-xs text-muted-foreground">No subscription activity yet.</p>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
