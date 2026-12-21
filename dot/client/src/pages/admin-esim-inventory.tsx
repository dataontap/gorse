import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Link } from "wouter";
import { ArrowLeft, Smartphone, Search, RefreshCw, Package, CheckCircle2, AlertCircle, Pause, XCircle, Wrench, Filter } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface EsimInventoryItem {
  id: string;
  iccid: string;
  eid: string | null;
  imsi: string | null;
  status: string;
  simProfileId: string | null;
  providerId: string | null;
  assignedPlanId: string | null;
  assignedUserId: string | null;
  batchId: string | null;
  manufacturerFile: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  simProfile?: { name: string; profileCode: string } | null;
  provider?: { name: string; providerCode: string } | null;
}

interface InventoryStats {
  total: number;
  available: number;
  assigned: number;
  activated: number;
  suspended: number;
  deactivated: number;
  faulty: number;
}

const STATUS_CONFIG = {
  available: { label: "Available", icon: CheckCircle2, color: "bg-green-500" },
  assigned: { label: "Assigned", icon: Package, color: "bg-blue-500" },
  activated: { label: "Activated", icon: CheckCircle2, color: "bg-emerald-600" },
  suspended: { label: "Suspended", icon: Pause, color: "bg-yellow-500" },
  deactivated: { label: "Deactivated", icon: XCircle, color: "bg-muted" },
  faulty: { label: "Faulty", icon: AlertCircle, color: "bg-red-500" },
};

