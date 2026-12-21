import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowLeft,
  Shield,
  AlertTriangle,
  Activity,
  DollarSign,
  Users,
  Filter,
  Download,
  RefreshCw,
  Plus,
  Trash2,
  Search,
  Loader2,
  CheckCircle2,
  Eye,
  ShieldCheck,
  ListChecks,
  Globe,
  ShieldAlert,
  Network,
  Flame,
  BellRing,
  Mail,
  MessageSquare,
  Bell,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConsentLinkedInsightsSection } from "@/components/ConsentLinkedInsightsSection";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface RiskEvent {
  id: string;
  category: string;
  severity: string;
  status: string;
  title: string;
  description: string | null;
  financialImpactUsd: string;
  subjectType: string | null;
  subjectId: string | null;
  subjectLabel: string | null;
  planId: string | null;
  country: string | null;
  region: string | null;
  isp: string | null;
  ipAddress: string | null;
  ruleId: string | null;
  ruleName: string | null;
  context: Record<string, unknown> | null;
  detectedAt: string | null;
  updatedAt: string | null;
}

interface RiskRule {
  id: string;
  name: string;
  description: string | null;
  category: string;
  severity: string;
  definition: Record<string, unknown>;
  action: string;
  financialImpactPerEvent: string;
  enabled: boolean;
  createdAt: string;
}

interface RiskWatch {
  id: string;
  type: string;
  value: string;
  label: string | null;
  reason: string | null;
  createdAt: string;
}

interface KpiResponse {
  openEvents: number;
  highSeverity: number;
  fraudSuspectSubscribers: number;
  atRiskPlans: number;
  financialExposure24h: number;
  financialExposure7d: number;
  financialExposure30d: number;
  total: number;
  byCategory: Record<string, number>;
  bySeverity: Record<string, number>;
}

interface NetworkHealth {
  regions: { region: string; count: number; critical: number; impact: number }[];
  authStorms: number;
  apiErrorSpikes: number;
  sessionChurn: number;
  networkEvents: RiskEvent[];
}

interface EventDetailResponse {
  event: RiskEvent;
  notes: { id: string; body: string; authorName: string; createdAt: string; action?: string | null }[];
  related: {
    usage: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    auth: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    priorEvents: RiskEvent[];
    activity: Array<Record<string, unknown>>;
    apiCalls: Array<Record<string, unknown>>;
  };
  breakdown: { total: number; items: { label: string; amountUsd: number }[]; source: unknown };
}

interface RiskAlertConfig {
  id: string;
  category: string;
  enabled: boolean;
  minSeverity: string;
  spikeCount: number;
  spikeWindowMinutes: number;
  financialThresholdUsd: string;
  channels: string[];
  emailRecipients: string[] | null;
  slackWebhookUrl: string | null;
  cooldownMinutes: number;
  updatedAt: string | null;
}

