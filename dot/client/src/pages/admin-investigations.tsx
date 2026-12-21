import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, Plus, ArrowLeft, AlertCircle, Activity, CheckCircle2, Clock, AlarmClock, Settings2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  INVESTIGATION_STATUSES,
  INVESTIGATION_SEVERITIES,
  type Investigation,
  type InvestigationSlaConfig,
} from "@shared/schema";

interface InvestigationWithSla extends Investigation {
  sla?: {
    budgetMinutes: number | null;
    deadlineAt: string | null;
    breached: boolean;
    ageMinutes: number;
    enabled: boolean;
  };
}

function formatDuration(mins: number): string {
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 24) return `${(mins / 60).toFixed(1)}h`;
  return `${(mins / (60 * 24)).toFixed(1)}d`;
}

const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  investigating: "Investigating",
  awaiting_verification: "Awaiting verification",
  closed: "Closed",
};
const STATUS_COLOR: Record<string, string> = {
  open: "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200",
  investigating: "bg-blue-100 text-blue-900 dark:bg-blue-900/30 dark:text-blue-200",
  awaiting_verification: "bg-purple-100 text-purple-900 dark:bg-purple-900/30 dark:text-purple-200",
  closed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-200",
};
const SEVERITY_COLOR: Record<string, string> = {
  low: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  medium: "bg-yellow-100 text-yellow-900 dark:bg-yellow-900/30 dark:text-yellow-200",
  high: "bg-orange-100 text-orange-900 dark:bg-orange-900/30 dark:text-orange-200",
  critical: "bg-red-100 text-red-900 dark:bg-red-900/30 dark:text-red-200",
};

