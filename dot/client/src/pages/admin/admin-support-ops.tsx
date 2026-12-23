import { SharedInbox } from "./SharedInbox";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { CannedReply } from "@shared/schema";
import { SupportAgentChat } from "@/components/scoped-agents";

type Kpis = {
  windowDays: number;
  totals: {
    ticketsResolved: number;
    ticketsOpened: number;
    ticketsAssigned: number;
    csatResponses: number;
    activeAgents: number;
    backlogOpen: number;
  };
  firstResponseMinutes: { avg: number | null; median: number | null; p90: number | null; count: number };
  timeToCloseMinutes: { avg: number | null; median: number | null; p90: number | null; count: number };
  csat: { average: number | null; count: number };
  firstContactResolutionRate: number | null;
  reopenRate: number | null;
  byCategory: Array<{ category: string; resolved: number; medianMinutes: number | null; p90Minutes: number | null; csat: number | null }>;
  byTier: Array<{ tier: number; agents: number; resolved: number; medianMinutes: number | null; p90Minutes: number | null }>;
};

type SlaBreach = {
  id: number;
  ticketId: number;
  ticketNumber: string;
  subject: string;
  priority: string;
  category: string;
  ticketStatus: string;
  assignedTo: string | null;
  assigneeName: string | null;
  slaDeadline: string | null;
  severity: "at_risk" | "breached";
  breachedAt: string;
  breachAgeMinutes: number;
  ticketCreatedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
};

type WorkloadAgent = {
  userId: string;
  displayName: string;
  tier: number;
  skills: string[];
  active: boolean;
  isOnline: boolean;
  presenceStatus: string;
  openTickets: number;
  maxConcurrent: number;
  utilization: number;
  loadStatus: "overloaded" | "balanced" | "underloaded";
  oldestUnansweredMinutes: number | null;
};

type WorkloadResp = {
  agents: WorkloadAgent[];
  suggestions: Array<{ from: string; to: string; reason: string; sharedSkills: string[] }>;
};

const CATEGORIES = ["general", "billing", "technical", "account", "network", "device", "activation"] as const;

