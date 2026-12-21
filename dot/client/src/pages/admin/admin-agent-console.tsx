import React, { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Activity, Circle, Clock, Crown, Loader2, Minus, Plus, Save, Star, Trash2, TrendingDown, TrendingUp, Users } from "lucide-react";
import { AgentKpiSparkline } from "@/components/AgentKpiSparkline";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { AgentProfile, AgentPresence } from "@shared/schema";

const CATEGORIES = ["general", "billing", "technical", "account", "network", "device", "activation"];

interface RosterRow {
  profile: AgentProfile;
  user: { id: string; email: string | null; firstName: string | null; lastName: string | null; role: string | null } | null;
  presence: AgentPresence | null;
  openTickets: number;
  isOnline: boolean;
}

interface UpdateAgentProfileBody {
  userId: string;
  tier: number;
  maxConcurrent: number;
  skills: string[];
  active: boolean;
}

interface LeaderTrendBucket {
  day: string;
  ticketsClosed: number;
  avgTimeToCloseMinutes: number | null;
  firstContactResolutionRate: number | null;
  csatAverage: number | null;
}
interface LeaderTrendSummary {
  ticketsClosedSlope: number;
  direction: "up" | "down" | "flat";
}
interface LeaderRow {
  userId: string;
  displayName: string;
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
  trends: LeaderTrendBucket[];
  trendSummary: LeaderTrendSummary;
}

type BenchmarkSort = "closed" | "trend" | "csat" | "fcr";
type BenchmarkFilter = "all" | "improving" | "declining" | "flat";