export default function AdminInvestigations() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [showSla, setShowSla] = useState(false);
  const [breachingOnly, setBreachingOnly] = useState(false);

  const queryKey = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (severityFilter !== "all") params.set("severity", severityFilter);
    if (tagFilter.trim()) params.set("tag", tagFilter.trim());
    return params.toString();
  }, [search, statusFilter, severityFilter, tagFilter]);

  const { data, isLoading } = useQuery<{ investigations: InvestigationWithSla[]; total: number }>({
    queryKey: ["/api/investigations", queryKey],
    queryFn: async () => {
      const res = await fetch(`/api/investigations${queryKey ? `?${queryKey}` : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load investigations");
      return res.json();
    },
  });

  const { data: slaData } = useQuery<{ configs: InvestigationSlaConfig[] }>({
    queryKey: ["/api/investigations/sla-configs"],
    queryFn: async () => {
      const res = await fetch("/api/investigations/sla-configs", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load SLA configs");
      return res.json();
    },
  });
  const slaConfigs = slaData?.configs ?? [];

  // Create form state
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("medium");
  const [subscriberId, setSubscriberId] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [summary, setSummary] = useState("");
  const [tagsStr, setTagsStr] = useState("");
  const [expected, setExpected] = useState("");
  const [actual, setActual] = useState("");
  const [environment, setEnvironment] = useState("");
  const [reproStr, setReproStr] = useState("");
  const [brandId, setBrandId] = useState("");
  const [ownerUserId, setOwnerUserId] = useState("");

  const createMutation = useMutation({
    mutationFn: async () => {
      const tags = tagsStr.split(",").map((t) => t.trim()).filter(Boolean);
      const reproSteps = reproStr
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((description) => ({ description }));
      const body: Record<string, unknown> = {
        title,
        severity,
        summary: summary || undefined,
        expectedBehavior: expected || undefined,
        actualBehavior: actual || undefined,
        environment: environment || undefined,
        tags,
        reproSteps,
      };
      if (subscriberId.trim()) body.subscriberId = subscriberId.trim();
      if (ticketId.trim()) body.ticketId = parseInt(ticketId.trim(), 10);
      if (brandId.trim()) body.brandId = brandId.trim();
      if (ownerUserId.trim()) body.ownerUserId = ownerUserId.trim();
      const res = await apiRequest("POST", "/api/investigations", body);
      return res.json();
    },
    onSuccess: (created: Investigation) => {
      toast({ title: "Investigation created" });
      setShowCreate(false);
      setTitle("");
      setSummary("");
      setSubscriberId("");
      setTicketId("");
      setTagsStr("");
      setExpected("");
      setActual("");
      setEnvironment("");
      setReproStr("");
      setBrandId("");
      setOwnerUserId("");
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
      navigate(`/admin/investigations/${created.id}`);
    },
    onError: (err: any) => {
      toast({ title: "Failed to create investigation", description: err?.message, variant: "destructive" });
    },
  });

  const allItems = data?.investigations ?? [];
  const items = breachingOnly ? allItems.filter((i) => i.sla?.breached) : allItems;
  const breachCount = allItems.filter((i) => i.sla?.breached).length;

  const slaUpdateMutation = useMutation({
    mutationFn: async (vars: { severity: string; budgetMinutes?: number; enabled?: boolean }) => {
      const { severity: sev, ...body } = vars;
      const res = await apiRequest("PUT", `/api/investigations/sla-configs/${sev}`, body);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/investigations/sla-configs"] });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to update SLA", description: err?.message, variant: "destructive" });
    },
  });

  const runSlaCheckMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/investigations/sla-configs/run-check", {});
      return res.json();
    },
    onSuccess: (r: { checked: number; breaching: number; notified: number }) => {
      toast({
        title: "SLA check complete",
        description: `Checked ${r.checked} open, ${r.breaching} breaching, ${r.notified} notification(s) sent.`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
    },
    onError: (err: any) => {
      toast({ title: "SLA check failed", description: err?.message, variant: "destructive" });
    },
  });

  return (
    <div className="container mx-auto p-4 sm:p-6 max-w-7xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/admin">
            <Button variant="ghost" size="sm" className="-ml-2 mb-1 gap-1">
              <ArrowLeft className="h-4 w-4" /> Admin
            </Button>
          </Link>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Search className="h-6 w-6 text-blue-600" />
            Incident Investigations
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Frozen-snapshot cases for subscriber/network incidents with reproduction & verification.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {breachCount > 0 && (
            <Button
              variant={breachingOnly ? "default" : "outline"}
              size="sm"
              onClick={() => setBreachingOnly((v) => !v)}
              className={breachingOnly ? "" : "border-red-300 text-red-700 dark:border-red-700 dark:text-red-300"}
              data-testid="button-toggle-breaching"
            >
              <AlarmClock className="h-4 w-4 mr-1" />
              {breachCount} SLA breach{breachCount === 1 ? "" : "es"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setShowSla(true)} data-testid="button-sla-settings">
            <Settings2 className="h-4 w-4 mr-1" />
            SLA
          </Button>
          <Button onClick={() => setShowCreate(true)} data-testid="button-new-investigation">
            <Plus className="h-4 w-4 mr-1" />
            New Investigation
          </Button>
        </div>
      </div>

      <Card className="mb-4">
        <CardContent className="p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="md:col-span-2">
            <Label className="text-xs">Search</Label>
            <Input
              placeholder="Title, subscriber id, ticket #..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="input-search-investigations"
            />
          </div>
          <div>
            <Label className="text-xs">Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {INVESTIGATION_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Severity</Label>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {INVESTIGATION_SEVERITIES.map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-4">
            <Label className="text-xs">Tag</Label>
            <Input
              placeholder="Filter by tag"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
            />
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-16 text-center text-muted-foreground">
            <AlertCircle className="h-10 w-10 mx-auto mb-2 opacity-40" />
            <p>No investigations match your filters.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((inv) => {
            const breached = !!inv.sla?.breached;
            return (
            <Card
              key={inv.id}
              className={`hover:bg-muted/30 cursor-pointer transition-colors ${breached ? "border-red-400 dark:border-red-600 bg-red-50/40 dark:bg-red-950/20" : ""}`}
              onClick={() => navigate(`/admin/investigations/${inv.id}`)}
              data-testid={`row-investigation-${inv.id}`}
            >
              <CardContent className="p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge className={STATUS_COLOR[inv.status]}>{STATUS_LABEL[inv.status] ?? inv.status}</Badge>
                    <Badge className={SEVERITY_COLOR[inv.severity]}>{inv.severity}</Badge>
                    {breached && (
                      <Badge
                        className="bg-red-600 text-white hover:bg-red-700 gap-1"
                        data-testid={`badge-sla-breached-${inv.id}`}
                      >
                        <AlarmClock className="h-3 w-3" />
                        SLA breached
                        {inv.sla?.budgetMinutes && (
                          <span className="opacity-90">
                            · +{formatDuration(Math.max(0, (inv.sla.ageMinutes ?? 0) - inv.sla.budgetMinutes))}
                          </span>
                        )}
                      </Badge>
                    )}
                    {inv.tags?.slice(0, 5).map((t) => (
                      <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>
                    ))}
                  </div>
                  <h3 className="font-semibold mt-2">{inv.title}</h3>
                  <div className="flex gap-3 text-xs text-muted-foreground mt-1 flex-wrap">
                    {inv.subscriberLabel && <span>Subscriber: <span className="font-mono">{inv.subscriberLabel}</span></span>}
                    {inv.ticketLabel && <span>Ticket: <span className="font-mono">{inv.ticketLabel}</span></span>}
                    {inv.brandId && <span>Brand: <span className="font-mono">{inv.brandId}</span></span>}
                    {inv.ownerUserId && <span>Owner: <span className="font-mono">{inv.ownerUserId}</span></span>}
                    {inv.lastActivityAt && <span>Last activity {new Date(inv.lastActivityAt).toLocaleString()}</span>}
                    {inv.createdAt && <span>Created {new Date(inv.createdAt).toLocaleString()}</span>}
                    {inv.closedAt && <span>Closed {new Date(inv.closedAt).toLocaleString()}</span>}
                  </div>
                  {inv.summary && (
                    <p className="text-sm text-muted-foreground mt-2 line-clamp-2">{inv.summary}</p>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {inv.status === "closed" ? <CheckCircle2 className="h-4 w-4" /> :
                   inv.status === "investigating" ? <Activity className="h-4 w-4" /> :
                   <Clock className="h-4 w-4" />}
                </div>
              </CardContent>
            </Card>
            );
          })}
        </div>
      )}

      <Dialog open={showSla} onOpenChange={setShowSla}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>SLA budgets</DialogTitle>
            <DialogDescription>
              Open investigations breach their SLA when they stay open past the budget for their severity.
              Breaches notify the owner and admins (re-fires every 24h until closed).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {INVESTIGATION_SEVERITIES.map((sev) => {
              const cfg = slaConfigs.find((c) => c.severity === sev);
              return (
                <div key={sev} className="flex items-center gap-3 rounded border p-3">
                  <Badge className={SEVERITY_COLOR[sev]}>{sev}</Badge>
                  <div className="flex-1 grid grid-cols-2 gap-2">
                    <div>
                      <Label className="text-xs">Budget (minutes)</Label>
                      <Input
                        type="number"
                        min={1}
                        defaultValue={cfg?.budgetMinutes ?? 0}
                        onBlur={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (!Number.isFinite(v) || v <= 0 || v === cfg?.budgetMinutes) return;
                          slaUpdateMutation.mutate({ severity: sev, budgetMinutes: v });
                        }}
                        data-testid={`input-sla-budget-${sev}`}
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Status</Label>
                      <Select
                        value={cfg?.enabled ? "on" : "off"}
                        onValueChange={(v) =>
                          slaUpdateMutation.mutate({ severity: sev, enabled: v === "on" })
                        }
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="on">Enabled</SelectItem>
                          <SelectItem value="off">Disabled</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => runSlaCheckMutation.mutate()}
              disabled={runSlaCheckMutation.isPending}
              data-testid="button-run-sla-check"
            >
              {runSlaCheckMutation.isPending ? "Running..." : "Run check now"}
            </Button>
            <Button onClick={() => setShowSla(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Investigation</DialogTitle>
            <DialogDescription>
              Create a case. A snapshot of subscriber/network state will be captured automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Title *</Label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short description of the incident" data-testid="input-investigation-title" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Severity</Label>
                <Select value={severity} onValueChange={setSeverity}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {INVESTIGATION_SEVERITIES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Tags (comma-separated)</Label>
                <Input value={tagsStr} onChange={(e) => setTagsStr(e.target.value)} placeholder="roaming,handover" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Subscriber ID</Label>
                <Input value={subscriberId} onChange={(e) => setSubscriberId(e.target.value)} placeholder="Optional" />
              </div>
              <div>
                <Label>Ticket ID</Label>
                <Input value={ticketId} onChange={(e) => setTicketId(e.target.value)} placeholder="Optional" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Brand ID</Label>
                <Input value={brandId} onChange={(e) => setBrandId(e.target.value)} placeholder="Optional — auto-derived from subscriber" />
              </div>
              <div>
                <Label>Owner (user id)</Label>
                <Input value={ownerUserId} onChange={(e) => setOwnerUserId(e.target.value)} placeholder="Optional — assignee" />
              </div>
            </div>
            <div>
              <Label>Summary</Label>
              <Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} />
            </div>
            <div>
              <Label>Expected behavior</Label>
              <Textarea value={expected} onChange={(e) => setExpected(e.target.value)} rows={2} />
            </div>
            <div>
              <Label>Actual behavior</Label>
              <Textarea value={actual} onChange={(e) => setActual(e.target.value)} rows={2} />
            </div>
            <div>
              <Label>Environment</Label>
              <Textarea value={environment} onChange={(e) => setEnvironment(e.target.value)} rows={2} placeholder="Device, OS, region, network..." />
            </div>
            <div>
              <Label>Reproduction steps (one per line)</Label>
              <Textarea value={reproStr} onChange={(e) => setReproStr(e.target.value)} rows={4} placeholder="1. Connect to network\n2. Try to send SMS\n..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={!title.trim() || createMutation.isPending}
              data-testid="button-create-investigation"
            >
              {createMutation.isPending ? "Creating..." : "Create Investigation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
