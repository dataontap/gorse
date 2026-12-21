import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { UserPlus, Search, Mail, Clock, CheckCircle2, XCircle, AlertCircle, Copy, Loader2, ShieldAlert, Trash2, RotateCcw, Users, ArrowLeft, MailX, MailCheck, MailWarning, Send, FileText } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/components/LanguageProvider";
import type { User } from "@shared/schema";
import { DecisionRationaleDialog, type DecisionRationale } from "@/components/DecisionRationaleDialog";
import { ActiveBrandSelect } from "@/components/BrandAdminAssignments";

interface Invite {
  brandName?: string | null;
  id: string;
  email: string;
  invitedByUserId: string | null;
  invitedByName: string | null;
  role: string;
  status: string;
  message: string | null;
  token: string | null;
  expiresAt: string | null;
  retractedAt: string | null;
  retractedByUserId: string | null;
  acceptedAt: string | null;
  acceptedByUserId: string | null;
  resendCount: number;
  lastResentAt: string | null;
  lastResentByUserId: string | null;
  lastResentByName: string | null;
  emailDeliveryStatus: "pending" | "sent" | "failed" | "skipped" | null;
  emailLastSentAt: string | null;
  emailLastError: string | null;
  emailProvider: "smtp" | "sendgrid" | "none" | null;
  bulkBatchId: string | null;
  createdAt: string;
}

interface MailerStatus {
  source: "smtp" | "sendgrid" | "none";
  configured: boolean;
  fromAddress: string | null;
  fromName: string | null;
  detail: string;
}

interface BulkInviteResult {
  bulkBatchId: string;
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    email: string;
    ok: boolean;
    invite?: Invite;
    error?: string;
  }>;
  mailer: MailerStatus;
}

// Partner invites carry an extra `organizationId` (the wholesale customer's
// org). The Zod refinement enforces that the field is supplied when the
// role is "partner" — required by the server too, but reflecting it on the
// client gives a friendlier inline error.
const sendInviteSchema = z
  .object({
    email: z.string().email("Please enter a valid email address"),
    role: z.enum(["user", "tester", "agent", "admin", "owner", "partner", "brandadmin"], {
      required_error: "Please select a role",
    }),
    organizationId: z.string().optional(),
    brandId: z.string().optional(),
    message: z.string().optional(),
    expiresInHours: z.coerce.number().int().positive(),
    sendEmail: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.role === "brandadmin" && !data.brandId) {
      ctx.addIssue({ path: ["brandId"], code: z.ZodIssueCode.custom, message: "An active brand is required for BrandAdmin invites" });
    }
    if (data.role === "partner" && !data.organizationId) {
      ctx.addIssue({
        path: ["organizationId"],
        code: z.ZodIssueCode.custom,
        message: "Organization is required for Partner invites",
      });
    }
  });

type SendInviteForm = z.infer<typeof sendInviteSchema>;

interface OrgOption {
  id: string;
  name: string;
}