interface RiskAlertDispatch {
  id: string;
  category: string;
  trigger: string;
  severity: string | null;
  channel: string;
  status: string;
  eventId: string | null;
  message: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

const CHANNEL_OPTIONS = [
  { value: "inapp", label: "In-app", icon: Bell },
  { value: "email", label: "Email", icon: Mail },
  { value: "slack", label: "Slack", icon: MessageSquare },
];

const CATEGORY_LABEL: Record<string, string> = {
  fraud: "Fraud",
  high_usage: "High Usage / FUP",
  credit_abuse: "Credit / Wallet",
  auth_anomaly: "Auth Anomaly",
  restricted_destination: "Restricted Destination",
  lifecycle_anomaly: "Lifecycle Anomaly",
  network_event: "Network Event",
};

const STATUS_OPTIONS = ["open", "investigating", "mitigated", "dismissed"];
const SEVERITY_OPTIONS = ["low", "medium", "high", "critical"];

const ACTION_OPTIONS = [
  { value: "suspend_subscriber", label: "Suspend subscriber" },
  { value: "force_lifecycle", label: "Force lifecycle action" },
  { value: "block_destination", label: "Block destination" },
  { value: "throttle_plan", label: "Throttle plan" },
  { value: "freeze_wallet", label: "Freeze wallet" },
  { value: "escalate_lawful_intercept", label: "Escalate to Lawful Intercept" },
];

function severityBadge(sev: string) {
  const map: Record<string, string> = {
    critical: "bg-red-600 text-white",
    high: "bg-orange-500 text-white",
    medium: "bg-amber-400 text-amber-950",
    low: "bg-slate-300 text-slate-800",
  };
  return <Badge className={map[sev] ?? "bg-slate-200"}>{sev.toUpperCase()}</Badge>;
}

function statusBadge(status: string) {
  const map: Record<string, string> = {
    open: "bg-red-100 text-red-700 border-red-200",
    investigating: "bg-blue-100 text-blue-700 border-blue-200",
    mitigated: "bg-emerald-100 text-emerald-700 border-emerald-200",
    dismissed: "bg-slate-100 text-slate-700 border-slate-200",
  };
  return (
    <Badge variant="outline" className={map[status] ?? ""}>
      {status}
    </Badge>
  );
}

function fmtMoney(n: number | string | null | undefined) {
  const v = Number(n ?? 0);
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString();
}

function buildQueryString(filters: Record<string, unknown>) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") return;
    params.set(k, String(v));
  });
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export default function AdminRiskManagement() {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState("overview");
  type EventFilters = {
    severity?: string;
    category?: string;
    status?: string;
    country?: string;
    region?: string;
    planId?: string;
    subjectId?: string;
    minImpact?: number;
    search?: string;
    from?: string;
    to?: string;
  };
  const [filters, setFilters] = useState<EventFilters>({});
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [actionDraft, setActionDraft] = useState<{ action: string; details: string }>({
    action: "suspend_subscriber",
    details: "",
  });
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [watchDialogOpen, setWatchDialogOpen] = useState(false);

  const eventsQuery = useQuery<{ events: RiskEvent[]; total: number }>({
    queryKey: ["/api/admin/risk/events", filters],
    queryFn: async () => {
      const params = new URLSearchParams();
      Object.entries(filters).forEach(([k, v]) => {
        if (v === undefined || v === null || v === "") return;
        params.set(k, String(v));
      });
      const qs = params.toString();
      const res = await fetch(`/api/admin/risk/events${qs ? `?${qs}` : ""}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load events (${res.status})`);
      return res.json();
    },
  });
  const kpisQuery = useQuery<KpiResponse>({ queryKey: ["/api/admin/risk/summary/kpis"] });
  const healthQuery = useQuery<NetworkHealth>({ queryKey: ["/api/admin/risk/summary/network-health"] });
  const rulesQuery = useQuery<{ rules: RiskRule[] }>({ queryKey: ["/api/admin/risk/rules"] });
  const watchQuery = useQuery<{ entries: RiskWatch[] }>({ queryKey: ["/api/admin/risk/watchlist"] });

  const detailQuery = useQuery<EventDetailResponse>({
    queryKey: ["/api/admin/risk/events", openEventId],
    enabled: !!openEventId,
  });

  const reevaluate = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/risk/reevaluate"),
    onSuccess: async () => {
      toast({ title: "Re-evaluation complete", description: "Risk signals refreshed" });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["/api/admin/risk/events"] }),
        qc.invalidateQueries({ queryKey: ["/api/admin/risk/summary/kpis"] }),
        qc.invalidateQueries({ queryKey: ["/api/admin/risk/summary/network-health"] }),
      ]);
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) =>
      apiRequest("PATCH", `/api/admin/risk/events/${id}`, { status }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/events"] });
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/summary/kpis"] });
      if (openEventId) await qc.invalidateQueries({ queryKey: ["/api/admin/risk/events", openEventId] });
    },
  });

  const addNote = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: string }) =>
      apiRequest("POST", `/api/admin/risk/events/${id}/notes`, { body }),
    onSuccess: async () => {
      setNoteDraft("");
      if (openEventId) await qc.invalidateQueries({ queryKey: ["/api/admin/risk/events", openEventId] });
      toast({ title: "Note added" });
    },
  });

  const performAction = useMutation({
    mutationFn: async ({ id, action, details }: { id: string; action: string; details: string }) =>
      apiRequest("POST", `/api/admin/risk/events/${id}/action`, { action, details }),
    onSuccess: async () => {
      setActionDraft({ ...actionDraft, details: "" });
      if (openEventId) await qc.invalidateQueries({ queryKey: ["/api/admin/risk/events", openEventId] });
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/events"] });
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/summary/kpis"] });
      toast({ title: "Action recorded" });
    },
    onError: (e: Error) => toast({ title: "Action failed", description: e.message, variant: "destructive" }),
  });

  const createRule = useMutation({
    mutationFn: async (data: Record<string, unknown>) => apiRequest("POST", "/api/admin/risk/rules", data),
    onSuccess: async () => {
      setRuleDialogOpen(false);
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/rules"] });
      toast({ title: "Rule created" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const toggleRule = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) =>
      apiRequest("PATCH", `/api/admin/risk/rules/${id}`, { enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/admin/risk/rules"] }),
  });

  const deleteRule = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/admin/risk/rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/admin/risk/rules"] }),
  });

  const addWatch = useMutation({
    mutationFn: async (data: Record<string, unknown>) => apiRequest("POST", "/api/admin/risk/watchlist", data),
    onSuccess: async () => {
      setWatchDialogOpen(false);
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/watchlist"] });
      toast({ title: "Watchlist entry added" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const removeWatch = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/admin/risk/watchlist/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/admin/risk/watchlist"] }),
  });

  const alertConfigsQuery = useQuery<{ configs: RiskAlertConfig[] }>({
    queryKey: ["/api/admin/risk/alert-configs"],
  });
  const alertDispatchesQuery = useQuery<{ dispatches: RiskAlertDispatch[] }>({
    queryKey: ["/api/admin/risk/alert-dispatches"],
  });

  const updateAlertConfig = useMutation({
    mutationFn: async ({ category, data }: { category: string; data: Partial<RiskAlertConfig> }) =>
      apiRequest("PUT", `/api/admin/risk/alert-configs/${category}`, data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/alert-configs"] });
      toast({ title: "Alert config saved" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const evaluateSpikes = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/risk/alerts/evaluate-spikes"),
    onSuccess: async (res: Response) => {
      const data = await res.json().catch(() => ({}));
      toast({
        title: "Spike check complete",
        description: `Fired ${data.fired ?? 0} alert${data.fired === 1 ? "" : "s"}`,
      });
      await qc.invalidateQueries({ queryKey: ["/api/admin/risk/alert-dispatches"] });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const events = eventsQuery.data?.events ?? [];
  const kpis = kpisQuery.data;
  const health = healthQuery.data;

  const exportCsv = () => {
    const qs = buildQueryString(filters);
    window.open(`/api/admin/risk/events/export${qs}`, "_blank");
  };

  const distinctCountries = useMemo(
    () => Array.from(new Set(events.map((e) => e.country).filter(Boolean))) as string[],
    [events],
  );
  const distinctPlans = useMemo(
    () => Array.from(new Set(events.map((e) => e.planId).filter(Boolean))) as string[],
    [events],
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      <div className="border-b bg-white dark:bg-slate-800">
        <div className="container mx-auto flex flex-col sm:flex-row sm:items-center justify-between px-4 py-4 gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/admin">
              <Button variant="ghost" size="sm" data-testid="button-back-admin">
                <ArrowLeft className="mr-2 h-4 w-4 shrink-0" /> Admin
              </Button>
            </Link>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-semibold flex items-center gap-2">
                <Shield className="h-5 w-5 sm:h-6 sm:w-6 text-red-600 shrink-0" />
                <span className="truncate">Risk Management Center</span>
              </h1>
              <p className="text-sm text-slate-500 truncate">
                Network-wide guardrails for fraud, abuse, and uptime risk
              </p>
            </div>
          </div>
          <div className="flex gap-2 shrink-0 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              onClick={() => reevaluate.mutate()}
              disabled={reevaluate.isPending}
              data-testid="button-reevaluate"
            >
              {reevaluate.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-4 w-4" />
              )}
              Re-evaluate
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} data-testid="button-export">
              <Download className="mr-2 h-4 w-4" /> Export CSV
            </Button>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-4 py-6 space-y-6">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
          <KpiCard label="Open events" value={kpis?.openEvents ?? "—"} icon={AlertTriangle} accent="text-red-600" />
          <KpiCard label="High severity" value={kpis?.highSeverity ?? "—"} icon={Flame} accent="text-orange-600" />
          <KpiCard
            label="Fraud suspects"
            value={kpis?.fraudSuspectSubscribers ?? "—"}
            icon={Users}
            accent="text-rose-600"
          />
          <KpiCard label="At-risk plans" value={kpis?.atRiskPlans ?? "—"} icon={ListChecks} accent="text-amber-600" />
          <KpiCard
            label="Exposure 24h"
            value={kpis ? fmtMoney(kpis.financialExposure24h) : "—"}
            icon={DollarSign}
            accent="text-emerald-600"
          />
          <KpiCard
            label="Exposure 7d"
            value={kpis ? fmtMoney(kpis.financialExposure7d) : "—"}
            icon={DollarSign}
            accent="text-emerald-700"
          />
          <KpiCard
            label="Exposure 30d"
            value={kpis ? fmtMoney(kpis.financialExposure30d) : "—"}
            icon={DollarSign}
            accent="text-emerald-800"
          />
        </div>

        <Tabs value={tab} onValueChange={setTab} className="space-y-4">
          <div className="w-full overflow-x-auto pb-2 scrollbar-hide">
            <TabsList className="w-full sm:w-auto flex min-w-max">
              <TabsTrigger value="overview" data-testid="tab-overview" className="flex-1 sm:flex-none">
                <Activity className="mr-2 h-4 w-4 shrink-0" /> Overview
              </TabsTrigger>
              <TabsTrigger value="events" data-testid="tab-events" className="flex-1 sm:flex-none">
                <AlertTriangle className="mr-2 h-4 w-4 shrink-0" /> Events
              </TabsTrigger>
              <TabsTrigger value="rules" data-testid="tab-rules" className="flex-1 sm:flex-none">
                <ShieldAlert className="mr-2 h-4 w-4 shrink-0" /> Rules
              </TabsTrigger>
              <TabsTrigger value="watchlists" data-testid="tab-watchlists" className="flex-1 sm:flex-none">
                <Eye className="mr-2 h-4 w-4 shrink-0" /> Watchlists
              </TabsTrigger>
              <TabsTrigger value="network" data-testid="tab-network" className="flex-1 sm:flex-none">
                <Network className="mr-2 h-4 w-4 shrink-0" /> Network Health
              </TabsTrigger>
              <TabsTrigger value="alerts" data-testid="tab-alerts" className="flex-1 sm:flex-none">
                <BellRing className="mr-2 h-4 w-4 shrink-0" /> Alerts
              </TabsTrigger>
              <TabsTrigger value="consent-insights" data-testid="tab-consent-insights" className="flex-1 sm:flex-none">
                <ShieldCheck className="mr-2 h-4 w-4 shrink-0" /> Consent Insights
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="consent-insights" className="space-y-4">
            <ConsentLinkedInsightsSection framing="risk" />
          </TabsContent>

          <TabsContent value="overview" className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>By category</CardTitle>
                </CardHeader>
                <CardContent>
                  {kpis ? (
                    <div className="space-y-2">
                      {Object.entries(kpis.byCategory).map(([cat, count]) => (
                        <div key={cat} className="flex items-center justify-between text-sm">
                          <span>{CATEGORY_LABEL[cat] ?? cat}</span>
                          <Badge variant="secondary">{count}</Badge>
                        </div>
                      ))}
                      {Object.keys(kpis.byCategory).length === 0 && (
                        <p className="text-sm text-slate-500">No events yet.</p>
                      )}
                    </div>
                  ) : (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>By severity</CardTitle>
                </CardHeader>
                <CardContent>
                  {kpis ? (
                    <div className="space-y-2">
                      {SEVERITY_OPTIONS.map((s) => (
                        <div key={s} className="flex items-center justify-between text-sm">
                          {severityBadge(s)}
                          <Badge variant="secondary">{kpis.bySeverity[s] ?? 0}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  )}
                </CardContent>
              </Card>
            </div>
            <Card>
              <CardHeader>
                <CardTitle>Most recent events</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <EventsTable
                  events={events.slice(0, 8)}
                  loading={eventsQuery.isLoading}
                  onOpen={setOpenEventId}
                />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="events" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Filter className="h-5 w-5" /> Filters
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 md:grid-cols-4">
                  <div>
                    <Label>Search</Label>
                    <div className="relative">
                      <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
                      <Input
                        className="pl-8"
                        placeholder="Subscriber, IMSI, plan, IP"
                        value={filters.search ?? ""}
                        onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                        data-testid="input-search"
                      />
                    </div>
                  </div>
                  <div>
                    <Label>Severity</Label>
                    <Select
                      value={filters.severity ?? "all"}
                      onValueChange={(v) =>
                        setFilters({ ...filters, severity: v === "all" ? undefined : v })
                      }
                    >
                      <SelectTrigger data-testid="select-severity"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {SEVERITY_OPTIONS.map((s) => (
                          <SelectItem key={s} value={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Category</Label>
                    <Select
                      value={filters.category ?? "all"}
                      onValueChange={(v) =>
                        setFilters({ ...filters, category: v === "all" ? undefined : v })
                      }
                    >
                      <SelectTrigger data-testid="select-category"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {Object.entries(CATEGORY_LABEL).map(([k, l]) => (
                          <SelectItem key={k} value={k}>
                            {l}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Status</Label>
                    <Select
                      value={filters.status ?? "all"}
                      onValueChange={(v) =>
                        setFilters({ ...filters, status: v === "all" ? undefined : v })
                      }
                    >
                      <SelectTrigger data-testid="select-status"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {STATUS_OPTIONS.map((s) => (
                          <SelectItem key={s} value={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Country</Label>
                    <Select
                      value={filters.country ?? "all"}
                      onValueChange={(v) =>
                        setFilters({ ...filters, country: v === "all" ? undefined : v })
                      }
                    >
                      <SelectTrigger data-testid="select-country"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {distinctCountries.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Plan</Label>
                    <Select
                      value={filters.planId ?? "all"}
                      onValueChange={(v) =>
                        setFilters({ ...filters, planId: v === "all" ? undefined : v })
                      }
                    >
                      <SelectTrigger data-testid="select-plan"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {distinctPlans.map((p) => (
                          <SelectItem key={p} value={p}>
                            {p}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Subscriber</Label>
                    <Input
                      placeholder="user-id"
                      value={filters.subjectId ?? ""}
                      onChange={(e) => setFilters({ ...filters, subjectId: e.target.value })}
                      data-testid="input-subject"
                    />
                  </div>
                  <div>
                    <Label>Min impact (USD)</Label>
                    <Input
                      type="number"
                      min={0}
                      placeholder="0"
                      value={filters.minImpact ?? ""}
                      onChange={(e) =>
                        setFilters({
                          ...filters,
                          minImpact: e.target.value ? Number(e.target.value) : undefined,
                        })
                      }
                      data-testid="input-min-impact"
                    />
                  </div>
                  <div>
                    <Label>Region</Label>
                    <Input
                      placeholder="e.g. CA, EU-WEST-2"
                      value={filters.region ?? ""}
                      onChange={(e) =>
                        setFilters({ ...filters, region: e.target.value || undefined })
                      }
                      data-testid="input-region"
                    />
                  </div>
                  <div>
                    <Label>From</Label>
                    <Input
                      type="datetime-local"
                      value={filters.from ?? ""}
                      onChange={(e) =>
                        setFilters({ ...filters, from: e.target.value || undefined })
                      }
                      data-testid="input-from"
                    />
                  </div>
                  <div>
                    <Label>To</Label>
                    <Input
                      type="datetime-local"
                      value={filters.to ?? ""}
                      onChange={(e) =>
                        setFilters({ ...filters, to: e.target.value || undefined })
                      }
                      data-testid="input-to"
                    />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setFilters({})} data-testid="button-clear-filters">
                    Clear
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Risk events ({eventsQuery.data?.total ?? 0})</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <EventsTable
                  events={events}
                  loading={eventsQuery.isLoading}
                  error={eventsQuery.error as Error | null}
                  onOpen={setOpenEventId}
                />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="rules" className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Risk rules (Babysitter guardrails)</h2>
              <div className="flex gap-2 shrink-0 flex-wrap">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => window.open("/api/admin/risk/rules/export", "_blank")}
                  data-testid="button-export-rules"
                >
                  <Download className="mr-2 h-4 w-4" /> Export CSV
                </Button>
                <Dialog open={ruleDialogOpen} onOpenChange={setRuleDialogOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="button-add-rule">
                      <Plus className="mr-2 h-4 w-4" /> New rule
                    </Button>
                  </DialogTrigger>
                  <RuleDialog onSubmit={(data) => createRule.mutate(data)} pending={createRule.isPending} />
                </Dialog>
              </div>
            </div>
            <Card>
              <CardContent className="pt-4 overflow-x-auto">
                {rulesQuery.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <div className="min-w-[720px]">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Name</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Severity</TableHead>
                          <TableHead>Action</TableHead>
                          <TableHead>Impact / event</TableHead>
                          <TableHead>Enabled</TableHead>
                          <TableHead></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                      {(rulesQuery.data?.rules ?? []).map((r) => (
                        <TableRow key={r.id}>
                          <TableCell>
                            <div className="font-medium">{r.name}</div>
                            <div className="text-xs text-slate-500">{r.description}</div>
                          </TableCell>
                          <TableCell>{CATEGORY_LABEL[r.category] ?? r.category}</TableCell>
                          <TableCell>{severityBadge(r.severity)}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{r.action}</Badge>
                          </TableCell>
                          <TableCell>{fmtMoney(r.financialImpactPerEvent)}</TableCell>
                          <TableCell>
                            <Switch
                              checked={r.enabled}
                              onCheckedChange={(v) => toggleRule.mutate({ id: r.id, enabled: v })}
                              data-testid={`switch-rule-${r.id}`}
                            />
                          </TableCell>
                          <TableCell>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => deleteRule.mutate(r.id)}
                              data-testid={`button-delete-rule-${r.id}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(rulesQuery.data?.rules ?? []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center text-slate-500">
                            No rules defined.
                          </TableCell>
                        </TableRow>
                      )}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="watchlists" className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Watchlists</h2>
              <div className="flex gap-2 shrink-0 flex-wrap">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => window.open("/api/admin/risk/watchlist/export", "_blank")}
                  data-testid="button-export-watchlist"
                >
                  <Download className="mr-2 h-4 w-4" /> Export CSV
                </Button>
                <Dialog open={watchDialogOpen} onOpenChange={setWatchDialogOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="button-add-watch">
                      <Plus className="mr-2 h-4 w-4" /> Add entry
                    </Button>
                  </DialogTrigger>
                  <WatchDialog onSubmit={(d) => addWatch.mutate(d)} pending={addWatch.isPending} />
                </Dialog>
              </div>
            </div>
            <Card>
              <CardContent className="pt-4 overflow-x-auto">
                {watchQuery.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <div className="min-w-[720px]">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Type</TableHead>
                          <TableHead>Value</TableHead>
                          <TableHead>Label</TableHead>
                          <TableHead>Reason</TableHead>
                          <TableHead>Added</TableHead>
                          <TableHead></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                      {(watchQuery.data?.entries ?? []).map((w) => (
                        <TableRow key={w.id}>
                          <TableCell>
                            <Badge variant="outline">{w.type}</Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs">{w.value}</TableCell>
                          <TableCell>{w.label ?? "—"}</TableCell>
                          <TableCell className="text-sm text-slate-600">{w.reason ?? "—"}</TableCell>
                          <TableCell className="text-xs text-slate-500">{fmtTime(w.createdAt)}</TableCell>
                          <TableCell>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => removeWatch.mutate(w.id)}
                              data-testid={`button-remove-watch-${w.id}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(watchQuery.data?.entries ?? []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center text-slate-500">
                            No watchlist entries.
                          </TableCell>
                        </TableRow>
                      )}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="network" className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <KpiCard label="Auth storms" value={health?.authStorms ?? "—"} icon={ShieldAlert} accent="text-red-600" />
              <KpiCard
                label="API error spikes"
                value={health?.apiErrorSpikes ?? "—"}
                icon={Activity}
                accent="text-amber-600"
              />
              <KpiCard
                label="Session churn events"
                value={health?.sessionChurn ?? "—"}
                icon={Network}
                accent="text-blue-600"
              />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-5 w-5" /> Severity heatmap by region
                </CardTitle>
              </CardHeader>
              <CardContent>
                {healthQuery.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
                    {(health?.regions ?? []).map((r) => {
                      const intensity = Math.min(1, (r.critical + r.count / 4) / 6);
                      const bg = `rgba(220, 38, 38, ${0.1 + intensity * 0.8})`;
                      return (
                        <div
                          key={r.region}
                          className="rounded-lg p-3 text-white shadow-sm"
                          style={{ backgroundColor: bg }}
                        >
                          <div className="text-sm font-semibold">{r.region}</div>
                          <div className="text-xs">Events: {r.count}</div>
                          <div className="text-xs">High/Critical: {r.critical}</div>
                          <div className="text-xs">{fmtMoney(r.impact)}</div>
                        </div>
                      );
                    })}
                    {(health?.regions ?? []).length === 0 && (
                      <p className="text-sm text-slate-500">No regional data.</p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Recent network-impacting events</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <EventsTable
                  events={health?.networkEvents ?? []}
                  loading={healthQuery.isLoading}
                  onOpen={setOpenEventId}
                />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="alerts" className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold flex items-center gap-2">
                  <BellRing className="h-5 w-5 shrink-0" /> Alerting & Notifications
                </h2>
                <p className="text-sm text-slate-500 truncate">
                  Set per-category thresholds and channels. Critical events and spikes notify admins automatically.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => evaluateSpikes.mutate()}
                disabled={evaluateSpikes.isPending}
                data-testid="button-evaluate-spikes"
                className="shrink-0"
              >
                {evaluateSpikes.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 h-4 w-4" />
                )}
                Run spike check
              </Button>
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Per-category alert configuration</CardTitle>
              </CardHeader>
              <CardContent>
                {alertConfigsQuery.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <div className="space-y-3">
                    {(alertConfigsQuery.data?.configs ?? []).map((cfg) => (
                      <AlertConfigRow
                        key={cfg.id}
                        config={cfg}
                        onSave={(data) => updateAlertConfig.mutate({ category: cfg.category, data })}
                        pending={updateAlertConfig.isPending}
                      />
                    ))}
                    {(alertConfigsQuery.data?.configs ?? []).length === 0 && (
                      <p className="text-sm text-slate-500">No alert configs defined.</p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Recent dispatches</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                {alertDispatchesQuery.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (alertDispatchesQuery.data?.dispatches ?? []).length === 0 ? (
                  <p className="text-sm text-slate-500">No alerts have been dispatched yet.</p>
                ) : (
                  <div className="min-w-[720px]">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Time</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Trigger</TableHead>
                          <TableHead>Severity</TableHead>
                          <TableHead>Channel</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Message</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                      {(alertDispatchesQuery.data?.dispatches ?? []).map((d) => (
                        <TableRow key={d.id} data-testid={`row-dispatch-${d.id}`}>
                          <TableCell className="text-xs text-slate-500">{fmtTime(d.createdAt)}</TableCell>
                          <TableCell>{CATEGORY_LABEL[d.category] ?? d.category}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{d.trigger}</Badge>
                          </TableCell>
                          <TableCell>{d.severity ? severityBadge(d.severity) : "—"}</TableCell>
                          <TableCell>
                            <Badge variant="secondary">{d.channel}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={
                                d.status === "sent"
                                  ? "border-emerald-200 text-emerald-700"
                                  : d.status === "failed"
                                    ? "border-red-200 text-red-700"
                                    : "border-slate-200 text-slate-600"
                              }
                            >
                              {d.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-sm">{d.message}</TableCell>
                        </TableRow>
                      ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* Drawer */}
      <Sheet open={!!openEventId} onOpenChange={(o) => !o && setOpenEventId(null)}>
        <SheetContent className="w-full sm:max-w-2xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Event detail</SheetTitle>
          </SheetHeader>
          {detailQuery.isLoading ? (
            <div className="py-8 flex justify-center">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : detailQuery.data ? (
            <DrawerContent
              data={detailQuery.data}
              onChangeStatus={(status) =>
                updateStatus.mutate({ id: detailQuery.data!.event.id, status })
              }
              onAddNote={() =>
                openEventId && noteDraft.trim() && addNote.mutate({ id: openEventId, body: noteDraft })
              }
              noteDraft={noteDraft}
              setNoteDraft={setNoteDraft}
              actionDraft={actionDraft}
              setActionDraft={setActionDraft}
              onPerformAction={() =>
                openEventId &&
                performAction.mutate({
                  id: openEventId,
                  action: actionDraft.action,
                  details: actionDraft.details,
                })
              }
              pending={addNote.isPending || performAction.isPending || updateStatus.isPending}
            />
          ) : (
            <p className="text-sm text-slate-500 mt-4">Event not found.</p>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function KpiCard({
  label,
  value,
  icon: Icon,
  accent,
}: {
  label: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  accent?: string;
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs text-slate-500 truncate">{label}</div>
            <div className="text-xl font-semibold mt-1 truncate">{value}</div>
          </div>
          <Icon className={`h-6 w-6 shrink-0 ${accent ?? "text-slate-400"}`} />
        </div>
      </CardContent>
    </Card>
  );
}

function EventsTable({
  events,
  loading,
  error,
  onOpen,
}: {
  events: RiskEvent[];
  loading: boolean;
  error?: Error | null;
  onOpen: (id: string) => void;
}) {
  if (loading) return <Loader2 className="h-4 w-4 animate-spin" />;
  if (error)
    return <p className="text-sm text-red-600">Failed to load events: {error.message ?? String(error)}</p>;
  if (!events.length) return <p className="text-sm text-slate-500">No events match the current filters.</p>;
  return (
    <div className="min-w-[720px]">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Severity</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Subject / Plan</TableHead>
            <TableHead>Impact (USD)</TableHead>
            <TableHead>Detected</TableHead>
            <TableHead>Location / ISP</TableHead>
            <TableHead>Status</TableHead>
            <TableHead></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
        {events.map((e) => (
          <TableRow key={e.id} data-testid={`row-event-${e.id}`}>
            <TableCell>{severityBadge(e.severity)}</TableCell>
            <TableCell>{CATEGORY_LABEL[e.category] ?? e.category}</TableCell>
            <TableCell>
              <div className="font-medium text-sm">{e.title}</div>
              <div className="text-xs text-slate-500">
                {e.subjectLabel ?? e.subjectId ?? "—"}
                {e.planId ? ` · ${e.planId}` : ""}
              </div>
            </TableCell>
            <TableCell className="font-medium">{fmtMoney(e.financialImpactUsd)}</TableCell>
            <TableCell className="text-xs text-slate-500">{fmtTime(e.detectedAt)}</TableCell>
            <TableCell className="text-xs">
              {e.country ?? "—"}
              {e.isp ? ` · ${e.isp}` : ""}
            </TableCell>
            <TableCell>{statusBadge(e.status)}</TableCell>
            <TableCell>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpen(e.id)}
                data-testid={`button-open-event-${e.id}`}
              >
                Open
              </Button>
            </TableCell>
          </TableRow>
        ))}
        </TableBody>
      </Table>
    </div>
  );
}

function DrawerContent({
  data,
  onChangeStatus,
  onAddNote,
  noteDraft,
  setNoteDraft,
  actionDraft,
  setActionDraft,
  onPerformAction,
  pending,
}: {
  data: EventDetailResponse;
  onChangeStatus: (s: string) => void;
  onAddNote: () => void;
  noteDraft: string;
  setNoteDraft: (s: string) => void;
  actionDraft: { action: string; details: string };
  setActionDraft: (d: { action: string; details: string }) => void;
  onPerformAction: () => void;
  pending: boolean;
}) {
  const { event, notes, related, breakdown } = data;
  const timeline = useMemo(() => {
    const items: { label: string; time: string | null; icon: React.ComponentType<{ className?: string }> }[] = [
      { label: `Detected: ${event.title}`, time: event.detectedAt, icon: AlertTriangle },
    ];
    for (const n of notes) {
      items.push({
        label: n.action ? `Action: ${n.action}` : `Note by ${n.authorName}`,
        time: n.createdAt,
        icon: CheckCircle2,
      });
    }
    items.sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
    return items;
  }, [event, notes]);

  return (
    <div className="space-y-4 py-4">
      <div>
        <div className="flex items-center gap-2">
          {severityBadge(event.severity)}
          {statusBadge(event.status)}
          <Badge variant="outline">{CATEGORY_LABEL[event.category] ?? event.category}</Badge>
        </div>
        <h3 className="text-lg font-semibold mt-2">{event.title}</h3>
        {event.description && <p className="text-sm text-slate-600 mt-1">{event.description}</p>}
        <div className="grid grid-cols-2 gap-2 mt-3 text-xs">
          <div>
            <span className="text-slate-500">Subject:</span> {event.subjectLabel ?? event.subjectId ?? "—"}
          </div>
          <div>
            <span className="text-slate-500">Plan:</span> {event.planId ?? "—"}
          </div>
          <div>
            <span className="text-slate-500">Country:</span> {event.country ?? "—"}
          </div>
          <div>
            <span className="text-slate-500">ISP:</span> {event.isp ?? "—"}
          </div>
          <div>
            <span className="text-slate-500">IP:</span> {event.ipAddress ?? "—"}
          </div>
          <div>
            <span className="text-slate-500">Rule:</span> {event.ruleName ?? "—"}
          </div>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Financial impact</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold mb-2">{fmtMoney(breakdown.total)}</div>
          <div className="space-y-1 text-sm">
            {breakdown.items.map((b, i) => (
              <div key={i} className="flex justify-between">
                <span>{b.label}</span>
                <span className="font-medium">{fmtMoney(b.amountUsd)}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Investigator actions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label>Status</Label>
            <Select value={event.status} onValueChange={onChangeStatus}>
              <SelectTrigger data-testid="select-event-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Action</Label>
            <div className="flex gap-2">
              <Select
                value={actionDraft.action}
                onValueChange={(v) => setActionDraft({ ...actionDraft, action: v })}
              >
                <SelectTrigger data-testid="select-action"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ACTION_OPTIONS.map((a) => (
                    <SelectItem key={a.value} value={a.value}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Textarea
              className="mt-2"
              placeholder="Optional details"
              value={actionDraft.details}
              onChange={(e) => setActionDraft({ ...actionDraft, details: e.target.value })}
              data-testid="textarea-action-details"
            />
            <Button
              size="sm"
              className="mt-2"
              onClick={onPerformAction}
              disabled={pending}
              data-testid="button-perform-action"
            >
              {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Apply action
            </Button>
            {actionDraft.action === "escalate_lawful_intercept" && (
              <Link href="/admin/lawful-intercept">
                <Button size="sm" variant="link" className="ml-2" data-testid="link-lawful-intercept">
                  Open Lawful Intercept
                </Button>
              </Link>
            )}
          </div>
          <div>
            <Label>Add investigation note</Label>
            <Textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="What did you observe?"
              data-testid="textarea-note"
            />
            <Button size="sm" className="mt-2" onClick={onAddNote} disabled={!noteDraft.trim() || pending}>
              Save note
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Timeline</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-2 text-sm">
            {timeline.map((t, i) => (
              <li key={i} className="flex items-start gap-2">
                <t.icon className="h-4 w-4 mt-0.5 text-slate-500" />
                <div>
                  <div>{t.label}</div>
                  <div className="text-xs text-slate-500">{fmtTime(t.time)}</div>
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <RelatedSection title="Notes" rows={notes} render={(n: Record<string, any>) => `${n.authorName}: ${n.body}`} />
      <RelatedSection
        title="Recent usage"
        rows={related.usage}
        render={(u: Record<string, any>) => `${u.recordType} · ${u.amount} ${u.unit} (${fmtTime(u.createdAt)})`}
      />
      <RelatedSection
        title="Recent payments"
        rows={related.payments}
        render={(p: Record<string, any>) => `${p.status} · ${fmtMoney(p.amount)} ${p.currency} (${fmtTime(p.createdAt)})`}
      />
      <RelatedSection
        title="Auth transactions"
        rows={related.auth}
        render={(a: Record<string, any>) => `${a.status} · ${fmtTime(a.createdAt)}`}
      />
      <RelatedSection
        title="Network sessions"
        rows={related.sessions}
        render={(s: Record<string, any>) => `${s.networkType ?? "?"} · ${s.duration ?? 0}s · ${fmtTime(s.startTime)}`}
      />
      <RelatedSection
        title="Recent API calls"
        rows={related.apiCalls}
        render={(c: Record<string, any>) => `${c.method} ${c.path} → ${c.statusCode}`}
      />
      <RelatedSection
        title="Activity log"
        rows={related.activity}
        render={(a: Record<string, any>) => `${a.action} · ${a.description ?? ""}`}
      />
      <RelatedSection
        title="Prior events for subject"
        rows={related.priorEvents as unknown as Array<Record<string, unknown>>}
        render={(e: Record<string, any>) => `${e.severity} ${e.category} · ${fmtMoney(e.financialImpactUsd)} (${fmtTime(e.detectedAt)})`}
      />
    </div>
  );
}

function RelatedSection({
  title,
  rows,
  render,
}: {
  title: string;
  rows: Array<Record<string, unknown>>;
  render: (row: Record<string, unknown>) => string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {title} ({rows.length})
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-500">None</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {rows.slice(0, 8).map((row, i) => (
              <li key={i} className="text-slate-700">
                {render(row)}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RuleDialog({ onSubmit, pending }: { onSubmit: (data: Record<string, unknown>) => void; pending: boolean }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("high_usage");
  const [severity, setSeverity] = useState("medium");
  const [action, setAction] = useState("notify");
  const [impact, setImpact] = useState("0");
  const [metric, setMetric] = useState("threshold");
  const [threshold, setThreshold] = useState(0);
  const [windowMinutes, setWindowMinutes] = useState(60);

  const submit = () => {
    if (!name.trim()) return;
    onSubmit({
      name,
      description,
      category,
      severity,
      action,
      financialImpactPerEvent: impact,
      enabled: true,
      definition: { metric, operator: ">", threshold, windowMinutes },
    });
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>New risk rule</DialogTitle>
        <DialogDescription>Define a guardrail to detect risky behavior automatically.</DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div>
          <Label>Name</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} data-testid="input-rule-name" />
        </div>
        <div>
          <Label>Description</Label>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Category</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CATEGORY_LABEL).map(([k, l]) => (
                  <SelectItem key={k} value={k}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Severity</Label>
            <Select value={severity} onValueChange={setSeverity}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {SEVERITY_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Auto action</Label>
            <Select value={action} onValueChange={setAction}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="notify">Notify</SelectItem>
                <SelectItem value="throttle">Throttle</SelectItem>
                <SelectItem value="suspend">Suspend</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Impact / event (USD)</Label>
            <Input value={impact} onChange={(e) => setImpact(e.target.value)} />
          </div>
          <div>
            <Label>Metric</Label>
            <Input value={metric} onChange={(e) => setMetric(e.target.value)} />
          </div>
          <div>
            <Label>Threshold</Label>
            <Input
              type="number"
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
            />
          </div>
          <div>
            <Label>Window (minutes)</Label>
            <Input
              type="number"
              value={windowMinutes}
              onChange={(e) => setWindowMinutes(Number(e.target.value))}
            />
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button onClick={submit} disabled={pending || !name.trim()} data-testid="button-save-rule">
          {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Create
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function AlertConfigRow({
  config,
  onSave,
  pending,
}: {
  config: RiskAlertConfig;
  onSave: (data: Partial<RiskAlertConfig>) => void;
  pending: boolean;
}) {
  const [draft, setDraft] = useState({
    enabled: config.enabled,
    minSeverity: config.minSeverity,
    spikeCount: config.spikeCount,
    spikeWindowMinutes: config.spikeWindowMinutes,
    financialThresholdUsd: config.financialThresholdUsd,
    channels: config.channels ?? [],
    emailRecipients: (config.emailRecipients ?? []).join(", "),
    slackWebhookUrl: config.slackWebhookUrl ?? "",
    cooldownMinutes: config.cooldownMinutes,
  });
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify({
    enabled: config.enabled,
    minSeverity: config.minSeverity,
    spikeCount: config.spikeCount,
    spikeWindowMinutes: config.spikeWindowMinutes,
    financialThresholdUsd: config.financialThresholdUsd,
    channels: config.channels ?? [],
    emailRecipients: (config.emailRecipients ?? []).join(", "),
    slackWebhookUrl: config.slackWebhookUrl ?? "",
    cooldownMinutes: config.cooldownMinutes,
  }), [draft, config]);

  const toggleChannel = (val: string) => {
    setDraft((d) => ({
      ...d,
      channels: d.channels.includes(val) ? d.channels.filter((c) => c !== val) : [...d.channels, val],
    }));
  };

  const save = () => {
    onSave({
      enabled: draft.enabled,
      minSeverity: draft.minSeverity,
      spikeCount: Number(draft.spikeCount) || 1,
      spikeWindowMinutes: Number(draft.spikeWindowMinutes) || 1,
      financialThresholdUsd: String(draft.financialThresholdUsd),
      channels: draft.channels,
      emailRecipients: draft.emailRecipients
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      slackWebhookUrl: draft.slackWebhookUrl.trim() || null,
      cooldownMinutes: Number(draft.cooldownMinutes) || 1,
    } as Partial<RiskAlertConfig>);
  };

  return (
    <div className="border rounded-lg p-3 bg-white dark:bg-slate-800" data-testid={`alert-config-${config.category}`}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <Switch
            checked={draft.enabled}
            onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
            data-testid={`switch-alert-${config.category}`}
          />
          <div>
            <div className="font-semibold">{CATEGORY_LABEL[config.category] ?? config.category}</div>
            <div className="text-xs text-slate-500">Cooldown {draft.cooldownMinutes}m · {draft.channels.length} channel(s)</div>
          </div>
        </div>
        <div className="flex gap-1 flex-wrap">
          {CHANNEL_OPTIONS.map((c) => {
            const active = draft.channels.includes(c.value);
            const Icon = c.icon;
            return (
              <Button
                key={c.value}
                size="sm"
                variant={active ? "default" : "outline"}
                onClick={() => toggleChannel(c.value)}
                data-testid={`button-channel-${config.category}-${c.value}`}
              >
                <Icon className="h-3 w-3 mr-1 shrink-0" /> {c.label}
              </Button>
            );
          })}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mt-3">
        <div>
          <Label className="text-xs">Min severity</Label>
          <Select value={draft.minSeverity} onValueChange={(v) => setDraft({ ...draft, minSeverity: v })}>
            <SelectTrigger data-testid={`select-min-severity-${config.category}`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {SEVERITY_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>{s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Spike count</Label>
          <Input
            type="number"
            min={1}
            value={draft.spikeCount}
            onChange={(e) => setDraft({ ...draft, spikeCount: Number(e.target.value) })}
            data-testid={`input-spike-count-${config.category}`}
          />
        </div>
        <div>
          <Label className="text-xs">Window (min)</Label>
          <Input
            type="number"
            min={1}
            value={draft.spikeWindowMinutes}
            onChange={(e) => setDraft({ ...draft, spikeWindowMinutes: Number(e.target.value) })}
          />
        </div>
        <div>
          <Label className="text-xs">$ threshold</Label>
          <Input
            type="number"
            min={0}
            step="0.01"
            value={draft.financialThresholdUsd}
            onChange={(e) => setDraft({ ...draft, financialThresholdUsd: e.target.value })}
            data-testid={`input-financial-threshold-${config.category}`}
          />
        </div>
        <div>
          <Label className="text-xs">Cooldown (min)</Label>
          <Input
            type="number"
            min={1}
            value={draft.cooldownMinutes}
            onChange={(e) => setDraft({ ...draft, cooldownMinutes: Number(e.target.value) })}
          />
        </div>
        <div className="flex items-end">
          <Button
            size="sm"
            disabled={!dirty || pending}
            onClick={save}
            className="w-full"
            data-testid={`button-save-alert-${config.category}`}
          >
            {pending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
            Save
          </Button>
        </div>
      </div>
      {(draft.channels.includes("email") || draft.channels.includes("slack")) && (
        <div className="grid md:grid-cols-2 gap-3 mt-3">
          {draft.channels.includes("email") && (
            <div>
              <Label className="text-xs">Email recipients (comma separated)</Label>
              <Input
                placeholder="ops@example.com, oncall@example.com"
                value={draft.emailRecipients}
                onChange={(e) => setDraft({ ...draft, emailRecipients: e.target.value })}
                data-testid={`input-emails-${config.category}`}
              />
            </div>
          )}
          {draft.channels.includes("slack") && (
            <div>
              <Label className="text-xs">Slack webhook URL</Label>
              <Input
                placeholder="https://hooks.slack.com/services/..."
                value={draft.slackWebhookUrl}
                onChange={(e) => setDraft({ ...draft, slackWebhookUrl: e.target.value })}
                data-testid={`input-slack-${config.category}`}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WatchDialog({ onSubmit, pending }: { onSubmit: (d: Record<string, unknown>) => void; pending: boolean }) {
  const [type, setType] = useState("subscriber");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [reason, setReason] = useState("");

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Add watchlist entry</DialogTitle>
        <DialogDescription>Matches automatically raise risk events.</DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div>
          <Label>Type</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="subscriber">Subscriber</SelectItem>
              <SelectItem value="plan">Plan</SelectItem>
              <SelectItem value="ip">IP</SelectItem>
              <SelectItem value="destination">Destination</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Value</Label>
          <Input value={value} onChange={(e) => setValue(e.target.value)} data-testid="input-watch-value" />
        </div>
        <div>
          <Label>Label</Label>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div>
          <Label>Reason</Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button
          onClick={() => onSubmit({ type, value, label, reason })}
          disabled={pending || !value.trim()}
          data-testid="button-save-watch"
        >
          {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Add
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
