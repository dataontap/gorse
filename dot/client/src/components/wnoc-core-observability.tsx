import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Layers as LayersIcon,
  Network,
  GitBranch,
  LineChart as LineChartIcon,
  Gauge,
  Brain,
  ArrowRight,
  Globe,
  Server,
  Radio,
  TrendingUp,
  ChevronRight,
} from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  ReferenceLine,
} from "recharts";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type ObservabilityStatus = "healthy" | "watch" | "degraded";

interface LayerEntity {
  key: string;
  name: string;
  code?: string;
  latencyMs: number;
  throughputGbps: number;
  packetLossPct: number;
  successRatePct: number;
  status: ObservabilityStatus;
  meta?: string;
}

interface LayerCard {
  key: string;
  title: string;
  description: string;
  entities: LayerEntity[];
  summary: string;
}

interface MatrixRow {
  key: string;
  node: string;
  serviceRelation: string;
  dashboardMinimums: string;
  linkedProtocols: string[];
  latencyMs: number;
  packetLossPct: number;
  successRatePct: number;
  status: ObservabilityStatus;
}

interface RcaMarker {
  t: number;
  label: string;
  level: string;
  protocol: string;
}

interface CapacityRow {
  key: string;
  label: string;
  unit: string;
  baseline: number;
  forecast: number;
  actual: number;
  diverged: boolean;
}

interface SynthesisOutput {
  key: string;
  title: string;
  subtitle: string;
  summary: string;
}

interface CoreObservability {
  timeRange: string;
  generatedAt: string;
  demoFallback?: boolean;
  layers: LayerCard[];
  matrix: MatrixRow[];
  rca: {
    protocols: string[];
    series: Array<Record<string, number>>;
    markers: RcaMarker[];
    hint: { summary: string; nextCheck: string };
  };
  capacity: {
    changeLabel: string;
    rows: CapacityRow[];
    keyInsight: string;
  };
  synthesis: {
    layers: Array<{ key: string; title: string }>;
    engineLabel: string;
    outputs: SynthesisOutput[];
    caption: string;
  };
}

interface EntityHistoryPoint {
  ts: number;
  label: string;
  latencyMs: number;
  throughputGbps: number;
  packetLossPct: number;
  successRatePct: number;
  status: ObservabilityStatus;
}

interface EntityHistory {
  entity: {
    key: string;
    name: string;
    code?: string;
    kind: "layer" | "matrix";
    layer: string;
    layerTitle: string;
    meta?: string;
  };
  timeRange: string;
  generatedAt: string;
  current: {
    latencyMs: number;
    throughputGbps: number;
    packetLossPct: number;
    successRatePct: number;
    status: ObservabilityStatus;
  };
  summary: {
    avgLatencyMs: number;
    minLatencyMs: number;
    maxLatencyMs: number;
    avgSuccessRatePct: number;
    avgPacketLossPct: number;
    maxPacketLossPct: number;
  };
  points: EntityHistoryPoint[];
}

interface SelectedEntity {
  key: string;
  name: string;
}

interface ScopeOption {
  id: string;
  name: string;
  email?: string;
  organizationId?: string | null;
}

interface ScopeOptions {
  organizations: ScopeOption[];
  brands: ScopeOption[];
  users: ScopeOption[];
}

interface Scope {
  organization?: string;
  brand?: string;
  user?: string;
}

const SCOPE_ALL = "__all__";

// Build the querystring fragment for the active scope (empty when Global).
function scopeParams(scope: Scope): string {
  const parts: string[] = [];
  if (scope.organization) parts.push(`organization=${encodeURIComponent(scope.organization)}`);
  if (scope.brand) parts.push(`brand=${encodeURIComponent(scope.brand)}`);
  if (scope.user) parts.push(`user=${encodeURIComponent(scope.user)}`);
  return parts.length ? `&${parts.join("&")}` : "";
}

// URL query-param keys used to persist the observability scope across reloads
// and to support deep-linking. Prefixed to avoid clashing with page-level params.
const SCOPE_QS_KEYS = {
  organization: "obsOrg",
  brand: "obsBrand",
  user: "obsUser",
} as const;

