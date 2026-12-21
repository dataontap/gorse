import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { MetricInfo } from "@/components/metric-info";
import { GrowthKpisSection } from "@/components/GrowthKpisSection";
import {
  DollarSign,
  TrendingUp,
  Repeat,
  Smile,
  Activity as ActivityIcon,
  UserMinus,
  UserPlus,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
} from "lucide-react";
export type BusinessKpiPeriod = "1h" | "6h" | "12h" | "24h" | "48h" | "7d" | "30d";

interface BusinessKpiCard {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null;
}
interface BusinessKpiSeriesBucket {
  start: string;
  end: string;
  mrr: number;
  churn: number;
  churnRate: number;
  planChanges: number;
  arpu: number;
  csat: number | null;
  nps: number | null;
}
interface BusinessKpisResponse {
  demo?: boolean;
  period: BusinessKpiPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  series: BusinessKpiSeriesBucket[];
  mrr: BusinessKpiCard & { currency: string };
  churn: BusinessKpiCard & { rate: number; previousRate: number };
  planChanges: BusinessKpiCard & { upgrades: number; downgrades: number; net: number };
  arpu: BusinessKpiCard & { activeSubscribers: number };
  csat: BusinessKpiCard & { responseCount: number; previousResponseCount: number };
  nps: BusinessKpiCard & {
    promoters: number;
    passives: number;
    detractors: number;
    responseCount: number;
    previousResponseCount: number;
  };
  grossAdditions: BusinessKpiCard;
  netAdditions: BusinessKpiCard;
}

const periodLabel = (p: BusinessKpiPeriod) =>
  p === "1h" ? "hour" :
  p === "6h" ? "6 hours" :
  p === "12h" ? "12 hours" :
  p === "24h" ? "24 hours" :
  p === "48h" ? "48 hours" :
  p === "7d" ? "7 days" : "30 days";

interface BusinessKpisSectionProps {
  period: BusinessKpiPeriod;
  onPeriodChange: (period: BusinessKpiPeriod) => void;
  brandId: string;
  onBrandChange: (brandId: string) => void;
  showPeriodSelector?: boolean;
  isLive?: boolean;
  onLiveChange?: (isLive: boolean) => void;
}

