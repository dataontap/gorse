import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { useState } from "react";
import { apiRequest } from "@/lib/queryClient";
import {
  ArrowLeft,
  Search,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Package,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  Eye,
  RefreshCw,
} from "lucide-react";
import { OxioReprovisionBadge } from "@/components/account-events-timeline";

type Order = {
  id: number;
  orderNumber: string;
  userId: string;
  subscriptionId: number | null;
  planId: string | null;
  orderType: string;
  status: string;
  source: string;
  actorId: string | null;
  actorRole: string | null;
  paymentMode: "live" | "test";
  settlementStatus: "pending" | "settled" | "failed" | "simulated";
  previousState: string | null;
  newState: string | null;
  previousPlanId: string | null;
  newPlanId: string | null;
  metadata: any;
  notes: string | null;
  completedAt: string | null;
  failedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
};

type OrderStats = {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
};

const ORDER_TYPE_LABELS: Record<string, string> = {
  subscription_created: "Subscription Created",
  activated: "Activated",
  suspended: "Suspended",
  resumed: "Resumed",
  cancelled: "Cancelled",
  plan_changed: "Plan Changed",
  snapshot_restored: "Snapshot Restored",
  plan_order_staff_activation: "Staff Line Activation",
};

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
  processing: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  completed: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  failed: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  cancelled: "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200",
};

const SOURCE_COLORS: Record<string, string> = {
  self_service: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200",
  staff: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
};