// Read the persisted scope from the current URL. Child selections (brand/user)
// require an organization to be present, so drop them otherwise.
function readScopeFromUrl(): Scope {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const organization = params.get(SCOPE_QS_KEYS.organization) ?? undefined;
  if (!organization) return {};
  const scope: Scope = { organization };
  const brand = params.get(SCOPE_QS_KEYS.brand);
  if (brand) scope.brand = brand;
  const user = params.get(SCOPE_QS_KEYS.user);
  if (user) scope.user = user;
  return scope;
}

// Mirror the active scope into the URL (replaceState so we don't add history
// entries or trigger a client-side navigation).
function writeScopeToUrl(scope: Scope): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const apply = (key: string, value?: string) => {
    if (value) params.set(key, value);
    else params.delete(key);
  };
  apply(SCOPE_QS_KEYS.organization, scope.organization);
  apply(SCOPE_QS_KEYS.brand, scope.brand);
  apply(SCOPE_QS_KEYS.user, scope.user);
  const qs = params.toString();
  const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", newUrl);
}

const RANGE_MAP: Record<string, string> = {
  "1": "1h",
  "6": "6h",
  "12": "12h",
  "24": "24h",
  "48": "48h",
  "168": "7d",
  "720": "30d",
};

const LAYER_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  global: Globe,
  country: Globe,
  pop: Network,
  service: Activity,
  node: Server,
  protocol: Radio,
};

function statusBadge(status: ObservabilityStatus) {
  switch (status) {
    case "healthy":
      return (
        <Badge className="bg-green-100 text-green-800 border-green-300">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Healthy
        </Badge>
      );
    case "watch":
      return (
        <Badge className="bg-amber-100 text-amber-800 border-amber-300">
          <Activity className="h-3 w-3 mr-1" /> Watch
        </Badge>
      );
    case "degraded":
      return (
        <Badge className="bg-red-100 text-red-800 border-red-300">
          <AlertTriangle className="h-3 w-3 mr-1" /> Degraded
        </Badge>
      );
  }
}

function statusDot(status: ObservabilityStatus) {
  const color =
    status === "healthy"
      ? "bg-green-500"
      : status === "watch"
        ? "bg-amber-500"
        : "bg-red-500";
  return (
    <span className="relative flex h-2.5 w-2.5">
      <span
        className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-60 ${color}`}
      />
      <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${color}`} />
    </span>
  );
}

const PROTOCOL_COLORS: Record<string, string> = {
  "GTP-C": "hsl(211, 90%, 55%)",
  Diameter: "hsl(38, 92%, 50%)",
  "S1-AP": "hsl(142, 71%, 45%)",
};

