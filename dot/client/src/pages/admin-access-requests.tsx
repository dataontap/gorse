import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MailQuestion, ArrowLeft, Loader2, CheckCircle2, XCircle, Clock, Copy, ShieldAlert, Check, AlertTriangle, Trash2, UserCheck, Ban } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { User } from "@shared/schema";

type ApprovableRole = "user" | "tester" | "agent" | "admin" | "owner";
const APPROVABLE_ROLES: readonly ApprovableRole[] = ["user", "tester", "agent", "admin", "owner"];

function isApprovableRole(role: string | null | undefined): role is ApprovableRole {
  return !!role && (APPROVABLE_ROLES as readonly string[]).includes(role);
}

function formatRoleLabel(role: string | null | undefined): string {
  if (!role) return "Unknown";
  return role.charAt(0).toUpperCase() + role.slice(1);
}

interface AccessRequestExistingUser {
  id: string;
  name: string | null;
  role: string;
  enabled: boolean;
}

interface AccessRequest {
  id: string;
  email: string;
  description: string;
  status: "pending" | "approved" | "rejected";
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  assignedRole: string | null;
  createdUserId: string | null;
  createdAt: string;
  suspicious?: boolean;
  existingUser?: AccessRequestExistingUser | null;
}

function getStatusBadge(status: string) {
  switch (status) {
    case "pending":
      return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100 dark:bg-yellow-900 dark:text-yellow-200">Pending</Badge>;
    case "approved":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100 dark:bg-green-900 dark:text-green-200">Approved</Badge>;
    case "rejected":
      return <Badge className="bg-red-100 text-red-800 hover:bg-red-100 dark:bg-red-900 dark:text-red-200">Rejected</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString();
}

export default function AdminAccessRequests() {
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [toApprove, setToApprove] = useState<AccessRequest | null>(null);
  const [toReject, setToReject] = useState<AccessRequest | null>(null);
  const [approveRole, setApproveRole] = useState<ApprovableRole>("user");
  const [approvedResult, setApprovedResult] = useState<{
    email: string;
    role: string;
    previousRole?: string | null;
    accountAction: "created" | "updated";
    roleChanged?: boolean;
    instructions: string;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkRejectOpen, setBulkRejectOpen] = useState(false);

  const { data: currentUser } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const isOwner = currentUser?.role === "owner";

  const { data: requests = [], isLoading } = useQuery<AccessRequest[]>({
    queryKey: ["/api/admin/access-requests"],
    enabled: isOwner,
  });

  const approveMutation = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: string }) => {
      const res = await apiRequest("POST", `/api/admin/access-requests/${id}/approve`, { role });
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/access-requests"] });
      setToApprove(null);
      const accountAction: "created" | "updated" =
        data?.accountAction === "updated" || data?.created === false ? "updated" : "created";
      setApprovedResult({
        email: data.email,
        role: data.role,
        previousRole: data.previousRole ?? null,
        accountAction,
        roleChanged: Boolean(data.roleChanged),
        instructions:
          data.signInInstructions ||
          "Ask them to open the sign-in page and continue with Google or an email code using this exact address.",
      });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to approve", description: body?.error || error.message, variant: "destructive" });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/admin/access-requests/${id}/reject`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/access-requests"] });
      setToReject(null);
      toast({ title: "Request rejected" });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to reject", description: body?.error || error.message, variant: "destructive" });
    },
  });

  const bulkRejectMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const res = await apiRequest("POST", `/api/admin/access-requests/bulk-reject`, { ids });
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/access-requests"] });
      setBulkRejectOpen(false);
      setSelectedIds(new Set());
      const n = data?.rejected ?? 0;
      toast({ title: `Rejected ${n} request${n === 1 ? "" : "s"}` });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to reject requests", description: body?.error || error.message, variant: "destructive" });
    },
  });

  if (currentUser && !isOwner) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <ShieldAlert className="w-16 h-16 text-muted-foreground" />
        <h2 className="text-xl font-semibold">Access Denied</h2>
        <p className="text-muted-foreground">Only owners can review demo access requests.</p>
        <Link href="/admin"><Button variant="outline"><ArrowLeft className="w-4 h-4 mr-2" />Back to Admin</Button></Link>
      </div>
    );
  }

  const filtered = requests.filter((r) => {
    if (statusFilter === "suspicious") return r.status === "pending" && r.suspicious;
    return statusFilter === "all" || r.status === statusFilter;
  });

  const stats = {
    total: requests.length,
    pending: requests.filter((r) => r.status === "pending").length,
    approved: requests.filter((r) => r.status === "approved").length,
    rejected: requests.filter((r) => r.status === "rejected").length,
    suspicious: requests.filter((r) => r.status === "pending" && r.suspicious).length,
  };

  // Selection only applies to pending rows in the current view — you can only
  // bulk-reject requests that are still awaiting a decision.
  const selectablePending = filtered.filter((r) => r.status === "pending");
  const allSelected = selectablePending.length > 0 && selectablePending.every((r) => selectedIds.has(r.id));
  const someSelected = selectablePending.some((r) => selectedIds.has(r.id));

  function toggleOne(id: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAll(checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const r of selectablePending) {
        if (checked) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
  }

  // Only ids that are still visible+pending should be acted on.
  const selectedPendingIds = selectablePending.filter((r) => selectedIds.has(r.id)).map((r) => r.id);

  function copyToClipboard(text: string) {
    navigator.clipboard.writeText(text).then(() => {
      toast({ title: "Copied to clipboard" });
    });
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      {/* Header */}
      <div className="flex items-center gap-4 mb-6">
        <Link href="/admin">
          <Button variant="ghost" size="sm"><ArrowLeft className="w-4 h-4 mr-1" />Admin</Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <MailQuestion className="w-6 h-6 text-primary" />
            Demo Requests
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">Review and approve public requests for demo access</p>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors" onClick={() => setStatusFilter("all")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Total</p>
            <p className="text-2xl font-bold">{stats.total}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-yellow-200 dark:border-yellow-800" onClick={() => setStatusFilter("pending")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Pending</p>
            <p className="text-2xl font-bold text-yellow-600 dark:text-yellow-400">{stats.pending}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-green-200 dark:border-green-800" onClick={() => setStatusFilter("approved")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Approved</p>
            <p className="text-2xl font-bold text-green-600 dark:text-green-400">{stats.approved}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-red-200 dark:border-red-800" onClick={() => setStatusFilter("rejected")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Rejected</p>
            <p className="text-2xl font-bold text-red-600 dark:text-red-400">{stats.rejected}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-orange-200 dark:border-orange-800" onClick={() => setStatusFilter("suspicious")} data-testid="card-suspicious">
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" />Suspicious
            </p>
            <p className="text-2xl font-bold text-orange-600 dark:text-orange-400">{stats.suspicious}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filter + bulk actions */}
      <Card className="mb-4">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-48" data-testid="select-status-filter">
              <SelectValue placeholder="Filter status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="suspicious">Suspicious (pending)</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
          {selectedPendingIds.length > 0 && (
            <div className="flex items-center gap-3 sm:ml-auto">
              <span className="text-sm text-muted-foreground" data-testid="text-selected-count">
                {selectedPendingIds.length} selected
              </span>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setBulkRejectOpen(true)}
                data-testid="button-bulk-reject"
              >
                <Trash2 className="w-4 h-4 mr-1" />Reject selected
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading requests…
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-2">
              <MailQuestion className="w-10 h-10" />
              <p>No requests found.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allSelected ? true : someSelected ? "indeterminate" : false}
                      onCheckedChange={(c) => toggleAll(c === true)}
                      disabled={selectablePending.length === 0}
                      aria-label="Select all pending"
                      data-testid="checkbox-select-all"
                    />
                  </TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r) => (
                  <TableRow key={r.id} data-testid={`row-request-${r.id}`} data-state={selectedIds.has(r.id) ? "selected" : undefined}>
                    <TableCell>
                      {r.status === "pending" ? (
                        <Checkbox
                          checked={selectedIds.has(r.id)}
                          onCheckedChange={(c) => toggleOne(r.id, c === true)}
                          aria-label={`Select request from ${r.email}`}
                          data-testid={`checkbox-select-${r.id}`}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="font-medium">
                      <span className="flex flex-wrap items-center gap-2">
                        {r.email}
                        {r.status === "pending" && r.existingUser && (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Badge
                                  variant="outline"
                                  className="border-blue-300 text-blue-700 dark:border-blue-700 dark:text-blue-300 gap-1"
                                  data-testid={`badge-existing-user-${r.id}`}
                                >
                                  <UserCheck className="w-3 h-3" />
                                  Existing · {formatRoleLabel(r.existingUser.role)}
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent>
                                Account already exists{r.existingUser.name ? ` (${r.existingUser.name})` : ""} with role {formatRoleLabel(r.existingUser.role)}. Approving updates their role.
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                        {r.status === "pending" && r.existingUser && !r.existingUser.enabled && (
                          <Badge
                            variant="outline"
                            className="border-red-300 text-red-700 dark:border-red-700 dark:text-red-300 gap-1"
                            data-testid={`badge-disabled-user-${r.id}`}
                          >
                            <Ban className="w-3 h-3" />Disabled
                          </Badge>
                        )}
                        {r.status === "pending" && r.suspicious && (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Badge
                                  variant="outline"
                                  className="border-orange-300 text-orange-700 dark:border-orange-700 dark:text-orange-300 gap-1"
                                  data-testid={`badge-suspicious-${r.id}`}
                                >
                                  <AlertTriangle className="w-3 h-3" />Suspicious
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent>
                                Uses a known disposable / throwaway email domain
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-xs">
                      <span className="text-sm text-muted-foreground line-clamp-3" title={r.description}>{r.description}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{formatDate(r.createdAt)}</span>
                    </TableCell>
                    <TableCell>
                      {getStatusBadge(r.status)}
                      {r.status !== "pending" && r.reviewedByName && (
                        <div className="text-xs text-muted-foreground mt-1">
                          by {r.reviewedByName}
                          {r.assignedRole ? ` · ${r.assignedRole}` : ""}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.status === "pending" ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            onClick={() => {
                              const initialRole = isApprovableRole(r.existingUser?.role)
                                ? r.existingUser.role
                                : "user";
                              setApproveRole(initialRole);
                              setToApprove(r);
                            }}
                            data-testid={`button-approve-${r.id}`}
                          >
                            <CheckCircle2 className="w-4 h-4 mr-1" />Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setToReject(r)}
                            data-testid={`button-reject-${r.id}`}
                          >
                            <XCircle className="w-4 h-4 mr-1" />Reject
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">{formatDate(r.reviewedAt)}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Approve dialog */}
      <Dialog open={!!toApprove} onOpenChange={(o) => { if (!o) { setToApprove(null); } }}>
        <DialogContent data-testid="dialog-approve">
          <DialogHeader>
            <DialogTitle>
              {toApprove?.existingUser ? "Approve request & update role" : "Approve request"}
            </DialogTitle>
            <DialogDescription>
              {toApprove?.existingUser ? (
                <>
                  An account already exists for <strong>{toApprove.email}</strong>
                  {toApprove.existingUser.name ? ` (${toApprove.existingUser.name})` : ""} with current role{" "}
                  <strong>{formatRoleLabel(toApprove.existingUser.role)}</strong>. Choose the target role to update this
                  account and approve the request. Any active sign-in link will be preserved.
                </>
              ) : (
                <>
                  Create an account for <strong>{toApprove?.email}</strong>. No password is issued: the person signs in
                  with Google or an email code using exactly this address and claims the account on first verified
                  sign-in.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {toApprove?.existingUser && !toApprove.existingUser.enabled && (
              <div
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive flex items-start gap-2"
                data-testid="alert-existing-user-disabled"
              >
                <Ban className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  This account is currently disabled. Re-enable the user in{" "}
                  <Link href="/admin/role-management" className="underline font-medium">
                    Role Management
                  </Link>{" "}
                  before approving this request.
                </div>
              </div>
            )}
            <div className="space-y-1">
              <label className="text-sm font-medium">
                {toApprove?.existingUser ? "Target role" : "Role"}
              </label>
              <Select
                value={approveRole}
                onValueChange={(v) => setApproveRole(v as ApprovableRole)}
                disabled={Boolean(toApprove?.existingUser && !toApprove.existingUser.enabled)}
              >
                <SelectTrigger data-testid="select-approve-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">User</SelectItem>
                  <SelectItem value="tester">Tester</SelectItem>
                  <SelectItem value="agent">Agent</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="owner">Owner</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setToApprove(null); }}>Cancel</Button>
            <Button
              onClick={() => toApprove && approveMutation.mutate({ id: toApprove.id, role: approveRole })}
              disabled={
                approveMutation.isPending ||
                Boolean(toApprove?.existingUser && !toApprove.existingUser.enabled)
              }
              data-testid="button-confirm-approve"
            >
              {approveMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              {toApprove?.existingUser ? "Approve & update role" : "Approve & create account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Account created / updated → sign-in instructions */}
      <Dialog open={!!approvedResult} onOpenChange={(o) => { if (!o) setApprovedResult(null); }}>
        <DialogContent data-testid="dialog-account-created">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Check className="w-5 h-5 text-green-600" />
              {approvedResult?.accountAction === "updated"
                ? approvedResult.roleChanged
                  ? "Role updated"
                  : "Request approved"
                : "Account created"}
            </DialogTitle>
            <DialogDescription>
              {approvedResult?.accountAction === "updated" ? (
                approvedResult.roleChanged ? (
                  <>
                    <strong>{approvedResult.email}</strong>&apos;s role was updated from{" "}
                    <strong>{formatRoleLabel(approvedResult.previousRole)}</strong> to{" "}
                    <strong>{formatRoleLabel(approvedResult.role)}</strong>.
                  </>
                ) : (
                  <>
                    The request for <strong>{approvedResult.email}</strong> was approved. Their existing role (
                    <strong>{formatRoleLabel(approvedResult.role)}</strong>) is unchanged.
                  </>
                )
              ) : (
                <>
                  <strong>{approvedResult?.email}</strong> can sign in now. There is no password to share.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <label className="text-xs uppercase tracking-wide text-muted-foreground">Email</label>
              <div className="font-mono text-sm bg-muted rounded px-3 py-2">{approvedResult?.email}</div>
            </div>
            <div className="space-y-1">
              <label className="text-xs uppercase tracking-wide text-muted-foreground">Role</label>
              <div className="text-sm" data-testid="text-approved-role">
                {approvedResult?.accountAction === "updated" &&
                approvedResult.roleChanged &&
                approvedResult.previousRole
                  ? `${formatRoleLabel(approvedResult.previousRole)} → ${formatRoleLabel(approvedResult.role)}`
                  : formatRoleLabel(approvedResult?.role)}
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs uppercase tracking-wide text-muted-foreground">How they sign in</label>
              <div className="flex items-start gap-2">
                <p className="flex-1 text-sm bg-muted rounded px-3 py-2" data-testid="text-signin-instructions">{approvedResult?.instructions}</p>
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => approvedResult && copyToClipboard(approvedResult.instructions)}
                  data-testid="button-copy-signin-instructions"
                >
                  <Copy className="w-4 h-4" />
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => setApprovedResult(null)} data-testid="button-close-account-created">Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject confirmation */}
      <AlertDialog open={!!toReject} onOpenChange={(o) => { if (!o) setToReject(null); }}>
        <AlertDialogContent data-testid="dialog-reject">
          <AlertDialogHeader>
            <AlertDialogTitle>Reject request?</AlertDialogTitle>
            <AlertDialogDescription>
              Reject the access request from <strong>{toReject?.email}</strong>. No account will be created.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); toReject && rejectMutation.mutate(toReject.id); }}
              disabled={rejectMutation.isPending}
              data-testid="button-confirm-reject"
            >
              {rejectMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk reject confirmation */}
      <AlertDialog open={bulkRejectOpen} onOpenChange={setBulkRejectOpen}>
        <AlertDialogContent data-testid="dialog-bulk-reject">
          <AlertDialogHeader>
            <AlertDialogTitle>Reject {selectedPendingIds.length} request{selectedPendingIds.length === 1 ? "" : "s"}?</AlertDialogTitle>
            <AlertDialogDescription>
              This rejects all selected pending requests at once. No accounts will be created. Already-reviewed requests are skipped.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); bulkRejectMutation.mutate(selectedPendingIds); }}
              disabled={bulkRejectMutation.isPending || selectedPendingIds.length === 0}
              data-testid="button-confirm-bulk-reject"
            >
              {bulkRejectMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Reject selected
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