function StatCard({ title, value, icon: Icon, color }: { title: string; value: number; icon: any; color: string }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4 p-4">
        <div className={`p-2 rounded-lg ${color}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <p className="text-sm text-muted-foreground">{title}</p>
          <p className="text-2xl font-bold">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminOrders() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [pageSize] = useState(25);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [sortBy, setSortBy] = useState("createdAt");
  const [sortDirection, setSortDirection] = useState("desc");
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const statsQuery = useQuery<OrderStats>({
    queryKey: ["/api/crm/orders/stats"],
  });

  const ordersQuery = useQuery<{ orders: Order[]; total: number }>({
    queryKey: ["/api/crm/orders", { page, pageSize, search, statusFilter, typeFilter, sourceFilter, sortBy, sortDirection }],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("limit", String(pageSize));
      params.set("offset", String(page * pageSize));
      if (search) params.set("search", search);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (typeFilter !== "all") params.set("orderType", typeFilter);
      if (sourceFilter !== "all") params.set("source", sourceFilter);
      params.set("sortBy", sortBy);
      params.set("sortDirection", sortDirection);
      const res = await fetch(`/api/crm/orders?${params.toString()}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch orders");
      return res.json();
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: { status?: string; notes?: string } }) => {
      const res = await apiRequest("PUT", `/api/crm/orders/${id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders/stats"] });
      toast({ title: "Order updated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const totalPages = Math.ceil((ordersQuery.data?.total ?? 0) / pageSize);

  function handleSearch() {
    setSearch(searchInput);
    setPage(0);
  }

  function toggleSort(column: string) {
    if (sortBy === column) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortBy(column);
      setSortDirection("desc");
    }
    setPage(0);
  }

  function SortIcon({ column }: { column: string }) {
    if (sortBy !== column) return <ArrowUpDown className="h-3 w-3 ml-1 opacity-40" />;
    return sortDirection === "asc"
      ? <ArrowUp className="h-3 w-3 ml-1" />
      : <ArrowDown className="h-3 w-3 ml-1" />;
  }

  function formatDate(d: string | null) {
    if (!d) return "—";
    return new Date(d).toLocaleString();
  }

  function openDetail(order: Order) {
    setSelectedOrder(order);
    setDetailOpen(true);
  }

  const stats = statsQuery.data;

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex items-center gap-4">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" /> Admin
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold">Order Management</h1>
            <p className="text-muted-foreground text-sm">Track and manage all lifecycle orders</p>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          {stats ? (
            <>
              <StatCard title="Total Orders" value={stats.total} icon={Package} color="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300" />
              <StatCard title="Pending" value={stats.pending} icon={Clock} color="bg-yellow-100 dark:bg-yellow-900 text-yellow-600 dark:text-yellow-300" />
              <StatCard title="Processing" value={stats.processing} icon={Loader2} color="bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-300" />
              <StatCard title="Completed" value={stats.completed} icon={CheckCircle2} color="bg-green-100 dark:bg-green-900 text-green-600 dark:text-green-300" />
              <StatCard title="Failed" value={stats.failed} icon={XCircle} color="bg-red-100 dark:bg-red-900 text-red-600 dark:text-red-300" />
            </>
          ) : (
            Array.from({ length: 5 }).map((_, i) => (
              <Card key={i}><CardContent className="p-4"><Skeleton className="h-12 w-full" /></CardContent></Card>
            ))
          )}
        </div>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-col md:flex-row md:items-center gap-3">
              <div className="flex items-center gap-2 flex-1">
                <div className="relative flex-1 max-w-sm">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search orders..."
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                    className="pl-9"
                  />
                </div>
                <Button variant="outline" size="sm" onClick={handleSearch}>Search</Button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(0); }}>
                  <SelectTrigger className="w-[130px]"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="processing">Processing</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="failed">Failed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={typeFilter} onValueChange={(v) => { setTypeFilter(v); setPage(0); }}>
                  <SelectTrigger className="w-[170px]"><SelectValue placeholder="Type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Types</SelectItem>
                    <SelectItem value="subscription_created">Created</SelectItem>
                    <SelectItem value="activated">Activated</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                    <SelectItem value="resumed">Resumed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                    <SelectItem value="plan_changed">Plan Changed</SelectItem>
                    <SelectItem value="snapshot_restored">Snapshot Restored</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={sourceFilter} onValueChange={(v) => { setSourceFilter(v); setPage(0); }}>
                  <SelectTrigger className="w-[140px]"><SelectValue placeholder="Source" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Sources</SelectItem>
                    <SelectItem value="self_service">Self Service</SelectItem>
                    <SelectItem value="staff">Staff</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setSearchInput("");
                    setStatusFilter("all");
                    setTypeFilter("all");
                    setSourceFilter("all");
                    setPage(0);
                  }}
                >
                  <RefreshCw className="h-4 w-4 mr-1" /> Reset
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {ordersQuery.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : (
              <>
                <div className="rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("orderNumber")}>
                          <span className="flex items-center">Order # <SortIcon column="orderNumber" /></span>
                        </TableHead>
                        <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("orderType")}>
                          <span className="flex items-center">Type <SortIcon column="orderType" /></span>
                        </TableHead>
                        <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("status")}>
                          <span className="flex items-center">Status <SortIcon column="status" /></span>
                        </TableHead>
                        <TableHead>Payment</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead>User</TableHead>
                        <TableHead>State Change</TableHead>
                        <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("createdAt")}>
                          <span className="flex items-center">Created <SortIcon column="createdAt" /></span>
                        </TableHead>
                        <TableHead className="w-[60px]">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ordersQuery.data?.orders.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                            No orders found
                          </TableCell>
                        </TableRow>
                      ) : (
                        ordersQuery.data?.orders.map((order) => (
                          <TableRow key={order.id} className="cursor-pointer hover:bg-muted/50" onClick={() => openDetail(order)}>
                            <TableCell className="font-mono text-xs">{order.orderNumber}</TableCell>
                            <TableCell>
                              <span className="text-sm">{ORDER_TYPE_LABELS[order.orderType] || order.orderType}</span>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={STATUS_COLORS[order.status] || ""}>
                                {order.status}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {order.paymentMode === "test" ? (
                                <Badge
                                  variant="outline"
                                  className="border-amber-500 text-amber-700 dark:text-amber-400"
                                  data-testid={`order-test-mode-${order.id}`}
                                >
                                  Simulated
                                </Badge>
                              ) : (
                                <Badge variant="outline">Live</Badge>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={SOURCE_COLORS[order.source] || ""}>
                                {order.source === "self_service" ? "Self Service" : "Staff"}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs max-w-[120px] truncate">{order.userId}</TableCell>
                            <TableCell className="text-xs">
                              {order.previousState && order.newState
                                ? `${order.previousState} → ${order.newState}`
                                : order.newState || "—"}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{formatDate(order.createdAt)}</TableCell>
                            <TableCell>
                              <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); openDetail(order); }}>
                                <Eye className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>

                <div className="flex items-center justify-between mt-4">
                  <p className="text-sm text-muted-foreground">
                    Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, ordersQuery.data?.total ?? 0)} of {ordersQuery.data?.total ?? 0} orders
                  </p>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="text-sm">Page {page + 1} of {totalPages || 1}</span>
                    <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)}>
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
            {selectedOrder && (
              <>
                <DialogHeader>
                  <DialogTitle className="font-mono">{selectedOrder.orderNumber}</DialogTitle>
                  <DialogDescription>
                    {ORDER_TYPE_LABELS[selectedOrder.orderType] || selectedOrder.orderType} — {selectedOrder.status}
                  </DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <p className="text-muted-foreground">Status</p>
                    <Badge variant="outline" className={STATUS_COLORS[selectedOrder.status] || ""}>{selectedOrder.status}</Badge>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Source</p>
                    <Badge variant="outline" className={SOURCE_COLORS[selectedOrder.source] || ""}>
                      {selectedOrder.source === "self_service" ? "Self Service" : "Staff"}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Payment execution</p>
                    <Badge
                      variant="outline"
                      className={selectedOrder.paymentMode === "test" ? "border-amber-500 text-amber-700 dark:text-amber-400" : ""}
                    >
                      {selectedOrder.paymentMode === "test"
                        ? "Simulated test payment · no money collected"
                        : `Live · ${selectedOrder.settlementStatus}`}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-muted-foreground">User ID</p>
                    <p className="font-mono text-xs">{selectedOrder.userId}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Subscription ID</p>
                    <p>{selectedOrder.subscriptionId ?? "—"}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Plan</p>
                    <p>{selectedOrder.planId ?? "—"}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Actor</p>
                    <p className="text-xs">{selectedOrder.actorId ?? "—"} ({selectedOrder.actorRole ?? "—"})</p>
                  </div>
                  {selectedOrder.previousState && (
                    <div>
                      <p className="text-muted-foreground">State Change</p>
                      <p>{selectedOrder.previousState} → {selectedOrder.newState}</p>
                    </div>
                  )}
                  {selectedOrder.previousPlanId && (
                    <div>
                      <p className="text-muted-foreground">Plan Change</p>
                      <p>{selectedOrder.previousPlanId} → {selectedOrder.newPlanId}</p>
                    </div>
                  )}
                  {selectedOrder.orderType === "plan_changed" && selectedOrder.metadata?.oxio && (
                    <div className="col-span-2">
                      <p className="text-muted-foreground mb-1">SIM Reprovisioning</p>
                      <OxioReprovisionBadge
                        required={
                          selectedOrder.metadata.oxio.required ??
                          selectedOrder.metadata.oxio.reprovisionRequired ??
                          !selectedOrder.metadata.oxio.skipped
                        }
                        oxio={selectedOrder.metadata.oxio}
                      />
                    </div>
                  )}
                  <div>
                    <p className="text-muted-foreground">Created</p>
                    <p className="text-xs">{formatDate(selectedOrder.createdAt)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Completed</p>
                    <p className="text-xs">{formatDate(selectedOrder.completedAt)}</p>
                  </div>
                  {selectedOrder.failedAt && (
                    <div className="col-span-2">
                      <p className="text-muted-foreground">Failure Reason</p>
                      <p className="text-red-600">{selectedOrder.failureReason}</p>
                    </div>
                  )}
                  {selectedOrder.notes && (
                    <div className="col-span-2">
                      <p className="text-muted-foreground">Notes</p>
                      <p>{selectedOrder.notes}</p>
                    </div>
                  )}
                  {selectedOrder.metadata && (
                    <div className="col-span-2">
                      <p className="text-muted-foreground">Metadata</p>
                      <pre className="text-xs bg-muted p-2 rounded mt-1 overflow-x-auto max-h-40">
                        {JSON.stringify(selectedOrder.metadata, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
                <DialogFooter className="gap-2">
                  {selectedOrder.status === "pending" && selectedOrder.orderType !== "plan_order_staff_activation" && (
                    <>
                      <Button
                        size="sm"
                        onClick={() => {
                          updateMutation.mutate({ id: selectedOrder.id, data: { status: "completed" } });
                          setDetailOpen(false);
                        }}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-1" /> Complete
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => {
                          updateMutation.mutate({ id: selectedOrder.id, data: { status: "cancelled" } });
                          setDetailOpen(false);
                        }}
                      >
                        <XCircle className="h-4 w-4 mr-1" /> Cancel
                      </Button>
                    </>
                  )}
                  <Button variant="outline" size="sm" onClick={() => setDetailOpen(false)}>Close</Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
