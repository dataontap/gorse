import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { ArrowRight, Filter, Loader2, RefreshCcw, UserCheck } from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { SupportTicket } from "@shared/schema";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";

const CATEGORIES = ["all", "general", "billing", "technical", "account", "network", "device", "activation"];
const PRIORITIES = ["all", "urgent", "high", "medium", "low"];
const STATUSES = ["all", "open", "in_progress", "waiting_on_customer"];

function priorityVariant(p: string) {
  if (p === "urgent" || p === "high") return "destructive" as const;
  if (p === "medium") return "default" as const;
  return "secondary" as const;
}
function statusVariant(s: string) {
  if (s === "waiting_on_customer") return "destructive" as const;
  if (s === "in_progress") return "default" as const;
  return "secondary" as const;
}

export default function AgentQueue() {
  const { toast } = useToast();
  const [scope, setScope] = useState<"all" | "unassigned" | "mine">("unassigned");
  const [category, setCategory] = useState("all");
  const [priority, setPriority] = useState("all");
  const [status, setStatus] = useState("all");

  const params = new URLSearchParams();
  if (scope !== "all") params.set("scope", scope);
  if (category !== "all") params.set("category", category);
  if (priority !== "all") params.set("priority", priority);
  if (status !== "all") params.set("status", status);
  const url = `/api/support-agent/tickets${params.toString() ? `?${params}` : ""}`;

  const { data, isLoading, isError, refetch, isFetching } = useQuery<SupportTicket[]>({
    queryKey: [url],
  });

  // Live refresh: any queue-relevant event invalidates the list.
  useTicketWebSocket(["agent:queue"], () => {
    queryClient.invalidateQueries({ queryKey: [url] });
  });

  const claim = useMutation({
    mutationFn: async (id: number) => apiRequest("POST", `/api/support-agent/tickets/${id}/claim`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [url] });
      toast({ title: "Ticket claimed" });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const autoRoute = useMutation({
    mutationFn: async (id: number) => apiRequest("POST", `/api/support-agent/tickets/${id}/auto-route`, {}),
    onSuccess: async (res: any) => {
      const body = await res.json();
      queryClient.invalidateQueries({ queryKey: [url] });
      toast({
        title: body.assignedTo ? "Auto-routed" : "No eligible agent",
        description: body.assignedTo ?? "Ticket left in queue",
      });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  return (
    <AgentLayout>
      <div className="space-y-6">
        {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
            when the server positively confirms the user has no line. */}
        <PaygOfferBanner />
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-agent-queue">
              Support Queue
            </h1>
            <p className="text-muted-foreground mt-1">
              Tickets across the organization. Claim or auto-route to the best agent.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            data-testid="button-refresh-queue"
          >
            {isFetching ? (
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            ) : (
              <RefreshCcw className="h-3.5 w-3.5 mr-1.5" />
            )}
            Refresh
          </Button>
        </div>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base">Filters</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <FilterSelect
              label="Scope"
              value={scope}
              onChange={(v) => setScope(v as "all" | "unassigned" | "mine")}
              options={["unassigned", "mine", "all"]}
            />
            <FilterSelect label="Status" value={status} onChange={setStatus} options={STATUSES} />
            <FilterSelect label="Priority" value={priority} onChange={setPriority} options={PRIORITIES} />
            <FilterSelect label="Category" value={category} onChange={setCategory} options={CATEGORIES} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tickets</CardTitle>
            <CardDescription>
              {isLoading ? "Loading…" : isError ? "Queue unavailable" : `${data?.length ?? 0} ticket(s)`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : isError ? (
              <p role="alert" className="text-sm text-destructive py-8">Unable to load tickets. Use Refresh to try again.</p>
            ) : (data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No tickets match these filters.</p>
            ) : (
              <div className="space-y-2">
                {data!.map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 border rounded-md"
                    data-testid={`row-queue-ticket-${t.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{t.subject}</div>
                      <div className="text-xs text-muted-foreground">
                        {t.ticketNumber} · {t.createdAt && new Date(t.createdAt).toLocaleString()}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                        <Badge variant={statusVariant(t.status)} className="capitalize">
                          {t.status.replace(/_/g, " ")}
                        </Badge>
                        <Badge variant={priorityVariant(t.priority)} className="capitalize">{t.priority}</Badge>
                        <Badge variant="outline" className="capitalize">{t.category}</Badge>
                        {t.assignedTo ? (
                          <Badge variant="secondary">Assigned</Badge>
                        ) : (
                          <Badge variant="outline">Unassigned</Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!t.assignedTo && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => autoRoute.mutate(t.id)}
                            disabled={autoRoute.isPending}
                            data-testid={`button-auto-route-${t.id}`}
                          >
                            Auto-route
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => claim.mutate(t.id)}
                            disabled={claim.isPending}
                            data-testid={`button-claim-${t.id}`}
                          >
                            <UserCheck className="h-3.5 w-3.5 mr-1.5" />
                            Claim
                          </Button>
                        </>
                      )}
                      <Link to={`/agent/tickets/${t.id}`}>
                        <Button size="sm" variant="ghost" data-testid={`button-open-ticket-${t.id}`}>
                          Open <ArrowRight className="h-3.5 w-3.5 ml-1" />
                        </Button>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AgentLayout>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">{label}</label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger data-testid={`select-filter-${label.toLowerCase()}`}>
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
