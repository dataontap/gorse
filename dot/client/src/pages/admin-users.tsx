import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Users, Search, Filter, ChevronRight, ChevronLeft, Loader2, UserPlus, Trash2, ShieldAlert, FileText, Mail, RefreshCw, CheckCircle2, AlertCircle, Clock } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Label } from "@/components/ui/label";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { type User } from "@shared/schema";
import { z } from "zod";

type AdminUserRow = User & { oxioRecovered?: boolean; brandName?: string | null };
import { useToast } from "@/hooks/use-toast";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { ActiveBrandSelect } from "@/components/BrandAdminAssignments";

const inviteUserSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  role: z.enum(["user", "tester", "agent", "admin", "owner", "brandadmin"]),
  brandId: z.string().optional(),
  message: z.string().optional(),
  expiresInHours: z.coerce.number().int().positive(),
}).superRefine((data, ctx) => {
  if (data.role === "brandadmin" && !data.brandId) ctx.addIssue({ path: ["brandId"], code: z.ZodIssueCode.custom, message: "An active brand is required" });
});

const createMemberSchema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  email: z.string().email("Please enter a valid email address"),
  role: z.enum(["user", "tester", "agent", "admin", "owner"]),
  oxioEndUserId: z.string().trim().optional(),
});

interface SigninAccessStatus {
  issuer: string;
  linked: boolean;
  identities: Array<{ linkedVia: string; linkedAt: string | null; lastSeenAt: string | null; verifiedEmail: string | null; revokedAt: string | null; revokedReason: string | null }>;
  cohort: { emailLower: string; enrolledAt: string | null; enrolledBy: string; claimedAt: string | null; withdrawnAt: string | null; withdrawnReason: string | null } | null;
}

interface PendingInvite {
  brandName?: string | null;
  id: string;
  email: string;
  role: string;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

function OxioStatusCell({
  user,
  onRetry,
  isPending,
}: {
  user: AdminUserRow;
  onRetry: () => void;
  isPending: boolean;
}) {
  const status = user.oxioSyncStatus || "pending";
  const endUserId = user.oxioEndUserId;
  const lastSync = user.oxioLastSyncAt;
  const lastError = user.oxioLastError;
  const recovered = user.oxioRecovered === true;

  const linkedTitle = recovered
    ? "Linked (recovered from existing Dot record)"
    : "Linked";

  const badge =
    status === "linked" ? (
      <Badge
        className="bg-green-100 text-green-800 hover:bg-green-100 gap-1"
        title={linkedTitle}
      >
        <CheckCircle2 className="h-3 w-3" /> {recovered ? "Linked (recovered)" : "Linked"}
      </Badge>
    ) : status === "failed" ? (
      <Badge className="bg-red-100 text-red-800 hover:bg-red-100 gap-1">
        <AlertCircle className="h-3 w-3" /> Failed
      </Badge>
    ) : (
      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 gap-1">
        <Clock className="h-3 w-3" /> Pending
      </Badge>
    );

  return (
    <div className="flex flex-col gap-1 min-w-[200px]" data-testid={`oxio-cell-${user.id}`}>
      <div className="flex items-center gap-2">
        {badge}
        {(status === "failed" || status === "pending") && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            disabled={isPending}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onRetry();
            }}
            data-testid={`oxio-retry-${user.id}`}
          >
            {isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          </Button>
        )}
      </div>
      {endUserId ? (
        <code className="text-[10px] text-muted-foreground font-mono break-all">{endUserId}</code>
      ) : (
        <span className="text-[10px] text-muted-foreground">Not provisioned</span>
      )}
      {lastSync && (
        <span className="text-[10px] text-muted-foreground">
          Synced {new Date(lastSync).toLocaleString()}
        </span>
      )}
      {status === "failed" && lastError && (
        <span className="text-[10px] text-red-600 truncate max-w-[220px]" title={lastError}>{lastError}</span>
      )}
    </div>
  );
}

