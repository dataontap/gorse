import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Activity, CheckCircle2, Clock, AlertCircle, MinusCircle } from "lucide-react";
import {
  AGENT_ACTION_CATEGORY_LABEL,
  type AgentActionCategory,
  type AgentActionDefinition,
  type AgentActionStatus,
} from "@shared/agent-actions";

type Period = "24h" | "7d" | "30d" | "all";

interface KpiItem extends AgentActionDefinition {
  total: number;
  succeeded: number;
  failed: number;
  last24h: number;
  last7d: number;
  lastAt: string | null;
  lastStatus: "succeeded" | "failed" | null;
}

interface KpiResponse {
  period: Period;
  items: KpiItem[];
}

const STATUS_META: Record<AgentActionStatus, { label: string; icon: typeof CheckCircle2; tone: string }> = {
  yes: { label: "Live", icon: CheckCircle2, tone: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300" },
  no: { label: "Not built", icon: MinusCircle, tone: "bg-muted text-muted-foreground" },
  unsure: { label: "Needs review", icon: AlertCircle, tone: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" },
  backlog: { label: "Backlog", icon: Clock, tone: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300" },
};

const PERIOD_LABEL: Record<Period, string> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
};

const CATEGORY_ORDER: AgentActionCategory[] = [
  "end_user_support",
  "payment_support",
  "regulatory_compliance",
  "management",
];

function formatRelative(iso: string | null): string {
  if (!iso) return "Never";
  const diffMs = Date.now() - new Date(iso).getTime();
  if (diffMs < 60_000) return "Just now";
  const min = Math.floor(diffMs / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function AgentActionKpisSection() {
  const [period, setPeriod] = useState<Period>("30d");
  const { data, isLoading } = useQuery<KpiResponse>({
    queryKey: ["/api/agent-actions/kpis", period],
    queryFn: async () => {
      const res = await fetch(`/api/agent-actions/kpis?period=${period}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load agent action KPIs");
      return res.json();
    },
  });

  const items = data?.items ?? [];
  const totalEvents = items.reduce((sum, i) => sum + i.total, 0);
  const liveCount = items.filter((i) => i.status === "yes").length;
  const grouped = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    items: items.filter((i) => i.category === cat),
  }));

  return (
    <Card data-testid="card-agent-action-kpis">
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5 text-primary" />
              Agent Action KPIs
              <MetricInfo metricId="agent-action-kpis" />
            </CardTitle>
            <CardDescription>
              Tracks every BVNO agent action defined in the catalog. {liveCount} of {items.length} actions are live in
              the portal today.
            </CardDescription>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="secondary" data-testid="badge-agent-actions-total">
              {totalEvents.toLocaleString()} events · {PERIOD_LABEL[period]}
            </Badge>
            <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
              <SelectTrigger className="w-[160px] h-8 text-xs" data-testid="select-agent-action-period">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(PERIOD_LABEL) as Period[]).map((p) => (
                  <SelectItem key={p} value={p}>
                    {PERIOD_LABEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {isLoading ? (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        ) : (
          grouped.map(({ category, items: catItems }) =>
            catItems.length === 0 ? null : (
              <section key={category} className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                    {AGENT_ACTION_CATEGORY_LABEL[category]}
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {catItems.reduce((s, i) => s + i.total, 0).toLocaleString()} total
                  </span>
                </div>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {catItems.map((item) => {
                    const status = STATUS_META[item.status];
                    const StatusIcon = status.icon;
                    return (
                      <div
                        key={item.id}
                        className="rounded-lg border bg-background p-3 hover:shadow-sm transition-shadow"
                        data-testid={`agent-action-card-${item.id}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold truncate" title={item.label}>
                              {item.label}
                            </div>
                            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-0.5">
                              {item.location ?? "—"}
                            </div>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${status.tone}`}
                          >
                            <StatusIcon className="h-3 w-3" />
                            {status.label}
                          </span>
                        </div>
                        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                          <div>
                            <div className="text-lg font-bold tabular-nums" data-testid={`agent-action-total-${item.id}`}>
                              {item.total.toLocaleString()}
                            </div>
                            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Total</div>
                          </div>
                          <div>
                            <div
                              className="text-lg font-bold tabular-nums text-green-600 dark:text-green-400"
                              data-testid={`agent-action-succeeded-${item.id}`}
                            >
                              {item.succeeded.toLocaleString()}
                            </div>
                            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Success</div>
                          </div>
                          <div>
                            <div
                              className={`text-lg font-bold tabular-nums ${item.failed > 0 ? "text-red-600 dark:text-red-400" : ""}`}
                              data-testid={`agent-action-failed-${item.id}`}
                            >
                              {item.failed.toLocaleString()}
                            </div>
                            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Failed</div>
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            Last fired: <span className="font-medium">{formatRelative(item.lastAt)}</span>
                          </span>
                          {item.lastStatus && (
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                item.lastStatus === "succeeded"
                                  ? "text-green-600 dark:text-green-400"
                                  : "text-red-600 dark:text-red-400"
                              }`}
                              data-testid={`agent-action-last-status-${item.id}`}
                            >
                              {item.lastStatus === "succeeded" ? (
                                <CheckCircle2 className="h-3 w-3" />
                              ) : (
                                <AlertCircle className="h-3 w-3" />
                              )}
                              {item.lastStatus === "succeeded" ? "OK" : "Failed"}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[10px] text-muted-foreground">
                          {item.last7d.toLocaleString()} in 7d · {item.last24h.toLocaleString()} in 24h
                        </div>
                        {item.notes && (
                          <div className="mt-1 text-[11px] italic text-muted-foreground" title={item.notes}>
                            {item.notes}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )
          )
        )}
      </CardContent>
    </Card>
  );
}

export default AgentActionKpisSection;
