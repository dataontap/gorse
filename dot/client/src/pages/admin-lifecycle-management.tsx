import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Link } from "wouter";
import { ArrowLeft, GitBranch, Plus, RefreshCw, Users, Clock, CheckCircle2, XCircle, Zap, Shield, Filter, Loader2, Trash2, Eye, Edit, Activity, Search } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface LifecycleAction {
  type: string;
  config: Record<string, unknown>;
}

interface LifecycleConfiguration {
  id: string;
  name: string;
  description: string | null;
  triggerEvent: string;
  conditions: Record<string, unknown> | null;
  actions: LifecycleAction[] | null;
  priority: number;
  isActive: boolean;
  planId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface LifecycleConfigPayload {
  name: string;
  description: string | null;
  triggerEvent: string;
  conditions: Record<string, unknown>;
  actions: LifecycleAction[];
  priority: number;
  isActive: boolean;
  planId: string | null;
}

interface LifecycleStats {
  totalActive: number;
  inGracePeriod: number;
  suspended: number;
  recentEvents: number;
  activeRules: number;
}

interface SubscriberEntry {
  id: number;
  userId: string;
  planId: string;
  status: string;
  msisdn: string | null;
  activatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  userName: string | null;
  userEmail: string | null;
  planName: string | null;
}

interface LifecycleEvent {
  id: number;
  subscriptionId: number;
  userId: string;
  eventType: string;
  fromState: string | null;
  toState: string | null;
  actorId: string | null;
  actorRole: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  userName: string | null;
  userEmail: string | null;
}

interface SubscriberOverviewResponse {
  subscribers: SubscriberEntry[];
  overview: Array<{ status: string; count: number }>;
}

const TRIGGER_EVENT_LABELS: Record<string, string> = {
  activation: "Activation",
  plan_change: "Plan Change",
  roaming_entry: "Roaming Entry",
  roaming_exit: "Roaming Exit",
  suspension: "Suspension",
  reactivation: "Reactivation",
  grace_period_start: "Grace Period Start",
  grace_period_end: "Grace Period End",
  payment_failure: "Payment Failure",
  usage_threshold: "Usage Threshold",
  expiry: "Expiry",
  termination: "Termination",
};

const ACTION_LABELS: Record<string, string> = {
  ota_push: "OTA Push",
  notification: "Notification",
  plan_downgrade: "Plan Downgrade",
  suspension: "Suspension",
  network_policy_change: "Network Policy Change",
};

const STATE_CONFIG: Record<string, { color: string; bg: string }> = {
  active: { color: "text-green-600", bg: "bg-green-100 dark:bg-green-900/30" },
  suspended: { color: "text-red-600", bg: "bg-red-100 dark:bg-red-900/30" },
  grace_period: { color: "text-yellow-600", bg: "bg-yellow-100 dark:bg-yellow-900/30" },
  expired: { color: "text-gray-600", bg: "bg-gray-100 dark:bg-gray-900/30" },
  created: { color: "text-blue-600", bg: "bg-blue-100 dark:bg-blue-900/30" },
  pending_activation: { color: "text-indigo-600", bg: "bg-indigo-100 dark:bg-indigo-900/30" },
  cancelled: { color: "text-orange-600", bg: "bg-orange-100 dark:bg-orange-900/30" },
  terminated: { color: "text-gray-500", bg: "bg-gray-200 dark:bg-gray-800/50" },
};

function formatDate(dateStr: string | null) {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString();
}

function StateBadge({ status }: { status: string }) {
  const config = STATE_CONFIG[status] || STATE_CONFIG.active;
  return (
    <Badge variant="outline" className={`${config.bg} ${config.color} border-0`}>
      {status.replace(/_/g, " ")}
    </Badge>
  );
}

function buildEventQueryString(filters: { eventType: string; subscriberSearch: string; dateFrom: string; dateTo: string }): string {
  const params = new URLSearchParams();
  if (filters.eventType !== "all") params.set("eventType", filters.eventType);
  if (filters.subscriberSearch) params.set("subscriberId", filters.subscriberSearch);
  if (filters.dateFrom) params.set("dateFrom", new Date(filters.dateFrom).toISOString());
  if (filters.dateTo) params.set("dateTo", new Date(filters.dateTo + "T23:59:59").toISOString());
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function invalidateAllLifecycleQueries(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ["/api/admin/lifecycle/stats"] });
  queryClient.invalidateQueries({ queryKey: ["/api/admin/lifecycle/configurations"] });
  queryClient.invalidateQueries({ queryKey: ["/api/admin/lifecycle/subscribers"] });
  queryClient.invalidateQueries({ queryKey: ["/api/admin/lifecycle/events"] });
}