function fmtMin(min: number | null | undefined): string {
  if (min == null) return "—";
  if (min < 60) return `${min.toFixed(1)} min`;
  const h = min / 60;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} d`;
}

function fmtPct(v: number | null | undefined): string {
  if (v == null) return "—";
  return `${(v * 100).toFixed(1)}%`;
}

export default function AdminSupportOps() {
  const { toast } = useToast();
  // Agents can view KPIs, SLA breaches, workload, and canned replies (Task
  // #606); acknowledging/sweeping breaches, reassigning tickets, and shared
  // template management stay admin/owner-only.
  const me = useQuery<{ isAdmin: boolean; user: { id: string } }>({
    queryKey: ["/api/support-agent/me"],
  });
  const isAdmin = me.data?.isAdmin === true;
  const currentUserId = me.data?.user?.id ?? "";
  const [windowDays, setWindowDays] = useState(30);
  const [kpiCategory, setKpiCategory] = useState<string>("all");
  const [kpiTier, setKpiTier] = useState<string>("all");

  const kpiQs = (() => {
    const p = new URLSearchParams({ windowDays: String(windowDays) });
    if (kpiCategory !== "all") p.set("category", kpiCategory);
    if (kpiTier !== "all") p.set("tier", kpiTier);
    return p.toString();
  })();

  const kpisQuery = useQuery<Kpis>({
    queryKey: ["/api/support-ops/kpis", windowDays, kpiCategory, kpiTier],
    queryFn: async () => {
      const r = await fetch(`/api/support-ops/kpis?${kpiQs}`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const breachesQuery = useQuery<SlaBreach[]>({
    queryKey: ["/api/support-ops/sla-breaches"],
    queryFn: async () => {
      const r = await fetch(`/api/support-ops/sla-breaches?status=open`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    refetchInterval: 60_000,
  });

  const workloadQuery = useQuery<WorkloadResp>({
    queryKey: ["/api/support-ops/workload"],
    refetchInterval: 30_000,
  });

  const cannedQuery = useQuery<CannedReply[]>({
    queryKey: ["/api/support-ops/canned-replies", { includeArchived: true }],
    queryFn: async () => {
      const r = await fetch(`/api/support-ops/canned-replies?includeArchived=true`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  // Live SLA push: refresh on every breach/ack event.
  useTicketWebSocket(["support-ops"], (msg) => {
    if (msg.type === "sla_breach" || msg.type === "sla_breach_ack") {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/sla-breaches"] });
      if (msg.type === "sla_breach") {
        toast({
          title: msg.data?.severity === "breached" ? "SLA breached" : "SLA at risk",
          description: `${msg.data?.ticketNumber ?? ""} – ${msg.data?.subject ?? ""}`,
          variant: msg.data?.severity === "breached" ? "destructive" : "default",
        });
      }
    }
  });

  const ackBreach = useMutation({
    mutationFn: (id: number) => apiRequest("POST", `/api/support-ops/sla-breaches/${id}/ack`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/support-ops/sla-breaches"] }),
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const sweep = useMutation({
    mutationFn: () => apiRequest("POST", `/api/support-ops/sla-breaches/sweep`, {}),
    onSuccess: (_r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/sla-breaches"] });
      toast({ title: "SLA sweep complete" });
    },
  });

  const reassign = useMutation({
    mutationFn: (body: { ticketId: number; toUserId: string }) =>
      apiRequest("POST", `/api/support-ops/workload/reassign`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/workload"] });
      toast({ title: "Reassigned" });
    },
    onError: (e: Error) => toast({ title: "Reassign failed", description: e.message, variant: "destructive" }),
  });

  const quickReassign = useMutation({
    mutationFn: (body: { fromUserId: string; toUserId: string }) =>
      apiRequest("POST", `/api/support-ops/workload/quick-reassign`, body),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/workload"] });
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/sla-breaches"] });
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/sla-breaches/active-count"] });
      toast({ title: "Ticket reassigned", description: `Ticket #${data?.ticketId ?? ""} moved.` });
    },
    onError: (e: Error) => toast({ title: "Reassign failed", description: e.message, variant: "destructive" }),
  });

  const k = kpisQuery.data;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center gap-3">
          <Link to="/admin">
            <Button variant="ghost" size="sm" data-testid="link-back-admin">
              <ArrowLeft className="h-4 w-4 mr-1" /> Admin
            </Button>
          </Link>
          <div className="flex-1">
            <h1 className="text-2xl font-bold tracking-tight" data-testid="heading-support-ops">
              Support Operations
            </h1>
            <p className="text-sm text-muted-foreground">
              {isAdmin
                ? "Team KPIs, SLA breaches, workload, and canned replies for admins and owners."
                : "Team KPIs, SLA breaches, workload, and canned replies."}
            </p>
          </div>
          <Select value={String(windowDays)} onValueChange={(v) => setWindowDays(parseInt(v, 10))}>
            <SelectTrigger className="w-36" data-testid="select-kpi-window">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="14">Last 14 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6">
        <SupportAgentChat />
        <Tabs defaultValue="kpis">
          <TabsList className="flex flex-wrap w-fit h-auto">
            {isAdmin && <TabsTrigger value="inbox">Shared inbox</TabsTrigger>}
            <TabsTrigger value="kpis" data-testid="tab-kpis">KPIs</TabsTrigger>
            <TabsTrigger value="sla" data-testid="tab-sla">
              SLA breaches
              {(breachesQuery.data?.length ?? 0) > 0 && (
                <Badge variant="destructive" className="ml-2" data-testid="badge-sla-count">
                  {breachesQuery.data!.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="workload" data-testid="tab-workload">Workload</TabsTrigger>
            <TabsTrigger value="canned" data-testid="tab-canned">Canned replies</TabsTrigger>
          </TabsList>
          {isAdmin && <TabsContent value="inbox"><SharedInbox key={currentUserId} account={currentUserId}/></TabsContent>}

          {/* ============ KPIs ============ */}
          <TabsContent value="kpis" className="space-y-4 mt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={kpiCategory} onValueChange={setKpiCategory}>
                  <SelectTrigger className="w-44" data-testid="select-kpi-category">
                    <SelectValue placeholder="Category" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All categories</SelectItem>
                    {CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={kpiTier} onValueChange={setKpiTier}>
                  <SelectTrigger className="w-32" data-testid="select-kpi-tier">
                    <SelectValue placeholder="Tier" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All tiers</SelectItem>
                    <SelectItem value="1">Tier 1</SelectItem>
                    <SelectItem value="2">Tier 2</SelectItem>
                    <SelectItem value="3">Tier 3</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex gap-2">
                <a href={`/api/support-ops/export/kpis.csv?${kpiQs}`} download>
                  <Button variant="outline" size="sm" data-testid="button-export-kpi-csv">
                    <Download className="h-4 w-4 mr-1" /> CSV
                  </Button>
                </a>
                <a href={`/api/support-ops/export/kpis.pdf?${kpiQs}`} download>
                  <Button variant="outline" size="sm" data-testid="button-export-kpi-pdf">
                    <FileText className="h-4 w-4 mr-1" /> PDF
                  </Button>
                </a>
              </div>
            </div>
            {kpisQuery.isLoading || !k ? (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <Skeleton key={i} className="h-24" />
                ))}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <KpiTile label="Tickets resolved" value={k.totals.ticketsResolved} testid="kpi-resolved" />
                  <KpiTile label="Tickets opened" value={k.totals.ticketsOpened} testid="kpi-opened" />
                  <KpiTile label="Open backlog" value={k.totals.backlogOpen} testid="kpi-backlog" />
                  <KpiTile label="Active agents" value={k.totals.activeAgents} testid="kpi-active-agents" />
                  <KpiTile label="First response" value={fmtMin(k.firstResponseMinutes.median)} sub={`avg ${fmtMin(k.firstResponseMinutes.avg)} · p90 ${fmtMin(k.firstResponseMinutes.p90)}`} testid="kpi-first-response" />
                  <KpiTile label="Time to close" value={fmtMin(k.timeToCloseMinutes.median)} sub={`avg ${fmtMin(k.timeToCloseMinutes.avg)} · p90 ${fmtMin(k.timeToCloseMinutes.p90)}`} testid="kpi-time-to-close" />
                  <KpiTile label="CSAT" value={k.csat.average ?? "—"} sub={`${k.csat.count} responses`} testid="kpi-csat" />
                  <KpiTile label="FCR · Reopen" value={`${fmtPct(k.firstContactResolutionRate)} · ${fmtPct(k.reopenRate)}`} testid="kpi-fcr" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">By category</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Category</TableHead>
                            <TableHead className="text-right">Resolved</TableHead>
                            <TableHead className="text-right">Median</TableHead>
                            <TableHead className="text-right">p90</TableHead>
                            <TableHead className="text-right">CSAT</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {k.byCategory.map((row) => (
                            <TableRow key={row.category} data-testid={`row-cat-${row.category}`}>
                              <TableCell className="capitalize">{row.category}</TableCell>
                              <TableCell className="text-right">{row.resolved}</TableCell>
                              <TableCell className="text-right">{fmtMin(row.medianMinutes)}</TableCell>
                              <TableCell className="text-right">{fmtMin(row.p90Minutes)}</TableCell>
                              <TableCell className="text-right">{row.csat ?? "—"}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">By tier</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Tier</TableHead>
                            <TableHead className="text-right">Agents</TableHead>
                            <TableHead className="text-right">Resolved</TableHead>
                            <TableHead className="text-right">Median</TableHead>
                            <TableHead className="text-right">p90</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {k.byTier.map((row) => (
                            <TableRow key={row.tier} data-testid={`row-tier-${row.tier}`}>
                              <TableCell>L{row.tier}</TableCell>
                              <TableCell className="text-right">{row.agents}</TableCell>
                              <TableCell className="text-right">{row.resolved}</TableCell>
                              <TableCell className="text-right">{fmtMin(row.medianMinutes)}</TableCell>
                              <TableCell className="text-right">{fmtMin(row.p90Minutes)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                </div>
              </>
            )}
          </TabsContent>

          {/* ============ SLA breaches ============ */}
          <TabsContent value="sla" className="space-y-4 mt-4">
            <div className="flex justify-between items-center">
              <p className="text-sm text-muted-foreground">
                {breachesQuery.data?.length ?? 0} unacknowledged event(s). Updates push live.
              </p>
              <div className="flex gap-2">
                {isAdmin && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => sweep.mutate()}
                    disabled={sweep.isPending}
                    data-testid="button-sla-sweep"
                  >
                    {sweep.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1" />}
                    Run sweep
                  </Button>
                )}
                <a href={`/api/support-ops/export/sla-breaches.csv`} download>
                  <Button variant="outline" size="sm" data-testid="button-export-sla-csv">
                    <Download className="h-4 w-4 mr-1" /> CSV
                  </Button>
                </a>
              </div>
            </div>
            {breachesQuery.isLoading ? (
              <Skeleton className="h-40" />
            ) : (breachesQuery.data?.length ?? 0) === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-muted-foreground">
                  <CheckCircle2 className="h-10 w-10 mx-auto mb-2 text-emerald-500" />
                  No active SLA breaches. Nice work.
                </CardContent>
              </Card>
            ) : (
              <Card>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Severity</TableHead>
                      <TableHead>Ticket</TableHead>
                      <TableHead>Owner</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Age</TableHead>
                      <TableHead>Deadline</TableHead>
                      {isAdmin && <TableHead className="text-right">Action</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {breachesQuery.data!.map((b) => (
                      <TableRow key={b.id} data-testid={`row-breach-${b.id}`}>
                        <TableCell>
                          <Badge variant={b.severity === "breached" ? "destructive" : "secondary"}>
                            {b.severity === "breached" ? <AlertTriangle className="h-3 w-3 mr-1" /> : <Clock className="h-3 w-3 mr-1" />}
                            {b.severity.replace("_", " ")}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Link to={`/agent/tickets/${b.ticketId}`} className="font-medium hover:underline">
                            {b.ticketNumber}
                          </Link>
                          <div className="text-xs text-muted-foreground line-clamp-1">{b.subject}</div>
                          <div className="text-[10px] text-muted-foreground capitalize">{b.category}</div>
                        </TableCell>
                        <TableCell className="text-xs" data-testid={`cell-owner-${b.id}`}>
                          {b.assigneeName ?? <span className="text-amber-600">unassigned</span>}
                        </TableCell>
                        <TableCell className="capitalize">{b.priority}</TableCell>
                        <TableCell className="text-xs" data-testid={`cell-age-${b.id}`}>
                          {fmtMin(b.breachAgeMinutes)}
                        </TableCell>
                        <TableCell className="text-xs">{b.slaDeadline ? new Date(b.slaDeadline).toLocaleString() : "—"}</TableCell>
                        {isAdmin && (
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => ackBreach.mutate(b.id)}
                              disabled={ackBreach.isPending}
                              data-testid={`button-ack-${b.id}`}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Acknowledge
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
          </TabsContent>

          {/* ============ Workload ============ */}
          <TabsContent value="workload" className="space-y-4 mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Agent utilization</CardTitle>
                <CardDescription>Open tickets vs. each agent's max concurrent capacity.</CardDescription>
              </CardHeader>
              <CardContent>
                {workloadQuery.isLoading ? (
                  <Skeleton className="h-40" />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Agent</TableHead>
                        <TableHead>Tier</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Load</TableHead>
                        <TableHead>Oldest unanswered</TableHead>
                        <TableHead className="text-right">Open / Max</TableHead>
                        <TableHead className="w-[160px]">Utilization</TableHead>
                        {isAdmin && <TableHead className="w-[160px]">Reassign oldest to…</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {workloadQuery.data?.agents.map((a) => (
                        <TableRow key={a.userId} data-testid={`row-agent-${a.userId}`}>
                          <TableCell>{a.displayName}</TableCell>
                          <TableCell>L{a.tier}</TableCell>
                          <TableCell>
                            <Badge variant={a.isOnline ? "default" : "outline"} className="capitalize">
                              {a.presenceStatus}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                a.loadStatus === "overloaded"
                                  ? "destructive"
                                  : a.loadStatus === "underloaded"
                                  ? "secondary"
                                  : "default"
                              }
                              className="capitalize"
                              data-testid={`badge-load-${a.userId}`}
                            >
                              {a.loadStatus}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs" data-testid={`cell-oldest-${a.userId}`}>
                            {a.oldestUnansweredMinutes == null ? "—" : fmtMin(a.oldestUnansweredMinutes)}
                          </TableCell>
                          <TableCell className="text-right">{a.openTickets} / {a.maxConcurrent}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Progress value={Math.min(100, a.utilization)} className="h-2 flex-1" />
                              <span className="text-xs w-12 text-right">{a.utilization}%</span>
                            </div>
                          </TableCell>
                          {isAdmin && (
                            <TableCell>
                              <Select
                                value=""
                                onValueChange={(toUserId) => {
                                  if (a.openTickets === 0) {
                                    toast({ title: "Nothing to reassign", description: "Agent has no open tickets." });
                                    return;
                                  }
                                  quickReassign.mutate({ fromUserId: a.userId, toUserId });
                                }}
                                disabled={quickReassign.isPending || a.openTickets === 0}
                              >
                                <SelectTrigger className="h-8 text-xs" data-testid={`select-reassign-${a.userId}`}>
                                  <SelectValue placeholder="Pick agent…" />
                                </SelectTrigger>
                                <SelectContent>
                                  {(workloadQuery.data?.agents ?? [])
                                    .filter((other) => other.userId !== a.userId && other.active)
                                    .map((other) => (
                                      <SelectItem key={other.userId} value={other.userId}>
                                        {other.displayName} · {other.utilization}%
                                      </SelectItem>
                                    ))}
                                </SelectContent>
                              </Select>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Suggested rebalance</CardTitle>
                <CardDescription>
                  Pairs an overloaded agent (≥90% utilization) with an available agent (≤60%) sharing at least one skill.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {(workloadQuery.data?.suggestions ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No moves suggested right now.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {workloadQuery.data!.suggestions.map((s, i) => {
                      const fromAgent = workloadQuery.data!.agents.find((a) => a.userId === s.from);
                      const toAgent = workloadQuery.data!.agents.find((a) => a.userId === s.to);
                      return (
                        <li
                          key={i}
                          className="flex items-center justify-between gap-3 border rounded-md p-2"
                          data-testid={`suggestion-${i}`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium">
                              <Users className="inline h-3.5 w-3.5 mr-1" />
                              {fromAgent?.displayName ?? s.from} → {toAgent?.displayName ?? s.to}
                            </div>
                            <div className="text-xs text-muted-foreground">{s.reason}</div>
                            <div className="text-xs text-muted-foreground">Shared skills: {s.sharedSkills.join(", ")}</div>
                          </div>
                          {isAdmin && (
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={quickReassign.isPending}
                                onClick={() => quickReassign.mutate({ fromUserId: s.from, toUserId: s.to })}
                                data-testid={`button-quick-reassign-${i}`}
                              >
                                Reassign oldest
                              </Button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ============ Canned replies ============ */}
          <TabsContent value="canned" className="space-y-4 mt-4">
            <CannedRepliesPanel
              canned={cannedQuery.data ?? []}
              loading={cannedQuery.isLoading}
              isAdmin={isAdmin}
              currentUserId={currentUserId}
            />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function KpiTile({ label, value, sub, testid }: { label: string; value: React.ReactNode; sub?: string; testid?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold mt-1" data-testid={testid}>{value}</div>
        {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function CannedRepliesPanel({
  canned,
  loading,
  isAdmin,
  currentUserId,
}: {
  canned: CannedReply[];
  loading: boolean;
  isAdmin: boolean;
  currentUserId: string;
}) {
  const { toast } = useToast();
  const [editing, setEditing] = useState<Partial<CannedReply> | null>(null);
  const [open, setOpen] = useState(false);

  // Agents may only create/edit/delete their OWN personal templates; shared
  // templates are read-only for them (mirrors the server-side rules).
  const canManage = (c: CannedReply) =>
    isAdmin || (c.scope === "personal" && c.ownerUserId === currentUserId);

  const save = useMutation({
    mutationFn: async (body: Partial<CannedReply>) => {
      if (body.id) return apiRequest("PATCH", `/api/support-ops/canned-replies/${body.id}`, body);
      return apiRequest("POST", `/api/support-ops/canned-replies`, body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/canned-replies", { includeArchived: true }] });
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/canned-replies"] });
      setOpen(false);
      setEditing(null);
      toast({ title: "Saved" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/support-ops/canned-replies/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/support-ops/canned-replies", { includeArchived: true }] });
      queryClient.invalidateQueries({ queryKey: ["/api/support-agent/canned-replies"] });
      toast({ title: "Deleted" });
    },
  });

  const startNew = () => {
    setEditing({
      scope: isAdmin ? "shared" : "personal",
      category: "general",
      title: "",
      body: "",
      variables: [],
      archived: false,
    });
    setOpen(true);
  };

  const [filterScope, setFilterScope] = useState<string>("all");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const filtered = canned.filter((c) => {
    if (filterScope !== "all" && c.scope !== filterScope) return false;
    if (filterCategory !== "all" && c.category !== filterCategory) return false;
    return true;
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-base">Canned replies & macros</CardTitle>
          <CardDescription>
            {isAdmin
              ? "Shared templates are available to every agent. Personal templates are only visible to their author."
              : "Shared templates are read-only. You can create and manage your own personal templates."}
          </CardDescription>
        </div>
        <Button onClick={startNew} data-testid="button-new-canned">
          <Plus className="h-4 w-4 mr-1" /> {isAdmin ? "New template" : "New personal template"}
        </Button>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <Select value={filterScope} onValueChange={setFilterScope}>
            <SelectTrigger className="w-40" data-testid="select-canned-filter-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All scopes</SelectItem>
              <SelectItem value="shared">Shared</SelectItem>
              <SelectItem value="personal">Personal</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filterCategory} onValueChange={setFilterCategory}>
            <SelectTrigger className="w-44" data-testid="select-canned-filter-category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground ml-auto" data-testid="text-canned-count">
            {filtered.length} of {canned.length} templates
          </span>
        </div>
        {loading ? (
          <Skeleton className="h-40" />
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {canned.length === 0
              ? "No templates yet. Create one to share with the team."
              : "No templates match the current filters."}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Scope</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Variables</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((c) => (
                <TableRow key={c.id} data-testid={`row-canned-${c.id}`} className={c.archived ? "opacity-60" : ""}>
                  <TableCell>
                    <div className="font-medium">{c.title}</div>
                    <div className="text-xs text-muted-foreground line-clamp-1">{c.body}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={c.scope === "shared" ? "default" : "outline"} className="capitalize">
                      {c.scope}
                    </Badge>
                    {c.archived && <Badge variant="secondary" className="ml-2">archived</Badge>}
                  </TableCell>
                  <TableCell className="capitalize">{c.category}</TableCell>
                  <TableCell className="text-xs">{(c.variables ?? []).join(", ") || "—"}</TableCell>
                  <TableCell className="text-right">
                    {canManage(c) ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => { setEditing(c); setOpen(true); }}
                          data-testid={`button-edit-canned-${c.id}`}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => { if (confirm(`Delete "${c.title}"?`)) remove.mutate(c.id); }}
                          data-testid={`button-delete-canned-${c.id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">read-only</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit template" : "New template"}</DialogTitle>
            <DialogDescription>
              Use double-curly placeholders like <code>{"{{customer_name}}"}</code> to mark variables. Agents fill them when inserting.
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Scope</Label>
                  <Select
                    value={editing.scope ?? (isAdmin ? "shared" : "personal")}
                    onValueChange={(v) => setEditing({ ...editing, scope: v as "shared" | "personal" })}
                    disabled={!isAdmin}
                  >
                    <SelectTrigger data-testid="select-canned-scope"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {isAdmin && <SelectItem value="shared">Shared (team-wide)</SelectItem>}
                      <SelectItem value="personal">Personal (only me)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Category</Label>
                  <Select
                    value={editing.category ?? "general"}
                    onValueChange={(v) => setEditing({ ...editing, category: v })}
                  >
                    <SelectTrigger data-testid="select-canned-category"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label>Title</Label>
                <Input
                  value={editing.title ?? ""}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  placeholder="e.g. Activation troubleshooting steps"
                  data-testid="input-canned-title"
                />
              </div>
              <div>
                <Label>Body</Label>
                <Textarea
                  rows={8}
                  value={editing.body ?? ""}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                  placeholder={`Hi {{customer_name}},\n\nThanks for reaching out about {{topic}}. ...`}
                  data-testid="input-canned-body"
                />
              </div>
              <div>
                <Label>Variables (comma-separated)</Label>
                <Input
                  value={(editing.variables ?? []).join(", ")}
                  onChange={(e) => setEditing({ ...editing, variables: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })}
                  placeholder="customer_name, topic"
                  data-testid="input-canned-vars"
                />
              </div>
              {editing.id != null && (
                <div className="flex items-center gap-2">
                  <input
                    id="canned-archived"
                    type="checkbox"
                    checked={!!editing.archived}
                    onChange={(e) => setEditing({ ...editing, archived: e.target.checked })}
                    data-testid="checkbox-canned-archived"
                  />
                  <Label htmlFor="canned-archived" className="cursor-pointer">Archived (hidden from agent picker)</Label>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              onClick={() => editing && save.mutate(editing)}
              disabled={!editing?.title?.trim() || !editing?.body?.trim() || save.isPending}
              data-testid="button-save-canned"
            >
              {save.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <MessageSquare className="h-4 w-4 mr-1" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
