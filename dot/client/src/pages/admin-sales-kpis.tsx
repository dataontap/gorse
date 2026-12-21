// Task #672 — eSIM sales funnel KPI dashboard.
//
// Admin-only Sales KPI page: funnel visualization (ordered stages with
// conversion/drop-off/median time), daily eSIM activation + cost trend
// (configurable unit cost, default $0.30), invitation lifecycle metrics,
// NPS gauge/trend, and a color-coded user status board with drill-in links
// to the admin user profile.

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ResponsiveContainer,
  ComposedChart,
  BarChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { ArrowLeft, TrendingUp, DollarSign, UserPlus, Gauge, Users, RefreshCw } from "lucide-react";

// Shared stage color legend (funnel + status board).
const STAGE_COLORS: Record<string, string> = {
  invited: "#94a3b8", // slate
  registered: "#3b82f6", // blue
  oxio_linked: "#8b5cf6", // violet
  esim_activated: "#f59e0b", // amber
  active_subscriber: "#10b981", // emerald
  failed: "#ef4444", // red
};

interface FunnelStageResult {
  key: string;
  label: string;
  count: number;
  conversionPct: number | null;
  dropOffPct: number | null;
  medianHoursFromPrev: number | null;
}

interface SalesKpis {
  generatedAt: string;
  days: number;
  esimUnitCost: number;
  funnel: FunnelStageResult[];
  activations: {
    series: Array<{ date: string; activations: number; cost: number; cumulativeActivations: number; cumulativeCost: number }>;
    totalActivations: number;
    totalCost: number;
  };
  invites: {
    totals: { created: number; accepted: number; expired: number; retracted: number; pending: number };
    acceptanceRatePct: number | null;
    daily: Array<{ date: string; created: number; accepted: number; expired: number; retracted: number }>;
  };
  nps: {
    responses: number;
    score: number | null;
    promoters: number;
    passives: number;
    detractors: number;
    demoResponses: number;
    trend: Array<{ date: string; score: number | null; responses: number }>;
  };
  board: Array<{
    key: string;
    label: string;
    count: number;
    users: Array<{ id: string; name: string; email: string; stage: string; stageAt: string | null; inviteStatus: string | null }>;
  }>;
  demo: boolean;
}

function fmtHours(h: number | null): string {
  if (h == null) return "—";
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}

function DemoBadge() {
  return (
    <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-400 text-xs" data-testid="badge-demo-data">
      Demo data
    </Badge>
  );
}