export default function AdminEsimInventory() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [bulkUpdateModal, setBulkUpdateModal] = useState(false);
  const [newStatus, setNewStatus] = useState<string>("available");

  const { data: inventory = [], isLoading } = useQuery<EsimInventoryItem[]>({
    queryKey: ["/api/admin/esim-inventory", statusFilter],
  });

  const { data: stats } = useQuery<InventoryStats>({
    queryKey: ["/api/admin/esim-inventory/stats"],
  });

  const bulkUpdateMutation = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: string }) => {
      const res = await fetch("/api/admin/esim-inventory/bulk-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, status }),
      });
      if (!res.ok) throw new Error("Failed to bulk update");
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-inventory/stats"] });
      toast({
        title: "Bulk Update Complete",
        description: `Updated ${data.updated} eSIMs to ${newStatus}`,
      });
      setSelectedItems([]);
      setBulkUpdateModal(false);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update eSIMs",
        variant: "destructive",
      });
    },
  });

  const filteredInventory = inventory.filter((item) => {
    const matchesStatus = statusFilter === "all" || item.status === statusFilter;
    const matchesSearch =
      searchTerm === "" ||
      item.iccid.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.batchId?.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  const toggleSelect = (id: string) => {
    setSelectedItems((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedItems.length === filteredInventory.length) {
      setSelectedItems([]);
    } else {
      setSelectedItems(filteredInventory.map((i) => i.id));
    }
  };

  const handleBulkUpdate = () => {
    if (selectedItems.length === 0) return;
    bulkUpdateMutation.mutate({ ids: selectedItems, status: newStatus });
  };

  return (
    <div className="min-h-screen bg-muted dark:bg-background">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="outline" size="icon">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Smartphone className="h-6 w-6 text-primary" />
              eSIM Inventory Management
            </h1>
            <p className="text-muted-foreground">
              Track and manage eSIM ICCIDs, status, and assignments
            </p>
          </div>
        </div>

        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-4 mb-6">
            <Card className="p-4">
              <div className="text-2xl font-bold">{stats.total}</div>
              <div className="text-sm text-muted-foreground">Total</div>
            </Card>
            {Object.entries(STATUS_CONFIG).map(([key, config]) => {
              const count = stats[key as keyof InventoryStats] || 0;
              return (
                <Card
                  key={key}
                  className={`p-4 cursor-pointer hover:shadow-md transition-shadow ${
                    statusFilter === key ? "ring-2 ring-primary" : ""
                  }`}
                  onClick={() => setStatusFilter(statusFilter === key ? "all" : key)}
                >
                  <div className="flex items-center gap-2">
                    <div className={`w-3 h-3 rounded-full ${config.color}`} />
                    <span className="text-2xl font-bold">{count}</span>
                  </div>
                  <div className="text-sm text-muted-foreground">{config.label}</div>
                </Card>
              );
            })}
          </div>
        )}

        <Card>
          <CardHeader>
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <CardTitle>Inventory List</CardTitle>
                <CardDescription>
                  {filteredInventory.length} eSIMs
                  {statusFilter !== "all" && ` (filtered by ${statusFilter})`}
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search ICCID or batch..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-9 w-64"
                  />
                </div>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-40">
                    <Filter className="h-4 w-4 mr-2" />
                    <SelectValue placeholder="Filter status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    {Object.entries(STATUS_CONFIG).map(([key, config]) => (
                      <SelectItem key={key} value={key}>
                        {config.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => {
                    queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-inventory"] });
                  }}
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {selectedItems.length > 0 && (
              <div className="flex items-center gap-4 mb-4 p-3 bg-primary/10 rounded-lg">
                <span className="font-medium">{selectedItems.length} selected</span>
                <Button size="sm" onClick={() => setBulkUpdateModal(true)}>
                  <Wrench className="h-4 w-4 mr-2" />
                  Bulk Update Status
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelectedItems([])}>
                  Clear Selection
                </Button>
              </div>
            )}

            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <RefreshCw className="h-8 w-8 animate-spin text-primary" />
              </div>
            ) : filteredInventory.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                No eSIMs found matching your criteria
              </div>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="p-3 text-left w-12">
                        <Checkbox
                          checked={
                            selectedItems.length === filteredInventory.length &&
                            filteredInventory.length > 0
                          }
                          onCheckedChange={toggleSelectAll}
                        />
                      </th>
                      <th className="p-3 text-left">ICCID</th>
                      <th className="p-3 text-left">Status</th>
                      <th className="p-3 text-left">Profile</th>
                      <th className="p-3 text-left">Batch</th>
                      <th className="p-3 text-left">File</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredInventory.map((item) => {
                      const statusConfig = STATUS_CONFIG[item.status as keyof typeof STATUS_CONFIG];
                      const StatusIcon = statusConfig?.icon || AlertCircle;
                      return (
                        <tr key={item.id} className="border-t hover:bg-muted/30">
                          <td className="p-3">
                            <Checkbox
                              checked={selectedItems.includes(item.id)}
                              onCheckedChange={() => toggleSelect(item.id)}
                            />
                          </td>
                          <td className="p-3 font-mono text-sm">{item.iccid}</td>
                          <td className="p-3">
                            <Badge
                              variant="outline"
                              className={`${statusConfig?.color} text-white border-0`}
                            >
                              <StatusIcon className="h-3 w-3 mr-1" />
                              {statusConfig?.label || item.status}
                            </Badge>
                          </td>
                          <td className="p-3 text-sm">
                            {item.simProfile?.name || (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="p-3 text-sm">
                            {item.batchId || (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="p-3 text-sm text-muted-foreground">
                            {item.manufacturerFile || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog open={bulkUpdateModal} onOpenChange={setBulkUpdateModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Bulk Update Status</DialogTitle>
              <DialogDescription>
                Update the status of {selectedItems.length} selected eSIMs
              </DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <label className="text-sm font-medium mb-2 block">New Status</label>
              <Select value={newStatus} onValueChange={setNewStatus}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(STATUS_CONFIG).map(([key, config]) => (
                    <SelectItem key={key} value={key}>
                      <div className="flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full ${config.color}`} />
                        {config.label}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setBulkUpdateModal(false)}>
                Cancel
              </Button>
              <Button onClick={handleBulkUpdate} disabled={bulkUpdateMutation.isPending}>
                {bulkUpdateMutation.isPending ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Wrench className="h-4 w-4 mr-2" />
                )}
                Update {selectedItems.length} eSIMs
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
