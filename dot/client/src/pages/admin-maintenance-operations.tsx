import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  ArrowLeft,
  Plus,
  Loader2,
  Save,
  X,
  Search,
  ClipboardList,
  CheckCircle,
  XCircle,
  Clock,
  Play,
  Send,
  Eye,
  FileText,
  Wrench,
  Network,
  Server,
  Globe,
  Shield,
  Sparkles,
  Baby,
  Activity,
  BarChart3,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  CalendarClock,
  Zap,
  Lightbulb,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
import { MopAgentChat } from "@/components/scoped-agents";

interface MaintenanceOperation {
  id: number;
  mopNumber: string;
  title: string;
  description: string | null;
  brandId: string | null;
  changeType: string;
  status: string;
  changes: any;
  rollbackPlan: string | null;
  scheduledAt: string | null;
  babysitterEnabled: boolean;
  babysitterDurationHours: number | null;
  babysitterIntervalMinutes: number | null;
  initiatedBy: string | null;
  initiatedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  executedAt: string | null;
  completedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Brand {
  id: string;
  name: string;
}

interface AppUser {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  role?: string;
}

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200",
  pending_approval: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
  approved: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  rejected: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  executed: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  completed: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Pending Approval",
  approved: "Approved",
  rejected: "Rejected",
  executed: "Executed",
  completed: "Completed",
};

const CHANGE_TYPE_LABELS: Record<string, string> = {
  ip_range: "IP Range",
  port_config: "Port Configuration",
  ims_config: "IMS Configuration",
  peering_sbc: "Peering / SBC",
};

const CHANGE_TYPE_ICONS: Record<string, any> = {
  ip_range: Network,
  port_config: Server,
  ims_config: Globe,
  peering_sbc: Shield,
};