function FunnelChart({ stages }: { stages: FunnelStageResult[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <div className="space-y-2" data-testid="funnel-chart">
      {stages.map((s, i) => (
        <div key={s.key} className="space-y-1">
          <div className="flex items-center gap-3">
            <div className="w-36 shrink-0 text-sm font-medium flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: STAGE_COLORS[s.key] }} />
              {s.label}
            </div>
            <div className="flex-1 h-8 bg-muted rounded overflow-hidden flex justify-center">
              <div
                className="h-8 rounded flex items-center justify-center text-xs font-semibold text-white transition-all"
                style={{
                  width: `${Math.max((s.count / max) * 100, s.count > 0 ? 8 : 2)}%`,
                  backgroundColor: STAGE_COLORS[s.key],
                }}
                data-testid={`funnel-bar-${s.key}`}
              >
                {s.count}
              </div>
            </div>
          </div>
          {i < stages.length - 1 && (
            <div className="pl-40 text-xs text-muted-foreground flex gap-4">
              <span data-testid={`funnel-conv-${stages[i + 1].key}`}>
                ↓ {stages[i + 1].conversionPct != null ? `${stages[i + 1].conversionPct}% convert` : "—"}
              </span>
              <span>{stages[i + 1].dropOffPct != null ? `${stages[i + 1].dropOffPct}% drop off` : ""}</span>
              <span>median {fmtHours(stages[i + 1].medianHoursFromPrev)}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function UnitCostEditor({ current }: { current: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [value, setValue] = useState(String(current));
  const mutation = useMutation({
    mutationFn: async (unitCost: number) => {
      const res = await apiRequest("PUT", "/api/admin/sales-kpis/esim-unit-cost", { unitCost });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "eSIM unit cost updated" });
      qc.invalidateQueries({ queryKey: ["/api/admin/sales-kpis"] });
    },
    onError: (e: any) => toast({ title: "Update failed", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">Unit cost $</span>
      <Input
        className="w-20 h-8 text-xs"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        data-testid="input-unit-cost"
      />
      <Button
        size="sm"
        variant="outline"
        className="h-8"
        disabled={mutation.isPending || !isFinite(parseFloat(value)) || parseFloat(value) === current}
        onClick={() => mutation.mutate(parseFloat(value))}
        data-testid="button-save-unit-cost"
      >
        Save
      </Button>
    </div>
  );
}

export default function AdminSalesKpis() {
  const [days, setDays] = useState("30");
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<SalesKpis>({
    queryKey: ["/api/admin/sales-kpis", days],
    queryFn: async () => {
      const res = await fetch(`/api/admin/sales-kpis?days=${days}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load sales KPIs");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto p-6 space-y-6 max-w-7xl">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="sm" data-testid="button-back">
                <ArrowLeft className="h-4 w-4 mr-1" /> Admin
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <TrendingUp className="h-6 w-6 text-emerald-600" /> Sales KPIs — eSIM Funnel
                {data?.demo && <DemoBadge />}
              </h1>
              <p className="text-sm text-muted-foreground">
                Real acquisition-funnel metrics: invites → registration → Dot link → eSIM activation → active subscriber
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger className="w-[130px] h-8 text-xs" data-testid="select-days">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">Last 7 days</SelectItem>
                <SelectItem value="30">Last 30 days</SelectItem>
                <SelectItem value="90">Last 90 days</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8" onClick={() => qc.invalidateQueries({ queryKey: ["/api/admin/sales-kpis"] })}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {isLoading || !data ? (
          <div className="space-y-4">
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : (
          <>
            {/* KPI cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Card data-testid="card-total-activations">
                <CardContent className="pt-4">
                  <div className="text-xs text-muted-foreground">eSIM activations (all time)</div>
                  <div className="text-2xl font-bold">{data.activations.totalActivations}</div>
                </CardContent>
              </Card>
              <Card data-testid="card-total-cost">
                <CardContent className="pt-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <DollarSign className="h-3 w-3" /> Cumulative eSIM cost
                  </div>
                  <div className="text-2xl font-bold">${data.activations.totalCost.toFixed(2)}</div>
                  <div className="text-[11px] text-muted-foreground">at ${data.esimUnitCost.toFixed(2)} / eSIM</div>
                </CardContent>
              </Card>
              <Card data-testid="card-invite-acceptance">
                <CardContent className="pt-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <UserPlus className="h-3 w-3" /> Invite acceptance
                  </div>
                  <div className="text-2xl font-bold">
                    {data.invites.acceptanceRatePct != null ? `${data.invites.acceptanceRatePct}%` : "—"}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {data.invites.totals.accepted}/{data.invites.totals.created} invites accepted
                  </div>
                </CardContent>
              </Card>
              <Card data-testid="card-nps">
                <CardContent className="pt-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Gauge className="h-3 w-3" /> NPS {data.nps.demoResponses > 0 && <DemoBadge />}
                  </div>
                  <div className="text-2xl font-bold">{data.nps.score != null ? data.nps.score : "—"}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {data.nps.responses} real responses
                    {data.nps.demoResponses > 0 && ` · ${data.nps.demoResponses} demo excluded`}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Funnel */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Acquisition funnel</CardTitle>
                <CardDescription>
                  Users who reached at least each stage · stage-to-stage conversion, drop-off, and median time to convert
                </CardDescription>
              </CardHeader>
              <CardContent>
                <FunnelChart stages={data.funnel} />
              </CardContent>
            </Card>

            <div className="grid lg:grid-cols-2 gap-6">
              {/* Daily activations + cost */}
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <CardTitle className="text-base">Daily eSIM activations & cost</CardTitle>
                      <CardDescription>Provisioned lines per day · cumulative cost</CardDescription>
                    </div>
                    <UnitCostEditor current={data.esimUnitCost} />
                  </div>
                </CardHeader>
                <CardContent className="h-[280px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data.activations.series}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d) => d.slice(5)} />
                      <YAxis yAxisId="l" allowDecimals={false} tick={{ fontSize: 10 }} />
                      <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} tickFormatter={(v) => `$${v}`} />
                      <Tooltip formatter={(v: number, name: string) => (name.includes("cost") ? [`$${v}`, name] : [v, name])} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar yAxisId="l" dataKey="activations" name="activations" fill={STAGE_COLORS.esim_activated} radius={[3, 3, 0, 0]} />
                      <Line yAxisId="r" type="monotone" dataKey="cumulativeCost" name="cumulative cost" stroke="#10b981" dot={false} strokeWidth={2} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              {/* Invitations */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Invitation lifecycle</CardTitle>
                  <CardDescription>
                    {data.invites.totals.pending} pending · {data.invites.totals.accepted} accepted · {data.invites.totals.expired} expired · {data.invites.totals.retracted} retracted
                  </CardDescription>
                </CardHeader>
                <CardContent className="h-[280px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.invites.daily}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d) => d.slice(5)} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="created" stackId="a" fill="#3b82f6" name="created" />
                      <Bar dataKey="accepted" stackId="a" fill="#10b981" name="accepted" />
                      <Bar dataKey="expired" stackId="a" fill="#94a3b8" name="expired" />
                      <Bar dataKey="retracted" stackId="a" fill="#ef4444" name="retracted" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            </div>

            {/* NPS */}
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base">NPS trend</CardTitle>
                  {data.nps.demoResponses > 0 && <DemoBadge />}
                </div>
                <CardDescription>
                  Promoters {data.nps.promoters} · Passives {data.nps.passives} · Detractors {data.nps.detractors} (real responses only
                  {data.nps.demoResponses > 0 ? `; ${data.nps.demoResponses} demo-seeded responses excluded` : ""})
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex h-3 rounded overflow-hidden mb-4 max-w-md" data-testid="nps-split-bar">
                  {data.nps.responses > 0 ? (
                    <>
                      <div style={{ width: `${(data.nps.promoters / data.nps.responses) * 100}%`, backgroundColor: "#10b981" }} />
                      <div style={{ width: `${(data.nps.passives / data.nps.responses) * 100}%`, backgroundColor: "#f59e0b" }} />
                      <div style={{ width: `${(data.nps.detractors / data.nps.responses) * 100}%`, backgroundColor: "#ef4444" }} />
                    </>
                  ) : (
                    <div className="w-full bg-muted" />
                  )}
                </div>
                <div className="h-[200px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data.nps.trend}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d) => d.slice(5)} />
                      <YAxis yAxisId="l" domain={[-100, 100]} tick={{ fontSize: 10 }} />
                      <YAxis yAxisId="r" orientation="right" allowDecimals={false} tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar yAxisId="r" dataKey="responses" name="responses" fill="#cbd5e1" radius={[2, 2, 0, 0]} />
                      <Line yAxisId="l" type="monotone" dataKey="score" name="NPS" stroke="#8b5cf6" strokeWidth={2} connectNulls />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            {/* User status board */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Users className="h-4 w-4" /> User status board
                </CardTitle>
                <CardDescription>Every real user grouped by current funnel state — click a user to open their profile</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                  {data.board.map((col) => (
                    <div key={col.key} className="rounded-lg border" data-testid={`board-col-${col.key}`}>
                      <div
                        className="px-2 py-1.5 text-xs font-semibold text-white rounded-t-lg flex items-center justify-between"
                        style={{ backgroundColor: STAGE_COLORS[col.key] }}
                      >
                        <span>{col.label}</span>
                        <span>{col.count}</span>
                      </div>
                      <div className="p-1.5 space-y-1 max-h-72 overflow-y-auto">
                        {col.users.length === 0 && <div className="text-[11px] text-muted-foreground p-1">None</div>}
                        {col.users.map((u) =>
                          u.id.startsWith("invite:") ? (
                            <div key={u.id} className="text-[11px] px-1.5 py-1 rounded bg-muted/60 truncate" title={u.email}>
                              {u.email}
                              {u.inviteStatus && <span className="text-muted-foreground"> · {u.inviteStatus}</span>}
                            </div>
                          ) : (
                            <Link key={u.id} href={`/admin/users/${u.id}`}>
                              <div
                                className="text-[11px] px-1.5 py-1 rounded bg-muted/60 hover:bg-muted cursor-pointer truncate"
                                title={u.email}
                                data-testid={`board-user-${u.id}`}
                              >
                                {u.name || u.email}
                              </div>
                            </Link>
                          ),
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