function getRoleBadge(role: string) {
  switch (role) {
    case "admin":
      return <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100">{role}</Badge>;
    case "owner":
      return <Badge className="bg-purple-100 text-purple-800 hover:bg-purple-100">{role}</Badge>;
    case "agent":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">{role}</Badge>;
    case "tester":
      return <Badge className="bg-violet-100 text-violet-800 hover:bg-violet-100">{role}</Badge>;
    default:
      return <Badge variant="secondary">{role}</Badge>;
  }
}

export default function AdminUsers() {
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [oxioEditUser, setOxioEditUser] = useState<AdminUserRow | null>(null);
  const [oxioEditValue, setOxioEditValue] = useState("");
  const [signinUser, setSigninUser] = useState<AdminUserRow | null>(null);
  const [signinReason, setSigninReason] = useState("");
  const [userToDelete, setUserToDelete] = useState<User | null>(null);

  const { data: users, isLoading } = useQuery<AdminUserRow[]>({
    queryKey: ['/api/crm/users'],
    queryFn: async () => {
      const res = await fetch('/api/crm/users');
      if (!res.ok) throw new Error('Failed to fetch users');
      const data = await res.json();
      return Array.isArray(data) ? data : (data?.rows ?? []);
    },
    refetchInterval: 15000,
  });

  const retryOxioMutation = useMutation({
    mutationFn: (userId: string) => apiRequest("POST", `/api/crm/users/${userId}/oxio/retry`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({ title: "Dot sync retried" });
    },
    onError: (error: Error) => {
      toast({ title: "Retry failed", description: error.message, variant: "destructive" });
    },
  });

  const inviteUserForm = useForm({
    resolver: zodResolver(inviteUserSchema),
    defaultValues: {
      email: "",
      role: "user" as "user" | "tester" | "agent" | "admin" | "owner" | "brandadmin",
      brandId: "",
      message: "",
      expiresInHours: 168,
    },
  });

  const inviteUserMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/admin/invites", { ...data, brandId: data.role === "brandadmin" ? data.brandId : undefined }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      setIsAddUserOpen(false);
      inviteUserForm.reset();
      toast({
        title: "Invite sent",
        description: "The user can now sign in with Google to activate their account.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to send invite",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const createMemberForm = useForm({
    resolver: zodResolver(createMemberSchema),
    defaultValues: {
      name: "",
      email: "",
      role: "user" as "user" | "tester" | "agent" | "admin" | "owner",
      oxioEndUserId: "",
    },
  });

  const createMemberMutation = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/crm/users", data),
    onSuccess: async (res: Response) => {
      const created = await res.json().catch(() => ({}));
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      setIsAddMemberOpen(false);
      createMemberForm.reset();
      toast({
        title: "Team member added",
        description: created?.signInEnrolled === false
          ? created.signInNotice
          : "They can sign in now with Google or an email code using this exact email address.",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to add team member", description: error.message, variant: "destructive" });
    },
  });

  const updateOxioMutation = useMutation({
    mutationFn: ({ userId, oxioEndUserId }: { userId: string; oxioEndUserId: string | null }) =>
      apiRequest("PUT", `/api/crm/users/${userId}`, { oxioEndUserId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      setOxioEditUser(null);
      setOxioEditValue("");
      toast({ title: "Dot end-user ID updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update Dot ID", description: error.message, variant: "destructive" });
    },
  });

  const signinStatusQuery = useQuery<SigninAccessStatus>({
    queryKey: [`/api/crm/users/${signinUser?.id}/signin`],
    enabled: !!signinUser,
  });

  const signinActionMutation = useMutation({
    mutationFn: ({ userId, action, reason }: { userId: string; action: "enrol" | "revoke" | "withdraw"; reason?: string }) =>
      apiRequest("POST", `/api/crm/users/${userId}/signin/${action}`, action === "enrol" ? undefined : { reason, reenrol: true }),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: [`/api/crm/users/${vars.userId}/signin`] });
      setSigninReason("");
      toast({
        title: vars.action === "enrol" ? "Enrolled for first sign-in" : vars.action === "revoke" ? "Sign-in identity revoked" : "Enrolment withdrawn",
        description: vars.action === "enrol"
          ? "The member can claim their account by verifying this exact email address at sign-in."
          : vars.action === "revoke"
            ? "The member is signed out on their next request and may re-link with a verified identity for the same email."
            : "The account can no longer be claimed on first sign-in.",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Sign-in access change failed", description: error.message, variant: "destructive" });
    },
  });

  const rebindOxioMutation = useMutation({
    mutationFn: (userId: string) => apiRequest("POST", `/api/crm/users/${userId}/oxio/rebind`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      toast({ title: "Dot link refreshed" });
    },
    onError: (error: Error) => {
      toast({ title: "Rebind failed", description: error.message, variant: "destructive" });
    },
  });

  // Pending invites — surfaced above the user table so admins can see who has
  // been invited but hasn't signed in yet, plus retract the invite if needed.
  // Reuses the existing /api/admin/invites endpoint (no new backend route).
  const { data: pendingInvites } = useQuery<PendingInvite[]>({
    queryKey: ["/api/admin/invites", "pending"],
    queryFn: async () => {
      const res = await fetch("/api/admin/invites?status=pending");
      if (!res.ok) throw new Error("Failed to fetch pending invites");
      const data = await res.json();
      return Array.isArray(data) ? data : (data?.invites ?? []);
    },
    refetchInterval: 30000,
  });

  const retractInviteMutation = useMutation({
    mutationFn: (inviteId: string) =>
      apiRequest("PATCH", `/api/admin/invites/${inviteId}/retract`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      toast({ title: "Invite revoked" });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to revoke invite",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const resendInviteMutation = useMutation({
    mutationFn: (inviteId: string) =>
      apiRequest("POST", `/api/admin/invites/${inviteId}/resend`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      toast({
        title: "Invite resent",
        description: "A new token was issued and the expiry was extended.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to resend invite",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: (userId: number | string) => apiRequest("DELETE", `/api/crm/users/${userId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users"] });
      setUserToDelete(null);
      toast({ title: "User deleted successfully" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to delete user", description: error.message, variant: "destructive" });
    },
  });

  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  const filteredUsers = useMemo(() => {
    if (!users) return [];
    return users.filter((user) => {
      const matchesSearch =
        searchQuery === "" ||
        (user.name?.toLowerCase() || "").includes(searchQuery.toLowerCase()) ||
        user.email.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesRole = roleFilter === "all" || user.role === roleFilter;
      return matchesSearch && matchesRole;
    });
  }, [users, searchQuery, roleFilter]);

  const totalPages = Math.ceil(filteredUsers.length / itemsPerPage);
  const paginatedUsers = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredUsers.slice(start, start + itemsPerPage);
  }, [filteredUsers, currentPage, itemsPerPage]);

  // Reset to first page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, roleFilter]);

  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });
  const currentUser = user;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (user?.role !== "admin" && user?.role !== "owner") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <ShieldAlert className="h-16 w-16 text-destructive" />
        <h1 className="text-2xl font-bold">Access Denied</h1>
        <p className="text-muted-foreground">Only Admins and Owners can manage users.</p>
        <Link href="/admin">
          <Button>Back to Admin</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screenbg-muted">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground">
              <ChevronLeft className="h-4 w-4" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between flex-wrap gap-4">
              <CardTitle className="flex items-center gap-2">
                <Users className="h-5 w-5" />
                User Management
              </CardTitle>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by name or email..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9 w-64"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Filter className="h-4 w-4 text-muted-foreground" />
                  <Select value={roleFilter} onValueChange={setRoleFilter}>
                    <SelectTrigger className="w-36">
                      <SelectValue placeholder="Filter by role" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Roles</SelectItem>
                      <SelectItem value="brandadmin">BrandAdmin</SelectItem>
                      <SelectItem value="user">User</SelectItem>
                      <SelectItem value="tester">Tester</SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="owner">Owner</SelectItem>
                      <SelectItem value="agent">Agent</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Link href="/admin/invites">
                  <Button variant="outline" className="gap-2">
                    <Mail className="h-4 w-4" />
                    Invites
                  </Button>
                </Link>
                <Button variant="outline" onClick={() => setIsAddUserOpen(true)} className="gap-2" data-testid="button-invite-user">
                  <Mail className="h-4 w-4" />
                  Invite User
                </Button>
                <Button onClick={() => setIsAddMemberOpen(true)} className="gap-2" data-testid="button-add-member">
                  <UserPlus className="h-4 w-4" />
                  Add team member
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {pendingInvites && pendingInvites.length > 0 && (
              <div className="mb-6 rounded-lg border bg-muted/30 p-4" data-testid="pending-invites-section">
                <div className="flex items-center gap-2 mb-3">
                  <Mail className="h-4 w-4 text-amber-500" />
                  <h3 className="font-medium text-sm">
                    Pending invites ({pendingInvites.length})
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Users who have been invited but haven't signed in yet.
                  </span>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Invited by</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Expires</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pendingInvites.map((inv) => {
                      const isRetracting =
                        retractInviteMutation.isPending &&
                        retractInviteMutation.variables === inv.id;
                      const isResending =
                        resendInviteMutation.isPending &&
                        resendInviteMutation.variables === inv.id;
                      const isPrivilegedInvite = inv.role === "owner" || inv.role === "admin" || inv.role === "brandadmin";
                      const canManageInvite = user?.role === "owner" || !isPrivilegedInvite;
                      return (
                        <TableRow key={inv.id} data-testid={`pending-invite-${inv.id}`}>
                          <TableCell className="font-medium">{inv.email}</TableCell>
                          <TableCell>{getRoleBadge(inv.role)}{inv.brandName && <p className="mt-1 text-xs text-muted-foreground">{inv.brandName}</p>}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {inv.invitedByName || "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="gap-1 text-amber-600 border-amber-300">
                              <Clock className="h-3 w-3" />
                              Invited — pending
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {inv.expiresAt
                              ? new Date(inv.expiresAt).toLocaleDateString()
                              : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            {canManageInvite ? (
                              <div className="flex justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={isResending || isRetracting}
                                  onClick={() => resendInviteMutation.mutate(inv.id)}
                                  data-testid={`button-resend-invite-${inv.id}`}
                                  title="Issue a new token and extend the expiry"
                                >
                                  {isResending ? "Resending…" : "Resend"}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                  disabled={isRetracting || isResending}
                                  onClick={() => retractInviteMutation.mutate(inv.id)}
                                  data-testid={`button-revoke-invite-${inv.id}`}
                                >
                                  {isRetracting ? "Revoking…" : "Revoke"}
                                </Button>
                              </div>
                            ) : (
                              <span
                                className="text-xs text-muted-foreground italic"
                                title="Only an owner can resend or revoke owner/admin invites"
                              >
                                Owner only
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <Users className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                <p className="text-lg font-medium">No users found</p>
                <p className="text-sm">Try adjusting your search or filter criteria.</p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Dot End User</TableHead>
                    <TableHead>Created Date</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedUsers.map((user) => (
                    <TableRow key={user.id} className="cursor-pointer hover:bg-muted transition-colors">
                      <TableCell className="font-medium">
                        <Link href={`/admin/users/${user.id}`} className="block">
                          {user.name || "—"}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link href={`/admin/users/${user.id}`} className="block">
                          {user.email}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link href={`/admin/users/${user.id}`} className="block">
                          {getRoleBadge(user.role)}
                          {user.brandName && <p className="mt-1 text-xs text-muted-foreground">{user.brandName}</p>}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <OxioStatusCell
                          user={user}
                          onRetry={() => retryOxioMutation.mutate(user.id as string)}
                          isPending={retryOxioMutation.isPending && retryOxioMutation.variables === user.id}
                        />
                      </TableCell>
                      <TableCell>
                        <Link href={`/admin/users/${user.id}`} className="block">
                          {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : "—"}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1"
                            onClick={() => {
                              setOxioEditUser(user);
                              setOxioEditValue(user.oxioEndUserId || "");
                            }}
                            data-testid={`button-edit-oxio-${user.id}`}
                          >
                            Dot ID
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1"
                            disabled={rebindOxioMutation.isPending && rebindOxioMutation.variables === user.id}
                            onClick={() => rebindOxioMutation.mutate(user.id as string)}
                            data-testid={`button-rebind-oxio-${user.id}`}
                          >
                            {rebindOxioMutation.isPending && rebindOxioMutation.variables === user.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <RefreshCw className="h-4 w-4" />
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1"
                            onClick={() => {
                              setSigninUser(user);
                              setSigninReason("");
                            }}
                            data-testid={`button-signin-access-${user.id}`}
                          >
                            Sign-in
                          </Button>
                          <Link href={`/admin/users/${user.id}?tab=contracts`}>
                            <Button variant="ghost" size="sm" className="gap-1">
                              Contracts
                              <FileText className="h-4 w-4" />
                            </Button>
                          </Link>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => setUserToDelete(user)}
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

            {totalPages > 1 && (
              <div className="flex items-center justify-between mt-6">
                <p className="text-sm text-muted-foreground">
                  Showing {(currentPage - 1) * itemsPerPage + 1} to {Math.min(currentPage * itemsPerPage, filteredUsers.length)} of {filteredUsers.length} users
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="h-4 w-4 mr-1" />
                    Previous
                  </Button>
                  <div className="flex items-center gap-1 mx-2">
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                      <Button
                        key={page}
                        variant={currentPage === page ? "default" : "ghost"}
                        size="sm"
                        className="w-8 h-8 p-0"
                        onClick={() => setCurrentPage(page)}
                      >
                        {page}
                      </Button>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                  >
                    Next
                    <ChevronRight className="h-4 w-4 ml-1" />
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={isAddUserOpen} onOpenChange={setIsAddUserOpen}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Invite a user</DialogTitle>
            <DialogDescription>
              Sign-in is invite-only. Send an invite to this email — the user will then be able to
              sign in with their Google account at that address.
            </DialogDescription>
          </DialogHeader>
          <Form {...inviteUserForm}>
            <form
              onSubmit={inviteUserForm.handleSubmit((data) => inviteUserMutation.mutate(data))}
              className="space-y-4"
            >
              <FormField
                control={inviteUserForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input type="email" placeholder="user@example.com" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={inviteUserForm.control}
                name="role"
                render={({ field }) => {
                  const isOwner = user?.role === "owner";
                  return (
                    <FormItem>
                      <FormLabel>Role</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-invite-role">
                            <SelectValue placeholder="Select a role" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="user">User</SelectItem>
                          <SelectItem value="tester">Tester</SelectItem>
                          <SelectItem value="agent">Agent</SelectItem>
                          {isOwner && <SelectItem value="admin">Admin</SelectItem>}
                          {isOwner && <SelectItem value="brandadmin">BrandAdmin</SelectItem>}
                          {isOwner && <SelectItem value="owner">Owner</SelectItem>}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
              {inviteUserForm.watch("role") === "brandadmin" && <FormField control={inviteUserForm.control} name="brandId" render={({ field }) => <FormItem><ActiveBrandSelect id="user-invite-brand" value={field.value ?? ""} onChange={field.onChange} /><FormMessage /></FormItem>} />}
              <FormField
                control={inviteUserForm.control}
                name="expiresInHours"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Invite expires in</FormLabel>
                    <Select
                      onValueChange={(v) => field.onChange(Number(v))}
                      value={String(field.value)}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="24">24 hours</SelectItem>
                        <SelectItem value="72">3 days</SelectItem>
                        <SelectItem value="168">7 days</SelectItem>
                        <SelectItem value="720">30 days</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={inviteUserForm.control}
                name="message"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Message (optional)</FormLabel>
                    <FormControl>
                      <Textarea rows={3} placeholder="Add a personal note" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button
                  type="submit"
                  disabled={inviteUserMutation.isPending}
                  data-testid="button-send-invite"
                >
                  {inviteUserMutation.isPending ? "Sending..." : "Send invite"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={isAddMemberOpen} onOpenChange={setIsAddMemberOpen}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Add a team member</DialogTitle>
            <DialogDescription>
              Creates the account directly. The member signs in with Google or an email code using this
              exact email address; the account is claimed on their first verified sign-in. No password is set here.
            </DialogDescription>
          </DialogHeader>
          <Form {...createMemberForm}>
            <form
              onSubmit={createMemberForm.handleSubmit((data) => createMemberMutation.mutate(data))}
              className="space-y-4"
            >
              <FormField
                control={createMemberForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Jane Doe" {...field} data-testid="input-member-name" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createMemberForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input type="email" placeholder="user@example.com" {...field} data-testid="input-member-email" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createMemberForm.control}
                name="role"
                render={({ field }) => {
                  const isOwner = user?.role === "owner";
                  return (
                    <FormItem>
                      <FormLabel>Role</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-member-role">
                            <SelectValue placeholder="Select a role" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="user">User</SelectItem>
                          <SelectItem value="tester">Tester</SelectItem>
                          <SelectItem value="agent">Agent</SelectItem>
                          <SelectItem value="admin">Admin</SelectItem>
                          {isOwner && <SelectItem value="owner">Owner</SelectItem>}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
              <FormField
                control={createMemberForm.control}
                name="oxioEndUserId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Dot End User ID (optional)</FormLabel>
                    <FormControl>
                      <Input placeholder="UUID, if already provisioned" {...field} data-testid="input-member-oxio" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button
                  type="submit"
                  disabled={createMemberMutation.isPending}
                  data-testid="button-create-member"
                >
                  {createMemberMutation.isPending ? "Adding..." : "Add team member"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!oxioEditUser} onOpenChange={(open) => { if (!open) { setOxioEditUser(null); setOxioEditValue(""); } }}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Edit Dot End User ID</DialogTitle>
            <DialogDescription>
              Set or clear the Dot end-user ID for <strong>{oxioEditUser?.name || oxioEditUser?.email}</strong>.
              Leave empty to unlink.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Label htmlFor="oxio-id-input">Dot End User ID</Label>
            <Input
              id="oxio-id-input"
              value={oxioEditValue}
              onChange={(e) => setOxioEditValue(e.target.value)}
              placeholder="UUID"
              data-testid="input-oxio-edit"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setOxioEditUser(null); setOxioEditValue(""); }}
            >
              Cancel
            </Button>
            <Button
              disabled={updateOxioMutation.isPending}
              onClick={() =>
                oxioEditUser &&
                updateOxioMutation.mutate({
                  userId: oxioEditUser.id as string,
                  oxioEndUserId: oxioEditValue.trim() || null,
                })
              }
              data-testid="button-save-oxio"
            >
              {updateOxioMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!signinUser} onOpenChange={(open) => { if (!open) { setSigninUser(null); setSigninReason(""); } }}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Sign-in access</DialogTitle>
            <DialogDescription>
              <strong>{signinUser?.name || signinUser?.email}</strong> signs in with Google or an email code at the
              managed identity provider. Passwords are no longer managed here; account recovery happens at sign-in.
            </DialogDescription>
          </DialogHeader>
          {signinStatusQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
          ) : signinStatusQuery.isError ? (
            <p className="text-sm text-destructive">Could not load sign-in status.</p>
          ) : signinStatusQuery.data ? (
            <div className="space-y-3 text-sm" data-testid="signin-access-status">
              <div className="flex items-center gap-2">
                {signinStatusQuery.data.linked ? (
                  <Badge className="bg-emerald-600 hover:bg-emerald-600">Linked</Badge>
                ) : signinStatusQuery.data.cohort && !signinStatusQuery.data.cohort.claimedAt && !signinStatusQuery.data.cohort.withdrawnAt ? (
                  <Badge variant="secondary">Awaiting first sign-in</Badge>
                ) : (
                  <Badge variant="outline">Not enrolled</Badge>
                )}
                <span className="text-muted-foreground">This environment only.</span>
              </div>
              {signinStatusQuery.data.identities.filter((i) => !i.revokedAt).map((i, idx) => (
                <p key={idx} className="text-muted-foreground">
                  Linked via <span className="font-medium text-foreground">{i.linkedVia.replace(/_/g, " ")}</span>
                  {i.verifiedEmail ? <> as <span className="font-medium text-foreground">{i.verifiedEmail}</span></> : null}
                  {i.lastSeenAt ? <> · last seen {new Date(i.lastSeenAt).toLocaleString()}</> : null}
                </p>
              ))}
              {signinStatusQuery.data.cohort && (
                <p className="text-muted-foreground">
                  Enrolment for <span className="font-medium text-foreground">{signinStatusQuery.data.cohort.emailLower}</span>
                  {signinStatusQuery.data.cohort.claimedAt ? <> · claimed {new Date(signinStatusQuery.data.cohort.claimedAt).toLocaleString()}</> : signinStatusQuery.data.cohort.withdrawnAt ? <> · withdrawn</> : <> · open</>}
                </p>
              )}
              {!signinStatusQuery.data.linked && (
                <Button
                  className="w-full"
                  disabled={signinActionMutation.isPending || !!(signinStatusQuery.data.cohort && !signinStatusQuery.data.cohort.claimedAt && !signinStatusQuery.data.cohort.withdrawnAt)}
                  onClick={() => signinUser && signinActionMutation.mutate({ userId: signinUser.id as string, action: "enrol" })}
                  data-testid="button-signin-enrol"
                >
                  {signinActionMutation.isPending ? "Saving…" : "Enrol for first sign-in"}
                </Button>
              )}
              {signinStatusQuery.data.cohort && !signinStatusQuery.data.cohort.claimedAt && !signinStatusQuery.data.cohort.withdrawnAt && (
                <div className="space-y-2 rounded-md border p-3">
                  <Label htmlFor="signin-reason-withdraw">Withdraw enrolment (reason)</Label>
                  <Input id="signin-reason-withdraw" value={signinReason} onChange={(e) => setSigninReason(e.target.value)} placeholder="e.g. left the company" />
                  <Button variant="outline" className="w-full" disabled={signinActionMutation.isPending || signinReason.trim().length < 3}
                    onClick={() => signinUser && signinActionMutation.mutate({ userId: signinUser.id as string, action: "withdraw", reason: signinReason.trim() })}
                    data-testid="button-signin-withdraw">
                    Withdraw
                  </Button>
                </div>
              )}
              {signinStatusQuery.data.linked && currentUser?.role === "owner" && (
                <div className="space-y-2 rounded-md border border-destructive/40 p-3">
                  <Label htmlFor="signin-reason-revoke">Revoke sign-in identity (Owner only)</Label>
                  <p className="text-xs text-muted-foreground">
                    Signs the member out everywhere and re-opens first sign-in for the same email so they can re-link
                    with a new or recovered identity. Roles, grants and history are untouched.
                  </p>
                  <Input id="signin-reason-revoke" value={signinReason} onChange={(e) => setSigninReason(e.target.value)} placeholder="Reason (kept in the audit history)" data-testid="input-signin-revoke-reason" />
                  <Button variant="destructive" className="w-full" disabled={signinActionMutation.isPending || signinReason.trim().length < 3}
                    onClick={() => signinUser && signinActionMutation.mutate({ userId: signinUser.id as string, action: "revoke", reason: signinReason.trim() })}
                    data-testid="button-signin-revoke">
                    Revoke and allow re-link
                  </Button>
                </div>
              )}
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSigninUser(null); setSigninReason(""); }}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!userToDelete} onOpenChange={() => setUserToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the user account
              for <strong>{userToDelete?.name || userToDelete?.email}</strong> and remove their data from our servers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={() => userToDelete && deleteUserMutation.mutate(userToDelete.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteUserMutation.isPending ? "Deleting..." : "Delete User"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
