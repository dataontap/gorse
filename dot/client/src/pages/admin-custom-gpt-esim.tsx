import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowLeft, CheckCircle2, Clock3, FileKey2, RefreshCw, ShieldAlert, UserRoundCheck, XCircle } from "lucide-react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

type AuditWindow = "today" | "7d" | "30d" | "all";
type AuditOutcome = "all" | "delivery_requested" | "ineligible" | "delivery_failed";

interface AuditEntry {
  id: string;
  outcome: Exclude<AuditOutcome, "all">;
  throttled: boolean;
  durationMs: number;
  createdAt: string;
}

interface AuditResponse {
  items: AuditEntry[];
  window: AuditWindow;
  outcome: AuditOutcome;
}

const POLL_INTERVAL = 15_000;

const OUTCOME_COPY: Record<Exclude<AuditOutcome, "all">, {
  label: string;
  description: string;
  className: string;
  icon: typeof CheckCircle2;
}> = {
  delivery_requested: {
    label: "Delivery requested",
    description: "The stored account email accepted the delivery request.",
    className: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200",
    icon: CheckCircle2,
  },
  ineligible: {
    label: "Invitation required",
    description: "No eligible active line was available.",
    className: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200",
    icon: UserRoundCheck,
  },
  delivery_failed: {
    label: "Delivery failed",
    description: "The delivery attempt did not complete.",
    className: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200",
    icon: XCircle,
  },
};

function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown time" : date.toLocaleString();
}

function formatDuration(value: number) {
  if (!Number.isFinite(value)) return "—";
  return value < 1000 ? `${Math.max(0, Math.round(value))} ms` : `${(value / 1000).toFixed(2)} s`;
}

export default function AdminCustomGptEsim() {
  const [windowSel, setWindowSel] = useState<AuditWindow>("7d");
  const [outcome, setOutcome] = useState<AuditOutcome>("all");
  const query = useQuery<AuditResponse>({
    queryKey: ["/api/admin/custom-gpt-esim/audit", windowSel, outcome],
    queryFn: async () => {
      const params = new URLSearchParams({ window: windowSel, outcome, limit: "100" });
      const response = await fetch(`/api/admin/custom-gpt-esim/audit?${params}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(response.status === 503
          ? "Audit data is temporarily unavailable."
          : "Unable to load Custom GPT eSIM requests.");
      }
      return response.json();
    },
    refetchInterval: POLL_INTERVAL,
    retry: 1,
  });

  const items = query.data?.items ?? [];

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto flex items-center justify-between gap-4 px-4 py-4">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="gap-2" data-testid="button-back-admin">
                <ArrowLeft className="h-4 w-4" />
                Admin
              </Button>
            </Link>
            <div>
              <h1 className="flex items-center gap-2 text-xl font-semibold">
                <FileKey2 className="h-5 w-5 text-cyan-600" />
                Custom GPT eSIM Requests
              </h1>
              <p className="text-xs text-muted-foreground">
                Credential-free delivery monitoring for the Custom GPT Action
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
            data-testid="button-refresh-custom-gpt-esim"
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </header>

      <main className="container mx-auto space-y-6 px-4 py-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent requests</CardTitle>
            <CardDescription>
              Only request time, safe outcome, and duration are shown. Subscriber and eSIM details are intentionally excluded.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="custom-gpt-esim-window" className="text-xs">Time window</Label>
                <Select value={windowSel} onValueChange={(value) => setWindowSel(value as AuditWindow)}>
                  <SelectTrigger id="custom-gpt-esim-window" className="w-[150px]" data-testid="select-custom-gpt-esim-window">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="7d">Last 7 days</SelectItem>
                    <SelectItem value="30d">Last 30 days</SelectItem>
                    <SelectItem value="all">All time</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="custom-gpt-esim-outcome" className="text-xs">Outcome</Label>
                <Select value={outcome} onValueChange={(value) => setOutcome(value as AuditOutcome)}>
                  <SelectTrigger id="custom-gpt-esim-outcome" className="w-[190px]" data-testid="select-custom-gpt-esim-outcome">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All outcomes</SelectItem>
                    <SelectItem value="delivery_requested">Delivery requested</SelectItem>
                    <SelectItem value="ineligible">Invitation required</SelectItem>
                    <SelectItem value="delivery_failed">Delivery failed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <span className="pb-2 text-xs text-muted-foreground">
                Refreshes automatically every {POLL_INTERVAL / 1000}s
              </span>
            </div>

            {query.isError ? (
              <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" role="alert" data-testid="state-custom-gpt-esim-unavailable">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-medium">Audit data is unavailable</p>
                  <p className="text-sm">{(query.error as Error).message}</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={() => query.refetch()}>
                    Try again
                  </Button>
                </div>
              </div>
            ) : query.isLoading ? (
              <div className="space-y-2" data-testid="state-custom-gpt-esim-loading">
                {Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-16 w-full" />)}
              </div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground" data-testid="state-custom-gpt-esim-empty">
                <Clock3 className="mb-2 h-8 w-8 opacity-30" />
                <p className="text-sm">No Custom GPT eSIM requests match these filters.</p>
                <p className="mt-1 text-xs">Try a wider time window or another outcome.</p>
              </div>
            ) : (
              <div className="space-y-2" data-testid="custom-gpt-esim-audit-list">
                {items.map((item) => {
                  const copy = OUTCOME_COPY[item.outcome];
                  const Icon = copy.icon;
                  return (
                    <div key={item.id} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center" data-testid={`custom-gpt-esim-row-${item.id}`}>
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0">
                          <Badge variant="outline" className={copy.className}>{copy.label}</Badge>
                          {item.throttled && (
                            <Badge variant="outline" className="ml-2 border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-900 dark:bg-violet-950/30 dark:text-violet-200">
                              Throttled
                            </Badge>
                          )}
                          <p className="mt-1 text-xs text-muted-foreground">{copy.description}</p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-5 text-xs text-muted-foreground sm:text-right">
                        <span>
                          <span className="block font-medium text-foreground">{formatTimestamp(item.createdAt)}</span>
                          Timestamp
                        </span>
                        <span>
                          <span className="block font-medium text-foreground tabular-nums">{formatDuration(item.durationMs)}</span>
                          Duration
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}