export default function AdminMaintenanceOperations() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [viewMop, setViewMop] = useState<MaintenanceOperation | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterChangeType, setFilterChangeType] = useState<string>("all");
  const [filterBrand, setFilterBrand] = useState<string>("all");
  const [rejectReason, setRejectReason] = useState("");
  const [showRejectDialog, setShowRejectDialog] = useState<MaintenanceOperation | null>(null);
  const [activeTab, setActiveTab] = useState("mops");
  const [pendingApprove, setPendingApprove] = useState<{ id: number; action: string; mopNumber: string } | null>(null);
  const [pendingReject, setPendingReject] = useState<{ id: number; mopNumber: string; reason: string } | null>(null);

  const { data: currentUser } = useQuery<AppUser>({
    queryKey: ["/api/auth/user"],
  });

  const { data: mops = [], isLoading } = useQuery<MaintenanceOperation[]>({
    queryKey: ["/api/admin/maintenance-operations"],
  });

  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
  });

  const { data: users = [] } = useQuery<AppUser[]>({
    queryKey: ["/api/admin/users-list"],
  });

  const canCreateMop = currentUser?.role === "admin" || currentUser?.role === "owner";

  const getUserName = (userId: string | null) => {
    if (!userId) return "—";
    const user = users.find((u: any) => u.id === userId);
    if (user) return `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email;
    return userId.substring(0, 8) + "...";
  };

  const getBrandName = (brandId: string | null) => {
    if (!brandId) return "—";
    const brand = brands.find(b => b.id === brandId);
    return brand ? brand.name : brandId.substring(0, 8) + "...";
  };

  const filteredMops = mops.filter(mop => {
    if (filterStatus !== "all" && mop.status !== filterStatus) return false;
    if (filterChangeType !== "all" && mop.changeType !== filterChangeType) return false;
    if (filterBrand !== "all" && mop.brandId !== filterBrand) return false;
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      return (
        mop.mopNumber.toLowerCase().includes(term) ||
        mop.title.toLowerCase().includes(term) ||
        (mop.description || "").toLowerCase().includes(term)
      );
    }
    return true;
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/admin/maintenance-operations", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/maintenance-operations"] });
      setShowCreate(false);
      toast({ title: "Created", description: "MOP created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create MOP", variant: "destructive" });
    },
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/maintenance-operations/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/maintenance-operations"] });
      toast({ title: "Seeded", description: "Example MOP created with TLS certificate update scenario." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to seed example MOP", variant: "destructive" });
    },
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, action, body, decision }: { id: number; action: string; body?: any; decision: DecisionRationale }) =>
      apiRequest("POST", `/api/admin/maintenance-operations/${id}/${action}`, { ...(body || {}), decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/maintenance-operations"] });
      setViewMop(null);
      setShowRejectDialog(null);
      setRejectReason("");
      toast({ title: "Updated", description: "MOP status updated successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update MOP", variant: "destructive" });
    },
  });

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "—";
    return new Date(dateStr).toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  };

  const stats = {
    total: mops.length,
    draft: mops.filter(m => m.status === "draft").length,
    pending: mops.filter(m => m.status === "pending_approval").length,
    approved: mops.filter(m => m.status === "approved").length,
    executed: mops.filter(m => m.status === "executed").length,
    completed: mops.filter(m => m.status === "completed").length,
  };

  return (
    <div className="min-h-screen bg-background p-6 pb-24">
      <div className="max-w-7xl mx-auto">
        <div className="mb-4">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Wrench className="h-7 w-7 text-orange-600" />
          <h1 className="text-3xl font-bold text-foreground">Maintenance Operations</h1>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Manage Maintenance Operation Procedures (MOPs) for brand configuration changes.
        </p>

        <MopAgentChat />

        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-6">
          <Card className="border-l-4 border-l-gray-400">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Total</p>
              <p className="text-2xl font-bold">{stats.total}</p>
            </CardContent>
          </Card>
          <Card className="border-l-4 border-l-gray-500">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Draft</p>
              <p className="text-2xl font-bold">{stats.draft}</p>
            </CardContent>
          </Card>
          <Card className="border-l-4 border-l-yellow-500">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Pending</p>
              <p className="text-2xl font-bold">{stats.pending}</p>
            </CardContent>
          </Card>
          <Card className="border-l-4 border-l-blue-500">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Approved</p>
              <p className="text-2xl font-bold">{stats.approved}</p>
            </CardContent>
          </Card>
          <Card className="border-l-4 border-l-purple-500">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Executed</p>
              <p className="text-2xl font-bold">{stats.executed}</p>
            </CardContent>
          </Card>
          <Card className="border-l-4 border-l-green-500">
            <CardContent className="p-3">
              <p className="text-xs text-muted-foreground">Completed</p>
              <p className="text-2xl font-bold">{stats.completed}</p>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="mops" className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4" />
              MOP Procedures
            </TabsTrigger>
            <TabsTrigger value="babysitter" className="flex items-center gap-2">
              <Baby className="h-4 w-4" />
              CDR Babysitter
            </TabsTrigger>
          </TabsList>

          <TabsContent value="mops">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <ClipboardList className="h-5 w-5 text-orange-500" />
                      Maintenance Operation Procedures
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Create, review, approve, and track MOPs for brand configuration changes.
                    </CardDescription>
                  </div>
                  {canCreateMop && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        onClick={() => seedMutation.mutate()}
                        disabled={seedMutation.isPending}
                      >
                        {seedMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin mr-1" />
                        ) : (
                          <Sparkles className="h-4 w-4 mr-1" />
                        )}
                        Seed Example
                      </Button>
                      <Button onClick={() => setShowCreate(true)}>
                        <Plus className="h-4 w-4 mr-1" />
                        New MOP
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap items-center gap-3 mb-4">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search by MOP number, title..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                  <Select value={filterStatus} onValueChange={setFilterStatus}>
                    <SelectTrigger className="w-[160px]">
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Statuses</SelectItem>
                      {Object.entries(STATUS_LABELS).map(([k, v]) => (
                        <SelectItem key={k} value={k}>{v}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={filterChangeType} onValueChange={setFilterChangeType}>
                    <SelectTrigger className="w-[180px]">
                      <SelectValue placeholder="Change Type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Types</SelectItem>
                      {Object.entries(CHANGE_TYPE_LABELS).map(([k, v]) => (
                        <SelectItem key={k} value={k}>{v}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={filterBrand} onValueChange={setFilterBrand}>
                    <SelectTrigger className="w-[160px]">
                      <SelectValue placeholder="Brand" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Brands</SelectItem>
                      {brands.map(b => (
                        <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {isLoading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : filteredMops.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    <ClipboardList className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p>No maintenance operations found.</p>
                    {canCreateMop && (
                      <p className="text-sm mt-2">Click "Seed Example" to create a pre-configured TLS certificate MOP.</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredMops.map(mop => {
                      const ChangeIcon = CHANGE_TYPE_ICONS[mop.changeType] || FileText;
                      return (
                        <div
                          key={mop.id}
                          className="border rounded-lg p-4 hover:bg-accent/50 cursor-pointer transition-colors"
                          onClick={() => setViewMop(mop)}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 flex-1">
                              <ChangeIcon className="h-5 w-5 mt-0.5 text-muted-foreground" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono text-sm font-medium text-muted-foreground">{mop.mopNumber}</span>
                                  <Badge className={STATUS_COLORS[mop.status] || ""}>{STATUS_LABELS[mop.status] || mop.status}</Badge>
                                  <Badge variant="outline">{CHANGE_TYPE_LABELS[mop.changeType] || mop.changeType}</Badge>
                                  {mop.babysitterEnabled && (
                                    <Badge variant="outline" className="border-cyan-500 text-cyan-700 dark:text-cyan-300">
                                      <Baby className="h-3 w-3 mr-1" />
                                      Babysitter
                                    </Badge>
                                  )}
                                </div>
                                <p className="font-medium mt-1">{mop.title}</p>
                                {mop.description && (
                                  <p className="text-sm text-muted-foreground mt-0.5 line-clamp-1">{mop.description}</p>
                                )}
                                <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                                  <span>Brand: {getBrandName(mop.brandId)}</span>
                                  {mop.scheduledAt && (
                                    <span className="flex items-center gap-1">
                                      <CalendarClock className="h-3 w-3" />
                                      Scheduled: {formatDate(mop.scheduledAt)}
                                    </span>
                                  )}
                                  <span>By: {getUserName(mop.initiatedBy)}</span>
                                </div>
                              </div>
                            </div>
                            <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setViewMop(mop); }}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="babysitter">
            <CdrBabysitterSection mops={mops} formatDate={formatDate} getBrandName={getBrandName} />
          </TabsContent>
        </Tabs>

        <CreateMopDialog
          open={showCreate}
          onOpenChange={setShowCreate}
          brands={brands}
          onSubmit={(data) => createMutation.mutate(data)}
          isPending={createMutation.isPending}
        />

        {viewMop && (
          <MopDetailDialog
            mop={viewMop}
            open={!!viewMop}
            onOpenChange={() => setViewMop(null)}
            getBrandName={getBrandName}
            getUserName={getUserName}
            formatDate={formatDate}
            onAction={(action) => setPendingApprove({ id: viewMop.id, action, mopNumber: viewMop.mopNumber })}
            onReject={() => setShowRejectDialog(viewMop)}
            isPending={actionMutation.isPending}
          />
        )}

        {showRejectDialog && (
          <Dialog open={!!showRejectDialog} onOpenChange={() => { setShowRejectDialog(null); setRejectReason(""); }}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>Reject MOP</DialogTitle>
                <DialogDescription>Provide a reason for rejecting {showRejectDialog.mopNumber}.</DialogDescription>
              </DialogHeader>
              <div>
                <Label>Rejection Reason</Label>
                <Textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Reason for rejection..." rows={3} />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setShowRejectDialog(null); setRejectReason(""); }}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() => setPendingReject({ id: showRejectDialog.id, mopNumber: showRejectDialog.mopNumber, reason: rejectReason })}
                  disabled={actionMutation.isPending || rejectReason.trim().length === 0}
                >
                  {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <XCircle className="h-4 w-4 mr-1" />}
                  Reject
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        <DecisionRationaleDialog
          open={!!pendingApprove}
          onOpenChange={(o) => !o && setPendingApprove(null)}
          title={pendingApprove?.action === "approve" ? "Approve MOP" : "Update MOP"}
          description={pendingApprove ? `${pendingApprove.action === "approve" ? "Approve" : "Update"} ${pendingApprove.mopNumber}. Add a one-sentence reason for the decision log.` : ""}
          actionLabel={pendingApprove?.action === "approve" ? "Approve" : "Confirm"}
          isPending={actionMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingApprove) return;
            actionMutation.mutate(
              { id: pendingApprove.id, action: pendingApprove.action, decision },
              { onSuccess: () => setPendingApprove(null) },
            );
          }}
        />

        <DecisionRationaleDialog
          open={!!pendingReject}
          onOpenChange={(o) => !o && setPendingReject(null)}
          title="Reject MOP"
          description={pendingReject ? `Reject ${pendingReject.mopNumber}. Add a one-sentence reason for the decision log.` : ""}
          actionLabel="Reject"
          destructive
          isPending={actionMutation.isPending}
          onConfirm={(decision) => {
            if (!pendingReject) return;
            actionMutation.mutate(
              { id: pendingReject.id, action: "reject", body: { reason: pendingReject.reason }, decision },
              { onSuccess: () => setPendingReject(null) },
            );
          }}
        />
      </div>
    </div>
  );
}

function CreateMopDialog({
  open,
  onOpenChange,
  brands,
  onSubmit,
  isPending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  brands: Brand[];
  onSubmit: (data: any) => void;
  isPending: boolean;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    title: "",
    description: "",
    brandId: "",
    changeType: "peering_sbc",
    changes: "",
    rollbackPlan: "",
    scheduledAt: "",
    babysitterEnabled: false,
    babysitterDurationHours: 12,
    babysitterIntervalMinutes: 30,
  });

  const resetForm = () => setForm({
    title: "",
    description: "",
    brandId: "",
    changeType: "peering_sbc",
    changes: "",
    rollbackPlan: "",
    scheduledAt: "",
    babysitterEnabled: false,
    babysitterDurationHours: 12,
    babysitterIntervalMinutes: 30,
  });

  const loadExample = () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(15, 0, 0, 0);
    const localDateStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}T15:00`;

    setForm({
      title: "Update SBC peering Dot USA — TLS Certificate Renewal",
      description: "New TLS certificates for USA I-SBC. This MOP covers the full lifecycle: certificate replacement on the SBC peering infrastructure, automated testing via Quad Agent, GIT confirmation, and CDR babysitter monitoring for 12 hours post-change.",
      brandId: brands.length > 0 ? brands[0].id : "",
      changeType: "peering_sbc",
      changes: JSON.stringify({
        type: "tls_certificate_update",
        target: "USA I-SBC",
        steps: [
          { order: 1, agent: "MOP Agent", action: "Replace TLS certificates on USA I-SBC peering endpoints" },
          { order: 2, agent: "MOP Agent", action: "Determine test suite for SBC peering validation" },
          { order: 3, agent: "Quad Agent", action: "Execute test suite and report results" },
          { order: 4, agent: "MOP Agent", action: "Confirm all tests passed" },
          { order: 5, agent: "MOP Agent", action: "Confirm changes in GIT" },
          { order: 6, agent: "MOP Agent", action: "Activate CDR Babysitter for 12 hours" },
          { order: 7, agent: "Baby Sitter", action: "Report CDR stats in Slack every 30 min" },
          { order: 8, agent: "MOP Agent", action: "Close maintenance window via MW Agent" },
          { order: 9, agent: "MW Agent", action: "Publish maintenance window data" }
        ],
        certificates: {
          type: "TLS 1.3",
          issuer: "DigiCert",
          nodes: ["us-east-isbc-01", "us-east-isbc-02", "us-west-isbc-01"]
        }
      }, null, 2),
      rollbackPlan: "1. Revert to previous TLS certificates from backup (/etc/ssl/backup/)\n2. Restart SBC services on all affected nodes\n3. Run Quad Agent validation tests to confirm rollback\n4. Notify NOC team and update incident ticket\n5. Monitor CDR stats for 1 hour post-rollback",
      scheduledAt: localDateStr,
      babysitterEnabled: true,
      babysitterDurationHours: 12,
      babysitterIntervalMinutes: 30,
    });
    toast({ title: "Example Loaded", description: "Form pre-filled with TLS certificate update scenario." });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) resetForm(); onOpenChange(o); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="h-5 w-5" />
            New Maintenance Operation Procedure
          </DialogTitle>
          <DialogDescription>
            Define a new MOP for brand configuration changes. It will start as a draft.
          </DialogDescription>
        </DialogHeader>

        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={loadExample}>
            <Sparkles className="h-4 w-4 mr-1" />
            Load Example
          </Button>
        </div>

        <div className="space-y-4">
          <div>
            <Label>Title *</Label>
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g., Update SBC peering for Dot Mobile" />
          </div>

          <div>
            <Label>Description</Label>
            <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Detailed description of the maintenance operation..." rows={3} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Brand *</Label>
              <Select value={form.brandId} onValueChange={(v) => setForm({ ...form, brandId: v })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select brand" />
                </SelectTrigger>
                <SelectContent>
                  {brands.map(b => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Change Type *</Label>
              <Select value={form.changeType} onValueChange={(v) => setForm({ ...form, changeType: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(CHANGE_TYPE_LABELS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4" />
              Scheduled Date & Time
            </Label>
            <Input
              type="datetime-local"
              value={form.scheduledAt}
              onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })}
            />
            <p className="text-xs text-muted-foreground mt-1">When this maintenance is scheduled to occur (EST timezone)</p>
          </div>

          <div>
            <Label>Proposed Changes (JSON)</Label>
            <Textarea
              value={form.changes}
              onChange={(e) => setForm({ ...form, changes: e.target.value })}
              placeholder={'{\n  "type": "tls_certificate_update",\n  "target": "USA I-SBC",\n  "steps": [...]\n}'}
              rows={6}
              className="font-mono text-sm"
            />
            <p className="text-xs text-muted-foreground mt-1">Enter valid JSON describing the proposed changes. Use "Load Example" for a template.</p>
          </div>

          <div>
            <Label>Rollback Plan</Label>
            <Textarea value={form.rollbackPlan} onChange={(e) => setForm({ ...form, rollbackPlan: e.target.value })} placeholder="Steps to revert these changes if needed..." rows={3} />
          </div>

          <Separator />

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Baby className="h-4 w-4 text-cyan-600" />
                <Label className="font-medium">CDR Babysitter Monitoring</Label>
              </div>
              <Switch
                checked={form.babysitterEnabled}
                onCheckedChange={(checked) => setForm({ ...form, babysitterEnabled: checked })}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              When enabled, the Babysitter will monitor CDR stats after MOP execution and report comparisons with the last 7 days.
            </p>

            {form.babysitterEnabled && (
              <div className="grid grid-cols-2 gap-4 pl-6 border-l-2 border-cyan-200 dark:border-cyan-800">
                <div>
                  <Label className="text-sm">Monitoring Duration (hours)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={72}
                    value={form.babysitterDurationHours}
                    onChange={(e) => setForm({ ...form, babysitterDurationHours: parseInt(e.target.value) || 12 })}
                  />
                </div>
                <div>
                  <Label className="text-sm">Report Interval (minutes)</Label>
                  <Input
                    type="number"
                    min={5}
                    max={120}
                    value={form.babysitterIntervalMinutes}
                    onChange={(e) => setForm({ ...form, babysitterIntervalMinutes: parseInt(e.target.value) || 30 })}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { resetForm(); onOpenChange(false); }}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!form.title.trim()) {
                toast({ title: "Error", description: "Title is required", variant: "destructive" });
                return;
              }
              if (!form.brandId) {
                toast({ title: "Error", description: "Brand is required", variant: "destructive" });
                return;
              }
              let parsedChanges: any = {};
              if (form.changes.trim()) {
                try {
                  parsedChanges = JSON.parse(form.changes);
                } catch {
                  toast({ title: "Error", description: "Proposed Changes must be valid JSON. Use the 'Load Example' button for a template.", variant: "destructive" });
                  return;
                }
              }
              onSubmit({
                title: form.title.trim(),
                description: form.description.trim() || null,
                brandId: form.brandId,
                changeType: form.changeType,
                changes: parsedChanges,
                rollbackPlan: form.rollbackPlan.trim() || null,
                scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null,
                babysitterEnabled: form.babysitterEnabled,
                babysitterDurationHours: form.babysitterDurationHours,
                babysitterIntervalMinutes: form.babysitterIntervalMinutes,
              });
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            Create MOP
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MopDetailDialog({
  mop,
  open,
  onOpenChange,
  getBrandName,
  getUserName,
  formatDate,
  onAction,
  onReject,
  isPending,
}: {
  mop: MaintenanceOperation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  getBrandName: (id: string | null) => string;
  getUserName: (id: string | null) => string;
  formatDate: (d: string | null) => string;
  onAction: (action: string) => void;
  onReject: () => void;
  isPending: boolean;
}) {
  const ChangeIcon = CHANGE_TYPE_ICONS[mop.changeType] || FileText;
  const steps = mop.changes?.steps || [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ChangeIcon className="h-5 w-5" />
            {mop.mopNumber} — {mop.title}
          </DialogTitle>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge className={STATUS_COLORS[mop.status] || ""}>{STATUS_LABELS[mop.status] || mop.status}</Badge>
            <Badge variant="outline">{CHANGE_TYPE_LABELS[mop.changeType] || mop.changeType}</Badge>
            {mop.babysitterEnabled && (
              <Badge variant="outline" className="border-cyan-500 text-cyan-700 dark:text-cyan-300">
                <Baby className="h-3 w-3 mr-1" />
                Babysitter ({mop.babysitterDurationHours}h / {mop.babysitterIntervalMinutes}min)
              </Badge>
            )}
          </div>
        </DialogHeader>

        <RetrospectivePromptBanner mop={mop} />

        <Tabs defaultValue="details" className="mt-2">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="steps">Steps</TabsTrigger>
            <TabsTrigger value="changes">Raw Changes</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
          </TabsList>

          <TabsContent value="details" className="space-y-4 mt-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs text-muted-foreground">Brand</Label>
                <p className="font-medium">{getBrandName(mop.brandId)}</p>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Change Type</Label>
                <p className="font-medium">{CHANGE_TYPE_LABELS[mop.changeType] || mop.changeType}</p>
              </div>
            </div>
            {mop.scheduledAt && (
              <div>
                <Label className="text-xs text-muted-foreground flex items-center gap-1">
                  <CalendarClock className="h-3 w-3" /> Scheduled At
                </Label>
                <p className="font-medium">{formatDate(mop.scheduledAt)}</p>
              </div>
            )}
            {mop.description && (
              <div>
                <Label className="text-xs text-muted-foreground">Description</Label>
                <p className="text-sm whitespace-pre-wrap">{mop.description}</p>
              </div>
            )}
            {mop.rollbackPlan && (
              <div>
                <Label className="text-xs text-muted-foreground">Rollback Plan</Label>
                <p className="text-sm whitespace-pre-wrap">{mop.rollbackPlan}</p>
              </div>
            )}
            {mop.babysitterEnabled && (
              <div className="bg-cyan-50 dark:bg-cyan-950 border border-cyan-200 dark:border-cyan-800 rounded-lg p-3">
                <Label className="text-xs text-cyan-600 flex items-center gap-1">
                  <Baby className="h-3 w-3" /> CDR Babysitter Configuration
                </Label>
                <div className="grid grid-cols-2 gap-3 mt-2 text-sm">
                  <div>
                    <span className="text-muted-foreground">Duration:</span>{" "}
                    <span className="font-medium">{mop.babysitterDurationHours} hours</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Interval:</span>{" "}
                    <span className="font-medium">Every {mop.babysitterIntervalMinutes} minutes</span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground mt-2">
                  After execution, the babysitter will monitor CDR stats and report comparisons with the last 7 days via Slack.
                </p>
              </div>
            )}
            {mop.rejectionReason && (
              <div className="bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 rounded-lg p-3">
                <Label className="text-xs text-red-600">Rejection Reason</Label>
                <p className="text-sm">{mop.rejectionReason}</p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="steps" className="mt-4">
            {steps.length > 0 ? (
              <div className="space-y-3">
                {steps.map((step: any, idx: number) => (
                  <div key={idx} className="flex items-start gap-3 border rounded-lg p-3">
                    <div className="flex-shrink-0 w-8 h-8 rounded-full bg-orange-100 dark:bg-orange-900 flex items-center justify-center text-sm font-bold text-orange-700 dark:text-orange-300">
                      {step.order || idx + 1}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="text-xs">{step.agent}</Badge>
                      </div>
                      <p className="font-medium text-sm mt-1">{step.action}</p>
                      {step.details && (
                        <p className="text-xs text-muted-foreground mt-0.5">{step.details}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8 text-muted-foreground">
                <FileText className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p>No structured steps defined. Check the Raw Changes tab.</p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="changes" className="mt-4">
            <div className="bg-muted rounded-lg p-4">
              <pre className="text-sm font-mono whitespace-pre-wrap overflow-auto max-h-[400px]">
                {JSON.stringify(mop.changes, null, 2)}
              </pre>
            </div>
          </TabsContent>

          <TabsContent value="timeline" className="mt-4">
            <div className="space-y-4">
              <TimelineEntry
                label="Created"
                timestamp={formatDate(mop.createdAt)}
                user={getUserName(mop.initiatedBy)}
                icon={<Plus className="h-4 w-4" />}
                active
              />
              {mop.scheduledAt && (
                <TimelineEntry
                  label="Scheduled"
                  timestamp={formatDate(mop.scheduledAt)}
                  user="—"
                  icon={<CalendarClock className="h-4 w-4 text-blue-500" />}
                  active
                />
              )}
              {mop.status !== "draft" && (
                <TimelineEntry
                  label="Submitted for Approval"
                  timestamp={formatDate(mop.initiatedAt)}
                  user={getUserName(mop.initiatedBy)}
                  icon={<Send className="h-4 w-4" />}
                  active
                />
              )}
              {mop.approvedAt && mop.status !== "rejected" && (
                <TimelineEntry
                  label="Approved"
                  timestamp={formatDate(mop.approvedAt)}
                  user={getUserName(mop.approvedBy)}
                  icon={<CheckCircle className="h-4 w-4 text-green-500" />}
                  active
                />
              )}
              {mop.rejectedAt && (
                <TimelineEntry
                  label="Rejected"
                  timestamp={formatDate(mop.rejectedAt)}
                  user={getUserName(mop.approvedBy)}
                  icon={<XCircle className="h-4 w-4 text-red-500" />}
                  active
                />
              )}
              {mop.executedAt && (
                <TimelineEntry
                  label="Executed"
                  timestamp={formatDate(mop.executedAt)}
                  user="—"
                  icon={<Play className="h-4 w-4 text-purple-500" />}
                  active
                />
              )}
              {mop.executedAt && mop.babysitterEnabled && (
                <TimelineEntry
                  label="CDR Babysitter Activated"
                  timestamp={formatDate(mop.executedAt)}
                  user="Baby Sitter Agent"
                  icon={<Baby className="h-4 w-4 text-cyan-500" />}
                  active={mop.status === "executed"}
                />
              )}
              {mop.completedAt && (
                <TimelineEntry
                  label="Completed"
                  timestamp={formatDate(mop.completedAt)}
                  user="—"
                  icon={<CheckCircle className="h-4 w-4 text-green-600" />}
                  active
                />
              )}
            </div>
          </TabsContent>
        </Tabs>

        <Separator />

        <DialogFooter className="flex-wrap gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          {mop.status === "draft" && (
            <Button onClick={() => onAction("submit")} disabled={isPending}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
              Submit for Approval
            </Button>
          )}
          {mop.status === "pending_approval" && (
            <>
              <Button variant="destructive" onClick={onReject} disabled={isPending}>
                <XCircle className="h-4 w-4 mr-1" />
                Reject
              </Button>
              <Button onClick={() => onAction("approve")} disabled={isPending}>
                {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <CheckCircle className="h-4 w-4 mr-1" />}
                Approve
              </Button>
            </>
          )}
          {mop.status === "approved" && (
            <Button onClick={() => onAction("execute")} disabled={isPending}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Play className="h-4 w-4 mr-1" />}
              Mark as Executed
            </Button>
          )}
          {mop.status === "executed" && (
            <Button onClick={() => onAction("complete")} disabled={isPending} className="bg-green-600 hover:bg-green-700">
              {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <CheckCircle className="h-4 w-4 mr-1" />}
              Mark as Completed
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TimelineEntry({ label, timestamp, user, icon, active }: { label: string; timestamp: string; user: string; icon: any; active: boolean }) {
  return (
    <div className={`flex items-start gap-3 ${active ? "" : "opacity-40"}`}>
      <div className="mt-0.5 flex-shrink-0 w-8 h-8 rounded-full bg-muted flex items-center justify-center">
        {icon}
      </div>
      <div>
        <p className="font-medium text-sm">{label}</p>
        <p className="text-xs text-muted-foreground">{timestamp} — {user}</p>
      </div>
    </div>
  );
}

function CdrBabysitterSection({
  mops,
  formatDate,
  getBrandName,
}: {
  mops: MaintenanceOperation[];
  formatDate: (d: string | null) => string;
  getBrandName: (id: string | null) => string;
}) {
  const babysitterMops = mops.filter(m => m.babysitterEnabled);
  const activeMops = babysitterMops.filter(m => m.status === "executed");
  const completedMops = babysitterMops.filter(m => m.status === "completed");

  const generateMockCdrData = () => {
    const now = Date.now();
    return Array.from({ length: 12 }, (_, i) => {
      const timestamp = new Date(now - (11 - i) * 30 * 60000);
      const baseCallVolume = 15000 + Math.floor(Math.random() * 5000);
      const historical = baseCallVolume + Math.floor(Math.random() * 2000) - 1000;
      const asr = 45 + Math.floor(Math.random() * 15);
      const acd = 120 + Math.floor(Math.random() * 60);
      return {
        time: timestamp.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }),
        currentCalls: baseCallVolume,
        historicalCalls: historical,
        asr,
        acd,
        delta: ((baseCallVolume - historical) / historical * 100).toFixed(1),
      };
    });
  };

  const mockData = generateMockCdrData();
  const latestDelta = parseFloat(mockData[mockData.length - 1].delta);
  const avgAsr = Math.round(mockData.reduce((a, d) => a + d.asr, 0) / mockData.length);
  const avgAcd = Math.round(mockData.reduce((a, d) => a + d.acd, 0) / mockData.length);

  return (
    <div className="space-y-6">
      <BabysitterRevenueAssuranceCard />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Baby className="h-5 w-5 text-cyan-600" />
            CDR Babysitter — Monitoring Dashboard
          </CardTitle>
          <CardDescription>
            Post-maintenance CDR monitoring via MCP. The babysitter compares real-time call detail records against 7-day historical baselines and reports anomalies via Slack.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
            <Card className="border-l-4 border-l-cyan-500">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">Active Monitors</p>
                <p className="text-2xl font-bold">{activeMops.length}</p>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-green-500">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">Avg ASR</p>
                <div className="flex items-center gap-1">
                  <p className="text-2xl font-bold">{avgAsr}%</p>
                  <TrendingUp className="h-4 w-4 text-green-500" />
                </div>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-blue-500">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">Avg ACD</p>
                <p className="text-2xl font-bold">{avgAcd}s</p>
              </CardContent>
            </Card>
            <Card className={`border-l-4 ${Math.abs(latestDelta) > 5 ? "border-l-red-500" : "border-l-green-500"}`}>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">Volume Delta (vs 7d avg)</p>
                <div className="flex items-center gap-1">
                  <p className="text-2xl font-bold">{latestDelta > 0 ? "+" : ""}{latestDelta}%</p>
                  {latestDelta > 0 ? (
                    <TrendingUp className="h-4 w-4 text-green-500" />
                  ) : (
                    <TrendingDown className="h-4 w-4 text-red-500" />
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2 flex items-center justify-between">
              <span className="text-sm font-medium flex items-center gap-2">
                <Activity className="h-4 w-4 text-cyan-600" />
                CDR Stats Feed (MCP — every 30 min)
              </span>
              <Badge variant="outline" className="text-xs">
                <Zap className="h-3 w-3 mr-1" />
                MCP Connected
              </Badge>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/30">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium text-muted-foreground">Time</th>
                    <th className="px-4 py-2 text-right font-medium text-muted-foreground">Current Calls</th>
                    <th className="px-4 py-2 text-right font-medium text-muted-foreground">7d Avg</th>
                    <th className="px-4 py-2 text-right font-medium text-muted-foreground">Delta</th>
                    <th className="px-4 py-2 text-right font-medium text-muted-foreground">ASR %</th>
                    <th className="px-4 py-2 text-right font-medium text-muted-foreground">ACD (s)</th>
                    <th className="px-4 py-2 text-center font-medium text-muted-foreground">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {mockData.map((row, idx) => {
                    const delta = parseFloat(row.delta);
                    const isAnomaly = Math.abs(delta) > 10;
                    const isWarning = Math.abs(delta) > 5;
                    return (
                      <tr key={idx} className={`border-t ${isAnomaly ? "bg-red-50 dark:bg-red-950/30" : isWarning ? "bg-yellow-50 dark:bg-yellow-950/30" : ""}`}>
                        <td className="px-4 py-2 font-mono text-xs">{row.time}</td>
                        <td className="px-4 py-2 text-right font-mono">{row.currentCalls.toLocaleString()}</td>
                        <td className="px-4 py-2 text-right font-mono text-muted-foreground">{row.historicalCalls.toLocaleString()}</td>
                        <td className={`px-4 py-2 text-right font-mono font-medium ${delta > 0 ? "text-green-600" : "text-red-600"}`}>
                          {delta > 0 ? "+" : ""}{row.delta}%
                        </td>
                        <td className="px-4 py-2 text-right font-mono">{row.asr}%</td>
                        <td className="px-4 py-2 text-right font-mono">{row.acd}</td>
                        <td className="px-4 py-2 text-center">
                          {isAnomaly ? (
                            <Badge variant="destructive" className="text-xs">
                              <AlertTriangle className="h-3 w-3 mr-1" />
                              Alert
                            </Badge>
                          ) : isWarning ? (
                            <Badge className="bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200 text-xs">
                              Warning
                            </Badge>
                          ) : (
                            <Badge className="bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 text-xs">
                              Normal
                            </Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-purple-600" />
            Babysitter-Enabled MOPs
          </CardTitle>
          <CardDescription>
            MOPs with CDR babysitter monitoring configured.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {babysitterMops.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Baby className="h-10 w-10 mx-auto mb-2 opacity-30" />
              <p>No MOPs with babysitter monitoring enabled.</p>
              <p className="text-sm mt-1">Enable CDR Babysitter when creating a new MOP to monitor post-change call quality.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {babysitterMops.map(mop => (
                <div key={mop.id} className="border rounded-lg p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-sm font-medium text-muted-foreground">{mop.mopNumber}</span>
                        <Badge className={STATUS_COLORS[mop.status] || ""}>{STATUS_LABELS[mop.status] || mop.status}</Badge>
                        {mop.status === "executed" && (
                          <Badge className="bg-cyan-100 text-cyan-800 dark:bg-cyan-900 dark:text-cyan-200 text-xs animate-pulse">
                            <Activity className="h-3 w-3 mr-1" />
                            Monitoring Active
                          </Badge>
                        )}
                      </div>
                      <p className="font-medium mt-1">{mop.title}</p>
                      <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                        <span>Brand: {getBrandName(mop.brandId)}</span>
                        <span>Duration: {mop.babysitterDurationHours}h</span>
                        <span>Interval: {mop.babysitterIntervalMinutes}min</span>
                        {mop.scheduledAt && <span>Scheduled: {formatDate(mop.scheduledAt)}</span>}
                      </div>
                    </div>
                    <div className="text-right">
                      {mop.status === "executed" ? (
                        <div className="flex items-center gap-1 text-cyan-600">
                          <Activity className="h-4 w-4 animate-pulse" />
                          <span className="text-xs font-medium">Live</span>
                        </div>
                      ) : mop.status === "completed" ? (
                        <div className="flex items-center gap-1 text-green-600">
                          <CheckCircle className="h-4 w-4" />
                          <span className="text-xs font-medium">Done</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 text-muted-foreground">
                          <Clock className="h-4 w-4" />
                          <span className="text-xs font-medium">Pending</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-cyan-200 dark:border-cyan-800">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-cyan-700 dark:text-cyan-300">
            <Zap className="h-5 w-5" />
            MCP Integration — How It Works
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="border rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-cyan-100 dark:bg-cyan-900 flex items-center justify-center text-cyan-700 dark:text-cyan-300 font-bold">1</div>
                  <span className="font-medium">MOP Executed</span>
                </div>
                <p className="text-muted-foreground text-xs">
                  When a MOP is marked as executed with babysitter enabled, the MCP tool automatically begins CDR monitoring.
                </p>
              </div>
              <div className="border rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-cyan-100 dark:bg-cyan-900 flex items-center justify-center text-cyan-700 dark:text-cyan-300 font-bold">2</div>
                  <span className="font-medium">CDR Collection</span>
                </div>
                <p className="text-muted-foreground text-xs">
                  Every interval (default 30 min), the babysitter queries CDR stats and compares against the 7-day historical baseline.
                </p>
              </div>
              <div className="border rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-cyan-100 dark:bg-cyan-900 flex items-center justify-center text-cyan-700 dark:text-cyan-300 font-bold">3</div>
                  <span className="font-medium">Slack Reporting</span>
                </div>
                <p className="text-muted-foreground text-xs">
                  Reports are posted to Slack with call volume, ASR, ACD metrics, and anomaly alerts when deviations exceed thresholds.
                </p>
              </div>
            </div>
            <div className="bg-muted rounded-lg p-4">
              <p className="font-mono text-xs text-muted-foreground mb-2">MCP Tool Schema:</p>
              <pre className="text-xs font-mono whitespace-pre-wrap">
{`{
  "tool": "cdr_babysitter_monitor",
  "parameters": {
    "mop_id": "<MOP ID>",
    "duration_hours": 12,
    "interval_minutes": 30,
    "metrics": ["call_volume", "asr", "acd", "ner", "seizures"],
    "comparison_window": "7d",
    "alert_threshold_pct": 10,
    "slack_channel": "#noc-alerts"
  }
}`}
              </pre>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function RetrospectivePromptBanner({ mop }: { mop: MaintenanceOperation }) {
  const [, navigate] = useLocation();
  const isCompleted = mop.status === "completed" || mop.status === "rolled_back";

  const { data } = useQuery<{ retrospectives: any[] }>({
    queryKey: ["/api/retrospectives", { sourceType: "mop", sourceId: String(mop.id) }],
    queryFn: async () => {
      const url = `/api/retrospectives?sourceType=mop&sourceId=${encodeURIComponent(String(mop.id))}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) return { retrospectives: [] };
      return res.json();
    },
    enabled: isCompleted,
  });

  if (!isCompleted) return null;

  const existing = data?.retrospectives ?? [];

  if (existing.length > 0) {
    return (
      <div className="mt-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg p-3 flex items-start justify-between gap-2">
        <div className="flex gap-2">
          <Lightbulb className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-emerald-900 dark:text-emerald-200">
              Retrospective captured
            </p>
            <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
              {existing.length} lesson{existing.length === 1 ? "" : "s"} logged for this MOP.
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="border-emerald-300 dark:border-emerald-700"
          onClick={() => navigate(`/admin/retrospectives?sourceType=mop&sourceId=${encodeURIComponent(String(mop.id))}`)}
          data-testid="button-view-retros"
        >
          View
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3 flex items-start justify-between gap-2">
      <div className="flex gap-2">
        <Lightbulb className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
            Capture lessons from this MOP
          </p>
          <p className="text-xs text-amber-800/80 dark:text-amber-300/80 mt-0.5">
            Log what happened, the root cause, the fix, and the eureka moment so others can learn.
          </p>
        </div>
      </div>
      <Button
        size="sm"
        className="bg-amber-500 hover:bg-amber-600 text-white"
        onClick={() =>
          navigate(`/admin/retrospectives?sourceType=mop&sourceId=${encodeURIComponent(String(mop.id))}&sourceLabel=${encodeURIComponent(mop.mopNumber)}`)
        }
        data-testid="button-capture-lessons"
      >
        <Lightbulb className="h-3.5 w-3.5 mr-1" /> Capture Lessons
      </Button>
    </div>
  );
}

function BabysitterRevenueAssuranceCard() {
  const { data: findings } = useQuery<Array<{ id: string; title: string; severity: string; status: string; cdrCount: number; amountAtRisk: string; detectedAt: string; findingType: string }>>({
    queryKey: ["/api/cdr-explorer/findings", "open"],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/findings?status=open`);
      if (!res.ok) return [];
      return res.json();
    },
  });
  const open = findings || [];
  const totalRisk = open.reduce((s, f) => s + Number(f.amountAtRisk || 0), 0);
  return (
    <Card className="border-l-4 border-l-emerald-500">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4 text-emerald-600" />
            Revenue Assurance Findings
          </CardTitle>
          <Link href="/admin/cdr-explorer">
            <Button variant="link" size="sm" className="h-auto py-0 text-xs">Open CDR Explorer →</Button>
          </Link>
        </div>
        <CardDescription className="text-xs">
          {open.length} open findings · ${totalRisk.toFixed(2)} amount at risk. Review during the babysitter window to spot post-change leakage.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {open.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open findings — billing looks clean.</p>
        ) : (
          <div className="space-y-1.5">
            {open.slice(0, 5).map((f) => (
              <div key={f.id} className="flex items-center justify-between text-xs border-b pb-1.5 last:border-b-0">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[9px]">{f.severity}</Badge>
                  <Badge variant="outline" className="text-[9px]">{f.findingType}</Badge>
                  <span className="truncate max-w-md">{f.title}</span>
                </div>
                <span className="text-muted-foreground">${Number(f.amountAtRisk).toFixed(2)}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
