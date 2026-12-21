import { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { 
  ArrowLeft, 
  Smartphone, 
  Ban, 
  Upload, 
  Plus, 
  Trash2, 
  RotateCcw, 
  Search, 
  Clock, 
  AlertTriangle, 
  CheckCircle2, 
  XCircle, 
  FileText,
  RefreshCw,
  Activity,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Loader2
} from "lucide-react";

interface ImeiBlacklistEntry {
  id: string;
  imei: string;
  reason: string | null;
  status: string;
  addedByName: string | null;
  removedByName: string | null;
  removedAt: string | null;
  removeReason: string | null;
  batchId: string | null;
  sourceFile: string | null;
  lastAuditAction: string | null;
  lastAuditAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ImeiStats {
  activeBlacklisted: number;
  removedFromBlacklist: number;
  totalAuditActions: number;
  lastAuditAt: string | null;
}

interface AuditLogEntry {
  id: string;
  imei: string;
  action: string;
  details: any;
  performedAt: string;
  auditBatchId: string | null;
}

interface ImeiCheckResult {
  imei: string;
  status: "clean" | "blacklisted" | "unknown";
  make: string;
  model: string;
  compatibility: { network: string; isCompatible: boolean; notes: string }[];
  blacklistReason?: string;
  notes?: string;
  timestamp: string;
}

export default function AdminDeviceManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const [activeTab, setActiveTab] = useState("blacklist");
  const [singleImei, setSingleImei] = useState("");
  const [singleReason, setSingleReason] = useState("");
  const [bulkImeis, setBulkImeis] = useState("");
  const [bulkReason, setBulkReason] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<ImeiBlacklistEntry | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [imeiSearchValue, setImeiSearchValue] = useState("");
  const [imeiCheckResult, setImeiCheckResult] = useState<ImeiCheckResult | null>(null);

  const { data: blacklist = [], isLoading: loadingBlacklist } = useQuery<ImeiBlacklistEntry[]>({
    queryKey: ["/api/admin/imei-blacklist", showRemoved ? "removed" : "active"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/imei-blacklist?status=${showRemoved ? "removed" : "active"}`);
      if (!res.ok) throw new Error("Failed to fetch blacklist");
      return res.json();
    },
  });

  const { data: stats } = useQuery<ImeiStats>({
    queryKey: ["/api/admin/imei-blacklist/stats"],
  });

  const { data: auditLogs = [] } = useQuery<AuditLogEntry[]>({
    queryKey: ["/api/admin/imei-audit-log"],
  });

  const addSingleMutation = useMutation({
    mutationFn: async (data: { imei: string; reason: string }) => {
      const res = await apiRequest("POST", "/api/admin/imei-blacklist", { ...data, addedByName: "Admin" });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "IMEI Blacklisted", description: "Device added to blacklist successfully." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist/stats"] });
      setSingleImei("");
      setSingleReason("");
      setAddDialogOpen(false);
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to add IMEI", variant: "destructive" });
    },
  });

  const bulkAddMutation = useMutation({
    mutationFn: async (data: { imeis: string[]; reason: string; sourceFile?: string }) => {
      const res = await apiRequest("POST", "/api/admin/imei-blacklist/bulk", { ...data, addedByName: "Admin" });
      return res.json();
    },
    onSuccess: (result: any) => {
      toast({ 
        title: "Bulk Import Complete", 
        description: `Added: ${result.added}, Skipped: ${result.skipped}, Invalid: ${result.invalid}` 
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist/stats"] });
      setBulkImeis("");
      setBulkReason("");
      setBulkDialogOpen(false);
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to bulk add IMEIs", variant: "destructive" });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const res = await apiRequest("PATCH", `/api/admin/imei-blacklist/${id}/remove`, { removeReason: reason, removedByName: "Admin" });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "IMEI Removed", description: "Device removed from blacklist." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist/stats"] });
      setRemoveDialogOpen(false);
      setSelectedEntry(null);
      setRemoveReason("");
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to remove IMEI", variant: "destructive" });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("PATCH", `/api/admin/imei-blacklist/${id}/restore`, { reason: "Restored to blacklist", addedByName: "Admin" });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "IMEI Restored", description: "Device restored to blacklist." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist/stats"] });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to restore IMEI", variant: "destructive" });
    },
  });

  const runAuditMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/imei-audit/run");
      return res.json();
    },
    onSuccess: (result: any) => {
      toast({ 
        title: "Network Audit Complete", 
        description: `Checked ${result.checked} devices. Disconnected: ${result.disconnected}, Flagged: ${result.flagged}` 
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-blacklist/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imei-audit-log"] });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to run audit", variant: "destructive" });
    },
  });

  const checkImeiMutation = useMutation({
    mutationFn: async (imei: string) => {
      const res = await apiRequest("POST", "/api/admin/imei-check", { imei });
      return res.json();
    },
    onSuccess: (data: ImeiCheckResult) => {
      setImeiCheckResult(data);
    },
    onError: (error: any) => {
      setImeiCheckResult(null);
      toast({ title: "Check Failed", description: error.message || "Failed to check IMEI", variant: "destructive" });
    },
  });

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const lines = text.split(/[\r\n,]+/).map(l => l.trim()).filter(l => l);
      setBulkImeis(lines.join("\n"));
      setBulkDialogOpen(true);
    };
    reader.readAsText(file);
    
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const filteredBlacklist = blacklist.filter(entry => 
    entry.imei.includes(searchQuery) || 
    entry.reason?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    entry.addedByName?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "-";
    return new Date(dateStr).toLocaleString();
  };

  return (
    <div className="min-h-screenbg-muted">
      <div className="container mx-auto p-6 max-w-7xl">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
              <Smartphone className="w-8 h-8 text-red-600" />
              Device Management
            </h1>
            <p className="text-muted-foreground mt-1">
              Manage IMEI blacklist to prevent unauthorized devices from activating on the network
            </p>
          </div>
        </div>

        <Card className="mb-6 border-blue-200 bg-gradient-to-r from-blue-50/50 to-white dark:from-blue-950/20 dark:to-background">
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center gap-2 mb-3">
              <Search className="w-5 h-5 text-blue-600" />
              <h2 className="font-semibold text-lg">IMEI Device Search</h2>
              <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 text-xs ml-auto">
                Intelligence
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-3">
              Enter a 15-digit IMEI to check blacklist status and network compatibility
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (imeiSearchValue.length === 15) {
                  checkImeiMutation.mutate(imeiSearchValue);
                }
              }}
              className="flex flex-col sm:flex-row gap-3"
            >
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Enter 15-digit IMEI number..."
                  value={imeiSearchValue}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "").slice(0, 15);
                    setImeiSearchValue(val);
                    if (imeiCheckResult && val !== imeiCheckResult.imei) {
                      setImeiCheckResult(null);
                    }
                  }}
                  className="pl-10 font-mono text-base"
                  maxLength={15}
                />
              </div>
              <Button
                type="submit"
                className="bg-blue-600 hover:bg-blue-700 shrink-0"
                disabled={imeiSearchValue.length !== 15 || checkImeiMutation.isPending}
              >
                {checkImeiMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Searching...
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 mr-2" />
                    Search IMEI
                  </>
                )}
              </Button>
            </form>
            {imeiSearchValue.length > 0 && imeiSearchValue.length < 15 && (
              <p className="text-xs text-orange-500 mt-1">{imeiSearchValue.length}/15 digits</p>
            )}
            {imeiSearchValue.length === 15 && !checkImeiMutation.isPending && (
              <p className="text-xs text-green-600 mt-1">15/15 digits (valid)</p>
            )}

            {imeiCheckResult && (
              <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                <Card className={`md:col-span-2 ${imeiCheckResult.status === 'blacklisted' ? 'border-red-200' : imeiCheckResult.status === 'clean' ? 'border-green-200' : 'border-orange-200'}`}>
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2 mb-3">
                      <Smartphone className="w-4 h-4 text-muted-foreground" />
                      <span className="font-semibold text-sm">Device Information</span>
                      <Badge variant="outline" className="text-xs ml-auto">Result for {imeiCheckResult.imei}</Badge>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <p className="text-xs text-muted-foreground">Make</p>
                        <p className="font-semibold">{imeiCheckResult.make}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Model</p>
                        <p className="font-semibold">{imeiCheckResult.model}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">IMEI</p>
                        <p className="font-mono text-sm">{imeiCheckResult.imei}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Checked</p>
                        <p className="text-sm">{new Date(imeiCheckResult.timestamp).toLocaleTimeString()}</p>
                      </div>
                    </div>
                    {imeiCheckResult.compatibility.length > 0 && (
                      <div className="mt-3 pt-3 border-t">
                        <p className="text-xs font-semibold mb-2">Network Compatibility</p>
                        <div className="flex flex-wrap gap-2">
                          {imeiCheckResult.compatibility.map((net, idx) => (
                            <div key={idx} className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-md bg-muted">
                              {net.isCompatible ? (
                                <CheckCircle2 className="w-3 h-3 text-green-500" />
                              ) : (
                                <XCircle className="w-3 h-3 text-red-500" />
                              )}
                              <span>{net.network}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className={
                  imeiCheckResult.status === 'blacklisted' ? 'border-red-300 bg-red-50 dark:bg-red-950/30' :
                  imeiCheckResult.status === 'clean' ? 'border-green-300 bg-green-50 dark:bg-green-950/30' :
                  'border-orange-300 bg-orange-50 dark:bg-orange-950/30'
                }>
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2 mb-2">
                      {imeiCheckResult.status === 'blacklisted' ? (
                        <ShieldAlert className="w-5 h-5 text-red-600" />
                      ) : imeiCheckResult.status === 'clean' ? (
                        <ShieldCheck className="w-5 h-5 text-green-600" />
                      ) : (
                        <AlertTriangle className="w-5 h-5 text-orange-600" />
                      )}
                      <span className="text-sm font-semibold">Blacklist Status</span>
                    </div>
                    <p className={`text-xl font-bold ${
                      imeiCheckResult.status === 'blacklisted' ? 'text-red-700' :
                      imeiCheckResult.status === 'clean' ? 'text-green-700' :
                      'text-orange-700'
                    }`}>
                      {imeiCheckResult.status.toUpperCase()}
                    </p>
                    {imeiCheckResult.blacklistReason && (
                      <p className="text-sm text-red-600 mt-1">Reason: {imeiCheckResult.blacklistReason}</p>
                    )}
                    {imeiCheckResult.notes && (
                      <p className="text-xs text-muted-foreground mt-2 italic">"{imeiCheckResult.notes}"</p>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-red-100 rounded-lg">
                  <Ban className="w-5 h-5 text-red-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{stats?.activeBlacklisted || 0}</p>
                  <p className="text-sm text-muted-foreground">Active Blacklisted</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-green-100 rounded-lg">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{stats?.removedFromBlacklist || 0}</p>
                  <p className="text-sm text-muted-foreground">Removed</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 rounded-lg">
                  <Activity className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{stats?.totalAuditActions || 0}</p>
                  <p className="text-sm text-muted-foreground">Audit Actions</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-purple-100 rounded-lg">
                  <Clock className="w-5 h-5 text-purple-600" />
                </div>
                <div>
                  <p className="text-sm font-medium">{stats?.lastAuditAt ? formatDate(stats.lastAuditAt) : "Never"}</p>
                  <p className="text-sm text-muted-foreground">Last Audit</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="blacklist" className="flex items-center gap-2">
              <Ban className="w-4 h-4" />
              Blacklist
            </TabsTrigger>
            <TabsTrigger value="audit" className="flex items-center gap-2">
              <Shield className="w-4 h-4" />
              Network Audit
            </TabsTrigger>
          </TabsList>

          <TabsContent value="blacklist">
            <Card>
              <CardHeader>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <CardTitle>IMEI Blacklist</CardTitle>
                    <CardDescription>
                      Devices in this list will be blocked from network activation. Hourly audits will disconnect active sessions.
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleFileUpload}
                      accept=".txt,.csv"
                      className="hidden"
                    />
                    <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                      <Upload className="w-4 h-4 mr-2" />
                      Upload File
                    </Button>
                    <Dialog open={bulkDialogOpen} onOpenChange={setBulkDialogOpen}>
                      <DialogTrigger asChild>
                        <Button variant="outline" size="sm">
                          <FileText className="w-4 h-4 mr-2" />
                          Bulk Add
                        </Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>Bulk Add IMEIs</DialogTitle>
                          <DialogDescription>
                            Enter multiple IMEIs (one per line or comma-separated)
                          </DialogDescription>
                        </DialogHeader>
                        <div className="space-y-4">
                          <div>
                            <Label>IMEIs (15 digits each)</Label>
                            <Textarea
                              value={bulkImeis}
                              onChange={(e) => setBulkImeis(e.target.value)}
                              placeholder="123456789012345&#10;234567890123456&#10;345678901234567"
                              rows={6}
                            />
                          </div>
                          <div>
                            <Label>Reason for Blacklisting</Label>
                            <Input
                              value={bulkReason}
                              onChange={(e) => setBulkReason(e.target.value)}
                              placeholder="e.g., Stolen devices"
                            />
                          </div>
                        </div>
                        <DialogFooter>
                          <Button variant="outline" onClick={() => setBulkDialogOpen(false)}>Cancel</Button>
                          <Button 
                            onClick={() => {
                              const imeis = bulkImeis.split(/[\r\n,]+/).map(i => i.trim()).filter(i => i);
                              bulkAddMutation.mutate({ imeis, reason: bulkReason });
                            }}
                            disabled={bulkAddMutation.isPending}
                          >
                            {bulkAddMutation.isPending ? "Adding..." : `Add ${bulkImeis.split(/[\r\n,]+/).filter(i => i.trim()).length} IMEIs`}
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                    <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
                      <DialogTrigger asChild>
                        <Button size="sm">
                          <Plus className="w-4 h-4 mr-2" />
                          Add IMEI
                        </Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>Add IMEI to Blacklist</DialogTitle>
                          <DialogDescription>
                            Enter the 15-digit IMEI number to block
                          </DialogDescription>
                        </DialogHeader>
                        <div className="space-y-4">
                          <div>
                            <Label>IMEI Number</Label>
                            <Input
                              value={singleImei}
                              onChange={(e) => setSingleImei(e.target.value.replace(/\D/g, "").slice(0, 15))}
                              placeholder="123456789012345"
                              maxLength={15}
                              className={singleImei.length > 0 && singleImei.length !== 15 ? "border-orange-400" : ""}
                            />
                            <p className={`text-xs mt-1 ${singleImei.length === 15 ? "text-green-600" : singleImei.length > 0 ? "text-orange-500" : "text-muted-foreground"}`}>
                              {singleImei.length}/15 digits {singleImei.length === 15 && "(valid)"}
                            </p>
                          </div>
                          <div>
                            <Label>Reason</Label>
                            <Input
                              value={singleReason}
                              onChange={(e) => setSingleReason(e.target.value)}
                              placeholder="e.g., Reported stolen"
                            />
                          </div>
                        </div>
                        <DialogFooter>
                          <Button variant="outline" onClick={() => setAddDialogOpen(false)}>Cancel</Button>
                          <Button 
                            onClick={() => addSingleMutation.mutate({ imei: singleImei, reason: singleReason })}
                            disabled={singleImei.length !== 15 || addSingleMutation.isPending}
                          >
                            {addSingleMutation.isPending ? "Adding..." : "Add to Blacklist"}
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-4">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <Input
                      placeholder="Filter by IMEI, reason, or added by..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-10"
                    />
                  </div>
                  <Button 
                    variant={showRemoved ? "default" : "outline"}
                    onClick={() => setShowRemoved(!showRemoved)}
                    className="shrink-0"
                  >
                    {showRemoved ? "Show Active" : "Show Removed"}
                  </Button>
                </div>

                {loadingBlacklist ? (
                  <div className="text-center py-8">Loading...</div>
                ) : filteredBlacklist.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    No {showRemoved ? "removed" : "active"} IMEI entries found
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>IMEI</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead>Added By</TableHead>
                        <TableHead>Date Added</TableHead>
                        <TableHead>Last Audit</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredBlacklist.map((entry) => (
                        <TableRow key={entry.id}>
                          <TableCell className="font-mono">{entry.imei}</TableCell>
                          <TableCell>{entry.reason || "-"}</TableCell>
                          <TableCell>{entry.addedByName || "System"}</TableCell>
                          <TableCell>{formatDate(entry.createdAt)}</TableCell>
                          <TableCell>
                            {entry.lastAuditAction ? (
                              <Badge variant={entry.lastAuditAction === "disconnected" ? "destructive" : "secondary"}>
                                {entry.lastAuditAction}
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {entry.status === "active" ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setSelectedEntry(entry);
                                  setRemoveDialogOpen(true);
                                }}
                              >
                                <Trash2 className="w-4 h-4 text-red-500" />
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => restoreMutation.mutate(entry.id)}
                                disabled={restoreMutation.isPending}
                              >
                                <RotateCcw className="w-4 h-4 text-green-500" />
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="audit">
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <CardTitle>Network Audit</CardTitle>
                      <CardDescription>
                        Run hourly audits to detect and disconnect blacklisted devices that are currently active on the network
                      </CardDescription>
                    </div>
                    <Button 
                      onClick={() => runAuditMutation.mutate()}
                      disabled={runAuditMutation.isPending}
                      size="sm"
                      className="shrink-0 self-start sm:self-auto"
                    >
                      <RefreshCw className={`w-4 h-4 mr-2 ${runAuditMutation.isPending ? "animate-spin" : ""}`} />
                      {runAuditMutation.isPending ? "Running Audit..." : "Run Audit Now"}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <Alert>
                    <AlertTriangle className="w-4 h-4" />
                    <AlertDescription>
                      The network audit checks all active sessions against the IMEI blacklist. 
                      Blacklisted devices will be automatically disconnected and flagged for review.
                      This audit runs automatically every hour.
                    </AlertDescription>
                  </Alert>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Audit History</CardTitle>
                  <CardDescription>Recent network audit actions</CardDescription>
                </CardHeader>
                <CardContent>
                  {auditLogs.length === 0 ? (
                    <div className="text-center py-8 text-muted-foreground">
                      No audit logs yet. Run an audit to check for blacklisted devices.
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>IMEI</TableHead>
                          <TableHead>Action</TableHead>
                          <TableHead>Batch ID</TableHead>
                          <TableHead>Time</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {auditLogs.slice(0, 50).map((log) => (
                          <TableRow key={log.id}>
                            <TableCell className="font-mono">{log.imei}</TableCell>
                            <TableCell>
                              <Badge variant={log.action === "disconnected" ? "destructive" : "secondary"}>
                                {log.action}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{log.auditBatchId}</TableCell>
                            <TableCell>{formatDate(log.performedAt)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        </Tabs>

        <Dialog open={removeDialogOpen} onOpenChange={setRemoveDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Remove IMEI from Blacklist</DialogTitle>
              <DialogDescription>
                This will allow the device to connect to the network again.
              </DialogDescription>
            </DialogHeader>
            {selectedEntry && (
              <div className="space-y-4">
                <div className="bg-muted p-3 rounded-lg">
                  <p className="text-sm text-muted-foreground">IMEI</p>
                  <p className="font-mono font-medium">{selectedEntry.imei}</p>
                </div>
                <div>
                  <Label>Reason for Removal</Label>
                  <Input
                    value={removeReason}
                    onChange={(e) => setRemoveReason(e.target.value)}
                    placeholder="e.g., Device recovered, false positive"
                  />
                </div>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemoveDialogOpen(false)}>Cancel</Button>
              <Button 
                variant="destructive"
                onClick={() => {
                  if (selectedEntry) {
                    removeMutation.mutate({ id: selectedEntry.id, reason: removeReason });
                  }
                }}
                disabled={removeMutation.isPending}
              >
                {removeMutation.isPending ? "Removing..." : "Remove from Blacklist"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
