import { useQuery } from "@tanstack/react-query";
import {
  Award,
  Clock,
  Crown,
  Loader2,
  MessageSquare,
  Star,
  Timer,
  TrendingUp,
} from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { AgentKpiSparkline } from "@/components/AgentKpiSparkline";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface AgentKpiTrendBucket {
  day: string;
  ticketsClosed: number;
  avgTimeToCloseMinutes: number | null;
  firstContactResolutionRate: number | null;
  csatAverage: number | null;
}
interface AgentKpiTrendSummary {
  ticketsClosedSlope: number;
  direction: "up" | "down" | "flat";
}
interface AgentKpis {
  userId: string;
  workedSecondsToday: number;
  workedSecondsWeek: number;
  ticketsAssigned: number;
  ticketsClosed: number;
  ticketsClosedToday: number;
  firstContactResolutionRate: number;
  reopenRate: number;
  avgTimeToFirstResponseMinutes: number | null;
  avgTimeToCloseMinutes: number | null;
  csatAverage: number | null;
  csatResponses: number;
  trends: AgentKpiTrendBucket[];
  trendSummary: AgentKpiTrendSummary;
}
interface LeaderRow extends AgentKpis {
  displayName: string;
}

function formatSeconds(total: number): string {
  if (total <= 0) return "0m";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}
