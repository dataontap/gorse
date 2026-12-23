import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { LifeBuoy, Plus, MessageSquare, Loader2, ArrowLeft, RotateCcw, Star } from "lucide-react";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { SupportTicket, TicketComment } from "@shared/schema";
import { CsatPrompt } from "@/components/FeedbackPrompts";
import { TICKET_REOPEN_WINDOW_DAYS } from "@shared/schema";

const newTicketSchema = z.object({
  subject: z.string().min(3, "Please enter a subject"),
  description: z.string().min(5, "Please describe the issue"),
  category: z.enum(["general", "billing", "technical", "account", "network", "device", "activation"]),
  priority: z.enum(["low", "medium", "high", "urgent"]),
});

type NewTicketForm = z.infer<typeof newTicketSchema>;

function priorityVariant(p: string) {
  if (p === "urgent" || p === "high") return "destructive" as const;
  if (p === "medium") return "default" as const;
  return "secondary" as const;
}

function statusVariant(s: string) {
  if (s === "resolved" || s === "closed") return "default" as const;
  if (s === "waiting_on_customer") return "destructive" as const;
  return "secondary" as const;
}

export function refreshNotifications(){
  queryClient.invalidateQueries({queryKey:['/api/notifications']});
  queryClient.invalidateQueries({queryKey:['/api/notifications/unread-count']});
}
export function TicketDetail({ ticketId, onBack }: { ticketId: number; onBack: () => void }) {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [reply, setReply] = useState("");

  type CommentAuthor = { id: string; firstName: string | null; lastName: string | null; role: string | null } | null;
  const { data, isLoading, isError } = useQuery<{
    ticket: SupportTicket & {
      reopenedAt?: string | null;
      closedAt?: string | Date | null;
      resolvedAt?: string | Date | null;
      csatRating?: number | null;
      csatComment?: string | null;
      csatSubmittedAt?: string | null;
    };
    comments: (TicketComment & { automated?: boolean; author: CommentAuthor })[];
    assignedAgent?: { id: string; firstName: string | null; lastName: string | null; email: string | null; role: string | null } | null;
  }>({
    queryKey: ["/api/v1/me/tickets", ticketId],
    staleTime:0, refetchInterval: 15000,
  });

  const formatAuthor = (author: CommentAuthor): string => {
    if (!author) return t("subscriber.support.unknownAuthor") || "Unknown";
    const name = [author.firstName, author.lastName].filter(Boolean).join(" ").trim();
    return name || author.id;
  };
  const isStaffRole = (role: string | null | undefined) => role === "agent" || role === "admin" || role === "owner";
  const [csatRating, setCsatRating] = useState(0);
  const [csatComment, setCsatComment] = useState("");

  const submitCsat = useMutation({
    mutationFn: async () =>
      apiRequest("POST", `/api/v1/me/tickets/${ticketId}/csat`, {
        rating: csatRating,
        comment: csatComment || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets", ticketId] });
      toast({ title: t("subscriber.support.csatThanks") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  // Live updates: when an agent replies/escalates/reopens, refresh in place.
  useTicketWebSocket([`ticket:${ticketId}`], () => {
    queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets", ticketId] });
    queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets"] });
  });

  const reopen = useMutation({
    mutationFn: () => apiRequest("POST", `/api/v1/me/tickets/${ticketId}/reopen`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets", ticketId] });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets"] });
      toast({ title: t("subscriber.support.ticketReopened") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const postComment = useMutation({
    mutationFn: async (content: string) =>
      apiRequest("POST", `/api/v1/me/tickets/${ticketId}/comments`, { content }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets", ticketId] });
      queryClient.invalidateQueries({queryKey:["/api/v1/me/tickets"]});
      setReply("");
      toast({ title: t("subscriber.support.replySent") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const alerts=useQuery<{id:string,isRead:boolean,metadata?:{ticketId?:number,commentId?:number}}[]>({queryKey:['/api/notifications']});
  useEffect(()=>{
    if(!data||!alerts.data)return;
    const unseen=alerts.data.filter(n=>!n.isRead&&n.metadata?.ticketId===ticketId&&(!n.metadata.commentId||data.comments.some(c=>c.id===n.metadata?.commentId)));
    if(unseen.length)Promise.all(unseen.map(n=>apiRequest('PATCH',`/api/notifications/${n.id}/read`))).then(refreshNotifications).catch(()=>toast({title:'Could not mark replies read'}));
  },[data,alerts.data,ticketId]);
  if(isError)return <Card className="p-4">Conversation unavailable. <Button variant="ghost" onClick={onBack}>Back</Button></Card>;
  if (isLoading || !data) {
    return (
      <Card>
        <CardContent className="py-10">
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid={`card-ticket-detail-${ticketId}`}>
      <CardHeader>
        <Button variant="ghost" size="sm" onClick={onBack} className="self-start mb-2 -ml-2" data-testid="button-back-tickets">
          <ArrowLeft className="h-3.5 w-3.5 mr-1.5" />
          {t("subscriber.support.backToList")}
        </Button>
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <CardTitle className="text-lg" data-testid="text-ticket-subject">{data.ticket.subject}</CardTitle>
            <CardDescription>
              {data.ticket.ticketNumber} ·{" "}
              {data.ticket.createdAt && new Date(data.ticket.createdAt).toLocaleString(language)}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={statusVariant(data.ticket.status)}>{data.ticket.status.replace("_", " ")}</Badge>
            <Badge variant={priorityVariant(data.ticket.priority)}>{data.ticket.priority}</Badge>
            <Badge variant="outline">{data.ticket.category}</Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {data.assignedAgent && (
          <div
            className="flex items-center gap-2 text-xs text-muted-foreground"
            data-testid="text-assigned-agent"
          >
            <span>Assigned to:</span>
            <span className="font-medium text-foreground">
              {[data.assignedAgent.firstName, data.assignedAgent.lastName].filter(Boolean).join(" ") || data.assignedAgent.email || data.assignedAgent.id}
            </span>
            <Badge variant="secondary" className="capitalize">{data.assignedAgent.role ?? "agent"}</Badge>
          </div>
        )}
        <div className="p-3 rounded-md bg-muted/50 text-sm whitespace-pre-wrap break-words" data-testid="text-ticket-description">
          {data.ticket.description}
        </div>
        {(data.ticket.status === "resolved" || data.ticket.status === "closed") && (
          <CsatPrompt ticketId={data.ticket.id} ticketStatus={data.ticket.status} />
        )}
        <div className="space-y-3">
          {data.comments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("subscriber.support.noComments")}</p>
          ) : (
            data.comments.map((c) => (
              <div
                key={c.id}
                className="p-3 border rounded-md text-sm break-words"
                data-testid={`comment-${c.id}`}
              >
                <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
                  <span className="font-medium text-foreground" data-testid={`comment-author-${c.id}`}>
                    {c.automated?'Dot · Automated':formatAuthor(c.author)}
                  </span>
                  <Badge variant={isStaffRole(c.author?.role) ? "default" : "secondary"} className="capitalize">
                    {c.author?.role ?? (c.authorId === data.ticket.userId ? "you" : "agent")}
                  </Badge>
                  <span>·</span>
                  <span>{c.createdAt && new Date(c.createdAt).toLocaleString(language)}</span>
                </div>
                <div className="whitespace-pre-wrap">{c.content}</div>
              </div>
            ))
          )}
        </div>
        {(data.ticket.status === "resolved" || data.ticket.status === "closed") && (() => {
          const refTs = data.ticket.closedAt ?? data.ticket.resolvedAt;
          const ageDays = refTs ? (Date.now() - new Date(refTs).getTime()) / 86400000 : 0;
          const withinWindow = !refTs || ageDays <= TICKET_REOPEN_WINDOW_DAYS;
          return (
          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              {withinWindow ? (
                <Button
                  variant="outline"
                  onClick={() => reopen.mutate()}
                  disabled={reopen.isPending}
                  data-testid="button-reopen-ticket"
                >
                  {reopen.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                  {t("subscriber.support.reopen")}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground" data-testid="text-reopen-window-expired">
                  Reopen window expired ({TICKET_REOPEN_WINDOW_DAYS}-day limit). Please open a new ticket.
                </p>
              )}
            </div>
            <div className="border rounded-md p-3 space-y-2" data-testid="csat-widget">
              {data.ticket.csatSubmittedAt ? (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-muted-foreground">{t("subscriber.support.csatSubmitted")}</span>
                  <span className="inline-flex items-center gap-0.5">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`h-4 w-4 ${
                          i < (data.ticket.csatRating ?? 0)
                            ? "fill-yellow-500 text-yellow-500"
                            : "text-muted-foreground"
                        }`}
                      />
                    ))}
                  </span>
                </div>
              ) : (
                <>
                  <div className="text-sm font-medium">{t("subscriber.support.csatPrompt")}</div>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setCsatRating(n)}
                        className="p-1 hover:scale-110 transition-transform"
                        data-testid={`button-csat-${n}`}
                        aria-label={`${n} stars`}
                      >
                        <Star
                          className={`h-6 w-6 ${
                            n <= csatRating ? "fill-yellow-500 text-yellow-500" : "text-muted-foreground"
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                  {csatRating > 0 && (
                    <>
                      <Textarea
                        placeholder={t("subscriber.support.csatCommentPlaceholder")}
                        value={csatComment}
                        onChange={(e) => setCsatComment(e.target.value)}
                        rows={2}
                        data-testid="input-csat-comment"
                      />
                      <Button
                        size="sm"
                        onClick={() => submitCsat.mutate()}
                        disabled={submitCsat.isPending}
                        data-testid="button-submit-csat"
                      >
                        {submitCsat.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                        {t("subscriber.support.csatSubmit")}
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        );})()}
        {data.ticket.status !== "closed" && (
          <div className="space-y-2 pt-2">
            <Textarea
              placeholder={t("subscriber.support.replyPlaceholder")}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              rows={3}
              data-testid="input-reply"
            />
            <Button
              onClick={() => reply.trim() && postComment.mutate(reply.trim())}
              disabled={!reply.trim() || postComment.isPending}
              data-testid="button-send-reply"
            >
              {postComment.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
              {t("subscriber.support.sendReply")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function MeSupport() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [openTicketId, setOpenTicketId] = useState<number | null>(null);
  const [newOpen, setNewOpen] = useState(false);

  const alerts=useQuery<{isRead:boolean,metadata?:{ticketId?:number}}[]>({queryKey:['/api/notifications']});
  const ticketsQuery = useQuery<SupportTicket[]>({ queryKey: ["/api/v1/me/tickets"],staleTime:0 });

  const form = useForm<NewTicketForm>({
    resolver: zodResolver(newTicketSchema),
    defaultValues: { subject: "", description: "", category: "general", priority: "medium" },
  });

  const createTicket = useMutation({
    mutationFn: async (data: NewTicketForm) => apiRequest("POST", "/api/v1/me/tickets", data),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/tickets"] });
      refreshNotifications();
      setNewOpen(false);
      form.reset();
      toast({ title: t("subscriber.support.ticketCreated") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  if (openTicketId !== null) {
    return (
      <SubscriberLayout>
        <TicketDetail ticketId={openTicketId} onBack={() => setOpenTicketId(null)} />
      </SubscriberLayout>
    );
  }

  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-support">
              {t("subscriber.support.title")}
            </h1>
            <p className="text-muted-foreground mt-1">{t("subscriber.support.subtitle")}</p>
          </div>
          <Button onClick={() => setNewOpen(true)} data-testid="button-new-ticket">
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            {t("subscriber.support.newTicket")}
          </Button>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <LifeBuoy className="h-5 w-5 text-muted-foreground" />
              <CardTitle>{t("subscriber.support.yourTickets")}</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            {ticketsQuery.isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : (ticketsQuery.data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                {t("subscriber.support.noTickets")}
              </p>
            ) : (
              <div className="space-y-2">
                {(ticketsQuery.data || []).map((t2) => (
                  <button
                    key={t2.id}
                    onClick={() => setOpenTicketId(t2.id)}
                    className="w-full text-left flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 p-3 border rounded-md hover:bg-accent transition-colors"
                    data-testid={`row-ticket-${t2.id}`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{t2.subject} {alerts.data?.some(n=>!n.isRead&&n.metadata?.ticketId===t2.id)&&<Badge>Unread</Badge>}</div>
                      <div className="text-xs text-muted-foreground">
                        {t2.ticketNumber} ·{" "}
                        {t2.createdAt && new Date(t2.createdAt).toLocaleDateString(language)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={statusVariant(t2.status)} className="capitalize">
                        {t2.status.replace("_", " ")}
                      </Badge>
                      <Badge variant={priorityVariant(t2.priority)} className="capitalize">
                        {t2.priority}
                      </Badge>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent data-testid="dialog-new-ticket">
          <DialogHeader>
            <DialogTitle>{t("subscriber.support.newTicket")}</DialogTitle>
            <DialogDescription>{t("subscriber.support.newTicketDesc")}</DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((d) => createTicket.mutate(d))} className="space-y-3">
              <FormField
                control={form.control}
                name="subject"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.support.subject")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-subject" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="category"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.support.category")}</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger data-testid="select-category">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="general">General</SelectItem>
                          <SelectItem value="billing">Billing</SelectItem>
                          <SelectItem value="technical">Technical</SelectItem>
                          <SelectItem value="account">Account</SelectItem>
                          <SelectItem value="network">Network</SelectItem>
                          <SelectItem value="device">Device</SelectItem>
                          <SelectItem value="activation">Activation</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="priority"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("subscriber.support.priority")}</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger data-testid="select-priority">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={form.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("subscriber.support.description")}</FormLabel>
                    <FormControl>
                      <Textarea rows={5} {...field} data-testid="input-description" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={createTicket.isPending} data-testid="button-submit-ticket">
                  {createTicket.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  {t("subscriber.support.submit")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </SubscriberLayout>
  );
}