function fmtSecs(s: number): string {
  if (s <= 0) return "0m";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h === 0 ? `${m}m` : `${h}h ${m}m`;
}
function fmtMins(m: number | null): string {
  if (m == null) return "—";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
function fmtPct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

interface RoutingHealth {
  unassignedOpen: number;
  unassignedOver1h: number;
  openByPriority: Record<string, number>;
  openByCategory: Record<string, number>;
  agentsAvailable: number;
  agentsBusy: number;
  agentsAway: number;
  agentsOffline: number;
  avgClaimSeconds: number | null;
  onlineBySkill: Record<string, number>;
}

const STATUS_COLOR: Record<string, string> = {
  available: "text-green-500",
  busy: "text-orange-500",
  away: "text-yellow-500",
  offline: "text-muted-foreground",
};

export default function AdminAgentConsole() {
  const { toast } = useToast();
  // Agents can view routing health, the roster, and benchmarks (Task #606);
  // profile management and worked-time corrections stay admin/owner-only.
  const me = useQuery<{ isAdmin: boolean }>({ queryKey: ["/api/support-agent/me"] });
  const isAdmin = me.data?.isAdmin === true;
  const roster = useQuery<RosterRow[]>({
    queryKey: ["/api/support-agent/agents"],
    refetchInterval: 30_000,
  });
  const health = useQuery<RoutingHealth>({
    queryKey: ["/api/support-agent/routing-health"],
    refetchInterval: 30_000,
  });
  const leaderboard = useQuery<LeaderRow[]>({
    queryKey: ["/api/support-agent/kpis"],
    refetchInterval: 60_000,
  });

  useTicketWebSocket(["agent:presence", "agent:queue"], () => {
    queryClient.invalidateQueries({ queryKey: ["/api/support-agent/agents"] });
    queryClient.invalidateQueries({ queryKey: ["/api/support-agent/routing-health"] });
  });

  const [benchmarkSort, setBenchmarkSort] = useState<BenchmarkSort>("closed");
  const [benchmarkFilter, setBenchmarkFilter] = useState<BenchmarkFilter>("all");

  const [newUserId, setNewUserId] = useState("");
  const [newTier, setNewTier] = useState("1");
  const [newSkills, setNewSkills] = useState<string[]>([]);
  const [newMax, setNewMax] = useState("10");

  const createProfile = useMutation({
    mutationFn: () =>
      apiRequest("POST", "/api/support-agent/agents", {
        userId: newUserId.trim(),
        tier: parseInt(newTier, 10),
        maxConcurrent: parseInt(newMax, 10),
        skills: newSkills,
        active: true,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/agents"] });
      toast({ title: "Agent profile created" });
      setNewUserId("");
      setNewSkills([]);
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const updateProfile = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: UpdateAgentProfileBody }) =>
      apiRequest("PUT", `/api/support-agent/agents/${userId}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/agents"] });
      toast({ title: "Profile updated" });
    },
  });

  const deleteProfile = useMutation({
    mutationFn: (userId: string) => apiRequest("DELETE", `/api/support-agent/agents/${userId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/agents"] });
      toast({ title: "Profile removed" });
    },
  });

  return (
    <div className="container max-w-7xl mx-auto px-4 sm:px-6 py-6 md:py-8">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-admin-agent-console">
            Agent Console
          </h1>
          <p className="text-muted-foreground mt-1">
            {isAdmin
              ? "Manage agent profiles, monitor presence, and watch the routing health of the support queue."
              : "Monitor presence, benchmarks, and the routing health of the support queue."}
          </p>
        </div>

        <Tabs defaultValue="health">
          <TabsList>
            <TabsTrigger value="health" data-testid="tab-routing-health">
              <Activity className="h-3.5 w-3.5 mr-1.5" /> Routing health
            </TabsTrigger>
            <TabsTrigger value="roster" data-testid="tab-roster">
              <Users className="h-3.5 w-3.5 mr-1.5" /> Agent roster
            </TabsTrigger>
            <TabsTrigger value="leaderboard" data-testid="tab-leaderboard">
              <Crown className="h-3.5 w-3.5 mr-1.5" /> Benchmarks
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="worked-time" data-testid="tab-worked-time">
                <Clock className="h-3.5 w-3.5 mr-1.5" /> Worked time
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="health" className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat label="Unassigned open" value={health.data?.unassignedOpen ?? "…"} />
              <Stat label="Unassigned > 1h" value={health.data?.unassignedOver1h ?? "…"} variant={health.data && health.data.unassignedOver1h > 0 ? "warn" : undefined} />
              <Stat label="Agents available" value={health.data?.agentsAvailable ?? "…"} variant="good" />
              <Stat label="Agents offline" value={health.data?.agentsOffline ?? "…"} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Stat
                label="Avg claim time (7d)"
                value={
                  health.data?.avgClaimSeconds == null
                    ? "—"
                    : fmtSecs(health.data.avgClaimSeconds)
                }
              />
              <Stat
                label="Agents busy / away"
                value={`${health.data?.agentsBusy ?? "…"} / ${health.data?.agentsAway ?? "…"}`}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Open by priority</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1">
                  {health.isLoading ? (
                    <Skeleton className="h-20 w-full" />
                  ) : (
                    Object.entries(health.data?.openByPriority ?? {}).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between text-sm">
                        <span className="capitalize">{k}</span>
                        <Badge variant="outline">{v}</Badge>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Open by category</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1">
                  {health.isLoading ? (
                    <Skeleton className="h-20 w-full" />
                  ) : (
                    Object.entries(health.data?.openByCategory ?? {}).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between text-sm">
                        <span className="capitalize">{k}</span>
                        <Badge variant="outline">{v}</Badge>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Online agents by skill</CardTitle>
                <CardDescription>
                  Active agents with a fresh heartbeat that carry the listed skill.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {health.isLoading ? (
                  <Skeleton className="h-20 w-full" />
                ) : Object.keys(health.data?.onlineBySkill ?? {}).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No online agents.</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                    {CATEGORIES.map((c) => (
                      <div
                        key={c}
                        className="flex items-center justify-between text-sm border rounded-md px-2 py-1.5"
                        data-testid={`online-skill-${c}`}
                      >
                        <span className="capitalize">{c}</span>
                        <Badge variant={(health.data?.onlineBySkill?.[c] ?? 0) > 0 ? "default" : "outline"}>
                          {health.data?.onlineBySkill?.[c] ?? 0}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="roster" className="space-y-4">
            {isAdmin && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Add agent profile</CardTitle>
                <CardDescription>The user must already exist with a staff role.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">User ID</label>
                    <Input
                      value={newUserId}
                      onChange={(e) => setNewUserId(e.target.value)}
                      placeholder="usr_…"
                      data-testid="input-new-agent-userid"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">Tier</label>
                    <Select value={newTier} onValueChange={setNewTier}>
                      <SelectTrigger data-testid="select-new-agent-tier">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">Tier 1</SelectItem>
                        <SelectItem value="2">Tier 2</SelectItem>
                        <SelectItem value="3">Tier 3</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">Max concurrent</label>
                    <Input
                      type="number"
                      min={1}
                      value={newMax}
                      onChange={(e) => setNewMax(e.target.value)}
                      data-testid="input-new-agent-max"
                    />
                  </div>
                  <div className="flex items-end">
                    <Button
                      onClick={() => createProfile.mutate()}
                      disabled={!newUserId.trim() || createProfile.isPending}
                      data-testid="button-add-agent"
                    >
                      {createProfile.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5 mr-1.5" />
                      )}
                      Add
                    </Button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Skills</label>
                  <div className="flex flex-wrap gap-3">
                    {CATEGORIES.map((c) => (
                      <label key={c} className="flex items-center gap-1.5 text-sm capitalize">
                        <Checkbox
                          checked={newSkills.includes(c)}
                          onCheckedChange={(v) =>
                            setNewSkills((prev) => (v ? [...prev, c] : prev.filter((x) => x !== c)))
                          }
                          data-testid={`checkbox-new-skill-${c}`}
                        />
                        {c}
                      </label>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
            )}

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Roster</CardTitle>
              </CardHeader>
              <CardContent>
                {roster.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (roster.data?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No agent profiles yet.</p>
                ) : (
                  <div className="space-y-3">
                    {roster.data!.map((row) => (
                      <RosterRowEditor
                        key={row.profile.userId}
                        row={row}
                        readOnly={!isAdmin}
                        onSave={(body) => updateProfile.mutate({ userId: row.profile.userId, body })}
                        onDelete={() => deleteProfile.mutate(row.profile.userId)}
                      />
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="leaderboard" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Agent benchmarks (last 30 days)</CardTitle>
                <CardDescription>
                  Daily trend sparklines for tickets closed plus sort and filter by trajectory.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {leaderboard.isLoading ? (
                  <Skeleton className="h-32 w-full" />
                ) : (leaderboard.data?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No agent KPIs available yet.</p>
                ) : (() => {
                  const filtered = (leaderboard.data ?? []).filter((r) => {
                    if (benchmarkFilter === "all") return true;
                    if (benchmarkFilter === "improving") return r.trendSummary.direction === "up";
                    if (benchmarkFilter === "declining") return r.trendSummary.direction === "down";
                    return r.trendSummary.direction === "flat";
                  });
                  const sorted = [...filtered].sort((a, b) => {
                    if (benchmarkSort === "trend") {
                      return b.trendSummary.ticketsClosedSlope - a.trendSummary.ticketsClosedSlope;
                    }
                    if (benchmarkSort === "csat") {
                      return (b.csatAverage ?? -1) - (a.csatAverage ?? -1);
                    }
                    if (benchmarkSort === "fcr") {
                      return b.firstContactResolutionRate - a.firstContactResolutionRate;
                    }
                    return b.ticketsClosed - a.ticketsClosed;
                  });
                  return (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-end gap-3">
                        <div className="space-y-1">
                          <label className="text-xs text-muted-foreground">Sort by</label>
                          <Select value={benchmarkSort} onValueChange={(v) => setBenchmarkSort(v as BenchmarkSort)}>
                            <SelectTrigger className="w-44" data-testid="select-benchmark-sort">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="closed">Tickets closed</SelectItem>
                              <SelectItem value="trend">Trend (improving first)</SelectItem>
                              <SelectItem value="csat">CSAT</SelectItem>
                              <SelectItem value="fcr">First-contact resolution</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs text-muted-foreground">Trajectory</label>
                          <Select value={benchmarkFilter} onValueChange={(v) => setBenchmarkFilter(v as BenchmarkFilter)}>
                            <SelectTrigger className="w-40" data-testid="select-benchmark-filter">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all">All agents</SelectItem>
                              <SelectItem value="improving">Improving</SelectItem>
                              <SelectItem value="declining">Declining</SelectItem>
                              <SelectItem value="flat">Flat</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="text-xs text-muted-foreground pb-2" data-testid="text-benchmark-count">
                          Showing {sorted.length} of {leaderboard.data?.length ?? 0} agent(s)
                        </div>
                      </div>
                      {sorted.length === 0 ? (
                        <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-benchmark-empty">
                          No agents match the current filter.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead>
                              <tr className="text-left text-xs text-muted-foreground border-b">
                                <th className="py-2 pr-2">Agent</th>
                                <th className="py-2 px-2 text-right">Closed</th>
                                <th className="py-2 px-2">Closed/day</th>
                                <th className="py-2 px-2 text-right">Slope</th>
                                <th className="py-2 px-2 text-right">Time to close</th>
                                <th className="py-2 px-2">TTC trend</th>
                                <th className="py-2 px-2 text-right">FCR</th>
                                <th className="py-2 px-2">FCR trend</th>
                                <th className="py-2 px-2 text-right">CSAT</th>
                                <th className="py-2 px-2">CSAT trend</th>
                                <th className="py-2 px-2 text-right">Worked (week)</th>
                                <th className="py-2 pl-2 text-right">Reopen</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sorted.map((row) => (
                                <tr
                                  key={row.userId}
                                  className="border-b last:border-0"
                                  data-testid={`row-admin-leaderboard-${row.userId}`}
                                >
                                  <td className="py-2 pr-2 font-medium">
                                    <div className="flex items-center gap-2">
                                      <span>{row.displayName}</span>
                                      <TrendBadge direction={row.trendSummary.direction} />
                                    </div>
                                  </td>
                                  <td className="py-2 px-2 text-right">
                                    {row.ticketsClosed}
                                    <span className="text-muted-foreground text-xs"> / {row.ticketsAssigned}</span>
                                  </td>
                                  <td className="py-2 px-2 w-28">
                                    <AgentKpiSparkline
                                      values={row.trends.map((t) => t.ticketsClosed)}
                                      testId={`admin-trend-closed-${row.userId}`}
                                      ariaLabel={`${row.displayName} closed-tickets trend`}
                                    />
                                  </td>
                                  <td
                                    className="py-2 px-2 text-right tabular-nums"
                                    data-testid={`text-slope-${row.userId}`}
                                  >
                                    {row.trendSummary.ticketsClosedSlope > 0 ? "+" : ""}
                                    {row.trendSummary.ticketsClosedSlope.toFixed(2)}
                                  </td>
                                  <td className="py-2 px-2 text-right">{fmtMins(row.avgTimeToCloseMinutes)}</td>
                                  <td className="py-2 px-2 w-28">
                                    <AgentKpiSparkline
                                      values={row.trends.map((t) => t.avgTimeToCloseMinutes)}
                                      higherIsBetter={false}
                                      testId={`admin-trend-ttc-${row.userId}`}
                                      ariaLabel={`${row.displayName} time-to-close trend`}
                                    />
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2 px-2 text-right",
                                      row.firstContactResolutionRate >= 0.8 && "text-green-500",
                                      row.firstContactResolutionRate < 0.5 && row.ticketsClosed > 0 && "text-destructive",
                                    )}
                                  >
                                    {fmtPct(row.firstContactResolutionRate)}
                                  </td>
                                  <td className="py-2 px-2 w-28">
                                    <AgentKpiSparkline
                                      values={row.trends.map((t) =>
                                        t.firstContactResolutionRate == null
                                          ? null
                                          : Math.round(t.firstContactResolutionRate * 100),
                                      )}
                                      testId={`admin-trend-fcr-${row.userId}`}
                                      ariaLabel={`${row.displayName} FCR trend`}
                                    />
                                  </td>
                                  <td className="py-2 px-2 text-right">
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
                                  <td className="py-2 px-2 w-28">
                                    <AgentKpiSparkline
                                      values={row.trends.map((t) => t.csatAverage)}
                                      testId={`admin-trend-csat-${row.userId}`}
                                      ariaLabel={`${row.displayName} CSAT trend`}
                                    />
                                  </td>
                                  <td className="py-2 px-2 text-right">{fmtSecs(row.workedSecondsWeek)}</td>
                                  <td className="py-2 pl-2 text-right">{fmtPct(row.reopenRate)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </CardContent>
            </Card>
          </TabsContent>

          {isAdmin && (
            <TabsContent value="worked-time" className="space-y-4">
              <WorkedTimePanel roster={roster.data ?? []} />
            </TabsContent>
          )}
        </Tabs>
      </div>
    </div>
  );
}

interface WorkSessionRow {
  id: number;
  userId: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  endReason: string | null;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function WorkedTimePanel({ roster }: { roster: RosterRow[] }) {
  const { toast } = useToast();
  const [userId, setUserId] = useState<string>(roster[0]?.profile.userId ?? "");
  const [date, setDate] = useState<string>(todayIsoDate());

  // Pick a sensible default once the roster loads.
  React.useEffect(() => {
    if (!userId && roster.length > 0) setUserId(roster[0].profile.userId);
  }, [roster, userId]);

  const sessions = useQuery<{ date: string; sessions: WorkSessionRow[] }>({
    queryKey: ["/api/support-agent/agents", userId, "work-sessions", date],
    enabled: !!userId,
    queryFn: async () => {
      const r = await fetch(
        `/api/support-agent/agents/${encodeURIComponent(userId)}/work-sessions?date=${date}`,
        { credentials: "include" },
      );
      if (!r.ok) throw new Error((await r.json()).message ?? "Failed to load");
      return r.json();
    },
  });

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: ["/api/support-agent/agents", userId, "work-sessions", date],
    });

  const updateSession = useMutation({
    mutationFn: ({ id, body }: { id: number; body: { startedAt: string; endedAt: string | null } }) =>
      apiRequest("PATCH", `/api/support-agent/work-sessions/${id}`, body),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/kpis"] });
      toast({ title: "Work session updated" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const deleteSession = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/support-agent/work-sessions/${id}`),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/kpis"] });
      toast({ title: "Work session removed" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const createSession = useMutation({
    mutationFn: (body: { startedAt: string; endedAt: string }) =>
      apiRequest("POST", `/api/support-agent/agents/${encodeURIComponent(userId)}/work-sessions`, body),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/kpis"] });
      toast({ title: "Work session added" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const totalSeconds = (sessions.data?.sessions ?? []).reduce((acc, s) => {
    const start = new Date(s.startedAt).getTime();
    const end = s.endedAt ? new Date(s.endedAt).getTime() : Date.now();
    return acc + Math.max(0, Math.floor((end - start) / 1000));
  }, 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Review &amp; correct worked time</CardTitle>
        <CardDescription>
          A crashed browser can lose up to ~90 seconds of credited time before the
          server's sweep closes the session. Use this panel to backfill or fix
          mis-tracked entries for any agent.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Agent</label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger data-testid="select-worked-time-agent">
                <SelectValue placeholder="Select agent" />
              </SelectTrigger>
              <SelectContent>
                {roster.map((r) => {
                  const name =
                    [r.user?.firstName, r.user?.lastName].filter(Boolean).join(" ") ||
                    r.user?.email ||
                    r.profile.userId;
                  return (
                    <SelectItem key={r.profile.userId} value={r.profile.userId}>
                      {name}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Date</label>
            <Input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              data-testid="input-worked-time-date"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Day total</label>
            <div
              className="h-9 flex items-center text-sm font-medium"
              data-testid="text-worked-time-total"
            >
              {sessions.isLoading ? "…" : fmtSecs(totalSeconds)}
            </div>
          </div>
        </div>

        {sessions.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : !userId ? (
          <p className="text-sm text-muted-foreground text-center py-6">Pick an agent to begin.</p>
        ) : (sessions.data?.sessions.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No sessions on this day.</p>
        ) : (
          <div className="space-y-2">
            {sessions.data!.sessions.map((s) => (
              <WorkSessionEditor
                key={s.id}
                session={s}
                onSave={(body) => updateSession.mutate({ id: s.id, body })}
                onDelete={() => deleteSession.mutate(s.id)}
                saving={updateSession.isPending}
                deleting={deleteSession.isPending}
              />
            ))}
          </div>
        )}

        {userId && (
          <NewWorkSessionForm
            date={date}
            onCreate={(body) => createSession.mutate(body)}
            pending={createSession.isPending}
          />
        )}
      </CardContent>
    </Card>
  );
}

function WorkSessionEditor({
  session,
  onSave,
  onDelete,
  saving,
  deleting,
}: {
  session: WorkSessionRow;
  onSave: (body: { startedAt: string; endedAt: string | null }) => void;
  onDelete: () => void;
  saving: boolean;
  deleting: boolean;
}) {
  const [start, setStart] = useState(toLocalInput(session.startedAt));
  const [end, setEnd] = useState(toLocalInput(session.endedAt));
  const isOpen = !session.endedAt;

  const liveSeconds = (() => {
    const s = fromLocalInput(start);
    const e = end ? fromLocalInput(end) : null;
    if (!s) return null;
    const startMs = new Date(s).getTime();
    const endMs = e ? new Date(e).getTime() : Date.now();
    return Math.max(0, Math.floor((endMs - startMs) / 1000));
  })();

  return (
    <div
      className="border rounded-md p-3 space-y-2"
      data-testid={`row-work-session-${session.id}`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs text-muted-foreground flex items-center gap-2">
          <span>#{session.id}</span>
          {session.endReason && (
            <Badge variant="outline" className="capitalize">
              {session.endReason.replace(/_/g, " ")}
            </Badge>
          )}
          {isOpen && <Badge variant="default">open</Badge>}
        </div>
        <div className="text-xs text-muted-foreground" data-testid={`text-session-duration-${session.id}`}>
          {liveSeconds == null ? "—" : fmtSecs(liveSeconds)}
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Started at</label>
          <Input
            type="datetime-local"
            value={start}
            onChange={(e) => setStart(e.target.value)}
            data-testid={`input-session-start-${session.id}`}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            Ended at {isOpen && <span className="italic">(blank = still open)</span>}
          </label>
          <Input
            type="datetime-local"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            data-testid={`input-session-end-${session.id}`}
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const s = fromLocalInput(start);
            if (!s) return;
            onSave({ startedAt: s, endedAt: end ? fromLocalInput(end) : null });
          }}
          disabled={saving}
          data-testid={`button-save-session-${session.id}`}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
          Save
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onDelete}
          disabled={deleting}
          data-testid={`button-delete-session-${session.id}`}
        >
          <Trash2 className="h-3.5 w-3.5 text-destructive" />
        </Button>
      </div>
    </div>
  );
}

function NewWorkSessionForm({
  date,
  onCreate,
  pending,
}: {
  date: string;
  onCreate: (body: { startedAt: string; endedAt: string }) => void;
  pending: boolean;
}) {
  const [start, setStart] = useState(`${date}T09:00`);
  const [end, setEnd] = useState(`${date}T17:00`);

  React.useEffect(() => {
    setStart(`${date}T09:00`);
    setEnd(`${date}T17:00`);
  }, [date]);

  return (
    <div className="border-t pt-3 space-y-2">
      <div className="text-sm font-medium">Add a manual entry</div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Started at</label>
          <Input
            type="datetime-local"
            value={start}
            onChange={(e) => setStart(e.target.value)}
            data-testid="input-new-session-start"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Ended at</label>
          <Input
            type="datetime-local"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            data-testid="input-new-session-end"
          />
        </div>
        <Button
          onClick={() => {
            const s = fromLocalInput(start);
            const e = fromLocalInput(end);
            if (!s || !e) return;
            onCreate({ startedAt: s, endedAt: e });
          }}
          disabled={pending}
          data-testid="button-add-session"
        >
          {pending ? (
            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5 mr-1.5" />
          )}
          Add session
        </Button>
      </div>
    </div>
  );
}

function TrendBadge({ direction }: { direction: "up" | "down" | "flat" }) {
  if (direction === "up") {
    return (
      <Badge variant="outline" className="border-green-500/50 text-green-600 dark:text-green-400" data-testid={`badge-trend-up`}>
        <TrendingUp className="h-3 w-3 mr-1" /> improving
      </Badge>
    );
  }
  if (direction === "down") {
    return (
      <Badge variant="outline" className="border-destructive/50 text-destructive" data-testid={`badge-trend-down`}>
        <TrendingDown className="h-3 w-3 mr-1" /> declining
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-muted-foreground" data-testid={`badge-trend-flat`}>
      <Minus className="h-3 w-3 mr-1" /> flat
    </Badge>
  );
}

function Stat({ label, value, variant }: { label: string; value: React.ReactNode; variant?: "good" | "warn" }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div
          className={cn(
            "text-2xl font-bold mt-1",
            variant === "warn" && "text-destructive",
            variant === "good" && "text-green-500",
          )}
          data-testid={`stat-${label.toLowerCase().replace(/\s+/g, "-")}`}
        >
          {value}
        </div>
      </CardContent>
    </Card>
  );
}

function RosterRowEditor({
  row,
  readOnly = false,
  onSave,
  onDelete,
}: {
  row: RosterRow;
  readOnly?: boolean;
  onSave: (body: UpdateAgentProfileBody) => void;
  onDelete: () => void;
}) {
  const [tier, setTier] = useState(String(row.profile.tier));
  const [max, setMax] = useState(String(row.profile.maxConcurrent));
  const [skills, setSkills] = useState<string[]>(row.profile.skills ?? []);
  const [active, setActive] = useState(row.profile.active);
  const status = row.presence?.status ?? "offline";
  const effective = row.isOnline ? status : "offline";
  const name = [row.user?.firstName, row.user?.lastName].filter(Boolean).join(" ") || row.user?.email || row.profile.userId;

  return (
    <div className="border rounded-md p-3 space-y-3" data-testid={`row-roster-${row.profile.userId}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <Circle className={cn("h-3 w-3 fill-current shrink-0", STATUS_COLOR[effective])} />
          <div className="min-w-0">
            <div className="font-medium truncate">{name}</div>
            <div className="text-xs text-muted-foreground truncate">
              {row.profile.userId} · load {row.openTickets}/{row.profile.maxConcurrent}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox
              checked={active}
              disabled={readOnly}
              onCheckedChange={(v) => setActive(!!v)}
              data-testid={`checkbox-active-${row.profile.userId}`}
            />
            Active
          </label>
          {!readOnly && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  onSave({
                    userId: row.profile.userId,
                    tier: parseInt(tier, 10),
                    maxConcurrent: parseInt(max, 10),
                    skills,
                    active,
                  })
                }
                data-testid={`button-save-${row.profile.userId}`}
              >
                <Save className="h-3.5 w-3.5 mr-1.5" /> Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={onDelete}
                data-testid={`button-delete-${row.profile.userId}`}
              >
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Tier</label>
          <Select value={tier} onValueChange={setTier} disabled={readOnly}>
            <SelectTrigger data-testid={`select-tier-${row.profile.userId}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">Tier 1</SelectItem>
              <SelectItem value="2">Tier 2</SelectItem>
              <SelectItem value="3">Tier 3</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Max concurrent</label>
          <Input
            type="number"
            value={max}
            disabled={readOnly}
            onChange={(e) => setMax(e.target.value)}
            data-testid={`input-max-${row.profile.userId}`}
          />
        </div>
      </div>
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">Skills</label>
        <div className="flex flex-wrap gap-3">
          {CATEGORIES.map((c) => (
            <label key={c} className="flex items-center gap-1.5 text-sm capitalize">
              <Checkbox
                checked={skills.includes(c)}
                disabled={readOnly}
                onCheckedChange={(v) =>
                  setSkills((prev) => (v ? [...prev, c] : prev.filter((x) => x !== c)))
                }
                data-testid={`checkbox-skill-${row.profile.userId}-${c}`}
              />
              {c}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