export function BusinessKpisSection({
  period,
  onPeriodChange,
  brandId,
  onBrandChange,
  showPeriodSelector = false,
  isLive = false,
  onLiveChange,
}: BusinessKpisSectionProps) {
  const { data: brandsList = [] } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["/api/admin/brands"],
  });

  const { data: kpis } = useQuery<BusinessKpisResponse>({
    queryKey: ["/api/admin/business-kpis", period, brandId],
    queryFn: async () => {
      const params = new URLSearchParams({ period });
      if (brandId && brandId !== "all") params.set("brandId", brandId);
      const res = await fetch(`/api/admin/business-kpis?${params.toString()}`);
      if (!res.ok) throw new Error("Failed to load business KPIs");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const zeroCard = { current: 0, previous: 0, delta: 0, deltaPct: null as number | null };
  const display: BusinessKpisResponse = kpis ?? {
    period,
    brandId: brandId && brandId !== "all" ? brandId : null,
    window: { start: "", end: "", previousStart: "", previousEnd: "" },
    series: [],
    mrr: { ...zeroCard, currency: "USD" },
    churn: { ...zeroCard, rate: 0, previousRate: 0 },
    planChanges: { ...zeroCard, upgrades: 0, downgrades: 0, net: 0 },
    arpu: { ...zeroCard, activeSubscribers: 0 },
    csat: { ...zeroCard, responseCount: 0, previousResponseCount: 0 },
    nps: { ...zeroCard, promoters: 0, passives: 0, detractors: 0, responseCount: 0, previousResponseCount: 0 },
    grossAdditions: { ...zeroCard },
    netAdditions: { ...zeroCard },
  };
  const isDemo = !!display.demo;

  return (
      <Card data-testid="card-business-kpis">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <DollarSign className="h-5 w-5" />
              Business KPIs
              {isDemo && (
                <span
                  className="rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
                  title="Sample data shown until live billing feeds are connected"
                  data-testid="badge-business-kpis-demo"
                >
                  Demo data
                </span>
              )}
            </CardTitle>
            <CardDescription>
              Snapshot for the last {periodLabel(period)} vs the previous {periodLabel(period)}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showPeriodSelector && (
              <div className="flex items-center gap-1 bg-background dark:bg-muted rounded-lg p-1 border">
                {(["1h", "6h", "12h", "24h", "48h", "7d", "30d"] as const).map((p) => (
                  <Button
                    key={p}
                    variant={!isLive && period === p ? "default" : "ghost"}
                    size="sm"
                    onClick={() => onPeriodChange(p)}
                    className="text-xs"
                    data-testid={`button-kpi-period-${p}`}
                  >
                    {p === "1h" ? "1H" :
                     p === "6h" ? "6H" :
                     p === "12h" ? "12H" :
                     p === "24h" ? "24H" :
                     p === "48h" ? "48H" :
                     p === "7d" ? "7D" : "30D"}
                  </Button>
                ))}
                {onLiveChange && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onLiveChange(!isLive)}
                    data-testid="button-kpi-period-live"
                    className={`text-xs flex items-center gap-1.5 ${isLive ? "bg-green-600 hover:bg-green-700 text-white" : ""}`}
                  >
                    <span className="relative flex h-2 w-2">
                      {isLive && (
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-300 opacity-75"></span>
                      )}
                      <span className={`relative inline-flex rounded-full h-2 w-2 ${isLive ? "bg-green-300" : "bg-green-500"}`}></span>
                    </span>
                    LIVE
                  </Button>
                )}
              </div>
            )}
            <Select value={brandId} onValueChange={onBrandChange}>
              <SelectTrigger className="w-[200px]" data-testid="select-kpi-brand">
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
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <KpiCard
              title="MRR"
              metricId="business-mrr"
              isDemo={isDemo}
              icon={<DollarSign className="h-4 w-4 text-muted-foreground" />}
              value={`$${formatNumber(display.mrr.current)}`}
              previousLabel={`Prev: $${formatNumber(display.mrr.previous)}`}
              delta={display.mrr.delta}
              deltaPct={display.mrr.deltaPct}
              series={display.series.map((b) => b.mrr)}
              testId="kpi-mrr"
            />
            <KpiCard
              title="Churn"
              metricId="business-churn"
              isDemo={isDemo}
              icon={<UserMinus className="h-4 w-4 text-muted-foreground" />}
              value={`${display.churn.current} (${display.churn.rate}%)`}
              previousLabel={`Prev: ${display.churn.previous} (${display.churn.previousRate}%)`}
              delta={display.churn.delta}
              deltaPct={display.churn.deltaPct}
              series={display.series.map((b) => b.churnRate)}
              invertColors
              testId="kpi-churn"
            />
            <KpiCard
              title="Rate Plan Changes"
              metricId="business-plan-changes"
              isDemo={isDemo}
              icon={<Repeat className="h-4 w-4 text-muted-foreground" />}
              value={`${display.planChanges.current}`}
              previousLabel={`Prev: ${display.planChanges.previous} • Net ${display.planChanges.net >= 0 ? "+" : ""}${display.planChanges.net}`}
              delta={display.planChanges.delta}
              deltaPct={display.planChanges.deltaPct}
              series={display.series.map((b) => b.planChanges)}
              testId="kpi-plan-changes"
            />
            <KpiCard
              title="ARPU"
              metricId="business-arpu"
              isDemo={isDemo}
              icon={<TrendingUp className="h-4 w-4 text-muted-foreground" />}
              value={`$${formatNumber(display.arpu.current)}`}
              previousLabel={`Prev: $${formatNumber(display.arpu.previous)}`}
              delta={display.arpu.delta}
              deltaPct={display.arpu.deltaPct}
              series={display.series.map((b) => b.arpu)}
              testId="kpi-arpu"
            />
            <KpiCard
              title="CSAT"
              metricId="business-csat"
              isDemo={isDemo}
              icon={<Smile className="h-4 w-4 text-muted-foreground" />}
              value={`${display.csat.current}`}
              previousLabel={`Prev: ${display.csat.previous} (${display.csat.responseCount} resp.)`}
              delta={display.csat.delta}
              deltaPct={display.csat.deltaPct}
              series={display.series.map((b) => b.csat)}
              testId="kpi-csat"
            />
            <KpiCard
              title="NPS"
              metricId="business-nps"
              isDemo={isDemo}
              icon={<ActivityIcon className="h-4 w-4 text-muted-foreground" />}
              value={`${display.nps.current}`}
              previousLabel={`Prev: ${display.nps.previous} (${display.nps.responseCount} resp.)`}
              delta={display.nps.delta}
              deltaPct={display.nps.deltaPct}
              series={display.series.map((b) => b.nps)}
              testId="kpi-nps"
            />
          </div>

          <div className="mt-6">
            <div className="mb-3 flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-muted-foreground" />
              <h3 className="text-sm font-semibold">Sales</h3>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <KpiCard
                title="Gross Additions"
                metricId="business-gross-additions"
                isDemo={isDemo}
                icon={<UserPlus className="h-4 w-4 text-muted-foreground" />}
                value={`${formatNumber(display.grossAdditions.current)}`}
                previousLabel={`Prev: ${formatNumber(display.grossAdditions.previous)}`}
                delta={display.grossAdditions.delta}
                deltaPct={display.grossAdditions.deltaPct}
                testId="kpi-gross-additions"
              />
              <KpiCard
                title="Churn"
                metricId="business-sales-churn"
                isDemo={isDemo}
                icon={<UserMinus className="h-4 w-4 text-muted-foreground" />}
                value={`${formatNumber(display.churn.current)}`}
                previousLabel={`Prev: ${formatNumber(display.churn.previous)}`}
                delta={display.churn.delta}
                deltaPct={display.churn.deltaPct}
                series={display.series.map((b) => b.churn)}
                invertColors
                testId="kpi-sales-churn"
              />
              <KpiCard
                title="Net Additions"
                metricId="business-net-additions"
                isDemo={isDemo}
                icon={<TrendingUp className="h-4 w-4 text-muted-foreground" />}
                value={`${display.netAdditions.current >= 0 ? "+" : ""}${formatNumber(display.netAdditions.current)}`}
                previousLabel={`Prev: ${display.netAdditions.previous >= 0 ? "+" : ""}${formatNumber(display.netAdditions.previous)}`}
                delta={display.netAdditions.delta}
                deltaPct={display.netAdditions.deltaPct}
                testId="kpi-net-additions"
              />
            </div>
          </div>

          <div className="mt-6">
            <GrowthKpisSection period={period} isLive={isLive} />
          </div>

          <ArpuTrendChart
            series={display.series}
            currency={display.mrr.currency}
            isDemo={isDemo}
          />
        </CardContent>
      </Card>
  );
}

