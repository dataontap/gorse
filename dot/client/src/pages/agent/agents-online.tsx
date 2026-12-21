import { useQuery } from "@tanstack/react-query";
import { Circle, Users } from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import type { AgentProfile, AgentPresence } from "@shared/schema";

interface RosterRow {
  profile: AgentProfile;
  user: { id: string; email: string | null; firstName: string | null; lastName: string | null } | null;
  presence: AgentPresence | null;
  openTickets: number;
  isOnline: boolean;
}

const STATUS_COLOR: Record<string, string> = {
  available: "text-green-500",
  busy: "text-orange-500",
  away: "text-yellow-500",
  offline: "text-muted-foreground",
};

export default function AgentsOnline() {
  const { data, isLoading } = useQuery<RosterRow[]>({
    queryKey: ["/api/support-agent/agents"],
    refetchInterval: 30_000,
  });

  useTicketWebSocket(["agent:presence"], () => {
    queryClient.invalidateQueries({ queryKey: ["/api/support-agent/agents"] });
  });

  return (
    <AgentLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-agents-online">
            Agents Online
          </h1>
          <p className="text-muted-foreground mt-1">
            Live roster, current load, and skills coverage.
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-muted-foreground" />
              <CardTitle>Team</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : (data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                No agents configured yet. Ask an admin to add agent profiles.
              </p>
            ) : (
              <div className="space-y-2">
                {data!.map((row) => {
                  const status = row.presence?.status ?? "offline";
                  const effective = row.isOnline ? status : "offline";
                  const name = [row.user?.firstName, row.user?.lastName].filter(Boolean).join(" ") || row.user?.email || row.profile.userId;
                  return (
                    <div
                      key={row.profile.userId}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 border rounded-md"
                      data-testid={`row-agent-${row.profile.userId}`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Circle className={cn("h-3 w-3 fill-current shrink-0", STATUS_COLOR[effective])} />
                        <div className="min-w-0">
                          <div className="font-medium truncate">{name}</div>
                          <div className="text-xs text-muted-foreground truncate">{row.user?.email}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant="outline">Tier {row.profile.tier}</Badge>
                        <Badge variant="outline">
                          Load {row.openTickets}/{row.profile.maxConcurrent}
                        </Badge>
                        <Badge variant={effective === "available" ? "default" : "secondary"} className="capitalize">
                          {effective}
                        </Badge>
                        {(row.profile.skills ?? []).map((s) => (
                          <Badge key={s} variant="secondary" className="capitalize">
                            {s}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AgentLayout>
  );
}
