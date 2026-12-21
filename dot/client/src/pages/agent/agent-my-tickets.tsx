import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Headset } from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { SupportTicket } from "@shared/schema";

export default function AgentMyTickets() {
  const url = "/api/support-agent/tickets?scope=mine";
  const { data, isLoading } = useQuery<SupportTicket[]>({ queryKey: [url] });

  useTicketWebSocket(["agent:queue"], () => {
    queryClient.invalidateQueries({ queryKey: [url] });
  });

  return (
    <AgentLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-my-tickets">
            My Tickets
          </h1>
          <p className="text-muted-foreground mt-1">
            Open tickets currently assigned to you.
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Headset className="h-5 w-5 text-muted-foreground" />
              <div>
                <CardTitle>Active workload</CardTitle>
                <CardDescription>{isLoading ? "Loading…" : `${data?.length ?? 0} open`}</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : (data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                You have no open tickets — head to the queue to claim one.
              </p>
            ) : (
              <div className="space-y-2">
                {data!.map((t) => (
                  <Link
                    key={t.id}
                    to={`/agent/tickets/${t.id}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 border rounded-md hover:bg-accent transition-colors"
                    data-testid={`row-my-ticket-${t.id}`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{t.subject}</div>
                      <div className="text-xs text-muted-foreground">
                        {t.ticketNumber} · updated{" "}
                        {t.updatedAt && new Date(t.updatedAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="capitalize">{t.category}</Badge>
                      <Badge className="capitalize">{t.status.replace(/_/g, " ")}</Badge>
                      <ArrowRight className="h-4 w-4 text-muted-foreground" />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AgentLayout>
  );
}
