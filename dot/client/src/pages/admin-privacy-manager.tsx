import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Shield, UserX, BellOff, Trash2, CheckCircle2, XCircle, Clock, AlertTriangle, ArrowLeft, Settings, Database, RefreshCw, Plus, Eye } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface PrivacyStats {
  total: number;
  pending: number;
  approved: number;
  processing: number;
  completed: number;
  rejected: number;
  deletionRequests: number;
  optOutRequests: number;
  avgProcessingDays: number;
}

interface PrivacyRequest {
  id: number;
  userId: string;
  requestType: string;
  status: string;
  reason: string;
  ticketId: string;
  processedBy: string | null;
  processedAt: string | null;
  retentionPolicy: string | null;
  complianceNotes: string | null;
  rejectionReason: string | null;
  createdAt: string;
  userName: string | null;
  userEmail: string | null;
}

function getStatusBadge(status: string) {
  switch (status) {
    case "pending":
      return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100">Pending</Badge>;
    case "approved":
      return <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100">Approved</Badge>;
    case "processing":
      return <Badge className="bg-orange-100 text-orange-800 hover:bg-orange-100">Processing</Badge>;
    case "completed":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Completed</Badge>;
    case "rejected":
      return <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Rejected</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

function StatCard({ title, value, icon: Icon, loading }: { title: string; value: string | number; icon: any; loading: boolean }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted-foreground">{title}</p>
            {loading ? (
              <Skeleton className="h-8 w-16 mt-1" />
            ) : (
              <p className="text-2xl font-bold">{value}</p>
            )}
          </div>
          <Icon className="h-8 w-8 text-muted-foreground/50" />
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminPrivacyManager() {
  const { toast } = useToast();
  const [createDeletionOpen, setCreateDeletionOpen] = useState(false);
  const [createOptOutOpen, setCreateOptOutOpen] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [processDialogOpen, setProcessDialogOpen] = useState(false);
  const [selectedRequestId, setSelectedRequestId] = useState<number | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [newDeletionRequest, setNewDeletionRequest] = useState({ userId: "", reason: "" });
  const [newOptOutRequest, setNewOptOutRequest] = useState({ userId: "", requestType: "data_opt_out", reason: "" });

  const { data: user, isLoading: userLoading, error: userError } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  const isAdmin = !!user && (user.role === "admin" || user.role === "owner");

  const { data: stats, isLoading: statsLoading } = useQuery<PrivacyStats>({
    queryKey: ["/api/admin/privacy/stats"],
    enabled: isAdmin,
  });

  const { data: deletionRequests = [], isLoading: deletionLoading } = useQuery<PrivacyRequest[]>({
    queryKey: ["/api/admin/privacy/requests?requestType=account_deletion"],
    enabled: isAdmin,
  });

  const { data: allRequests = [], isLoading: allRequestsLoading } = useQuery<PrivacyRequest[]>({
    queryKey: ["/api/admin/privacy/requests"],
    enabled: isAdmin,
  });

  const optOutRequests = useMemo(() => {
    return allRequests.filter(r => r.requestType === "data_opt_out" || r.requestType === "marketing_opt_out");
  }, [allRequests]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/privacy/requests"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/privacy/requests?requestType=account_deletion"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/privacy/stats"] });
  };

  const approveMutation = useMutation({
    mutationFn: async (id: number) => {
      return await apiRequest("PATCH", `/api/admin/privacy/requests/${id}/approve`);
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Request Approved", description: "The privacy request has been approved." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const processMutation = useMutation({
    mutationFn: async (id: number) => {
      return await apiRequest("POST", `/api/admin/privacy/requests/${id}/process`);
    },
    onSuccess: () => {
      invalidateAll();
      setProcessDialogOpen(false);
      setSelectedRequestId(null);
      toast({ title: "Request Processed", description: "The privacy request has been processed successfully." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async ({ id, rejectionReason }: { id: number; rejectionReason: string }) => {
      return await apiRequest("PATCH", `/api/admin/privacy/requests/${id}/reject`, { rejectionReason });
    },
    onSuccess: () => {
      invalidateAll();
      setRejectDialogOpen(false);
      setSelectedRequestId(null);
      setRejectionReason("");
      toast({ title: "Request Rejected", description: "The privacy request has been rejected." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const createDeletionMutation = useMutation({
    mutationFn: async (data: { userId: string; requestType: string; reason: string }) => {
      return await apiRequest("POST", "/api/admin/privacy/requests", data);
    },
    onSuccess: () => {
      invalidateAll();
      setCreateDeletionOpen(false);
      setNewDeletionRequest({ userId: "", reason: "" });
      toast({ title: "Test Request Created", description: "Account deletion request has been created." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const createOptOutMutation = useMutation({
    mutationFn: async (data: { userId: string; requestType: string; reason: string }) => {
      return await apiRequest("POST", "/api/admin/privacy/requests", data);
    },
    onSuccess: () => {
      invalidateAll();
      setCreateOptOutOpen(false);
      setNewOptOutRequest({ userId: "", requestType: "data_opt_out", reason: "" });
      toast({ title: "Opt-Out Request Created", description: "Opt-out request has been created." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const resetDemoDataMutation = useMutation({
    mutationFn: async (hours: number) => {
      return await apiRequest("POST", "/api/admin/reset-demo-data", { hours });
    },
    onSuccess: (_, hours) => {
      toast({ title: "Demo Data Cleared", description: `Plans from the last ${hours} hours have been removed.` });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const cleanupLogsMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest("POST", "/api/admin/cleanup-logs");
    },
    onSuccess: () => {
      toast({ title: "Log Cleanup Complete", description: "Manual log cleanup has been executed." });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  if (userError) {
    window.location.href = "/login";
    return null;
  }

  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  if (!user || (user.role !== "admin" && user.role !== "owner")) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              Access Denied
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">
              You don't have permission to access the privacy manager.
            </p>
            <Link href="/home">
              <Button variant="outline" className="w-full">
                Back to Home
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const renderRequestTable = (requests: PrivacyRequest[], loading: boolean, type: "deletion" | "optout") => {
    if (loading) {
      return (
        <div className="space-y-3">
          {[1, 2, 3].map(i => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      );
    }

    if (requests.length === 0) {
      return (
        <div className="text-center py-12 text-muted-foreground">
          <Shield className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p className="text-lg font-medium">No requests found</p>
          <p className="text-sm">There are no {type === "deletion" ? "account deletion" : "opt-out"} requests yet.</p>
        </div>
      );
    }

    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>User</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Retention Policy</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead>Submitted</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {requests.map(request => (
            <TableRow key={request.id}>
              <TableCell>
                <div>
                  <p className="font-medium">{request.userName || "Unknown User"}</p>
                  <p className="text-sm text-muted-foreground">{request.userEmail || request.userId}</p>
                </div>
              </TableCell>
              <TableCell>{getStatusBadge(request.status)}</TableCell>
              <TableCell>{request.retentionPolicy || "—"}</TableCell>
              <TableCell className="max-w-[200px] truncate">{request.reason || "—"}</TableCell>
              <TableCell>{new Date(request.createdAt).toLocaleDateString()}</TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-1">
                  {request.status === "pending" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-blue-600 hover:text-blue-700"
                        onClick={() => approveMutation.mutate(request.id)}
                        disabled={approveMutation.isPending}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-red-600 hover:text-red-700"
                        onClick={() => {
                          setSelectedRequestId(request.id);
                          setRejectDialogOpen(true);
                        }}
                      >
                        <XCircle className="h-3.5 w-3.5 mr-1" />
                        Reject
                      </Button>
                    </>
                  )}
                  {request.status === "approved" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-orange-600 hover:text-orange-700"
                      onClick={() => {
                        setSelectedRequestId(request.id);
                        setProcessDialogOpen(true);
                      }}
                    >
                      <Settings className="h-3.5 w-3.5 mr-1" />
                      Process
                    </Button>
                  )}
                  {(request.status === "completed" || request.status === "rejected") && (
                    <Button size="sm" variant="ghost" disabled>
                      <Eye className="h-3.5 w-3.5 mr-1" />
                      {request.status === "completed" ? "Done" : "Rejected"}
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  };

  return (
    <div className="min-h-screenbg-muted">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground mb-2">
                <ArrowLeft className="h-4 w-4" />
                Back to Admin
              </Button>
            </Link>
            <h1 className="text-3xl font-bold flex items-center gap-2">
              <Shield className="h-8 w-8 text-blue-600" />
              Leave & Privacy Manager
            </h1>
            <p className="text-muted-foreground mt-1">Manage account deletion, privacy opt-outs, and data compliance</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-8">
          <StatCard title="Pending Requests" value={stats?.pending ?? 0} icon={Clock} loading={statsLoading} />
          <StatCard title="Completed" value={stats?.completed ?? 0} icon={CheckCircle2} loading={statsLoading} />
          <StatCard title="Avg Processing Time" value={stats ? `${stats.avgProcessingDays}d` : "—"} icon={RefreshCw} loading={statsLoading} />
          <StatCard title="Deletion Requests" value={stats?.deletionRequests ?? 0} icon={UserX} loading={statsLoading} />
          <StatCard title="Opt-Out Requests" value={stats?.optOutRequests ?? 0} icon={BellOff} loading={statsLoading} />
        </div>

        <Tabs defaultValue="deletion" className="space-y-4">
          <TabsList>
            <TabsTrigger value="deletion" className="gap-1">
              <UserX className="h-4 w-4" />
              Account Deletion
            </TabsTrigger>
            <TabsTrigger value="optout" className="gap-1">
              <BellOff className="h-4 w-4" />
              Opt-Out Management
            </TabsTrigger>
            <TabsTrigger value="system" className="gap-1">
              <Database className="h-4 w-4" />
              System Data Management
            </TabsTrigger>
          </TabsList>

          <TabsContent value="deletion" className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <UserX className="h-5 w-5 text-red-500" />
                      Account Deletion Requests
                    </CardTitle>
                    <CardDescription>Review and process account deletion requests</CardDescription>
                  </div>
                  <Button onClick={() => setCreateDeletionOpen(true)} className="gap-1">
                    <Plus className="h-4 w-4" />
                    Create Test Request
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {renderRequestTable(deletionRequests, deletionLoading, "deletion")}
              </CardContent>
            </Card>

            <Card className="border-blue-200 bg-blue-50/50">
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2 text-blue-700">
                  <AlertTriangle className="h-4 w-4" />
                  Account Deletion Flow
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-2 text-sm text-blue-800 flex-wrap">
                  <Badge variant="outline" className="border-blue-300">Request</Badge>
                  <span>→</span>
                  <Badge variant="outline" className="border-blue-300">Review</Badge>
                  <span>→</span>
                  <Badge variant="outline" className="border-blue-300">Approve</Badge>
                  <span>→</span>
                  <Badge variant="outline" className="border-blue-300">Process</Badge>
                  <span>→</span>
                  <Badge variant="outline" className="border-green-300 bg-green-50">Departed</Badge>
                </div>
                <p className="text-xs text-blue-700 mt-3">
                  During processing: user data is anonymized, subscriptions are cancelled, activity logs are deleted,
                  and the user account is set to "departed" state with minimal data retained for compliance.
                </p>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="optout" className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <BellOff className="h-5 w-5 text-purple-500" />
                      Opt-Out Requests
                    </CardTitle>
                    <CardDescription>Manage data and marketing opt-out requests</CardDescription>
                  </div>
                  <Button onClick={() => setCreateOptOutOpen(true)} className="gap-1">
                    <Plus className="h-4 w-4" />
                    Create Opt-Out Request
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {renderRequestTable(optOutRequests, allRequestsLoading, "optout")}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="system" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Trash2 className="h-5 w-5 text-orange-500" />
                  Demo Data Maintenance
                </CardTitle>
                <CardDescription>Clear demo plans and temporary data from the system</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-3">
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (confirm("This will delete all plans from the last 1 hour. Are you sure?")) {
                        resetDemoDataMutation.mutate(1);
                      }
                    }}
                    disabled={resetDemoDataMutation.isPending}
                    className="gap-1"
                  >
                    <Trash2 className="h-4 w-4" />
                    Clear last 1h plans
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (confirm("This will delete all plans from the last 24 hours. Are you sure?")) {
                        resetDemoDataMutation.mutate(24);
                      }
                    }}
                    disabled={resetDemoDataMutation.isPending}
                    className="gap-1"
                  >
                    <Trash2 className="h-4 w-4" />
                    Clear last 24h plans
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (confirm("This will delete all plans from the last 7 days. Are you sure?")) {
                        resetDemoDataMutation.mutate(168);
                      }
                    }}
                    disabled={resetDemoDataMutation.isPending}
                    className="gap-1"
                  >
                    <Trash2 className="h-4 w-4" />
                    Clear last 7 days plans
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Database className="h-5 w-5 text-blue-500" />
                  Manual Log Cleanup
                </CardTitle>
                <CardDescription>Run manual cleanup of system logs and temporary data</CardDescription>
              </CardHeader>
              <CardContent>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (confirm("This will run a manual log cleanup. Are you sure?")) {
                      cleanupLogsMutation.mutate();
                    }
                  }}
                  disabled={cleanupLogsMutation.isPending}
                  className="gap-1"
                >
                  <RefreshCw className={`h-4 w-4 ${cleanupLogsMutation.isPending ? "animate-spin" : ""}`} />
                  Run Manual Log Cleanup
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={createDeletionOpen} onOpenChange={setCreateDeletionOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Test Deletion Request</DialogTitle>
            <DialogDescription>
              Simulate an account deletion request for testing purposes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="deletion-userId">User ID</Label>
              <Input
                id="deletion-userId"
                placeholder="Enter user ID"
                value={newDeletionRequest.userId}
                onChange={(e) => setNewDeletionRequest(prev => ({ ...prev, userId: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="deletion-reason">Reason</Label>
              <Textarea
                id="deletion-reason"
                placeholder="Enter reason for account deletion"
                value={newDeletionRequest.reason}
                onChange={(e) => setNewDeletionRequest(prev => ({ ...prev, reason: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDeletionOpen(false)}>Cancel</Button>
            <Button
              onClick={() => createDeletionMutation.mutate({
                userId: newDeletionRequest.userId,
                requestType: "account_deletion",
                reason: newDeletionRequest.reason,
              })}
              disabled={createDeletionMutation.isPending || !newDeletionRequest.userId}
            >
              Create Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={createOptOutOpen} onOpenChange={setCreateOptOutOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Opt-Out Request</DialogTitle>
            <DialogDescription>
              Create an opt-out request for a user.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="optout-userId">User ID</Label>
              <Input
                id="optout-userId"
                placeholder="Enter user ID"
                value={newOptOutRequest.userId}
                onChange={(e) => setNewOptOutRequest(prev => ({ ...prev, userId: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="optout-type">Opt-Out Type</Label>
              <Select
                value={newOptOutRequest.requestType}
                onValueChange={(val) => setNewOptOutRequest(prev => ({ ...prev, requestType: val }))}
              >
                <SelectTrigger id="optout-type">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="data_opt_out">Data Opt-Out</SelectItem>
                  <SelectItem value="marketing_opt_out">Marketing Opt-Out</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="optout-reason">Reason</Label>
              <Textarea
                id="optout-reason"
                placeholder="Enter reason for opt-out"
                value={newOptOutRequest.reason}
                onChange={(e) => setNewOptOutRequest(prev => ({ ...prev, reason: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOptOutOpen(false)}>Cancel</Button>
            <Button
              onClick={() => createOptOutMutation.mutate({
                userId: newOptOutRequest.userId,
                requestType: newOptOutRequest.requestType,
                reason: newOptOutRequest.reason,
              })}
              disabled={createOptOutMutation.isPending || !newOptOutRequest.userId}
            >
              Create Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={rejectDialogOpen} onOpenChange={setRejectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Request</DialogTitle>
            <DialogDescription>
              Provide a reason for rejecting this privacy request.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="rejection-reason">Rejection Reason</Label>
            <Textarea
              id="rejection-reason"
              placeholder="Enter reason for rejection"
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setRejectDialogOpen(false);
              setRejectionReason("");
              setSelectedRequestId(null);
            }}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (selectedRequestId !== null) {
                  rejectMutation.mutate({ id: selectedRequestId, rejectionReason });
                }
              }}
              disabled={rejectMutation.isPending || !rejectionReason.trim()}
            >
              Reject Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={processDialogOpen} onOpenChange={setProcessDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Process Request</DialogTitle>
            <DialogDescription>
              This will execute the privacy request. For account deletions, this will anonymize user data,
              cancel subscriptions, delete activity logs, and set the user to "departed" state.
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setProcessDialogOpen(false);
              setSelectedRequestId(null);
            }}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (selectedRequestId !== null) {
                  processMutation.mutate(selectedRequestId);
                }
              }}
              disabled={processMutation.isPending}
            >
              Confirm & Process
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