function LayerCards({
  layers,
  onSelect,
}: {
  layers: LayerCard[];
  onSelect: (entity: SelectedEntity) => void;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {layers.map((layer) => {
        const Icon = LAYER_ICONS[layer.key] ?? LayersIcon;
        const degraded = layer.entities.some((e) => e.status === "degraded");
        const watch = layer.entities.some((e) => e.status === "watch");
        const overall: ObservabilityStatus = degraded
          ? "degraded"
          : watch
            ? "watch"
            : "healthy";
        return (
          <Card key={layer.key} data-testid={`card-layer-${layer.key}`}>
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-cyan-600" />
                  <CardTitle className="text-base">{layer.title}</CardTitle>
                </div>
                {statusBadge(overall)}
              </div>
              <CardDescription className="text-xs">
                {layer.description} · {layer.summary}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {layer.entities.map((e) => (
                <button
                  type="button"
                  key={e.key ?? e.name}
                  onClick={() => onSelect({ key: e.key, name: e.name })}
                  className="w-full rounded-md border p-2.5 text-left transition-colors hover:border-cyan-400 hover:bg-cyan-50/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 dark:hover:bg-cyan-950/20"
                  data-testid={`entity-${layer.key}-${e.name}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{e.name}</span>
                    <div className="flex items-center gap-1.5">
                      {statusDot(e.status)}
                      <span className="text-xs capitalize text-muted-foreground">
                        {e.status}
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                    </div>
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <span>
                      Latency:{" "}
                      <span className="font-mono text-foreground">
                        {e.latencyMs} ms
                      </span>
                    </span>
                    <span>
                      Throughput:{" "}
                      <span className="font-mono text-foreground">
                        {e.throughputGbps} Gbps
                      </span>
                    </span>
                    <span>
                      Loss:{" "}
                      <span className="font-mono text-foreground">
                        {e.packetLossPct}%
                      </span>
                    </span>
                    <span>
                      Success:{" "}
                      <span className="font-mono text-foreground">
                        {e.successRatePct}%
                      </span>
                    </span>
                  </div>
                  {e.meta ? (
                    <div className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                      {e.meta}
                    </div>
                  ) : null}
                </button>
              ))}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function MatrixTable({
  rows,
  onSelect,
}: {
  rows: MatrixRow[];
  onSelect: (entity: SelectedEntity) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-muted-foreground py-6 text-center">
        No node-to-protocol mappings available.
      </div>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Node</TableHead>
          <TableHead>Service Relation</TableHead>
          <TableHead>Dashboard Minimums</TableHead>
          <TableHead>Linked Protocols</TableHead>
          <TableHead className="text-right">Health</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow
            key={row.node}
            onClick={() => onSelect({ key: row.key, name: row.node })}
            className="cursor-pointer"
            data-testid={`matrix-row-${row.node}`}
          >
            <TableCell>
              <span className="inline-flex items-center rounded-md bg-slate-700 px-2.5 py-1 text-xs font-semibold text-white">
                {row.node}
              </span>
            </TableCell>
            <TableCell className="text-sm">{row.serviceRelation}</TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {row.dashboardMinimums}
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap gap-1">
                {row.linkedProtocols.map((p) => (
                  <Badge key={p} variant="outline" className="text-xs">
                    {p}
                  </Badge>
                ))}
              </div>
            </TableCell>
            <TableCell>
              <div className="flex items-center justify-end gap-2">
                <span className="text-xs text-muted-foreground">
                  {row.successRatePct}%
                </span>
                {statusDot(row.status)}
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function RcaView({ rca }: { rca: CoreObservability["rca"] }) {
  return (
    <div className="space-y-4">
      <div className="h-[320px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rca.series}
            margin={{ top: 20, right: 24, left: 0, bottom: 8 }}
          >
            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
            <XAxis
              dataKey="t"
              tick={{ fontSize: 11 }}
              label={{ value: "Time window", position: "insideBottom", offset: -4, fontSize: 11 }}
            />
            <YAxis
              tick={{ fontSize: 11 }}
              label={{ value: "Alert count", angle: -90, position: "insideLeft", fontSize: 11 }}
            />
            <Tooltip />
            <Legend />
            {rca.markers.map((m) => (
              <ReferenceLine
                key={`${m.t}-${m.label}`}
                x={m.t}
                stroke="hsl(38, 92%, 50%)"
                strokeDasharray="4 4"
                label={{
                  value: m.level,
                  position: "top",
                  fontSize: 9,
                  fill: "hsl(38, 92%, 40%)",
                }}
              />
            ))}
            {rca.protocols.map((p) => (
              <Line
                key={p}
                type="monotone"
                dataKey={p}
                name={p}
                stroke={PROTOCOL_COLORS[p] ?? "hsl(211, 90%, 55%)"}
                strokeWidth={2}
                dot={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {rca.markers.map((m) => (
          <div
            key={`${m.t}-${m.level}`}
            className="rounded-md border-l-4 border-amber-400 bg-amber-50 p-2.5 dark:bg-amber-950/20"
          >
            <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
              {m.label}
            </div>
            <div className="text-[11px] text-muted-foreground">{m.level}</div>
          </div>
        ))}
      </div>

      <div className="flex items-start gap-3 rounded-md border-l-4 border-amber-500 bg-muted/50 p-4">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <div>
          <span className="font-semibold">RCA Hint: </span>
          <span>{rca.hint.summary}</span>{" "}
          <span className="text-muted-foreground">
            Next check: {rca.hint.nextCheck}
          </span>
        </div>
      </div>
    </div>
  );
}

function CapacityView({
  capacity,
}: {
  capacity: CoreObservability["capacity"];
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center text-sm font-semibold">
        <div>T-Minus (Baseline)</div>
        <div className="rounded-md border bg-muted px-3 py-1.5 text-xs">
          {capacity.changeLabel}
        </div>
        <div>T-Plus (Validation)</div>
      </div>

      <div className="space-y-3">
        {capacity.rows.map((row) => (
          <div
            key={row.key}
            className="grid grid-cols-[1fr_auto_1fr] items-center gap-2"
            data-testid={`capacity-row-${row.key}`}
          >
            <div className="rounded-md border p-3">
              <div className="text-xs text-muted-foreground">{row.label}</div>
              <div className="font-mono text-lg font-semibold">
                {row.baseline}
                {row.unit}
              </div>
              <div className="text-[11px] text-muted-foreground">Baseline</div>
            </div>

            <ArrowRight className="h-5 w-5 text-muted-foreground" />

            <div
              className={`rounded-md border p-3 ${
                row.diverged
                  ? "border-amber-400 bg-amber-50 dark:bg-amber-950/20"
                  : "border-green-300 bg-green-50 dark:bg-green-950/20"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {row.label}
                </span>
                {row.diverged ? (
                  <Badge className="bg-amber-100 text-amber-800 border-amber-300">
                    <AlertTriangle className="h-3 w-3 mr-1" /> Diverged
                  </Badge>
                ) : (
                  <Badge className="bg-green-100 text-green-800 border-green-300">
                    <CheckCircle2 className="h-3 w-3 mr-1" /> On track
                  </Badge>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-3">
                <span className="font-mono text-lg font-semibold">
                  {row.actual}
                  {row.unit}
                </span>
                <span className="text-xs text-muted-foreground">
                  actual vs{" "}
                  <span className="font-mono">
                    {row.forecast}
                    {row.unit}
                  </span>{" "}
                  forecast
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-md bg-muted/50 p-4 text-sm">
        <span className="font-semibold">Key Insight: </span>
        {capacity.keyInsight}
      </div>
    </div>
  );
}

function SynthesisView({
  synthesis,
}: {
  synthesis: CoreObservability["synthesis"];
}) {
  const outputIcons: Record<string, React.ComponentType<{ className?: string }>> = {
    baselines: LineChartIcon,
    anomaly: AlertTriangle,
    forecast: TrendingUp,
    rca: GitBranch,
  };
  return (
    <div className="space-y-4">
      <div className="grid items-center gap-4 lg:grid-cols-[1fr_auto_1.4fr]">
        {/* Layer inputs */}
        <div className="space-y-2">
          {synthesis.layers.map((l) => (
            <div
              key={l.key}
              className="rounded-md border bg-muted/40 px-3 py-2 text-sm font-medium"
            >
              {l.title}
            </div>
          ))}
        </div>

        {/* Engine */}
        <div className="flex flex-col items-center gap-2">
          <ArrowRight className="hidden h-5 w-5 text-cyan-500 lg:block" />
          <div className="flex flex-col items-center rounded-xl border-2 border-cyan-500/50 bg-cyan-50 p-4 text-center dark:bg-cyan-950/20">
            <Brain className="h-8 w-8 text-cyan-600" />
            <div className="mt-2 max-w-[140px] text-sm font-semibold">
              {synthesis.engineLabel}
            </div>
          </div>
          <ArrowRight className="hidden h-5 w-5 text-cyan-500 lg:block" />
        </div>

        {/* Outputs */}
        <div className="grid gap-2 sm:grid-cols-2">
          {synthesis.outputs.map((o) => {
            const Icon = outputIcons[o.key] ?? Gauge;
            return (
              <div
                key={o.key}
                className="rounded-md border p-3"
                data-testid={`synthesis-output-${o.key}`}
              >
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-cyan-600" />
                  <span className="text-sm font-semibold">{o.title}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {o.subtitle}
                </div>
                <div className="mt-1.5 text-xs">{o.summary}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-md bg-muted/50 p-4 text-center text-sm text-muted-foreground">
        {synthesis.caption}
      </div>
    </div>
  );
}

interface Props {
  timeRange: string;
  isLive?: boolean;
}

const RANGE_LABEL: Record<string, string> = {
  "1h": "last hour",
  "6h": "last 6 hours",
  "12h": "last 12 hours",
  "24h": "last 24 hours",
  "48h": "last 48 hours",
  "7d": "last 7 days",
  "30d": "last 30 days",
};

function MetricStat({
  label,
  value,
  unit,
}: {
  label: string;
  value: number | string;
  unit?: string;
}) {
  return (
    <div className="rounded-md border p-2.5">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="font-mono text-lg font-semibold">
        {value}
        {unit ? <span className="text-sm text-muted-foreground"> {unit}</span> : null}
      </div>
    </div>
  );
}

function EntityDetailSheet({
  entity,
  range,
  scope,
  isLive,
  onOpenChange,
}: {
  entity: SelectedEntity | null;
  range: string;
  scope: Scope;
  isLive: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, isLoading, error } = useQuery<EntityHistory>({
    queryKey: [
      "/api/wnoc/core-observability/entity",
      entity?.key,
      range,
      scope.organization ?? null,
      scope.brand ?? null,
      scope.user ?? null,
    ],
    enabled: !!entity,
    queryFn: async () => {
      const res = await fetch(
        `/api/wnoc/core-observability/entity/${encodeURIComponent(
          entity!.key,
        )}?range=${range}${scopeParams(scope)}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load entity detail");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  return (
    <Sheet open={!!entity} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full overflow-y-auto sm:max-w-xl"
        data-testid="sheet-entity-detail"
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {entity?.name ?? "Entity detail"}
            {data ? statusBadge(data.current.status) : null}
          </SheetTitle>
          <SheetDescription>
            {data
              ? `${data.entity.layerTitle} · metric history over the ${
                  RANGE_LABEL[range] ?? range
                }`
              : `Metric history over the ${RANGE_LABEL[range] ?? range}`}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-5">
          {isLoading ? (
            <div className="space-y-3" data-testid="entity-detail-loading">
              <div className="grid grid-cols-2 gap-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
              <Skeleton className="h-[240px] w-full" />
            </div>
          ) : error ? (
            <div
              className="flex items-center gap-2 py-6 text-sm text-red-600"
              data-testid="entity-detail-error"
            >
              <AlertTriangle className="h-4 w-4" /> Failed to load metric history
              for this entity.
            </div>
          ) : !data || data.points.length === 0 ? (
            <div
              className="py-6 text-center text-sm text-muted-foreground"
              data-testid="entity-detail-empty"
            >
              No metric history available for this time range.
            </div>
          ) : (
            <>
              {data.entity.meta ? (
                <div className="text-xs text-muted-foreground">
                  {data.entity.meta}
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <MetricStat
                  label="Latency (now)"
                  value={data.current.latencyMs}
                  unit="ms"
                />
                <MetricStat
                  label="Success (now)"
                  value={data.current.successRatePct}
                  unit="%"
                />
                <MetricStat
                  label="Packet loss (now)"
                  value={data.current.packetLossPct}
                  unit="%"
                />
                <MetricStat
                  label="Throughput (now)"
                  value={data.current.throughputGbps}
                  unit="Gbps"
                />
              </div>

              <div>
                <div className="mb-2 text-sm font-medium text-muted-foreground">
                  Latency over time (ms)
                </div>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={data.points}
                      margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                      <XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={24} />
                      <YAxis tick={{ fontSize: 10 }} width={36} />
                      <Tooltip />
                      <Line
                        type="monotone"
                        dataKey="latencyMs"
                        name="Latency (ms)"
                        stroke="hsl(211, 90%, 55%)"
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <div className="mb-2 text-sm font-medium text-muted-foreground">
                  Success rate &amp; packet loss (%)
                </div>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={data.points}
                      margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                      <XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={24} />
                      <YAxis tick={{ fontSize: 10 }} width={36} />
                      <Tooltip />
                      <Legend />
                      <Line
                        type="monotone"
                        dataKey="successRatePct"
                        name="Success %"
                        stroke="hsl(142, 71%, 45%)"
                        strokeWidth={2}
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="packetLossPct"
                        name="Loss %"
                        stroke="hsl(0, 72%, 51%)"
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <MetricStat
                  label="Avg latency"
                  value={data.summary.avgLatencyMs}
                  unit="ms"
                />
                <MetricStat
                  label="Min latency"
                  value={data.summary.minLatencyMs}
                  unit="ms"
                />
                <MetricStat
                  label="Max latency"
                  value={data.summary.maxLatencyMs}
                  unit="ms"
                />
                <MetricStat
                  label="Avg success"
                  value={data.summary.avgSuccessRatePct}
                  unit="%"
                />
                <MetricStat
                  label="Avg loss"
                  value={data.summary.avgPacketLossPct}
                  unit="%"
                />
                <MetricStat
                  label="Peak loss"
                  value={data.summary.maxPacketLossPct}
                  unit="%"
                />
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ScopeFilters({
  scope,
  setScope,
  options,
}: {
  scope: Scope;
  setScope: (s: Scope) => void;
  options?: ScopeOptions;
}) {
  const orgs = options?.organizations ?? [];
  const brands = (options?.brands ?? []).filter(
    (b) => b.organizationId === scope.organization,
  );
  const users = (options?.users ?? []).filter(
    (u) => u.organizationId === scope.organization,
  );
  const hasOrg = !!scope.organization;

  return (
    <div
      className="flex flex-wrap items-end gap-3 rounded-lg border bg-muted/30 p-3"
      data-testid="observability-scope-filters"
    >
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Organization
        </span>
        <Select
          value={scope.organization ?? SCOPE_ALL}
          onValueChange={(v) =>
            // Choosing Global (or any org) resets the deeper selections.
            setScope(v === SCOPE_ALL ? {} : { organization: v })
          }
        >
          <SelectTrigger className="h-9 w-[200px]" data-testid="select-scope-organization">
            <SelectValue placeholder="Global" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SCOPE_ALL}>Global — all organizations</SelectItem>
            {orgs.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Brand
        </span>
        <Select
          value={scope.brand ?? SCOPE_ALL}
          disabled={!hasOrg}
          onValueChange={(v) =>
            setScope({
              organization: scope.organization,
              brand: v === SCOPE_ALL ? undefined : v,
              user: scope.user,
            })
          }
        >
          <SelectTrigger className="h-9 w-[200px]" data-testid="select-scope-brand">
            <SelectValue placeholder={hasOrg ? "All brands" : "Select org first"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SCOPE_ALL}>All brands in org</SelectItem>
            {brands.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          User <span className="normal-case text-muted-foreground/70">(by org)</span>
        </span>
        <Select
          value={scope.user ?? SCOPE_ALL}
          disabled={!hasOrg}
          onValueChange={(v) =>
            setScope({
              organization: scope.organization,
              brand: scope.brand,
              user: v === SCOPE_ALL ? undefined : v,
            })
          }
        >
          <SelectTrigger className="h-9 w-[220px]" data-testid="select-scope-user">
            <SelectValue placeholder={hasOrg ? "All users" : "Select org first"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SCOPE_ALL}>All users in org</SelectItem>
            {users.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {hasOrg ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-9"
          onClick={() => setScope({})}
          data-testid="button-scope-reset"
        >
          <Globe className="mr-1.5 h-4 w-4" /> Reset to Global
        </Button>
      ) : null}
    </div>
  );
}

function scopeBreadcrumb(scope: Scope, options?: ScopeOptions): string {
  if (!scope.organization) return "Global — all organizations";
  const org = options?.organizations.find((o) => o.id === scope.organization);
  const parts = ["Global", org?.name ?? "Organization"];
  if (scope.brand) {
    const brand = options?.brands.find((b) => b.id === scope.brand);
    parts.push(brand?.name ?? "Brand");
  }
  if (scope.user) {
    const user = options?.users.find((u) => u.id === scope.user);
    parts.push(user?.name ?? "User");
  }
  return parts.join(" › ");
}

export default function WnocCoreObservability({ timeRange, isLive = false }: Props) {
  const range = RANGE_MAP[timeRange] ?? "24h";
  const [selected, setSelected] = useState<SelectedEntity | null>(null);
  const [scope, setScope] = useState<Scope>(() => readScopeFromUrl());

  // Persist the chosen scope to the URL so it survives reloads / tab switches
  // and can be deep-linked.
  useEffect(() => {
    writeScopeToUrl(scope);
  }, [scope]);

  const { data: scopeOptions } = useQuery<ScopeOptions>({
    queryKey: ["/api/wnoc/observability-scope-options"],
    queryFn: async () => {
      const res = await fetch("/api/wnoc/observability-scope-options", {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to load scope options");
      return res.json();
    },
  });

  const { data, isLoading, error } = useQuery<CoreObservability>({
    queryKey: [
      "/api/wnoc/core-observability",
      range,
      scope.organization ?? null,
      scope.brand ?? null,
      scope.user ?? null,
    ],
    queryFn: async () => {
      const res = await fetch(
        `/api/wnoc/core-observability?range=${range}${scopeParams(scope)}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load core observability");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  return (
    <Card data-testid="card-core-observability">
      <CardHeader>
        <div className="flex items-center gap-2">
          <LayersIcon className="h-5 w-5 text-cyan-600" />
          <CardTitle className="flex items-center gap-2">
            Core Network Observability
            {data?.demoFallback && (
              <span
                className="rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
                title="Sample data shown until live core telemetry is connected"
                data-testid="badge-core-observability-demo"
              >
                Demo data
              </span>
            )}
            <MetricInfo metricId="obs-overview" isDemo={data?.demoFallback} />
          </CardTitle>
        </div>
        <CardDescription>
          Performance and health as traffic flows through every layer of the
          core network — with node/protocol correlation, root-cause hints,
          change validation, and an AI-ready synthesis roll-up.
        </CardDescription>
        <div
          className="mt-1 text-xs font-medium text-cyan-700 dark:text-cyan-400"
          data-testid="text-scope-breadcrumb"
        >
          Scope: {scopeBreadcrumb(scope, scopeOptions)}
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-4">
          <ScopeFilters scope={scope} setScope={setScope} options={scopeOptions} />
        </div>
        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 py-6 text-sm text-red-600">
            <AlertTriangle className="h-4 w-4" /> Failed to load core
            observability data.
          </div>
        ) : !data ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            No observability data available for this time range.
          </div>
        ) : (
          <Tabs defaultValue="layers" className="space-y-4">
            <div className="w-full overflow-x-auto">
              <TabsList className="flex w-max">
                <TabsTrigger value="layers" data-testid="tab-layers">
                  <LayersIcon className="mr-1.5 h-4 w-4" /> Layers
                </TabsTrigger>
                <TabsTrigger value="matrix" data-testid="tab-matrix">
                  <Network className="mr-1.5 h-4 w-4" /> Matrix
                </TabsTrigger>
                <TabsTrigger value="rca" data-testid="tab-rca">
                  <LineChartIcon className="mr-1.5 h-4 w-4" /> RCA
                </TabsTrigger>
                <TabsTrigger value="capacity" data-testid="tab-capacity">
                  <Gauge className="mr-1.5 h-4 w-4" /> Capacity
                </TabsTrigger>
                <TabsTrigger value="synthesis" data-testid="tab-synthesis">
                  <Brain className="mr-1.5 h-4 w-4" /> Synthesis
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="layers">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                Core Network Layer Performance
                <MetricInfo metricId="obs-layers" isDemo={data?.demoFallback} />
              </div>
              <LayerCards layers={data.layers} onSelect={setSelected} />
            </TabsContent>

            <TabsContent value="matrix">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                Node-to-Protocol Observability Matrix (Layers 5 &amp; 6)
                <MetricInfo metricId="obs-matrix" />
              </div>
              <MatrixTable rows={data.matrix} onSelect={setSelected} />
            </TabsContent>

            <TabsContent value="rca">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                Node &amp; Protocol Root Cause Analysis — Anomaly Correlation
                Graph
                <MetricInfo metricId="obs-rca" />
              </div>
              <RcaView rca={data.rca} />
            </TabsContent>

            <TabsContent value="capacity">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                Capacity &amp; Change Impact Validation
                <MetricInfo metricId="obs-capacity" />
              </div>
              <CapacityView capacity={data.capacity} />
            </TabsContent>

            <TabsContent value="synthesis">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                The Synthesis — Data Science Intelligence Layer
                <MetricInfo metricId="obs-synthesis" isDemo={data?.demoFallback} />
              </div>
              <SynthesisView synthesis={data.synthesis} />
            </TabsContent>
          </Tabs>
        )}
      </CardContent>

      <EntityDetailSheet
        entity={selected}
        range={range}
        scope={scope}
        isLive={isLive}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      />
    </Card>
  );
}
