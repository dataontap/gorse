import { useState } from "react";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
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
import { ArrowLeft, Radio, Send, Clock, CheckCircle2, XCircle, AlertTriangle, Plus, RefreshCw, Zap, Users, MapPin, Shield, Megaphone, Eye, Trash2, Filter, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

import type { LucideIcon } from "lucide-react";

interface OtaPush {
  id: string;
  mode: string;
  status: string;
  targetMsisdn: string | null;
  targetAudience: Record<string, unknown> | null;
  simProfileBuild: string;
  files: string[] | null;
  scheduledAt: string | null;
  triggeredBy: string | null;
  lifecycleFlowId: string | null;
  metadata: Record<string, unknown> | null;
  deliveredCount: number;
  failedCount: number;
  totalCount: number;
  createdAt: string;
  updatedAt: string;
}

interface OtaLifecycleFlow {
  id: string;
  name: string;
  triggerEvent: string;
  conditions: Record<string, unknown> | null;
  simProfileBuild: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

interface CellBroadcast {
  id: string;
  type: string;
  title: string;
  message: string;
  cellIds: string[] | null;
  geographicArea: string | null;
  priority: string;
  scheduleType: string;
  recurrenceConfig: Record<string, unknown> | null;
  status: string;
  regulatoryType: string | null;
  deliveredCells: number;
  totalCells: number;
  sentAt: string | null;
  isRecurringActive: boolean;
  createdAt: string;
  updatedAt: string;
}

type DetailItem = OtaPush | CellBroadcast | OtaLifecycleFlow;

interface CreateOtaPushPayload {
  mode: string;
  simProfileBuild: string;
  status: string;
  targetMsisdn?: string;
  targetAudience?: Record<string, unknown>;
  scheduledAt?: string | null;
  triggeredBy?: string;
  totalCount?: number;
  files?: string[];
}

interface CreateOtaFlowPayload {
  name: string;
  triggerEvent: string;
  simProfileBuild: string;
  conditions: Record<string, unknown>;
  isActive: boolean;
}

interface CreateCellBroadcastPayload {
  type: string;
  title: string;
  message: string;
  geographicArea: string | null;
  priority: string;
  scheduleType: string;
  status: string;
  cellIds?: string[];
  totalCells?: number;
  recurrenceConfig?: Record<string, unknown>;
  isRecurringActive?: boolean;
}

const STATUS_CONFIG: Record<string, { icon: LucideIcon; color: string; bg: string }> = {
  pending: { icon: Clock, color: "text-yellow-600", bg: "bg-yellow-100 dark:bg-yellow-900/30" },
  in_progress: { icon: Loader2, color: "text-blue-600", bg: "bg-blue-100 dark:bg-blue-900/30" },
  delivered: { icon: CheckCircle2, color: "text-green-600", bg: "bg-green-100 dark:bg-green-900/30" },
  failed: { icon: XCircle, color: "text-red-600", bg: "bg-red-100 dark:bg-red-900/30" },
  draft: { icon: Clock, color: "text-gray-600", bg: "bg-gray-100 dark:bg-gray-900/30" },
  active: { icon: Zap, color: "text-emerald-600", bg: "bg-emerald-100 dark:bg-emerald-900/30" },
  sent: { icon: CheckCircle2, color: "text-green-600", bg: "bg-green-100 dark:bg-green-900/30" },
  completed: { icon: CheckCircle2, color: "text-green-600", bg: "bg-green-100 dark:bg-green-900/30" },
  cancelled: { icon: XCircle, color: "text-gray-500", bg: "bg-gray-100 dark:bg-gray-900/30" },
};

const PRIORITY_COLORS: Record<string, string> = {
  emergency: "bg-red-600 text-white",
  high: "bg-orange-500 text-white",
  normal: "bg-blue-500 text-white",
  low: "bg-gray-400 text-white",
};

const TRIGGER_LABELS: Record<string, string> = {
  activation: "On Activation",
  plan_change: "On Plan Change",
  roaming_entry: "On Roaming Entry",
  roaming_exit: "On Roaming Exit",
  suspension: "On Suspension",
  reactivation: "On Reactivation",
};

const REGULATORY_LABELS: Record<string, string> = {
  amber_alert: "AMBER Alert",
  public_safety: "Public Safety",
  extreme_weather: "Extreme Weather",
  presidential: "Presidential Alert",
};

function StatusBadge({ status }: { status: string }) {
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.pending;
  const Icon = config.icon;
  return (
    <Badge variant="outline" className={`${config.bg} ${config.color} border-0`}>
      <Icon className={`h-3 w-3 mr-1 ${status === "in_progress" ? "animate-spin" : ""}`} />
      {status.replace(/_/g, " ")}
    </Badge>
  );
}

function formatDate(dateStr: string | null) {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString();
}

function OtaDashboard({ pushes, flows }: { pushes: OtaPush[]; flows: OtaLifecycleFlow[] }) {
  const stats = {
    total: pushes.length,
    pending: pushes.filter(p => p.status === "pending").length,
    inProgress: pushes.filter(p => p.status === "in_progress").length,
    delivered: pushes.filter(p => p.status === "delivered").length,
    failed: pushes.filter(p => p.status === "failed").length,
    activeFlows: flows.filter(f => f.isActive).length,
  };

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-6">
      <Card className="p-4">
        <div className="text-2xl font-bold">{stats.total}</div>
        <div className="text-xs text-muted-foreground">Total Pushes</div>
      </Card>
      <Card className="p-4">
        <div className="text-2xl font-bold text-yellow-600">{stats.pending}</div>
        <div className="text-xs text-muted-foreground">Pending</div>
      </Card>
      <Card className="p-4">
        <div className="text-2xl font-bold text-blue-600">{stats.inProgress}</div>
        <div className="text-xs text-muted-foreground">In Progress</div>
      </Card>
      <Card className="p-4">
        <div className="text-2xl font-bold text-green-600">{stats.delivered}</div>
        <div className="text-xs text-muted-foreground">Delivered</div>
      </Card>
      <Card className="p-4">
        <div className="text-2xl font-bold text-red-600">{stats.failed}</div>
        <div className="text-xs text-muted-foreground">Failed</div>
      </Card>
      <Card className="p-4">
        <div className="text-2xl font-bold text-emerald-600">{stats.activeFlows}</div>
        <div className="text-xs text-muted-foreground">Active Flows</div>
      </Card>
    </div>
  );
}

export default function AdminOtaCellBroadcast() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("ota");
  const [otaSubTab, setOtaSubTab] = useState("dashboard");
  const [showNewPushDialog, setShowNewPushDialog] = useState(false);
  const [showNewFlowDialog, setShowNewFlowDialog] = useState(false);
  const [showNewBroadcastDialog, setShowNewBroadcastDialog] = useState(false);
  const [pushToDelete, setPushToDelete] = useState<{ id: string; label: string } | null>(null);
  const [otaPushToCancel, setOtaPushToCancel] = useState<{ id: string; label: string } | null>(null);
  const [broadcastToDelete, setBroadcastToDelete] = useState<{ id: string; label: string } | null>(null);
  const [showDetailDialog, setShowDetailDialog] = useState(false);
  const [detailItem, setDetailItem] = useState<DetailItem | null>(null);
  const [pushMode, setPushMode] = useState("single");
  const [pushFilter, setPushFilter] = useState("all");
  const [broadcastFilter, setBroadcastFilter] = useState("all");

  const [pushForm, setPushForm] = useState({
    targetMsisdn: "",
    simProfileBuild: "",
    scheduledAt: "",
    targetAudienceSegment: "",
    targetAudienceProfile: "",
    files: "",
  });

  const [flowForm, setFlowForm] = useState({
    name: "",
    triggerEvent: "activation",
    simProfileBuild: "",
    conditionsJson: "{}",
  });

  const [broadcastForm, setBroadcastForm] = useState({
    title: "",
    message: "",
    cellIds: "",
    geographicArea: "",
    priority: "normal",
    scheduleType: "one_time",
    recurrenceFrequency: "daily",
    recurrenceTime: "09:00",
  });

  const { data: pushes = [], isLoading: pushesLoading } = useQuery<OtaPush[]>({
    queryKey: ["/api/admin/ota/pushes"],
  });

  const { data: flows = [], isLoading: flowsLoading } = useQuery<OtaLifecycleFlow[]>({
    queryKey: ["/api/admin/ota/flows"],
  });

  const { data: broadcasts = [], isLoading: broadcastsLoading } = useQuery<CellBroadcast[]>({
    queryKey: ["/api/admin/cell-broadcast"],
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/ota/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/pushes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/flows"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/cell-broadcast"] });
      toast({ title: "Demo Data Seeded", description: "Sample OTA pushes, flows, and cell broadcasts created." });
    },
    onError: () => toast({ title: "Error", description: "Failed to seed demo data", variant: "destructive" }),
  });

  const createPushMutation = useMutation({
    mutationFn: (data: CreateOtaPushPayload) => apiRequest("POST", "/api/admin/ota/pushes", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/pushes"] });
      setShowNewPushDialog(false);
      resetPushForm();
      toast({ title: "OTA Push Created", description: "The OTA push has been queued." });
    },
    onError: () => toast({ title: "Error", description: "Failed to create OTA push", variant: "destructive" }),
  });

  const createFlowMutation = useMutation({
    mutationFn: (data: CreateOtaFlowPayload) => apiRequest("POST", "/api/admin/ota/flows", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/flows"] });
      setShowNewFlowDialog(false);
      resetFlowForm();
      toast({ title: "Lifecycle Flow Created", description: "The flow rule has been saved." });
    },
    onError: () => toast({ title: "Error", description: "Failed to create lifecycle flow", variant: "destructive" }),
  });

  const toggleFlowMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest("PATCH", `/api/admin/ota/flows/${id}`, { isActive }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/flows"] });
      toast({ title: "Flow Updated" });
    },
  });

  const deleteFlowMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("DELETE", `/api/admin/ota/flows/${id}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/flows"] });
      setPushToDelete(null);
      toast({ title: "OTA Flow Deleted" });
    },
  });

  const cancelPushMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("DELETE", `/api/admin/ota/pushes/${id}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ota/pushes"] });
      setOtaPushToCancel(null);
      toast({ title: "OTA Push Cancelled" });
    },
    onError: (err: Error) =>
      toast({ title: "Error", description: err.message || "Failed to cancel push", variant: "destructive" }),
  });

  const createBroadcastMutation = useMutation({
    mutationFn: (data: CreateCellBroadcastPayload) => apiRequest("POST", "/api/admin/cell-broadcast", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/cell-broadcast"] });
      setShowNewBroadcastDialog(false);
      resetBroadcastForm();
      toast({ title: "Cell Broadcast Created", description: "The broadcast has been created." });
    },
    onError: () => toast({ title: "Error", description: "Failed to create cell broadcast", variant: "destructive" }),
  });

  const toggleRecurringMutation = useMutation({
    mutationFn: ({ id, isRecurringActive }: { id: string; isRecurringActive: boolean }) =>
      apiRequest("PATCH", `/api/admin/cell-broadcast/${id}`, { isRecurringActive }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/cell-broadcast"] });
      toast({ title: "Broadcast Updated" });
    },
  });

  const deleteBroadcastMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("DELETE", `/api/admin/cell-broadcast/${id}`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/cell-broadcast"] });
      setBroadcastToDelete(null);
      toast({ title: "Broadcast Deleted" });
    },
  });

  function resetPushForm() {
    setPushForm({ targetMsisdn: "", simProfileBuild: "", scheduledAt: "", targetAudienceSegment: "", targetAudienceProfile: "", files: "" });
    setPushMode("single");
  }

  function resetFlowForm() {
    setFlowForm({ name: "", triggerEvent: "activation", simProfileBuild: "", conditionsJson: "{}" });
  }

  function resetBroadcastForm() {
    setBroadcastForm({ title: "", message: "", cellIds: "", geographicArea: "", priority: "normal", scheduleType: "one_time", recurrenceFrequency: "daily", recurrenceTime: "09:00" });
  }

  function handleCreatePush() {
    const data: CreateOtaPushPayload = {
      mode: pushMode,
      simProfileBuild: pushForm.simProfileBuild,
      status: "pending",
    };
    if (pushMode === "single") {
      data.targetMsisdn = pushForm.targetMsisdn;
      data.totalCount = 1;
    } else if (pushMode === "scheduled_batch") {
      data.targetAudience = {
        segment: pushForm.targetAudienceSegment,
        currentProfile: pushForm.targetAudienceProfile,
      };
      data.scheduledAt = pushForm.scheduledAt ? new Date(pushForm.scheduledAt).toISOString() : null;
    } else {
      data.triggeredBy = "lifecycle_flow";
    }
    if (pushForm.files) {
      try { data.files = JSON.parse(pushForm.files) as string[]; } catch { data.files = [pushForm.files]; }
    }
    createPushMutation.mutate(data);
  }

  function handleCreateFlow() {
    let conditions: Record<string, unknown> = {};
    try { conditions = JSON.parse(flowForm.conditionsJson) as Record<string, unknown>; } catch { /* keep empty */ }
    createFlowMutation.mutate({
      name: flowForm.name,
      triggerEvent: flowForm.triggerEvent,
      simProfileBuild: flowForm.simProfileBuild,
      conditions,
      isActive: true,
    });
  }

  function handleCreateBroadcast() {
    const cellIds = broadcastForm.cellIds
      ? broadcastForm.cellIds.split(",").map(s => s.trim()).filter(Boolean)
      : undefined;
    const data: CreateCellBroadcastPayload = {
      type: "custom",
      title: broadcastForm.title,
      message: broadcastForm.message,
      geographicArea: broadcastForm.geographicArea || null,
      priority: broadcastForm.priority,
      scheduleType: broadcastForm.scheduleType,
      status: "draft",
      cellIds,
      totalCells: cellIds ? cellIds.length : undefined,
    };
    if (broadcastForm.scheduleType === "recurring") {
      data.recurrenceConfig = {
        frequency: broadcastForm.recurrenceFrequency,
        time: broadcastForm.recurrenceTime,
      };
      data.isRecurringActive = true;
    }
    createBroadcastMutation.mutate(data);
  }

  const filteredPushes = pushFilter === "all" ? pushes : pushes.filter(p => p.status === pushFilter);
  const filteredBroadcasts = broadcastFilter === "all" ? broadcasts : broadcasts.filter(b => b.type === broadcastFilter);

  const isLoading = pushesLoading || flowsLoading || broadcastsLoading;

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
                <Radio className="h-6 w-6 text-primary" />
                OTA & Cell Broadcast
              </h1>
              <p className="text-muted-foreground">
                Manage Over-The-Air SIM profile pushes and cell broadcast messaging
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            {pushes.length === 0 && broadcasts.length === 0 && (
              <Button variant="outline" onClick={() => seedMutation.mutate()} disabled={seedMutation.isPending}>
                {seedMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
                Load Demo Data
              </Button>
            )}
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-6">
            <TabsTrigger value="ota" className="gap-2">
              <Send className="h-4 w-4" />
              OTA Management
            </TabsTrigger>
            <TabsTrigger value="cell-broadcast" className="gap-2">
              <Megaphone className="h-4 w-4" />
              Cell Broadcast
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ota">
            <OtaDashboard pushes={pushes} flows={flows} />

            <Tabs value={otaSubTab} onValueChange={setOtaSubTab}>
              <TabsList className="mb-4">
                <TabsTrigger value="dashboard">Push History</TabsTrigger>
                <TabsTrigger value="flows">Lifecycle Flows</TabsTrigger>
              </TabsList>

              <TabsContent value="dashboard">
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle>OTA Push History</CardTitle>
                        <CardDescription>Recent OTA pushes with delivery status</CardDescription>
                      </div>
                      <div className="flex gap-2">
                        <Select value={pushFilter} onValueChange={setPushFilter}>
                          <SelectTrigger className="w-[150px]">
                            <Filter className="h-4 w-4 mr-2" />
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Status</SelectItem>
                            <SelectItem value="pending">Pending</SelectItem>
                            <SelectItem value="in_progress">In Progress</SelectItem>
                            <SelectItem value="delivered">Delivered</SelectItem>
                            <SelectItem value="failed">Failed</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button onClick={() => setShowNewPushDialog(true)}>
                          <Plus className="h-4 w-4 mr-2" />
                          New OTA Push
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {isLoading ? (
                      <div className="flex items-center justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-primary" />
                      </div>
                    ) : filteredPushes.length === 0 ? (
                      <div className="text-center py-12 text-muted-foreground">
                        No OTA pushes found. Create one or load demo data.
                      </div>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Mode</TableHead>
                            <TableHead>Target</TableHead>
                            <TableHead>SIM Profile Build</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Progress</TableHead>
                            <TableHead>Triggered By</TableHead>
                            <TableHead>Created</TableHead>
                            <TableHead></TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredPushes.map(push => (
                            <TableRow key={push.id}>
                              <TableCell>
                                <Badge variant="outline" className="capitalize">
                                  {push.mode === "single" && <Send className="h-3 w-3 mr-1" />}
                                  {push.mode === "scheduled_batch" && <Users className="h-3 w-3 mr-1" />}
                                  {push.mode === "lifecycle" && <Zap className="h-3 w-3 mr-1" />}
                                  {push.mode.replace(/_/g, " ")}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                {push.mode === "single" ? (
                                  <span className="font-mono text-sm">{push.targetMsisdn}</span>
                                ) : push.targetAudience ? (
                                  <span className="text-sm">{String(push.targetAudience?.segment ?? "Batch")}</span>
                                ) : (
                                  <span className="text-sm text-muted-foreground">Lifecycle</span>
                                )}
                              </TableCell>
                              <TableCell>
                                <code className="text-xs bg-muted px-2 py-1 rounded">{push.simProfileBuild}</code>
                              </TableCell>
                              <TableCell><StatusBadge status={push.status} /></TableCell>
                              <TableCell>
                                <div className="flex items-center gap-2">
                                  <div className="w-20 bg-muted rounded-full h-2">
                                    <div
                                      className={`h-2 rounded-full ${push.status === "failed" ? "bg-red-500" : "bg-green-500"}`}
                                      style={{ width: `${push.totalCount > 0 ? ((push.deliveredCount || 0) / push.totalCount) * 100 : 0}%` }}
                                    />
                                  </div>
                                  <span className="text-xs text-muted-foreground">
                                    {push.deliveredCount}/{push.totalCount}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell className="text-sm text-muted-foreground">{push.triggeredBy || "—"}</TableCell>
                              <TableCell className="text-sm text-muted-foreground">{formatDate(push.createdAt)}</TableCell>
                              <TableCell>
                                <div className="flex items-center gap-1">
                                  <Button variant="ghost" size="sm" onClick={() => { setDetailItem(push); setShowDetailDialog(true); }}>
                                    <Eye className="h-4 w-4" />
                                  </Button>
                                  {(push.status === "pending" || push.status === "in_progress") && (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setOtaPushToCancel({ id: push.id, label: push.targetMsisdn || push.simProfileBuild || push.id })}
                                      data-testid={`button-cancel-push-${push.id}`}
                                    >
                                      <Trash2 className="h-4 w-4 text-red-500" />
                                    </Button>
                                  )}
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

              <TabsContent value="flows">
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle>Lifecycle Flows</CardTitle>
                        <CardDescription>Webhook-driven OTA push rules triggered by subscriber lifecycle events</CardDescription>
                      </div>
                      <Button onClick={() => setShowNewFlowDialog(true)}>
                        <Plus className="h-4 w-4 mr-2" />
                        New Flow Rule
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {flowsLoading ? (
                      <div className="flex items-center justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-primary" />
                      </div>
                    ) : flows.length === 0 ? (
                      <div className="text-center py-12 text-muted-foreground">
                        No lifecycle flows configured yet.
                      </div>
                    ) : (
                      <div className="grid md:grid-cols-2 gap-4">
                        {flows.map(flow => (
                          <Card key={flow.id} className={`p-4 ${flow.isActive ? "border-emerald-200 dark:border-emerald-800" : "opacity-60"}`}>
                            <div className="flex items-start justify-between mb-3">
                              <div>
                                <h4 className="font-semibold">{flow.name}</h4>
                                <Badge variant="outline" className="mt-1 text-xs">
                                  <Zap className="h-3 w-3 mr-1" />
                                  {TRIGGER_LABELS[flow.triggerEvent] || flow.triggerEvent}
                                </Badge>
                              </div>
                              <div className="flex items-center gap-2">
                                <Switch
                                  checked={flow.isActive}
                                  onCheckedChange={(checked) => toggleFlowMutation.mutate({ id: flow.id, isActive: checked })}
                                />
                                <Button variant="ghost" size="sm" onClick={() => setPushToDelete({ id: flow.id, label: flow.name })}>
                                  <Trash2 className="h-4 w-4 text-red-500" />
                                </Button>
                              </div>
                            </div>
                            <div className="space-y-2 text-sm">
                              <div>
                                <span className="text-muted-foreground">Profile Build: </span>
                                <code className="bg-muted px-2 py-0.5 rounded text-xs">{flow.simProfileBuild}</code>
                              </div>
                              {flow.conditions && Object.keys(flow.conditions as object).length > 0 && (
                                <div>
                                  <span className="text-muted-foreground">Conditions: </span>
                                  <span className="text-xs">{JSON.stringify(flow.conditions)}</span>
                                </div>
                              )}
                            </div>
                          </Card>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </TabsContent>

          <TabsContent value="cell-broadcast">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
              <Card className="p-4">
                <div className="text-2xl font-bold">{broadcasts.length}</div>
                <div className="text-xs text-muted-foreground">Total Broadcasts</div>
              </Card>
              <Card className="p-4">
                <div className="text-2xl font-bold text-red-600">
                  {broadcasts.filter(b => b.type === "regulatory").length}
                </div>
                <div className="text-xs text-muted-foreground">Regulatory Alerts</div>
              </Card>
              <Card className="p-4">
                <div className="text-2xl font-bold text-blue-600">
                  {broadcasts.filter(b => b.type === "custom").length}
                </div>
                <div className="text-xs text-muted-foreground">Custom Broadcasts</div>
              </Card>
              <Card className="p-4">
                <div className="text-2xl font-bold text-emerald-600">
                  {broadcasts.filter(b => b.scheduleType === "recurring" && b.isRecurringActive).length}
                </div>
                <div className="text-xs text-muted-foreground">Active Recurring</div>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Cell Broadcasts</CardTitle>
                    <CardDescription>Regulatory alerts and admin-created broadcasts</CardDescription>
                  </div>
                  <div className="flex gap-2">
                    <Select value={broadcastFilter} onValueChange={setBroadcastFilter}>
                      <SelectTrigger className="w-[160px]">
                        <Filter className="h-4 w-4 mr-2" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Types</SelectItem>
                        <SelectItem value="regulatory">Regulatory</SelectItem>
                        <SelectItem value="custom">Custom</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button onClick={() => setShowNewBroadcastDialog(true)}>
                      <Plus className="h-4 w-4 mr-2" />
                      Create Broadcast
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {broadcastsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  </div>
                ) : filteredBroadcasts.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    No broadcasts found. Create one or load demo data.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {filteredBroadcasts.map(broadcast => (
                      <Card key={broadcast.id} className={`p-4 ${broadcast.type === "regulatory" ? "border-l-4 border-l-red-500" : "border-l-4 border-l-blue-500"}`}>
                        <div className="flex items-start justify-between">
                          <div className="flex-1">
                            <div className="flex items-center gap-2 mb-2">
                              {broadcast.type === "regulatory" ? (
                                <Badge variant="destructive" className="text-xs">
                                  <AlertTriangle className="h-3 w-3 mr-1" />
                                  {broadcast.regulatoryType ? REGULATORY_LABELS[broadcast.regulatoryType] || broadcast.regulatoryType : "Regulatory"}
                                </Badge>
                              ) : (
                                <Badge variant="secondary" className="text-xs">
                                  <Megaphone className="h-3 w-3 mr-1" />
                                  Custom
                                </Badge>
                              )}
                              <Badge className={`text-xs ${PRIORITY_COLORS[broadcast.priority] || ""}`}>
                                {broadcast.priority}
                              </Badge>
                              <StatusBadge status={broadcast.status} />
                              {broadcast.scheduleType === "recurring" && (
                                <Badge variant="outline" className="text-xs">
                                  <RefreshCw className="h-3 w-3 mr-1" />
                                  Recurring
                                </Badge>
                              )}
                            </div>
                            <h4 className="font-semibold mb-1">{broadcast.title}</h4>
                            <p className="text-sm text-muted-foreground mb-2">{broadcast.message}</p>
                            <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                              {broadcast.geographicArea && (
                                <span className="flex items-center gap-1">
                                  <MapPin className="h-3 w-3" />
                                  {broadcast.geographicArea}
                                </span>
                              )}
                              {broadcast.cellIds && (
                                <span className="flex items-center gap-1">
                                  <Radio className="h-3 w-3" />
                                  {broadcast.cellIds.length} cell IDs
                                </span>
                              )}
                              {broadcast.sentAt && (
                                <span className="flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  Sent: {formatDate(broadcast.sentAt)}
                                </span>
                              )}
                              {broadcast.totalCells > 0 && (
                                <span>
                                  Delivery: {broadcast.deliveredCells}/{broadcast.totalCells} cells
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 ml-4">
                            {broadcast.scheduleType === "recurring" && broadcast.type === "custom" && (
                              <Switch
                                checked={broadcast.isRecurringActive}
                                onCheckedChange={(checked) => toggleRecurringMutation.mutate({ id: broadcast.id, isRecurringActive: checked })}
                              />
                            )}
                            {broadcast.type === "custom" && (
                              <Button variant="ghost" size="sm" onClick={() => setBroadcastToDelete({ id: broadcast.id, label: broadcast.title || broadcast.id })}>
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            )}
                            <Button variant="ghost" size="sm" onClick={() => { setDetailItem(broadcast); setShowDetailDialog(true); }}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog open={showNewPushDialog} onOpenChange={setShowNewPushDialog}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>New OTA Push</DialogTitle>
              <DialogDescription>Send a SIM profile update to devices</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Push Mode</Label>
                <Select value={pushMode} onValueChange={setPushMode}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="single">Single Push (one user)</SelectItem>
                    <SelectItem value="scheduled_batch">Scheduled Batch</SelectItem>
                    <SelectItem value="lifecycle">Lifecycle/Webhook</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {pushMode === "single" && (
                <div>
                  <Label>Target MSISDN</Label>
                  <Input
                    placeholder="+1234567890"
                    value={pushForm.targetMsisdn}
                    onChange={e => setPushForm(f => ({ ...f, targetMsisdn: e.target.value }))}
                  />
                </div>
              )}

              {pushMode === "scheduled_batch" && (
                <>
                  <div>
                    <Label>Target Audience Segment</Label>
                    <Input
                      placeholder="e.g., LTE Premium Users"
                      value={pushForm.targetAudienceSegment}
                      onChange={e => setPushForm(f => ({ ...f, targetAudienceSegment: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label>Current SIM Profile</Label>
                    <Input
                      placeholder="e.g., Dot-US-LTE-v2.2"
                      value={pushForm.targetAudienceProfile}
                      onChange={e => setPushForm(f => ({ ...f, targetAudienceProfile: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label>Schedule Date/Time</Label>
                    <Input
                      type="datetime-local"
                      value={pushForm.scheduledAt}
                      onChange={e => setPushForm(f => ({ ...f, scheduledAt: e.target.value }))}
                    />
                  </div>
                </>
              )}

              {pushMode === "lifecycle" && (
                <div className="p-3 bg-muted rounded-md text-sm text-muted-foreground">
                  Lifecycle pushes are triggered automatically by flow rules. Configure a lifecycle flow in the "Lifecycle Flows" tab instead.
                </div>
              )}

              <div>
                <Label>SIM Profile Build</Label>
                <Input
                  placeholder="e.g., Dot-US-LTE-v2.3"
                  value={pushForm.simProfileBuild}
                  onChange={e => setPushForm(f => ({ ...f, simProfileBuild: e.target.value }))}
                />
              </div>

              <div>
                <Label>Optional Files (JSON array or filename)</Label>
                <Input
                  placeholder='e.g., ["config.dat", "keys.bin"]'
                  value={pushForm.files}
                  onChange={e => setPushForm(f => ({ ...f, files: e.target.value }))}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowNewPushDialog(false); resetPushForm(); }}>Cancel</Button>
              <Button
                onClick={handleCreatePush}
                disabled={!pushForm.simProfileBuild || createPushMutation.isPending || pushMode === "lifecycle"}
              >
                {createPushMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                Send Push
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showNewFlowDialog} onOpenChange={setShowNewFlowDialog}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>New Lifecycle Flow</DialogTitle>
              <DialogDescription>Configure an automatic OTA push triggered by subscriber events</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Flow Name</Label>
                <Input
                  placeholder="e.g., EU Roaming Profile Push"
                  value={flowForm.name}
                  onChange={e => setFlowForm(f => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div>
                <Label>Trigger Event</Label>
                <Select value={flowForm.triggerEvent} onValueChange={v => setFlowForm(f => ({ ...f, triggerEvent: v }))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="activation">On Activation</SelectItem>
                    <SelectItem value="plan_change">On Plan Change</SelectItem>
                    <SelectItem value="roaming_entry">On Roaming Entry</SelectItem>
                    <SelectItem value="roaming_exit">On Roaming Exit</SelectItem>
                    <SelectItem value="suspension">On Suspension</SelectItem>
                    <SelectItem value="reactivation">On Reactivation</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>SIM Profile Build</Label>
                <Input
                  placeholder="e.g., Dot-US-5G-v1.0"
                  value={flowForm.simProfileBuild}
                  onChange={e => setFlowForm(f => ({ ...f, simProfileBuild: e.target.value }))}
                />
              </div>
              <div>
                <Label>Conditions (JSON)</Label>
                <Textarea
                  placeholder='{"planType": ["Premium"], "deviceCapability": "5G"}'
                  value={flowForm.conditionsJson}
                  onChange={e => setFlowForm(f => ({ ...f, conditionsJson: e.target.value }))}
                  rows={3}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowNewFlowDialog(false); resetFlowForm(); }}>Cancel</Button>
              <Button
                onClick={handleCreateFlow}
                disabled={!flowForm.name || !flowForm.simProfileBuild || createFlowMutation.isPending}
              >
                {createFlowMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plus className="h-4 w-4 mr-2" />}
                Create Flow
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showNewBroadcastDialog} onOpenChange={setShowNewBroadcastDialog}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Create Cell Broadcast</DialogTitle>
              <DialogDescription>Send a broadcast message to specific cell towers or geographic areas</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Title</Label>
                <Input
                  placeholder="Broadcast title"
                  value={broadcastForm.title}
                  onChange={e => setBroadcastForm(f => ({ ...f, title: e.target.value }))}
                />
              </div>
              <div>
                <Label>Message</Label>
                <Textarea
                  placeholder="Broadcast message content..."
                  value={broadcastForm.message}
                  onChange={e => setBroadcastForm(f => ({ ...f, message: e.target.value }))}
                  rows={3}
                />
              </div>
              <div>
                <Label>Target Cell IDs (comma-separated)</Label>
                <Input
                  placeholder="LAC-1001-CID-2001, LAC-1001-CID-2002"
                  value={broadcastForm.cellIds}
                  onChange={e => setBroadcastForm(f => ({ ...f, cellIds: e.target.value }))}
                />
              </div>
              <div>
                <Label>Geographic Area</Label>
                <Input
                  placeholder="e.g., Los Angeles Metro Area"
                  value={broadcastForm.geographicArea}
                  onChange={e => setBroadcastForm(f => ({ ...f, geographicArea: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Priority</Label>
                  <Select value={broadcastForm.priority} onValueChange={v => setBroadcastForm(f => ({ ...f, priority: v }))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="emergency">Emergency</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="normal">Normal</SelectItem>
                      <SelectItem value="low">Low</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Schedule</Label>
                  <Select value={broadcastForm.scheduleType} onValueChange={v => setBroadcastForm(f => ({ ...f, scheduleType: v }))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="one_time">One-Time</SelectItem>
                      <SelectItem value="recurring">Recurring</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {broadcastForm.scheduleType === "recurring" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Frequency</Label>
                    <Select value={broadcastForm.recurrenceFrequency} onValueChange={v => setBroadcastForm(f => ({ ...f, recurrenceFrequency: v }))}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="daily">Daily</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Time</Label>
                    <Input
                      type="time"
                      value={broadcastForm.recurrenceTime}
                      onChange={e => setBroadcastForm(f => ({ ...f, recurrenceTime: e.target.value }))}
                    />
                  </div>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowNewBroadcastDialog(false); resetBroadcastForm(); }}>Cancel</Button>
              <Button
                onClick={handleCreateBroadcast}
                disabled={!broadcastForm.title || !broadcastForm.message || createBroadcastMutation.isPending}
              >
                {createBroadcastMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Megaphone className="h-4 w-4 mr-2" />}
                Create Broadcast
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <DecisionRationaleDialog
          open={!!pushToDelete}
          onOpenChange={(o) => !o && setPushToDelete(null)}
          title="Delete OTA lifecycle flow"
          description={pushToDelete ? `Permanently delete OTA flow "${pushToDelete.label}". Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Delete flow"
          destructive
          isPending={deleteFlowMutation.isPending}
          onConfirm={(decision) => pushToDelete && deleteFlowMutation.mutate({ id: pushToDelete.id, decision })}
        />

        <DecisionRationaleDialog
          open={!!broadcastToDelete}
          onOpenChange={(o) => !o && setBroadcastToDelete(null)}
          title="Delete cell broadcast"
          description={broadcastToDelete ? `Permanently delete cell broadcast "${broadcastToDelete.label}". Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Delete broadcast"
          destructive
          isPending={deleteBroadcastMutation.isPending}
          onConfirm={(decision) => broadcastToDelete && deleteBroadcastMutation.mutate({ id: broadcastToDelete.id, decision })}
        />

        <DecisionRationaleDialog
          open={!!otaPushToCancel}
          onOpenChange={(o) => !o && setOtaPushToCancel(null)}
          title="Cancel OTA push"
          description={otaPushToCancel ? `Cancel pending OTA push for "${otaPushToCancel.label}". Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Cancel push"
          destructive
          isPending={cancelPushMutation.isPending}
          onConfirm={(decision) => otaPushToCancel && cancelPushMutation.mutate({ id: otaPushToCancel.id, decision })}
        />

        <Dialog open={showDetailDialog} onOpenChange={setShowDetailDialog}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Detail View</DialogTitle>
            </DialogHeader>
            {detailItem && (
              <div className="space-y-3">
                {Object.entries(detailItem).map(([key, value]) => (
                  <div key={key} className="flex gap-2">
                    <span className="text-sm font-medium text-muted-foreground min-w-[140px]">{key}:</span>
                    <span className="text-sm break-all">
                      {value === null ? "—" : typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}