function formatMinutes(min: number | null): string {
  if (min == null) return "—";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}h ${m}m`;
}
function formatPct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

export default function AgentKpisPage() {
  const me = useQuery<AgentKpis>({
    queryKey: ["/api/support-agent/me/kpis"],
    refetchInterval: 60_000,
  });
  const board = useQuery<LeaderRow[]>({
    queryKey: ["/api/support-agent/kpis"],
    refetchInterval: 60_000,
  });

  const sortedByCsat = [...(board.data ?? [])].sort(
    (a, b) => (b.csatAverage ?? 0) - (a.csatAverage ?? 0),
  );
  const sortedByClosed = [...(board.data ?? [])].sort((a, b) => b.ticketsClosed - a.ticketsClosed);
  const myRankClosed = me.data
    ? sortedByClosed.findIndex((r) => r.userId === me.data!.userId) + 1
    : 0;
  const myRankCsat = me.data
    ? sortedByCsat.findIndex((r) => r.userId === me.data!.userId) + 1
    : 0;

  return (
    <AgentLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-agent-kpis">
            My KPIs
          </h1>
          <p className="text-muted-foreground mt-1">
            Worked hours, ticket throughput, first-contact resolution, and customer satisfaction over the last 30 days.
          </p>
        </div>

        {me.isLoading || !me.data ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <KpiCard
              icon={<Clock className="h-4 w-4" />}
              label="Worked today"
              value={formatSeconds(me.data.workedSecondsToday)}
              hint={`${formatSeconds(me.data.workedSecondsWeek)} this week`}
              testId="kpi-worked-today"
            />
            <KpiCard
              icon={<TrendingUp className="h-4 w-4" />}
              label="Tickets closed"
              value={String(me.data.ticketsClosed)}
              hint={`${me.data.ticketsClosedToday} today · of ${me.data.ticketsAssigned} assigned`}
              testId="kpi-tickets-closed"
            />
            <KpiCard
              icon={<Award className="h-4 w-4" />}
              label="First-contact resolution"
              value={formatPct(me.data.firstContactResolutionRate)}
              hint={`${formatPct(me.data.reopenRate)} reopened`}
              variant={me.data.firstContactResolutionRate >= 0.8 ? "good" : me.data.firstContactResolutionRate < 0.5 ? "warn" : undefined}
              testId="kpi-fcr"
            />
            <KpiCard
              icon={<Star className="h-4 w-4" />}
              label="Customer satisfaction"
              value={me.data.csatAverage != null ? `${me.data.csatAverage.toFixed(1)}/5` : "—"}
              hint={`${me.data.csatResponses} response(s)`}
              variant={me.data.csatAverage != null && me.data.csatAverage >= 4 ? "good" : undefined}
              testId="kpi-csat"
            />
            <KpiCard
              icon={<Timer className="h-4 w-4" />}
              label="Avg time to first reply"
              value={formatMinutes(me.data.avgTimeToFirstResponseMinutes)}
              testId="kpi-first-reply"
            />
            <KpiCard
              icon={<Timer className="h-4 w-4" />}
              label="Avg time to close"
              value={formatMinutes(me.data.avgTimeToCloseMinutes)}
              testId="kpi-time-to-close"
            />
            <KpiCard
              icon={<Crown className="h-4 w-4" />}
              label="Rank (volume)"
              value={myRankClosed > 0 ? `#${myRankClosed} of ${board.data?.length ?? 0}` : "—"}
              testId="kpi-rank-volume"
            />
            <KpiCard
              icon={<Crown className="h-4 w-4" />}
              label="Rank (CSAT)"
              value={myRankCsat > 0 ? `#${myRankCsat} of ${board.data?.length ?? 0}` : "—"}
              testId="kpi-rank-csat"
            />
          </div>
        )}

        {me.data && me.data.trends.length > 0 && (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <TrendingUp className="h-5 w-5 text-muted-foreground" />
                <div>
                  <CardTitle>30-day trends</CardTitle>
                  <CardDescription>
                    Daily trajectory of the metrics that drive your benchmarks.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <TrendChart
                  label="Tickets closed / day"
                  values={me.data.trends.map((t) => t.ticketsClosed)}
                  testId="trend-tickets-closed"
                />
                <TrendChart
                  label="Avg time to close (min)"
                  values={me.data.trends.map((t) => t.avgTimeToCloseMinutes)}
                  higherIsBetter={false}
                  testId="trend-time-to-close"
                />
                <TrendChart
                  label="First-contact resolution"
                  values={me.data.trends.map((t) =>
                    t.firstContactResolutionRate == null
                      ? null
                      : Math.round(t.firstContactResolutionRate * 100),
                  )}
                  testId="trend-fcr"
                />
                <TrendChart
                  label="Customer satisfaction (1–5)"
                  values={me.data.trends.map((t) => t.csatAverage)}
                  testId="trend-csat"
                />
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-muted-foreground" />
              <div>
                <CardTitle>Team leaderboard</CardTitle>
                <CardDescription>Last 30 days. Refreshes every minute.</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {board.isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : (board.data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No agents to compare against yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground border-b">
                      <th className="py-2 pr-2">Agent</th>
                      <th className="py-2 px-2 text-right">Worked (week)</th>
                      <th className="py-2 px-2 text-right">Closed</th>
                      <th className="py-2 px-2">Trend</th>
                      <th className="py-2 px-2 text-right">FCR</th>
                      <th className="py-2 px-2 text-right">First reply</th>
                      <th className="py-2 px-2 text-right">Time to close</th>
                      <th className="py-2 pl-2 text-right">CSAT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedByClosed.map((row) => (
                      <tr
                        key={row.userId}
                        className={cn(
                          "border-b last:border-0",
                          me.data?.userId === row.userId && "bg-accent/40",
                        )}
                        data-testid={`row-leaderboard-${row.userId}`}
                      >
                        <td className="py-2 pr-2 font-medium">
                          {row.displayName}
                          {me.data?.userId === row.userId && (
                            <Badge variant="secondary" className="ml-2">You</Badge>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right">{formatSeconds(row.workedSecondsWeek)}</td>
                        <td className="py-2 px-2 text-right">{row.ticketsClosed}</td>
                        <td className="py-2 px-2 w-24">
                          <AgentKpiSparkline
                            values={row.trends.map((t) => t.ticketsClosed)}
                            testId={`leaderboard-trend-${row.userId}`}
                            ariaLabel={`${row.displayName} closed-tickets trend`}
                          />
                        </td>
                        <td className="py-2 px-2 text-right">{formatPct(row.firstContactResolutionRate)}</td>
                        <td className="py-2 px-2 text-right">{formatMinutes(row.avgTimeToFirstResponseMinutes)}</td>
                        <td className="py-2 px-2 text-right">{formatMinutes(row.avgTimeToCloseMinutes)}</td>
                        <td className="py-2 pl-2 text-right">
                          {row.csatAverage != null ? (
                            <span className="inline-flex items-center gap-1">
                              <Star className="h-3 w-3 fill-yellow-500 text-yellow-500" />
                              {row.csatAverage.toFixed(1)}
                              <span className="text-muted-foreground text-xs">({row.csatResponses})</span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {board.isFetching && (
              <div className="mt-2 text-xs text-muted-foreground flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" /> refreshing…
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <MessageSquare className="h-5 w-5 text-muted-foreground" />
              <CardTitle className="text-base">How these are calculated</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground space-y-1">
            <p><strong>Worked hours</strong> sum the time you spent in any non-offline status. A session opens on your first heartbeat after going offline and closes when you set yourself offline, close the tab, or stop heartbeating for 90 seconds. If a crash leaves your time mis-tracked, an admin can correct it.</p>
            <p><strong>First-contact resolution</strong> is the share of resolved/closed tickets that were resolved on the first attempt — i.e. they have not been reopened since.</p>
            <p><strong>Time to first reply</strong> measures from ticket creation to your first public message.</p>
            <p><strong>CSAT</strong> averages the 1–5 ratings customers leave after a ticket is resolved.</p>
          </CardContent>
        </Card>
      </div>
    </AgentLayout>
  );
}

function TrendChart({
  label,
  values,
  higherIsBetter = true,
  testId,
}: {
  label: string;
  values: Array<number | null>;
  higherIsBetter?: boolean;
  testId: string;
}) {
  return (
    <div className="space-y-1" data-testid={`chart-${testId}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <AgentKpiSparkline
        values={values}
        higherIsBetter={higherIsBetter}
        className="h-16"
        testId={testId}
        ariaLabel={`${label} over the last ${values.length} days`}
      />
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  hint,
  variant,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
  variant?: "good" | "warn";
  testId: string;
}) {
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="text-xs text-muted-foreground flex items-center gap-1.5">
          {icon}
          {label}
        </div>
        <div
          className={cn(
            "text-2xl font-bold mt-1",
            variant === "good" && "text-green-500",
            variant === "warn" && "text-destructive",
          )}
          data-testid={testId}
        >
          {value}
        </div>
        {hint && <div className="text-xs text-muted-foreground mt-1">{hint}</div>}
      </CardContent>
    </Card>
  );
}
