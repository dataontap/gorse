import { useState } from "react";
import { Link, useParams } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  AlertTriangle,
  FileText,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  StickyNote,
  UserCheck,
  UserCog,
  Zap,
} from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { SupportTicket, TicketComment, TicketEvent, CannedReply } from "@shared/schema";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

type CommentAuthor = {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string | null;
} | null;

type EnrichedComment = TicketComment & { author: CommentAuthor };

interface TicketDetailResponse {
  ticket: SupportTicket & { escalatedInvestigationId?: string | null; reopenedAt?: string | null };
  comments: EnrichedComment[];
  events: TicketEvent[];
  customer: { id: string; email: string | null; firstName: string | null; lastName: string | null; role: string | null } | null;
  assignedAgent: { id: string; email: string | null; firstName: string | null; lastName: string | null; role: string | null } | null;
}

const STATUS_OPTIONS = ["open", "in_progress", "waiting_on_customer", "resolved", "closed"];
const PRIORITY_OPTIONS = ["low", "medium", "high", "urgent"];
const CATEGORY_OPTIONS = ["general", "billing", "technical", "account", "network", "device", "activation"];

export default function AgentTicketDetail() {
  const params = useParams<{ id: string }>();
  const id = parseInt(params.id, 10);
  const { toast } = useToast();
  const [reply, setReply] = useState("");
  const [note, setNote] = useState("");
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [escalateTitle, setEscalateTitle] = useState("");
  const [escalateSeverity, setEscalateSeverity] = useState("medium");
  const [escalateSummary, setEscalateSummary] = useState("");
  const [escalateAssignee, setEscalateAssignee] = useState<string>("auto");
  const [escalateReason, setEscalateReason] = useState("");
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignTarget, setReassignTarget] = useState<string>("");
  const [reassignReason, setReassignReason] = useState("");

  const meQuery = useQuery<{ user: { id: string }; isAdmin: boolean }>({
    queryKey: ["/api/support-agent/me"],
  });
  const rosterQuery = useQuery<
    Array<{
      profile: { userId: string; skills: string[]; tier: number; active: boolean };
      user: { id: string; firstName: string | null; lastName: string | null; email: string | null; role: string } | null;
      isOnline: boolean;
    }>
  >({ queryKey: ["/api/support-agent/agents"] });

  const url = `/api/support-agent/tickets/${id}`;
  const { data, isLoading } = useQuery<TicketDetailResponse>({ queryKey: [url] });

  useTicketWebSocket([`ticket:${id}`], () => {
    queryClient.invalidateQueries({ queryKey: [url] });
  });

  const claim = useMutation({
    mutationFn: () => apiRequest("POST", `/api/support-agent/tickets/${id}/claim`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [url] }),
  });

  type UpdateTicketBody = Partial<Pick<SupportTicket, "status" | "priority" | "category">>;
  const update = useMutation({
    mutationFn: (body: UpdateTicketBody) => apiRequest("PATCH", url, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [url] }),
  });

  const sendReply = useMutation({
    mutationFn: (body: { content: string; isInternal: boolean }) =>
      apiRequest("POST", `/api/support-agent/tickets/${id}/reply`, body),
    onSuccess: (_r, vars) => {
      queryClient.invalidateQueries({ queryKey: [url] });
      if (vars.isInternal) setNote("");
      else setReply("");
      toast({ title: vars.isInternal ? "Note added" : "Reply sent" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const escalate = useMutation({
    mutationFn: () =>
      apiRequest("POST", `/api/support-agent/tickets/${id}/escalate`, {
        title: escalateTitle || undefined,
        severity: escalateSeverity,
        summary: escalateSummary || undefined,
        assignToUserId: escalateAssignee && escalateAssignee !== "auto" ? escalateAssignee : undefined,
        reason: escalateReason || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [url] });
      setEscalateOpen(false);
      toast({ title: "Escalated and reassigned to admin" });
    },
    onError: (e: Error) => toast({ title: "Escalation failed", description: e.message, variant: "destructive" }),
  });

  const reassign = useMutation({
    mutationFn: () =>
      apiRequest("POST", `/api/support-agent/tickets/${id}/reassign`, {
        assigneeId: reassignTarget,
        reason: reassignReason || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [url] });
      setReassignOpen(false);
      setReassignReason("");
      toast({ title: "Ticket reassigned" });
    },
    onError: (e: Error) => toast({ title: "Reassign failed", description: e.message, variant: "destructive" }),
  });

  const reopen = useMutation({
    mutationFn: () => apiRequest("POST", `/api/support-agent/tickets/${id}/reopen`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [url] });
      toast({ title: "Ticket reopened" });
    },
  });

  if (isLoading || !data) {
    return (
      <AgentLayout>
        <Skeleton className="h-64 w-full" />
      </AgentLayout>
    );
  }

  const t = data.ticket;
  const customerName = data.customer
    ? [data.customer.firstName, data.customer.lastName].filter(Boolean).join(" ") || data.customer.email
    : "Unknown";
  const isClosed = t.status === "resolved" || t.status === "closed";
  const meIsAdmin = !!meQuery.data?.isAdmin;
  const meId = meQuery.data?.user?.id;
  const roster = rosterQuery.data ?? [];
  const labelFor = (u: { firstName: string | null; lastName: string | null; email: string | null; id: string } | null, fallback: string) =>
    u ? ([u.firstName, u.lastName].filter(Boolean).join(" ") || u.email || u.id) : fallback;
  const reassignCandidates = roster.filter((r) => {
    if (!r.user || !r.profile.active) return false;
    if (r.user.id === t.assignedTo) return false;
    if (meIsAdmin) return true;
    const isAdminTarget = r.user.role === "admin" || r.user.role === "owner";
    return isAdminTarget || (r.profile.skills ?? []).includes(t.category);
  });
  const adminTargets = roster.filter(
    (r) => r.user && (r.user.role === "admin" || r.user.role === "owner"),
  );

  return (
    <AgentLayout>
      <div className="space-y-4">
        <Link to="/agent">
          <Button variant="ghost" size="sm" data-testid="button-back-to-queue">
            <ArrowLeft className="h-3.5 w-3.5 mr-1.5" /> Back to queue
          </Button>
        </Link>

        <Card data-testid={`card-agent-ticket-${id}`}>
          <CardHeader>
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <CardTitle className="text-xl" data-testid="text-agent-ticket-subject">
                  {t.subject}
                </CardTitle>
                <CardDescription>
                  {t.ticketNumber} · opened{" "}
                  {t.createdAt && new Date(t.createdAt).toLocaleString()} · customer {customerName}
                </CardDescription>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {t.escalatedInvestigationId && (
                  <Link to={`/admin/investigations/${t.escalatedInvestigationId}`}>
                    <Badge variant="destructive" data-testid="badge-escalated">
                      <AlertTriangle className="h-3 w-3 mr-1" /> Escalated
                    </Badge>
                  </Link>
                )}
                {t.reopenedAt && <Badge variant="outline">Reopened</Badge>}
                <Badge className="capitalize">{t.status.replace(/_/g, " ")}</Badge>
                <Badge variant="outline" className="capitalize">{t.priority}</Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldSelect
                label="Status"
                value={t.status}
                options={STATUS_OPTIONS}
                onChange={(v) => update.mutate({ status: v })}
                disabled={update.isPending}
              />
              <FieldSelect
                label="Priority"
                value={t.priority}
                options={PRIORITY_OPTIONS}
                onChange={(v) => update.mutate({ priority: v })}
                disabled={update.isPending}
              />
              <FieldSelect
                label="Category"
                value={t.category}
                options={CATEGORY_OPTIONS}
                onChange={(v) => update.mutate({ category: v })}
                disabled={update.isPending}
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {!t.assignedTo ? (
                <Button onClick={() => claim.mutate()} disabled={claim.isPending} data-testid="button-claim-detail">
                  <UserCheck className="h-3.5 w-3.5 mr-1.5" /> Claim
                </Button>
              ) : (
                <Badge variant="secondary" data-testid="text-assigned-agent">
                  Assigned to{" "}
                  {data.assignedAgent
                    ? [data.assignedAgent.firstName, data.assignedAgent.lastName].filter(Boolean).join(" ") || data.assignedAgent.email
                    : t.assignedTo}
                </Badge>
              )}
              {(t.assignedTo === meId || meIsAdmin) && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setReassignTarget("");
                    setReassignReason("");
                    setReassignOpen(true);
                  }}
                  data-testid="button-reassign"
                >
                  <UserCog className="h-3.5 w-3.5 mr-1.5" /> Reassign
                </Button>
              )}
              {!t.escalatedInvestigationId && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setEscalateTitle(`Escalated from ${t.ticketNumber}: ${t.subject}`);
                    setEscalateSummary(t.description);
                    setEscalateSeverity(t.priority === "urgent" ? "high" : "medium");
                    setEscalateOpen(true);
                  }}
                  data-testid="button-escalate"
                >
                  <Zap className="h-3.5 w-3.5 mr-1.5" /> Escalate
                </Button>
              )}
              {isClosed && (
                <Button
                  variant="outline"
                  onClick={() => reopen.mutate()}
                  disabled={reopen.isPending}
                  data-testid="button-reopen-agent"
                >
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Reopen
                </Button>
              )}
            </div>

            <div className="p-3 rounded-md bg-muted/50 text-sm whitespace-pre-wrap">
              {t.description}
            </div>
          </CardContent>
        </Card>

        <Tabs defaultValue="customer">
          <TabsList>
            <TabsTrigger value="customer" data-testid="tab-customer-reply">
              <MessageSquare className="h-3.5 w-3.5 mr-1.5" /> Customer Reply
            </TabsTrigger>
            <TabsTrigger value="internal" data-testid="tab-internal-note">
              <StickyNote className="h-3.5 w-3.5 mr-1.5" /> Internal Note
            </TabsTrigger>
            <TabsTrigger value="activity" data-testid="tab-activity">Activity</TabsTrigger>
          </TabsList>

          <TabsContent value="customer" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Conversation</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.comments.filter((c) => !c.isInternal).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No customer-visible messages yet.</p>
                ) : (
                  data.comments
                    .filter((c) => !c.isInternal)
                    .map((c) => {
                      const author = c.author;
                      const name = author
                        ? [author.firstName, author.lastName].filter(Boolean).join(" ") || author.email || author.id
                        : c.authorId === t.userId ? "Customer" : "Agent";
                      const role = author?.role ?? (c.authorId === t.userId ? "customer" : "agent");
                      const isStaff = role === "agent" || role === "admin" || role === "owner";
                      return (
                      <div key={c.id} className="p-3 border rounded-md text-sm" data-testid={`comment-customer-${c.id}`}>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
                          <span className="font-medium text-foreground" data-testid={`comment-author-${c.id}`}>{name}</span>
                          <Badge variant={isStaff ? "default" : "secondary"} className="capitalize" data-testid={`comment-role-${c.id}`}>{role}</Badge>
                          <span>·</span>
                          <span>{c.createdAt && new Date(c.createdAt).toLocaleString()}</span>
                        </div>
                        <div className="whitespace-pre-wrap">{c.content}</div>
                      </div>
                      );
                    })
                )}
                <div className="space-y-2 pt-2">
                  <Textarea
                    placeholder="Reply to the customer…"
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    rows={4}
                    data-testid="input-customer-reply"
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      onClick={() => sendReply.mutate({ content: reply.trim(), isInternal: false })}
                      disabled={!reply.trim() || sendReply.isPending}
                      data-testid="button-send-customer-reply"
                    >
                      {sendReply.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5 mr-1.5" />
                      )}
                      Send to customer
                    </Button>
                    <CannedReplyPicker
                      ticket={data.ticket}
                      customerName={
                        data.customer
                          ? [data.customer.firstName, data.customer.lastName].filter(Boolean).join(" ") ||
                            data.customer.email ||
                            data.customer.id
                          : ""
                      }
                      onInsert={(text) => setReply((prev) => (prev ? `${prev}\n\n${text}` : text))}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="internal" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Internal notes</CardTitle>
                <CardDescription>Visible to agents only — never shown to the customer.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.comments.filter((c) => c.isInternal).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No internal notes yet.</p>
                ) : (
                  data.comments
                    .filter((c) => c.isInternal)
                    .map((c) => {
                      const author = c.author;
                      const name = author
                        ? [author.firstName, author.lastName].filter(Boolean).join(" ") || author.email || author.id
                        : "Staff";
                      const role = author?.role ?? "agent";
                      return (
                      <div
                        key={c.id}
                        className="p-3 border border-yellow-500/40 bg-yellow-500/10 rounded-md text-sm"
                        data-testid={`comment-internal-${c.id}`}
                      >
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
                          <span className="font-medium text-foreground">{name}</span>
                          <Badge variant="outline" className="capitalize">{role}</Badge>
                          <span>·</span>
                          <span>Internal</span>
                          <span>·</span>
                          <span>{c.createdAt && new Date(c.createdAt).toLocaleString()}</span>
                        </div>
                        <div className="whitespace-pre-wrap">{c.content}</div>
                      </div>
                      );
                    })
                )}
                <div className="space-y-2 pt-2">
                  <Textarea
                    placeholder="Add an internal note (not sent to customer)…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={4}
                    data-testid="input-internal-note"
                  />
                  <Button
                    variant="outline"
                    onClick={() => sendReply.mutate({ content: note.trim(), isInternal: true })}
                    disabled={!note.trim() || sendReply.isPending}
                    data-testid="button-send-internal-note"
                  >
                    {sendReply.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <StickyNote className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Save internal note
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="activity">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Activity timeline</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {data.events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No events yet.</p>
                ) : (
                  data.events.map((ev) => (
                    <div key={ev.id} className="flex gap-3 text-sm" data-testid={`event-${ev.id}`}>
                      <div className="text-xs text-muted-foreground w-44 shrink-0">
                        {ev.createdAt && new Date(ev.createdAt).toLocaleString()}
                      </div>
                      <div>
                        <span className="font-medium capitalize">{ev.eventType.replace(/_/g, " ")}</span>
                        {ev.fromValue || ev.toValue ? (
                          <span className="text-muted-foreground">
                            {" "}— {ev.fromValue ?? "∅"} → {ev.toValue ?? "∅"}
                          </span>
                        ) : null}
                        {ev.note && <div className="text-xs text-muted-foreground mt-0.5">{ev.note}</div>}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={escalateOpen} onOpenChange={setEscalateOpen}>
        <DialogContent data-testid="dialog-escalate">
          <DialogHeader>
            <DialogTitle>Escalate to admin</DialogTitle>
            <DialogDescription>
              Creates a linked investigation, reassigns the ticket to an admin / on-call engineer, bumps priority, and adds an internal note explaining the escalation.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-sm font-medium">Assign to</label>
              <Select value={escalateAssignee} onValueChange={setEscalateAssignee}>
                <SelectTrigger data-testid="select-escalate-assignee">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto-pick on-call admin</SelectItem>
                  {adminTargets.map((r) => (
                    <SelectItem key={r.user!.id} value={r.user!.id}>
                      {labelFor(r.user, r.user!.id)} {r.isOnline ? "· online" : "· offline"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Title</label>
              <Input
                value={escalateTitle}
                onChange={(e) => setEscalateTitle(e.target.value)}
                data-testid="input-escalate-title"
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Severity</label>
              <Select value={escalateSeverity} onValueChange={setEscalateSeverity}>
                <SelectTrigger data-testid="select-escalate-severity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="critical">Critical</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Summary for engineering</label>
              <Textarea
                value={escalateSummary}
                onChange={(e) => setEscalateSummary(e.target.value)}
                rows={4}
                data-testid="input-escalate-summary"
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Reason (added as internal note)</label>
              <Textarea
                value={escalateReason}
                onChange={(e) => setEscalateReason(e.target.value)}
                rows={2}
                placeholder="Why is this beyond L1/L2?"
                data-testid="input-escalate-reason"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEscalateOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => escalate.mutate()}
              disabled={escalate.isPending}
              data-testid="button-confirm-escalate"
            >
              {escalate.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Escalate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reassignOpen} onOpenChange={setReassignOpen}>
        <DialogContent data-testid="dialog-reassign">
          <DialogHeader>
            <DialogTitle>Reassign ticket</DialogTitle>
            <DialogDescription>
              {meIsAdmin
                ? "As admin you can reassign to any agent."
                : `Pick a peer qualified for '${t.category}', or an admin who can override.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-sm font-medium">New assignee</label>
              <Select value={reassignTarget} onValueChange={setReassignTarget}>
                <SelectTrigger data-testid="select-reassign-target">
                  <SelectValue placeholder="Select an agent…" />
                </SelectTrigger>
                <SelectContent>
                  {reassignCandidates.length === 0 ? (
                    <SelectItem value="__none__" disabled>
                      No eligible agents available
                    </SelectItem>
                  ) : (
                    reassignCandidates.map((r) => {
                      const role = r.user!.role;
                      const tag = role === "admin" || role === "owner" ? "admin" : `tier ${r.profile.tier}`;
                      return (
                        <SelectItem key={r.user!.id} value={r.user!.id}>
                          {labelFor(r.user, r.user!.id)} · {tag} {r.isOnline ? "· online" : "· offline"}
                        </SelectItem>
                      );
                    })
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Reason</label>
              <Textarea
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                rows={3}
                placeholder="Optional — added as an internal note"
                data-testid="input-reassign-reason"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReassignOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => reassign.mutate()}
              disabled={reassign.isPending || !reassignTarget || reassignTarget === "__none__"}
              data-testid="button-confirm-reassign"
            >
              {reassign.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Reassign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AgentLayout>
  );
}

function FieldSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">{label}</label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger data-testid={`select-ticket-${label.toLowerCase()}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o} value={o} className="capitalize">
              {o.replace(/_/g, " ")}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// Renders a popover with the agent's available canned reply templates.
// Inserts the selected template into the customer reply composer, prompting
// for {{variable}} substitutions when present.
function CannedReplyPicker({
  ticket,
  customerName,
  onInsert,
}: {
  ticket: SupportTicket;
  customerName: string;
  onInsert: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const cannedQuery = useQuery<CannedReply[]>({
    queryKey: ["/api/support-agent/canned-replies"],
    enabled: open,
  });

  const handlePick = (c: CannedReply) => {
    let body = c.body;
    const vars = (c.variables ?? []).filter((v) => v.trim().length > 0);
    for (const v of vars) {
      const presets: Record<string, string> = {
        customer_name: customerName,
        ticket_number: ticket.ticketNumber,
        subject: ticket.subject,
        category: ticket.category,
      };
      const fallback = presets[v] ?? "";
      const value = window.prompt(`Value for {{${v}}}`, fallback);
      if (value === null) return;
      const re = new RegExp(`{{\\s*${v.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}\\s*}}`, "g");
      body = body.replace(re, value);
    }
    onInsert(body);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-testid="button-canned-picker">
          <FileText className="h-3.5 w-3.5 mr-1.5" />
          Insert template
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 max-h-96 overflow-auto p-0">
        {cannedQuery.isLoading ? (
          <div className="p-3 text-sm text-muted-foreground">Loading…</div>
        ) : (cannedQuery.data?.length ?? 0) === 0 ? (
          <div className="p-3 text-sm text-muted-foreground">
            No templates yet. Admins can add them under Support Operations.
          </div>
        ) : (
          <ul className="divide-y">
            {cannedQuery.data!.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="w-full text-left p-3 hover:bg-accent"
                  onClick={() => handlePick(c)}
                  data-testid={`canned-pick-${c.id}`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm">{c.title}</span>
                    <Badge variant={c.scope === "shared" ? "default" : "outline"} className="text-[10px]">
                      {c.scope}
                    </Badge>
                    <span className="text-xs text-muted-foreground capitalize ml-auto">{c.category}</span>
                  </div>
                  <div className="text-xs text-muted-foreground line-clamp-2 mt-1">{c.body}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
