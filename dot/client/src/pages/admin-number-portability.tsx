import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Link } from "wouter";
import { ArrowLeftRight, ArrowDownLeft, ArrowUpRight, Eye, EyeOff, RefreshCw, XCircle, Plus, ChevronLeft, Phone, Clock, AlertTriangle, CheckCircle2, Loader2, Search, BarChart3 } from "lucide-react";
import { useState } from "react";
import type { PortRequest } from "@shared/schema";

function getStatusBadge(status: string) {
  const map: Record<string, { variant: "default" | "secondary" | "destructive" | "outline"; className: string; label: string }> = {
    requested: { variant: "default", className: "bg-blue-100 text-blue-800 hover:bg-blue-100", label: "Requested" },
    in_progress: { variant: "default", className: "bg-yellow-100 text-yellow-800 hover:bg-yellow-100", label: "In Progress" },
    retry: { variant: "default", className: "bg-orange-100 text-orange-800 hover:bg-orange-100", label: "Retry" },
    error: { variant: "destructive", className: "bg-red-100 text-red-800 hover:bg-red-100", label: "Error" },
    completed: { variant: "default", className: "bg-green-100 text-green-800 hover:bg-green-100", label: "Completed" },
    cancelled: { variant: "secondary", className: "bg-muted text-foreground hover:bg-muted", label: "Cancelled" },
  };
  const config = map[status] || { variant: "outline" as const, className: "", label: status };
  return <Badge variant={config.variant} className={config.className}>{config.label}</Badge>;
}

function PinDisplay({ pin }: { pin: string | null }) {
  const [revealed, setRevealed] = useState(false);

  if (!pin) return <span className="text-muted-foreground">—</span>;

  const masked = pin.length > 3 ? pin.substring(0, 3) + "***" : "***";

  return (
    <div className="flex items-center gap-1">
      <span className="font-mono text-sm">{revealed ? pin : masked}</span>
      <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setRevealed(!revealed)}>
        {revealed ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
      </Button>
    </div>
  );
}