function ArpuTrendChart({ series, currency, isDemo }: { series: BusinessKpiSeriesBucket[]; currency: string; isDemo?: boolean }) {
  const points = series
    .map((b) => ({ label: b.start, value: b.arpu }))
    .filter((p) => isFinite(p.value));
  if (points.length < 2) return null;

  const width = 600;
  const height = 140;
  const padX = 8;
  const padY = 12;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const step = (width - padX * 2) / (points.length - 1);
  const coords = points.map((p, i) => ({
    x: padX + i * step,
    y: padY + (height - padY * 2) * (1 - (p.value - min) / range),
  }));
  const line = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ");
  const area = `${line} L${coords[coords.length - 1].x.toFixed(1)} ${height - padY} L${coords[0].x.toFixed(1)} ${height - padY} Z`;
  const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
  };

  return (
    <div className="mt-6" data-testid="chart-arpu-trend">
      <div className="mb-3 flex items-center gap-2">
        <TrendingUp className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">ARPU Trend</h3>
        <MetricInfo metricId="business-arpu-trend" isDemo={isDemo} />
        <span className="text-xs text-muted-foreground">
          Avg revenue per user ({currency}) across the window
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-36 w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label={`ARPU trend across ${points.length} buckets`}
      >
        <path d={area} fill="rgb(59 130 246 / 0.12)" stroke="none" />
        <path d={line} fill="none" stroke="rgb(37 99 235)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
        <span>{fmtDate(points[0].label)}</span>
        <span>{fmtDate(points[Math.floor(points.length / 2)].label)}</span>
        <span>{fmtDate(points[points.length - 1].label)}</span>
      </div>
    </div>
  );
}