function getStatusBadge(status: string) {
  switch (status) {
    case "pending":
      return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100 dark:bg-yellow-900 dark:text-yellow-200">Pending</Badge>;
    case "accepted":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100 dark:bg-green-900 dark:text-green-200">Accepted</Badge>;
    case "retracted":
      return <Badge className="bg-red-100 text-red-800 hover:bg-red-100 dark:bg-red-900 dark:text-red-200">Retracted</Badge>;
    case "expired":
      return <Badge className="bg-gray-100 text-gray-600 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-400">Expired</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

function getRoleBadge(role: string) {
  switch (role) {
    case "admin":
      return <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100 dark:bg-blue-900 dark:text-blue-200">admin</Badge>;
    case "owner":
      return <Badge className="bg-purple-100 text-purple-800 hover:bg-purple-100 dark:bg-purple-900 dark:text-purple-200">owner</Badge>;
    case "agent":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100 dark:bg-green-900 dark:text-green-200">agent</Badge>;
    case "tester":
      return <Badge className="bg-violet-100 text-violet-800 hover:bg-violet-100 dark:bg-violet-900 dark:text-violet-200">tester</Badge>;
    case "partner":
      return <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900 dark:text-emerald-200">partner</Badge>;
    default:
      return <Badge variant="secondary">{role}</Badge>;
  }
}

function formatRelativeTime(dateStr: string | null): string {
  if (!dateStr) return "—";
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 30) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

function formatAbsolute(dateStr: string | null): string {
  if (!dateStr) return "";
  return new Date(dateStr).toLocaleString();
}

function getContextDate(invite: Invite): { label: string; value: string | null } {
  switch (invite.status) {
    case "accepted":
      return { label: "Accepted", value: invite.acceptedAt };
    case "retracted":
      return { label: "Retracted", value: invite.retractedAt };
    case "expired":
      return { label: "Expired", value: invite.expiresAt };
    default:
      return { label: "Expires", value: invite.expiresAt };
  }
}

export default function AdminInvites() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isSendOpen, setIsSendOpen] = useState(false);
  const [inviteToRetract, setInviteToRetract] = useState<Invite | null>(null);
  const [inviteToDelete, setInviteToDelete] = useState<Invite | null>(null);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkRole, setBulkRole] = useState<"user" | "tester" | "agent" | "admin" | "owner" | "partner" | "brandadmin">("user");
  const [bulkBrandId, setBulkBrandId] = useState("");
  const [bulkOrgId, setBulkOrgId] = useState<string>("");
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkExpiresIn, setBulkExpiresIn] = useState(168);
  const [bulkSendEmail, setBulkSendEmail] = useState(true);
  const [bulkResult, setBulkResult] = useState<BulkInviteResult | null>(null);

  const { data: mailerStatus } = useQuery<MailerStatus>({
    queryKey: ["/api/admin/mailer-status"],
  });

  const { data: currentUser } = useQuery<User>({ queryKey: ["/api/auth/user"] });

  const { data: allInvites = [], isLoading } = useQuery<Invite[]>({
    queryKey: ["/api/admin/invites"],
  });

  // Org list is fetched lazily for the Partner-role org picker. /api/wnoc/
  // organizations is the existing read-only org catalog; for admin/owner
  // it returns every organization, which is exactly what the picker needs.
  const { data: organizations = [] } = useQuery<OrgOption[]>({
    queryKey: ["/api/wnoc/organizations"],
  });

  const form = useForm<SendInviteForm>({
    resolver: zodResolver(sendInviteSchema),
    defaultValues: {
      email: "",
      role: "user",
      organizationId: undefined,
      message: "",
      expiresInHours: 168,
      sendEmail: true,
    },
  });

  const watchedEmail = form.watch("email");

  const pendingEmails = useMemo(
    () => new Set(allInvites.filter((i) => i.status === "pending").map((i) => i.email.toLowerCase())),
    [allInvites]
  );

  const hasDuplicateWarning =
    watchedEmail &&
    z.string().email().safeParse(watchedEmail).success &&
    pendingEmails.has(watchedEmail.toLowerCase());

  // Strip organizationId for non-partner roles before sending — the server
  // ignores it but we keep the payload tidy.
  const sendInviteMutation = useMutation({
    mutationFn: (data: SendInviteForm) =>
      apiRequest(
        "POST",
        "/api/admin/invites",
        { ...data, organizationId: data.role === "partner" ? data.organizationId : undefined, brandId: data.role === "brandadmin" ? data.brandId : undefined },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      setIsSendOpen(false);
      form.reset();
      toast({ title: "Invite sent successfully" });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({
        title: "Failed to send invite",
        description: body?.error || error.message,
        variant: "destructive",
      });
    },
  });

  const retractMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: DecisionRationale }) =>
      apiRequest("PATCH", `/api/admin/invites/${id}/retract`, { decision }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      setInviteToRetract(null);
      toast({ title: "Invite revoked" });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to revoke invite", description: body?.error || error.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/invites/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      setInviteToDelete(null);
      toast({ title: "Invite deleted" });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to delete invite", description: body?.error || error.message, variant: "destructive" });
    },
  });

  const bulkMutation = useMutation<BulkInviteResult, any, void>({
    mutationFn: async () => {
      // Parse the textarea: split on commas/newlines/whitespace, dedupe, trim.
      const raw = bulkText
        .split(/[\s,;\n]+/g)
        .map((s) => s.trim())
        .filter(Boolean);
      const seen = new Set<string>();
      const entries = raw
        .filter((e) => {
          const k = e.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .map((email) => ({ email }));
      if (entries.length === 0) {
        throw new Error("No emails detected. Paste one or more email addresses.");
      }
      if (bulkRole === "brandadmin" && !bulkBrandId) throw new Error("Select an active brand for BrandAdmin invites.");
      const res = await apiRequest("POST", "/api/admin/invites/bulk", {
        defaultRole: bulkRole,
        brandId: bulkRole === "brandadmin" ? bulkBrandId : undefined,
        organizationId: bulkRole === "partner" ? bulkOrgId || undefined : undefined,
        message: bulkMessage || undefined,
        expiresInHours: bulkExpiresIn,
        sendEmail: bulkSendEmail,
        entries,
      });
      return await res.json();
    },
    onSuccess: (result) => {
      setBulkResult(result);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      toast({
        title: `Bulk invite finished`,
        description: `${result.succeeded} sent, ${result.failed} failed (of ${result.total})`,
      });
    },
    onError: (error: any) => {
      toast({
        title: "Bulk invite failed",
        description: error?.message || "Could not send invites",
        variant: "destructive",
      });
    },
  });

  const resendMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/admin/invites/${id}/resend`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/invites"] });
      toast({
        title: "Invite resent",
        description: "A new token was issued and the expiry was extended.",
      });
    },
    onError: async (error: any) => {
      const body = await error?.response?.json?.().catch(() => null);
      toast({ title: "Failed to resend invite", description: body?.error || error.message, variant: "destructive" });
    },
  });

  const isOwner = currentUser?.role === "owner";
  const isAdminOrOwner = currentUser?.role === "admin" || currentUser?.role === "owner";

  if (!isAdminOrOwner) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <ShieldAlert className="w-16 h-16 text-muted-foreground" />
        <h2 className="text-xl font-semibold">Access Denied</h2>
        <p className="text-muted-foreground">Only admins and owners can manage invites.</p>
        <Link href="/admin"><Button variant="outline"><ArrowLeft className="w-4 h-4 mr-2" />Back to Admin</Button></Link>
      </div>
    );
  }

  const filtered = allInvites.filter((inv) => {
    const matchesStatus = statusFilter === "all" || inv.status === statusFilter;
    const matchesSearch = !searchQuery || inv.email.toLowerCase().includes(searchQuery.toLowerCase()) || (inv.invitedByName || "").toLowerCase().includes(searchQuery.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  const stats = {
    total: allInvites.length,
    pending: allInvites.filter((i) => i.status === "pending").length,
    accepted: allInvites.filter((i) => i.status === "accepted").length,
    retracted: allInvites.filter((i) => i.status === "retracted").length,
    expired: allInvites.filter((i) => i.status === "expired").length,
  };

  function copyToClipboard(text: string) {
    navigator.clipboard.writeText(text).then(() => {
      toast({ title: "Copied to clipboard" });
    });
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-4">
          <Link href="/admin">
            <Button variant="ghost" size="sm"><ArrowLeft className="w-4 h-4 mr-1" />Admin</Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <UserPlus className="w-6 h-6 text-primary" />
              Invite Management
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">Invite users by email and manage invite lifecycle</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            onClick={() => { setBulkResult(null); setIsBulkOpen(true); }}
            variant="outline"
            className="gap-2"
            data-testid="button-open-bulk-invite"
          >
            <Users className="w-4 h-4" />
            Bulk Invite
          </Button>
          <Button onClick={() => setIsSendOpen(true)} className="gap-2" data-testid="button-open-send-invite">
            <Mail className="w-4 h-4" />
            Send Invite
          </Button>
        </div>
      </div>

      {/* Mailer status banner — tells admins whether real email delivery is wired up. */}
      {mailerStatus && (
        <Card
          className={`mb-4 border ${
            mailerStatus.source === "none" || !mailerStatus.configured
              ? "border-yellow-300 bg-yellow-50 dark:bg-yellow-950/30 dark:border-yellow-800"
              : "border-green-300 bg-green-50 dark:bg-green-950/30 dark:border-green-800"
          }`}
        >
          <CardContent className="p-3 flex items-start gap-3 text-sm">
            {mailerStatus.source === "none" || !mailerStatus.configured ? (
              <MailWarning className="w-4 h-4 text-yellow-700 dark:text-yellow-300 mt-0.5 shrink-0" />
            ) : (
              <MailCheck className="w-4 h-4 text-green-700 dark:text-green-300 mt-0.5 shrink-0" />
            )}
            <div className="flex-1">
              {mailerStatus.source === "none" || !mailerStatus.configured ? (
                <>
                  <p className="font-medium text-yellow-900 dark:text-yellow-100">
                    Email delivery is not configured — invites will be created but no email will be sent.
                  </p>
                  <p className="text-xs text-yellow-800 dark:text-yellow-200 mt-1">
                    Set <code className="font-mono bg-yellow-100 dark:bg-yellow-900 px-1 py-0.5 rounded">SMTP_HOST</code>,{" "}
                    <code className="font-mono bg-yellow-100 dark:bg-yellow-900 px-1 py-0.5 rounded">SMTP_USER</code>,{" "}
                    <code className="font-mono bg-yellow-100 dark:bg-yellow-900 px-1 py-0.5 rounded">SMTP_PASS</code>{" "}
                    (or <code className="font-mono bg-yellow-100 dark:bg-yellow-900 px-1 py-0.5 rounded">SENDGRID_API_KEY</code>)
                    plus <code className="font-mono bg-yellow-100 dark:bg-yellow-900 px-1 py-0.5 rounded">EMAIL_FROM</code> in
                    your environment, then refresh.
                  </p>
                </>
              ) : (
                <p className="text-green-900 dark:text-green-100">
                  Email delivery is live via <strong>{mailerStatus.detail}</strong>
                  {mailerStatus.fromAddress ? (
                    <> from <strong>{mailerStatus.fromName || ""} &lt;{mailerStatus.fromAddress}&gt;</strong></>
                  ) : null}.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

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
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-green-200 dark:border-green-800" onClick={() => setStatusFilter("accepted")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Accepted</p>
            <p className="text-2xl font-bold text-green-600 dark:text-green-400">{stats.accepted}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors border-red-200 dark:border-red-800" onClick={() => setStatusFilter("retracted")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Retracted</p>
            <p className="text-2xl font-bold text-red-600 dark:text-red-400">{stats.retracted}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:bg-muted/50 transition-colors" onClick={() => setStatusFilter("expired")}>
          <CardContent className="p-4 flex flex-col gap-1">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Expired</p>
            <p className="text-2xl font-bold text-muted-foreground">{stats.expired}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search by email or invited by..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-40">
                <SelectValue placeholder="Filter status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="accepted">Accepted</SelectItem>
                <SelectItem value="retracted">Retracted</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Users className="w-4 h-4" />
            Invites
            {filtered.length !== allInvites.length && (
              <Badge variant="secondary" className="ml-1">{filtered.length} of {allInvites.length}</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
              <Mail className="w-10 h-10" />
              <p className="font-medium">No invites found</p>
              <p className="text-sm">
                {statusFilter !== "all" || searchQuery
                  ? "Try adjusting your filters"
                  : "Send your first invite to get started"}
              </p>
              {statusFilter === "all" && !searchQuery && (
                <Button onClick={() => setIsSendOpen(true)} variant="outline" className="mt-2 gap-2">
                  <UserPlus className="w-4 h-4" />
                  Send Invite
                </Button>
              )}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Invited By</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Sent</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((invite) => {
                  const contextDate = getContextDate(invite);
                  const isPrivilegedInvite = invite.role === "owner" || invite.role === "admin" || invite.role === "brandadmin";
                  const canManageInvite = isOwner || !isPrivilegedInvite;
                  return (
                    <TableRow key={invite.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">{invite.email}</span>
                          <button
                            onClick={() => copyToClipboard(invite.email)}
                            className="text-muted-foreground hover:text-foreground transition-colors"
                            title="Copy email"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-sm text-muted-foreground">
                          {invite.invitedByName || "—"}
                        </span>
                      </TableCell>
                      <TableCell>{getRoleBadge(invite.role)}{invite.brandName && <p className="mt-1 text-xs text-muted-foreground">{invite.brandName}</p>}</TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          {getStatusBadge(invite.status)}
                          {invite.emailDeliveryStatus === "sent" && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] text-green-700 dark:text-green-300 cursor-default"
                              title={`Email delivered via ${invite.emailProvider || "mailer"}${invite.emailLastSentAt ? ` at ${formatAbsolute(invite.emailLastSentAt)}` : ""}`}
                              data-testid={`text-invite-email-status-${invite.id}`}
                            >
                              <MailCheck className="w-3 h-3" /> Email sent
                            </span>
                          )}
                          {invite.emailDeliveryStatus === "failed" && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] text-red-700 dark:text-red-300 cursor-default"
                              title={invite.emailLastError || "Email delivery failed"}
                              data-testid={`text-invite-email-status-${invite.id}`}
                            >
                              <MailX className="w-3 h-3" /> Email failed
                            </span>
                          )}
                          {invite.emailDeliveryStatus === "skipped" && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground cursor-default"
                              title="Invite created without sending email"
                              data-testid={`text-invite-email-status-${invite.id}`}
                            >
                              <MailX className="w-3 h-3" /> Email skipped
                            </span>
                          )}
                          {invite.bulkBatchId && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground cursor-default"
                              title={`Bulk batch ${invite.bulkBatchId}`}
                            >
                              <Users className="w-3 h-3" /> Bulk
                            </span>
                          )}
                          {invite.status === "pending" && invite.resendCount > 0 && invite.lastResentAt && (
                            <span
                              className="text-[11px] text-muted-foreground cursor-default"
                              title={`Last resent ${formatAbsolute(invite.lastResentAt)}${invite.lastResentByName ? ` by ${invite.lastResentByName}` : ""}`}
                              data-testid={`text-invite-resend-hint-${invite.id}`}
                            >
                              Resent {invite.resendCount}x
                              {invite.lastResentByName ? ` by ${invite.lastResentByName}` : ""}
                              {" "}
                              {formatRelativeTime(invite.lastResentAt)}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span
                          className="text-sm text-muted-foreground cursor-default"
                          title={formatAbsolute(invite.createdAt)}
                        >
                          {formatRelativeTime(invite.createdAt)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="text-xs text-muted-foreground">{contextDate.label}</span>
                          <span
                            className="text-sm cursor-default"
                            title={formatAbsolute(contextDate.value)}
                          >
                            {contextDate.value ? formatRelativeTime(contextDate.value) : "—"}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {invite.message ? (
                          <span
                            className="text-sm text-muted-foreground max-w-[160px] truncate block cursor-default"
                            title={invite.message}
                          >
                            {invite.message}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-sm">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {invite.status === "pending" && canManageInvite && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => resendMutation.mutate(invite.id)}
                                disabled={resendMutation.isPending}
                                className="text-blue-600 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950 gap-1"
                                title="Issue a new token and extend the expiry"
                                data-testid={`button-resend-invite-${invite.id}`}
                              >
                                {resendMutation.isPending ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Mail className="w-3.5 h-3.5" />
                                )}
                                Resend
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setInviteToRetract(invite)}
                                className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950 gap-1"
                                data-testid={`button-revoke-invite-${invite.id}`}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Revoke
                              </Button>
                            </>
                          )}
                          {invite.status === "pending" && !canManageInvite && (
                            <span
                              className="text-xs text-muted-foreground italic"
                              title="Owner-only: only an owner can resend or revoke owner/admin invites"
                            >
                              Owner only
                            </span>
                          )}
                          {isOwner && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setInviteToDelete(invite)}
                              className="text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Send Invite Dialog */}
      <Dialog open={isSendOpen} onOpenChange={(open) => { setIsSendOpen(open); if (!open) form.reset(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="w-5 h-5 text-primary" />
              Send Invite
            </DialogTitle>
            <DialogDescription>
              Invite a user by email. They will be able to log in with their Google account once invited.
            </DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((data) => sendInviteMutation.mutate(data))} className="space-y-4">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email address</FormLabel>
                    <FormControl>
                      <Input placeholder="user@example.com" type="email" {...field} />
                    </FormControl>
                    {hasDuplicateWarning && (
                      <p className="text-xs text-yellow-600 dark:text-yellow-400 flex items-center gap-1 mt-1">
                        <AlertCircle className="w-3.5 h-3.5" />
                        A pending invite for this email already exists
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="role"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Assign role</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select role" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="user">User</SelectItem>
                        <SelectItem value="tester">Tester</SelectItem>
                        <SelectItem value="agent">Agent</SelectItem>
                        <SelectItem value="partner">{t("invites.role.partnerWholesale")}</SelectItem>
                        {isOwner && <SelectItem value="brandadmin">BrandAdmin</SelectItem>}
                        {isOwner && <SelectItem value="admin">Admin</SelectItem>}
                        {isOwner && <SelectItem value="owner">Owner</SelectItem>}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {form.watch("role") === "brandadmin" && <FormField control={form.control} name="brandId" render={({ field }) => <FormItem><ActiveBrandSelect id="invite-active-brand" value={field.value ?? ""} onChange={field.onChange} /><FormMessage /></FormItem>} />}
              {/*
                Conditional org picker — only shown when the chosen role is
                "partner". Required for partners (server-validated too).
              */}
              {form.watch("role") === "partner" && (
                <FormField
                  control={form.control}
                  name="organizationId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Wholesale organization</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || ""}>
                        <FormControl>
                          <SelectTrigger data-testid="select-invite-organization">
                            <SelectValue placeholder="Select an organization" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {organizations.map((org) => (
                            <SelectItem key={org.id} value={org.id}>
                              {org.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              <FormField
                control={form.control}
                name="expiresInHours"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Invite expires in</FormLabel>
                    <Select onValueChange={(v) => field.onChange(Number(v))} value={String(field.value)}>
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
                control={form.control}
                name="message"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Personal message <span className="text-muted-foreground font-normal">(optional)</span></FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="Add a note to include with the invite..."
                        className="resize-none"
                        rows={3}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="sendEmail"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-3">
                    <FormControl>
                      <Checkbox
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        data-testid="checkbox-send-email"
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="cursor-pointer">
                        Send invite email now
                      </FormLabel>
                      <p className="text-xs text-muted-foreground">
                        {mailerStatus?.configured
                          ? `Delivers via ${mailerStatus.detail}.`
                          : "No email provider is configured — uncheck to skip and copy the link manually."}
                      </p>
                    </div>
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => { setIsSendOpen(false); form.reset(); }}>
                  Cancel
                </Button>
                <Button type="submit" disabled={sendInviteMutation.isPending} className="gap-2">
                  {sendInviteMutation.isPending ? (
                    <><Loader2 className="w-4 h-4 animate-spin" />Sending...</>
                  ) : (
                    <><Mail className="w-4 h-4" />Send Invite</>
                  )}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Bulk Invite Dialog */}
      <Dialog open={isBulkOpen} onOpenChange={(o) => { setIsBulkOpen(o); if (!o) { setBulkResult(null); } }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="w-5 h-5" />
              Bulk Invite
            </DialogTitle>
            <DialogDescription>
              Paste up to 500 email addresses (separated by commas, spaces, or new lines).
              Each row will be invited with the role and options below.
            </DialogDescription>
          </DialogHeader>

          {!bulkResult ? (
            <div className="space-y-4">
              <div>
                <label className="text-sm font-medium mb-1 block">Emails</label>
                <Textarea
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder="alice@example.com, bob@example.com&#10;carol@example.com"
                  rows={8}
                  className="font-mono text-sm"
                  data-testid="textarea-bulk-emails"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {(() => {
                    const count = bulkText.split(/[\s,;\n]+/g).map((s) => s.trim()).filter(Boolean).length;
                    return `${count} email${count === 1 ? "" : "s"} detected`;
                  })()}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">Default role</label>
                  <Select value={bulkRole} onValueChange={(v) => setBulkRole(v as any)}>
                    <SelectTrigger data-testid="select-bulk-role">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="user">User</SelectItem>
                      <SelectItem value="tester">Tester</SelectItem>
                      <SelectItem value="agent">Agent</SelectItem>
                      {isOwner && <SelectItem value="admin">Admin</SelectItem>}
                      {isOwner && <SelectItem value="owner">Owner</SelectItem>}
                      <SelectItem value="partner">Partner</SelectItem>
                      {isOwner && <SelectItem value="brandadmin">BrandAdmin</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Expires in (hours)</label>
                  <Input
                    type="number"
                    min={1}
                    value={bulkExpiresIn}
                    onChange={(e) => setBulkExpiresIn(Number(e.target.value) || 168)}
                    data-testid="input-bulk-expires"
                  />
                </div>
              </div>

              {bulkRole === "brandadmin" && <ActiveBrandSelect id="bulk-invite-brand" value={bulkBrandId} onChange={setBulkBrandId} />}
              {bulkRole === "partner" && (
                <div>
                  <label className="text-sm font-medium mb-1 block">Partner organization ID</label>
                  <Input
                    value={bulkOrgId}
                    onChange={(e) => setBulkOrgId(e.target.value)}
                    placeholder="org_..."
                    data-testid="input-bulk-org-id"
                  />
                </div>
              )}

              <div>
                <label className="text-sm font-medium mb-1 block">Personal message (optional)</label>
                <Textarea
                  value={bulkMessage}
                  onChange={(e) => setBulkMessage(e.target.value)}
                  rows={2}
                  placeholder="Same message will be included with every invite..."
                />
              </div>

              <div className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-3">
                <Checkbox
                  checked={bulkSendEmail}
                  onCheckedChange={(v) => setBulkSendEmail(!!v)}
                  data-testid="checkbox-bulk-send-email"
                />
                <div className="space-y-1 leading-none">
                  <p className="text-sm font-medium">Send invite emails now</p>
                  <p className="text-xs text-muted-foreground">
                    {mailerStatus?.configured
                      ? `Delivers via ${mailerStatus.detail}.`
                      : "No email provider is configured — invites will be created but not emailed."}
                  </p>
                </div>
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setIsBulkOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={() => bulkMutation.mutate()}
                  disabled={bulkMutation.isPending || !bulkText.trim()}
                  className="gap-2"
                  data-testid="button-bulk-submit"
                >
                  {bulkMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Send {bulkText.split(/[\s,;\n]+/g).map((s) => s.trim()).filter(Boolean).length || ""} Invites
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <Card><CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Total</p>
                  <p className="text-2xl font-bold">{bulkResult.total}</p>
                </CardContent></Card>
                <Card><CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Succeeded</p>
                  <p className="text-2xl font-bold text-green-600">{bulkResult.succeeded}</p>
                </CardContent></Card>
                <Card><CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Failed</p>
                  <p className="text-2xl font-bold text-red-600">{bulkResult.failed}</p>
                </CardContent></Card>
              </div>
              <div className="border rounded max-h-72 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Result</TableHead>
                      <TableHead>Detail</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bulkResult.results.map((r, i) => (
                      <TableRow key={`${r.email}-${i}`}>
                        <TableCell className="font-mono text-xs">{r.email}</TableCell>
                        <TableCell>
                          {r.ok ? (
                            <Badge className="bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200">
                              <CheckCircle2 className="w-3 h-3 mr-1" /> Created
                            </Badge>
                          ) : (
                            <Badge variant="destructive">
                              <XCircle className="w-3 h-3 mr-1" /> Failed
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.ok
                            ? r.invite?.emailDeliveryStatus === "sent"
                              ? `Email sent via ${r.invite.emailProvider}`
                              : r.invite?.emailDeliveryStatus === "failed"
                              ? `Email failed: ${r.invite.emailLastError || "unknown"}`
                              : r.invite?.emailDeliveryStatus === "skipped"
                              ? "Email skipped"
                              : "Created"
                            : r.error}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setBulkResult(null); setBulkText(""); }}>
                  Send another batch
                </Button>
                <Button onClick={() => { setIsBulkOpen(false); setBulkResult(null); setBulkText(""); }}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Revoke Confirmation with rationale */}
      <DecisionRationaleDialog
        open={!!inviteToRetract}
        onOpenChange={(o) => !o && setInviteToRetract(null)}
        title="Revoke invite"
        description={inviteToRetract ? `Revoke the invite for ${inviteToRetract.email}. The link will stop working immediately. Add a one-sentence reason for the decision log.` : ""}
        actionLabel="Revoke Invite"
        destructive
        isPending={retractMutation.isPending}
        onConfirm={(decision) => inviteToRetract && retractMutation.mutate({ id: inviteToRetract.id, decision })}
      />

      {/* Delete Confirmation */}
      <AlertDialog open={!!inviteToDelete} onOpenChange={(open) => !open && setInviteToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete invite record?</AlertDialogTitle>
            <AlertDialogDescription>
              Permanently delete the invite for <strong>{inviteToDelete?.email}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => inviteToDelete && deleteMutation.mutate(inviteToDelete.id)}
              className="bg-destructive hover:bg-destructive/90"
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