function PortRequestTable({ direction }: { direction: "inbound" | "outbound" }) {
  const { toast } = useToast();

  const { data: requests = [], isLoading } = useQuery<PortRequest[]>({
    queryKey: ["/api/admin/port-requests", { direction }],
    queryFn: () => fetch(`/api/admin/port-requests?direction=${direction}`, { credentials: 'include' }).then(r => r.json()),
  });

  const resubmitMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("POST", `/api/admin/port-requests/${id}/resubmit`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests/stats"] });
      toast({ title: "Success", description: "Port request resubmitted" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to resubmit port request", variant: "destructive" });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("POST", `/api/admin/port-requests/${id}/cancel`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests/stats"] });
      toast({ title: "Success", description: "Port request cancelled" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to cancel port request", variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (requests.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <Phone className="h-8 w-8 mb-2 opacity-30" />
        <p>No {direction} port requests found</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Phone Number</TableHead>
            <TableHead>Requestor Name</TableHead>
            <TableHead>Address</TableHead>
            <TableHead>ZIP</TableHead>
            <TableHead>Account #</TableHead>
            <TableHead>PIN</TableHead>
            <TableHead>Carrier</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Requested Date</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {requests.map((req) => (
            <TableRow key={req.id}>
              <TableCell className="font-mono font-medium">{req.phoneNumber}</TableCell>
              <TableCell>{req.requestorName}</TableCell>
              <TableCell className="max-w-[150px] truncate" title={req.requestorAddress || ""}>{req.requestorAddress || "—"}</TableCell>
              <TableCell>{req.requestorZip || "—"}</TableCell>
              <TableCell className="font-mono">{req.accountNumber || "—"}</TableCell>
              <TableCell><PinDisplay pin={req.pin} /></TableCell>
              <TableCell>{req.carrierName || "—"}</TableCell>
              <TableCell>
                {getStatusBadge(req.status)}
                {req.errorReason && (
                  <p className="text-xs text-red-500 mt-1 max-w-[150px] truncate" title={req.errorReason}>{req.errorReason}</p>
                )}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {req.createdAt ? new Date(req.createdAt).toLocaleDateString() : "—"}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  {(req.status === "error" || req.status === "retry") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => resubmitMutation.mutate(req.id)}
                      disabled={resubmitMutation.isPending}
                    >
                      <RefreshCw className="h-3 w-3 mr-1" />
                      Resubmit
                    </Button>
                  )}
                  {(req.status === "requested" || req.status === "in_progress") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs text-red-600 hover:text-red-700"
                      onClick={() => cancelMutation.mutate(req.id)}
                      disabled={cancelMutation.isPending}
                    >
                      <XCircle className="h-3 w-3 mr-1" />
                      Cancel
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function NewPortRequestDialog() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [formData, setFormData] = useState({
    direction: "inbound",
    phoneNumber: "",
    requestorName: "",
    requestorAddress: "",
    requestorZip: "",
    accountNumber: "",
    pin: "",
    carrierName: "",
    targetSubscriptionId: "",
    notes: "",
  });

  const createMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      return await apiRequest("POST", "/api/admin/port-requests", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/port-requests/stats"] });
      setOpen(false);
      setFormData({
        direction: "inbound",
        phoneNumber: "",
        requestorName: "",
        requestorAddress: "",
        requestorZip: "",
        accountNumber: "",
        pin: "",
        carrierName: "",
        targetSubscriptionId: "",
        notes: "",
      });
      toast({ title: "Success", description: "Port request created successfully" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to create port request", variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.phoneNumber || !formData.requestorName || !formData.targetSubscriptionId) {
      toast({ title: "Validation Error", description: "Phone number, requestor name, and target subscription are required", variant: "destructive" });
      return;
    }
    if (formData.pin && formData.pin.length !== 6) {
      toast({ title: "Validation Error", description: "PIN must be exactly 6 digits", variant: "destructive" });
      return;
    }
    createMutation.mutate(formData);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700">
          <Plus className="h-4 w-4 mr-2" />
          New Port Request
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-5 w-5" />
            New Port Request
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="direction">Direction</Label>
              <Select value={formData.direction} onValueChange={(v) => setFormData({ ...formData, direction: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inbound">Inbound</SelectItem>
                  <SelectItem value="outbound">Outbound</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="phoneNumber">Phone Number *</Label>
              <Input
                id="phoneNumber"
                placeholder="+1 (555) 123-4567"
                value={formData.phoneNumber}
                onChange={(e) => setFormData({ ...formData, phoneNumber: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="requestorName">Requestor Name *</Label>
            <Input
              id="requestorName"
              placeholder="John Doe"
              value={formData.requestorName}
              onChange={(e) => setFormData({ ...formData, requestorName: e.target.value })}
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="targetSubscriptionId">Target Subscription ID *</Label>
            <Input
              id="targetSubscriptionId"
              type="number"
              min={1}
              placeholder="Subscription ID"
              value={formData.targetSubscriptionId}
              onChange={(e) => setFormData({ ...formData, targetSubscriptionId: e.target.value })}
              required
            />
            <p className="text-xs text-muted-foreground">
              Required to attribute the port to the correct subscriber brand and lifecycle report.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="requestorAddress">Address</Label>
              <Input
                id="requestorAddress"
                placeholder="123 Main St"
                value={formData.requestorAddress}
                onChange={(e) => setFormData({ ...formData, requestorAddress: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="requestorZip">ZIP Code</Label>
              <Input
                id="requestorZip"
                placeholder="90210"
                value={formData.requestorZip}
                onChange={(e) => setFormData({ ...formData, requestorZip: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="accountNumber">Account Number</Label>
              <Input
                id="accountNumber"
                placeholder="ACC-12345"
                value={formData.accountNumber}
                onChange={(e) => setFormData({ ...formData, accountNumber: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pin">PIN (6 digits)</Label>
              <Input
                id="pin"
                placeholder="123456"
                maxLength={6}
                value={formData.pin}
                onChange={(e) => setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="carrierName">Carrier Name</Label>
            <Input
              id="carrierName"
              placeholder="Verizon, AT&T, T-Mobile..."
              value={formData.carrierName}
              onChange={(e) => setFormData({ ...formData, carrierName: e.target.value })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="notes">Notes</Label>
            <Textarea
              id="notes"
              placeholder="Additional notes..."
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              rows={3}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Create Request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface PortStats {
  total: number;
  inbound: { total: number; requested: number; in_progress: number; retry: number; error: number; completed: number };
  outbound: { total: number; requested: number; in_progress: number; retry: number; error: number; completed: number };
  byStatus: { requested: number; in_progress: number; retry: number; error: number; completed: number };
}

export default function AdminNumberPortability() {
  const { data: stats, isLoading: statsLoading } = useQuery<PortStats>({
    queryKey: ["/api/admin/port-requests/stats"],
  });

  return (
    <div className="min-h-screen bg-muted pb-12">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-4">
            <Link href="/admin">
              <Button variant="outline" size="sm">
                <ChevronLeft className="h-4 w-4 mr-1" />
                Back
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <ArrowLeftRight className="h-7 w-7 text-blue-600" />
                Number Portability
              </h1>
              <p className="text-muted-foreground text-sm mt-1">Manage inbound and outbound number porting requests</p>
            </div>
          </div>
          <NewPortRequestDialog />
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-1">
                <BarChart3 className="h-4 w-4 text-blue-500" />
                <span className="text-sm font-medium text-muted-foreground">Total Requests</span>
              </div>
              <p className="text-2xl font-bold">{statsLoading ? "—" : stats?.total || 0}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-1">
                <CheckCircle2 className="h-4 w-4 text-green-500" />
                <span className="text-sm font-medium text-muted-foreground">Completed</span>
              </div>
              <p className="text-2xl font-bold text-green-600">{statsLoading ? "—" : stats?.byStatus?.completed || 0}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-1">
                <Clock className="h-4 w-4 text-yellow-500" />
                <span className="text-sm font-medium text-muted-foreground">In Progress</span>
              </div>
              <p className="text-2xl font-bold text-yellow-600">{statsLoading ? "—" : stats?.byStatus?.in_progress || 0}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-1">
                <AlertTriangle className="h-4 w-4 text-red-500" />
                <span className="text-sm font-medium text-muted-foreground">Errors</span>
              </div>
              <p className="text-2xl font-bold text-red-600">{statsLoading ? "—" : stats?.byStatus?.error || 0}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-1">
                <RefreshCw className="h-4 w-4 text-orange-500" />
                <span className="text-sm font-medium text-muted-foreground">Retries</span>
              </div>
              <p className="text-2xl font-bold text-orange-600">{statsLoading ? "—" : stats?.byStatus?.retry || 0}</p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Port Requests</CardTitle>
            <CardDescription>View and manage number porting requests by direction</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="inbound">
              <TabsList className="mb-4">
                <TabsTrigger value="inbound" className="flex items-center gap-2">
                  <ArrowDownLeft className="h-4 w-4" />
                  Inbound Porting
                  {stats && stats.inbound.total > 0 && (
                    <Badge variant="secondary" className="ml-1">{stats.inbound.total}</Badge>
                  )}
                </TabsTrigger>
                <TabsTrigger value="outbound" className="flex items-center gap-2">
                  <ArrowUpRight className="h-4 w-4" />
                  Outbound Porting
                  {stats && stats.outbound.total > 0 && (
                    <Badge variant="secondary" className="ml-1">{stats.outbound.total}</Badge>
                  )}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="inbound">
                <PortRequestTable direction="inbound" />
              </TabsContent>
              <TabsContent value="outbound">
                <PortRequestTable direction="outbound" />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}