function formatNumber(n: number): string {
  if (!isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return n.toFixed(2);
}

interface KpiCardProps {
  title: string;
  metricId: string;
  isDemo?: boolean;
  icon: React.ReactNode;
  value: string;
  previousLabel: string;
  delta: number;
  deltaPct: number | null;
  series?: Array<number | null>;
  invertColors?: boolean;
  testId: string;
}

function Sparkline({ values, positive, testId }: { values: Array<number | null>; positive: boolean; testId: string }) {
  const cleaned = values.map((v) => (v == null || !isFinite(v) ? null : v));
  const numeric = cleaned.filter((v): v is number => v != null);
  if (numeric.length < 2) {
    return <div className="h-8" data-testid={`${testId}-sparkline-empty`} />;
  }
  const min = Math.min(...numeric);
  const max = Math.max(...numeric);
  const width = 100;
  const height = 28;
  const range = max - min || 1;
  const step = cleaned.length > 1 ? width / (cleaned.length - 1) : 0;
  const points: Array<{ x: number; y: number } | null> = cleaned.map((v, i) =>
    v == null ? null : { x: i * step, y: height - ((v - min) / range) * height },
  );
  let d = "";
  let penDown = false;
  for (const p of points) {
    if (p == null) {
      penDown = false;
      continue;
    }
    d += `${penDown ? "L" : "M"}${p.x.toFixed(2)} ${p.y.toFixed(2)} `;
    penDown = true;
  }
  const stroke = positive ? "rgb(22 163 74)" : "rgb(220 38 38)";
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mt-2 h-8 w-full"
      preserveAspectRatio="none"
      data-testid={`${testId}-sparkline`}
      role="img"
      aria-label={`${testId} trend across ${numeric.length} buckets`}
    >
      <path d={d.trim()} fill="none" stroke={stroke} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function KpiCard({ title, metricId, isDemo, icon, value, previousLabel, delta, deltaPct, series, invertColors, testId }: KpiCardProps) {
  const positive = invertColors ? delta < 0 : delta > 0;
  const color = delta === 0
    ? "text-muted-foreground"
    : positive
      ? "text-green-600 dark:text-green-400"
      : "text-red-600 dark:text-red-400";
  const Arrow = delta === 0 ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  const pctText = deltaPct === null ? "—" : `${deltaPct > 0 ? "+" : ""}${deltaPct}%`;

  return (
    <Card data-testid={`card-${testId}`}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-medium">{title}</CardTitle>
          <MetricInfo metricId={metricId} isDemo={isDemo} />
        </div>
        {icon}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold" data-testid={`text-${testId}-value`}>{value}</div>
        <div className="mt-1 flex items-center gap-2 text-xs">
          <span className={`flex items-center gap-1 ${color}`} data-testid={`text-${testId}-delta`}>
            <Arrow className="h-3 w-3" />
            {pctText}
          </span>
          <span className="text-muted-foreground">{previousLabel}</span>
        </div>
        {series && series.length > 0 && (
          <Sparkline values={series} positive={positive} testId={testId} />
        )}
      </CardContent>
    </Card>
  );
}