export default function AdminLifecycleManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("configurations");
  const [showConfigDialog, setShowConfigDialog] = useState(false);
  const [editingConfig, setEditingConfig] = useState<LifecycleConfiguration | null>(null);
  const [subscriberStateFilter, setSubscriberStateFilter] = useState("all");
  const [eventTypeFilter, setEventTypeFilter] = useState("all");
  const [eventSubscriberSearch, setEventSubscriberSearch] = useState("");
  const [eventDateFrom, setEventDateFrom] = useState("");
  const [eventDateTo, setEventDateTo] = useState("");
  const [showEventDetailDialog, setShowEventDetailDialog] = useState(false);
  const [selectedSubscriber, setSelectedSubscriber] = useState<SubscriberEntry | null>(null);

  const [configForm, setConfigForm] = useState({
    name: "",
    description: "",
    triggerEvent: "activation",
    conditions: "{}",
    actions: '[{"type": "notification", "config": {}}]',
    priority: "0",
    isActive: true,
    planId: "",
  });

  const { data: stats, isLoading: statsLoading } = useQuery<LifecycleStats>({
    queryKey: ["/api/admin/lifecycle/stats"],
  });

  const { data: configurations = [], isLoading: configsLoading } = useQuery<LifecycleConfiguration[]>({
    queryKey: ["/api/admin/lifecycle/configurations"],
  });

  const { data: subscriberData, isLoading: subscribersLoading } = useQuery<SubscriberOverviewResponse>({
    queryKey: ["/api/admin/lifecycle/subscribers", subscriberStateFilter],
    queryFn: () => fetch(`/api/admin/lifecycle/subscribers?state=${subscriberStateFilter}`).then(r => r.json()),
  });

  const eventQueryString = buildEventQueryString({
    eventType: eventTypeFilter,
    subscriberSearch: eventSubscriberSearch,
    dateFrom: eventDateFrom,
    dateTo: eventDateTo,
  });

  const { data: events = [], isLoading: eventsLoading } = useQuery<LifecycleEvent[]>({
    queryKey: ["/api/admin/lifecycle/events", eventTypeFilter, eventSubscriberSearch, eventDateFrom, eventDateTo],
    queryFn: () => fetch(`/api/admin/lifecycle/events${eventQueryString}`).then(r => r.json()),
  });

  const { data: subscriberEvents = [] } = useQuery<LifecycleEvent[]>({
    queryKey: ["/api/admin/lifecycle/events", "subscriber-detail", selectedSubscriber?.id],
    queryFn: () => fetch(`/api/admin/lifecycle/events?subscriberId=${selectedSubscriber?.id}`).then(r => r.json()),
    enabled: !!selectedSubscriber,
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/lifecycle/seed"),
    onSuccess: () => {
      invalidateAllLifecycleQueries(queryClient);
      toast({ title: "Demo Data Loaded", description: "Lifecycle configurations, subscriber states, and events created." });
    },
    onError: () => toast({ title: "Error", description: "Failed to seed demo data", variant: "destructive" }),
  });

  const createConfigMutation = useMutation({
    mutationFn: (data: LifecycleConfigPayload) => apiRequest("POST", "/api/admin/lifecycle/configurations", data),
    onSuccess: () => {
      invalidateAllLifecycleQueries(queryClient);
      setShowConfigDialog(false);
      resetConfigForm();
      toast({ title: "Configuration Created" });
    },
    onError: () => toast({ title: "Error", description: "Failed to create configuration", variant: "destructive" }),
  });

  const updateConfigMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: LifecycleConfigPayload }) => apiRequest("PATCH", `/api/admin/lifecycle/configurations/${id}`, data),
    onSuccess: () => {
      invalidateAllLifecycleQueries(queryClient);
      setShowConfigDialog(false);
      setEditingConfig(null);
      resetConfigForm();
      toast({ title: "Configuration Updated" });
    },
    onError: () => toast({ title: "Error", description: "Failed to update configuration", variant: "destructive" }),
  });

  const deleteConfigMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/lifecycle/configurations/${id}`),
    onSuccess: () => {
      invalidateAllLifecycleQueries(queryClient);
      toast({ title: "Configuration Deleted" });
    },
    onError: () => toast({ title: "Error", description: "Failed to delete configuration", variant: "destructive" }),
  });

  const toggleConfigMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest("PATCH", `/api/admin/lifecycle/configurations/${id}`, { isActive }),
    onSuccess: () => {
      invalidateAllLifecycleQueries(queryClient);
      toast({ title: "Configuration Updated" });
    },
  });

  function resetConfigForm() {
    setConfigForm({
      name: "",
      description: "",
      triggerEvent: "activation",
      conditions: "{}",
      actions: '[{"type": "notification", "config": {}}]',
      priority: "0",
      isActive: true,
      planId: "",
    });
  }

  function openEditDialog(config: LifecycleConfiguration) {
    setEditingConfig(config);
    setConfigForm({
      name: config.name,
      description: config.description || "",
      triggerEvent: config.triggerEvent,
      conditions: JSON.stringify(config.conditions || {}, null, 2),
      actions: JSON.stringify(config.actions || [], null, 2),
      priority: String(config.priority),
      isActive: config.isActive,
      planId: config.planId || "",
    });
    setShowConfigDialog(true);
  }

  function handleSaveConfig() {
    let conditions: Record<string, unknown> = {};
    let actions: LifecycleAction[] = [];
    try {
      conditions = JSON.parse(configForm.conditions) as Record<string, unknown>;
    } catch {
      toast({ title: "Invalid JSON", description: "Conditions field contains invalid JSON", variant: "destructive" });
      return;
    }
    try {
      actions = JSON.parse(configForm.actions) as LifecycleAction[];
    } catch {
      toast({ title: "Invalid JSON", description: "Actions field contains invalid JSON", variant: "destructive" });
      return;
    }

    const payload: LifecycleConfigPayload = {
      name: configForm.name,
      description: configForm.description || null,
      triggerEvent: configForm.triggerEvent,
      conditions,
      actions,
      priority: parseInt(configForm.priority) || 0,
      isActive: configForm.isActive,
      planId: configForm.planId || null,
    };

    if (editingConfig) {
      updateConfigMutation.mutate({ id: editingConfig.id, data: payload });
    } else {
      createConfigMutation.mutate(payload);
    }
  }

  return (
    <div className="min-h-screen bg-muted dark:bg-background">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-4">
            <Link href="/admin">
              <Button variant="outline" size="icon">
                <ArrowLeft className="h-4 w-4" />
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <GitBranch className="h-6 w-6 text-primary" />
                Lifecycle Management
              </h1>
              <p className="text-muted-foreground">
                Configure subscriber lifecycle rules, view states, and monitor events
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => seedMutation.mutate()} disabled={seedMutation.isPending}>
              {seedMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
              Load Demo Data
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="h-4 w-4 text-green-600" />
              <span className="text-xs text-muted-foreground">Active Subscribers</span>
            </div>
            <div className="text-2xl font-bold text-green-600">
              {statsLoading ? "..." : stats?.totalActive || 0}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="h-4 w-4 text-yellow-600" />
              <span className="text-xs text-muted-foreground">In Grace Period</span>
            </div>
            <div className="text-2xl font-bold text-yellow-600">
              {statsLoading ? "..." : stats?.inGracePeriod || 0}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <XCircle className="h-4 w-4 text-red-600" />
              <span className="text-xs text-muted-foreground">Suspended</span>
            </div>
            <div className="text-2xl font-bold text-red-600">
              {statsLoading ? "..." : stats?.suspended || 0}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <Activity className="h-4 w-4 text-blue-600" />
              <span className="text-xs text-muted-foreground">Recent Events (24h)</span>
            </div>
            <div className="text-2xl font-bold text-blue-600">
              {statsLoading ? "..." : stats?.recentEvents || 0}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <Zap className="h-4 w-4 text-emerald-600" />
              <span className="text-xs text-muted-foreground">Active Rules</span>
            </div>
            <div className="text-2xl font-bold text-emerald-600">
              {statsLoading ? "..." : stats?.activeRules || 0}
            </div>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-6">
            <TabsTrigger value="configurations" className="gap-2">
              <Shield className="h-4 w-4" />
              Lifecycle Configurations
            </TabsTrigger>
            <TabsTrigger value="subscribers" className="gap-2">
              <Users className="h-4 w-4" />
              Subscriber Overview
            </TabsTrigger>
            <TabsTrigger value="events" className="gap-2">
              <Activity className="h-4 w-4" />
              Event Log
            </TabsTrigger>
          </TabsList>

          <TabsContent value="configurations">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Lifecycle Configurations</CardTitle>
                    <CardDescription>Define rules, triggers, and actions for subscriber lifecycle events</CardDescription>
                  </div>
                  <Button onClick={() => { resetConfigForm(); setEditingConfig(null); setShowConfigDialog(true); }}>
                    <Plus className="h-4 w-4 mr-2" />
                    New Configuration
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {configsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  </div>
                ) : configurations.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    No lifecycle configurations yet. Create one or load demo data.
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Trigger Event</TableHead>
                        <TableHead>Actions</TableHead>
                        <TableHead>Priority</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Manage</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {configurations.map((config) => (
                        <TableRow key={config.id}>
                          <TableCell>
                            <div>
                              <div className="font-medium">{config.name}</div>
                              {config.description && (
                                <div className="text-xs text-muted-foreground mt-0.5">{config.description}</div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">
                              {TRIGGER_EVENT_LABELS[config.triggerEvent] || config.triggerEvent}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {config.actions?.map((action, i) => (
                                <Badge key={i} variant="outline" className="text-xs">
                                  {ACTION_LABELS[action.type] || action.type}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell>{config.priority}</TableCell>
                          <TableCell>
                            <Switch
                              checked={config.isActive}
                              onCheckedChange={(checked) =>
                                toggleConfigMutation.mutate({ id: config.id, isActive: checked })
                              }
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex gap-1 justify-end">
                              <Button variant="ghost" size="icon" onClick={() => openEditDialog(config)}>
                                <Edit className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-destructive"
                                onClick={() => deleteConfigMutation.mutate(config.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="subscribers">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
              {(subscriberData?.overview || []).map((item) => (
                <Card
                  key={item.status}
                  className={`p-4 cursor-pointer transition-all ${subscriberStateFilter === item.status ? "ring-2 ring-primary" : ""}`}
                  onClick={() => setSubscriberStateFilter(subscriberStateFilter === item.status ? "all" : item.status)}
                >
                  <div className="flex items-center justify-between">
                    <StateBadge status={item.status} />
                    <span className="text-2xl font-bold">{item.count}</span>
                  </div>
                </Card>
              ))}
            </div>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Subscribers by Lifecycle State</CardTitle>
                    <CardDescription>
                      {subscriberStateFilter === "all"
                        ? "Showing all subscribers"
                        : `Filtered by: ${subscriberStateFilter.replace(/_/g, " ")}`}
                    </CardDescription>
                  </div>
                  {subscriberStateFilter !== "all" && (
                    <Button variant="outline" size="sm" onClick={() => setSubscriberStateFilter("all")}>
                      Clear Filter
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {subscribersLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  </div>
                ) : !subscriberData?.subscribers?.length ? (
                  <div className="text-center py-12 text-muted-foreground">
                    No subscribers found. Load demo data to see sample subscribers.
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Subscriber</TableHead>
                        <TableHead>MSISDN</TableHead>
                        <TableHead>Plan</TableHead>
                        <TableHead>State</TableHead>
                        <TableHead>Activated</TableHead>
                        <TableHead className="text-right">History</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {subscriberData.subscribers.map((sub) => (
                        <TableRow key={sub.id}>
                          <TableCell>
                            <div>
                              <div className="font-medium">{sub.userName || "Unknown"}</div>
                              <div className="text-xs text-muted-foreground">{sub.userEmail || sub.userId}</div>
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-sm">{sub.msisdn || "—"}</TableCell>
                          <TableCell>{sub.planName || sub.planId}</TableCell>
                          <TableCell><StateBadge status={sub.status} /></TableCell>
                          <TableCell className="text-sm">{formatDate(sub.activatedAt)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                setSelectedSubscriber(sub);
                                setShowEventDetailDialog(true);
                              }}
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="events">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Event Log</CardTitle>
                    <CardDescription>Real-time feed of lifecycle events across the system</CardDescription>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3 mt-4">
                  <Select value={eventTypeFilter} onValueChange={setEventTypeFilter}>
                    <SelectTrigger className="w-[180px]">
                      <Filter className="h-4 w-4 mr-2" />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Events</SelectItem>
                      <SelectItem value="activation">Activation</SelectItem>
                      <SelectItem value="plan_change">Plan Change</SelectItem>
                      <SelectItem value="state_transition">State Transition</SelectItem>
                      <SelectItem value="payment_received">Payment Received</SelectItem>
                      <SelectItem value="usage_alert">Usage Alert</SelectItem>
                      <SelectItem value="suspension">Suspension</SelectItem>
                      <SelectItem value="reactivation">Reactivation</SelectItem>
                      <SelectItem value="grace_period_start">Grace Period Start</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-2">
                    <Search className="h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Subscription ID"
                      value={eventSubscriberSearch}
                      onChange={(e) => setEventSubscriberSearch(e.target.value)}
                      className="w-[150px]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Label className="text-xs text-muted-foreground whitespace-nowrap">From</Label>
                    <Input
                      type="date"
                      value={eventDateFrom}
                      onChange={(e) => setEventDateFrom(e.target.value)}
                      className="w-[150px]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Label className="text-xs text-muted-foreground whitespace-nowrap">To</Label>
                    <Input
                      type="date"
                      value={eventDateTo}
                      onChange={(e) => setEventDateTo(e.target.value)}
                      className="w-[150px]"
                    />
                  </div>
                  {(eventTypeFilter !== "all" || eventSubscriberSearch || eventDateFrom || eventDateTo) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEventTypeFilter("all");
                        setEventSubscriberSearch("");
                        setEventDateFrom("");
                        setEventDateTo("");
                      }}
                    >
                      Clear Filters
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {eventsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  </div>
                ) : events.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    No lifecycle events found. Load demo data to see sample events.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {events.map((event) => (
                      <div
                        key={event.id}
                        className="flex items-start gap-4 p-3 rounded-lg border bg-card hover:bg-accent/50 transition-colors"
                      >
                        <div className="mt-1">
                          <Activity className="h-4 w-4 text-primary" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge variant="secondary" className="text-xs">
                              {event.eventType.replace(/_/g, " ")}
                            </Badge>
                            {event.fromState && event.toState && (
                              <span className="text-xs text-muted-foreground">
                                {event.fromState.replace(/_/g, " ")} → {event.toState.replace(/_/g, " ")}
                              </span>
                            )}
                          </div>
                          <div className="text-sm mt-1">
                            <span className="font-medium">{event.userName || "System"}</span>
                            <span className="text-muted-foreground"> · Subscription #{event.subscriptionId}</span>
                          </div>
                        </div>
                        <div className="text-xs text-muted-foreground whitespace-nowrap">
                          {formatDate(event.createdAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog open={showConfigDialog} onOpenChange={(open) => { setShowConfigDialog(open); if (!open) setEditingConfig(null); }}>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editingConfig ? "Edit Configuration" : "New Lifecycle Configuration"}</DialogTitle>
              <DialogDescription>
                Define a lifecycle rule with trigger events, conditions, and actions
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Name</Label>
                <Input
                  value={configForm.name}
                  onChange={(e) => setConfigForm({ ...configForm, name: e.target.value })}
                  placeholder="e.g., Welcome Activation Flow"
                />
              </div>
              <div>
                <Label>Description</Label>
                <Input
                  value={configForm.description}
                  onChange={(e) => setConfigForm({ ...configForm, description: e.target.value })}
                  placeholder="Brief description of this rule"
                />
              </div>
              <div>
                <Label>Trigger Event</Label>
                <Select value={configForm.triggerEvent} onValueChange={(v) => setConfigForm({ ...configForm, triggerEvent: v })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(TRIGGER_EVENT_LABELS).map(([key, label]) => (
                      <SelectItem key={key} value={key}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Conditions (JSON)</Label>
                <Textarea
                  value={configForm.conditions}
                  onChange={(e) => setConfigForm({ ...configForm, conditions: e.target.value })}
                  placeholder='{"plan_type": ["Base"]}'
                  rows={3}
                  className="font-mono text-sm"
                />
              </div>
              <div>
                <Label>Actions (JSON Array)</Label>
                <Textarea
                  value={configForm.actions}
                  onChange={(e) => setConfigForm({ ...configForm, actions: e.target.value })}
                  placeholder='[{"type": "notification", "config": {"template": "welcome"}}]'
                  rows={4}
                  className="font-mono text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Priority</Label>
                  <Input
                    type="number"
                    value={configForm.priority}
                    onChange={(e) => setConfigForm({ ...configForm, priority: e.target.value })}
                  />
                </div>
                <div className="flex items-center gap-2 pt-6">
                  <Switch
                    checked={configForm.isActive}
                    onCheckedChange={(checked) => setConfigForm({ ...configForm, isActive: checked })}
                  />
                  <Label>Active</Label>
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowConfigDialog(false); setEditingConfig(null); }}>Cancel</Button>
              <Button
                onClick={handleSaveConfig}
                disabled={!configForm.name || createConfigMutation.isPending || updateConfigMutation.isPending}
              >
                {(createConfigMutation.isPending || updateConfigMutation.isPending) && (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                )}
                {editingConfig ? "Update" : "Create"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showEventDetailDialog} onOpenChange={setShowEventDetailDialog}>
          <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Subscriber Event History</DialogTitle>
              <DialogDescription>
                {selectedSubscriber && (
                  <span>
                    {selectedSubscriber.userName || "Unknown"} · {selectedSubscriber.msisdn || "No MSISDN"} · <StateBadge status={selectedSubscriber.status} />
                  </span>
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {subscriberEvents.length === 0 ? (
                <div className="text-center py-6 text-muted-foreground">
                  No events found for this subscriber.
                </div>
              ) : (
                subscriberEvents.map((event) => (
                  <div key={event.id} className="flex items-start gap-3 p-3 rounded-lg border">
                    <div className="w-2 h-2 rounded-full bg-primary mt-2 flex-shrink-0" />
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary" className="text-xs">
                          {event.eventType.replace(/_/g, " ")}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{formatDate(event.createdAt)}</span>
                      </div>
                      {event.fromState && event.toState && (
                        <div className="text-sm text-muted-foreground mt-1">
                          {event.fromState.replace(/_/g, " ")} → {event.toState.replace(/_/g, " ")}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
