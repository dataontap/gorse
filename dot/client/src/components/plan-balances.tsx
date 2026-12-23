import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw, ShieldCheck, Wifi } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import {
  fetchPlanBalances,
  formatBucketSummary,
  formatDataBalanceKB,
  isPlanBalanceAccessDenied,
  isQueuedPlanStatus,
  isTerminatedPlanStatus,
  planBalanceEndpoint,
  planBalanceQueryKey,
  summarizePlanBucket,
  type PlanBalancesResponse,
} from "@/lib/plan-balances";

type BalanceActor = { id: string; role: string; viewAsRole?: string | null };
type StaffProps = {
  userId: string;
  /** Only pass the expiry from a successfully CPNI-authorized CRM response. */
  cpniExpiresAt?: string;
  onAcknowledge?: () => void;
};

/** `showTotal` puts one "data left" figure above each line's plans, for staff answering a customer. */
export function PlanBalanceLines({ data, requestFailed = false, showTotal = false }: { data: PlanBalancesResponse; requestFailed?: boolean; showTotal?: boolean }) {
  if (data.lines.length === 0) {
    return <p className="text-sm text-muted-foreground">No carrier lines available for this account.</p>;
  }
  return (
    <div className="space-y-4" data-testid="plan-balance-lines">
      {data.lines.map((line, lineIndex) => {
        const stale = line.status === "stale" || requestFailed;
        const unavailable = line.status === "unavailable";
        const updated = line.updatedAt ? new Date(line.updatedAt) : null;
        // Only explicit terminal states belong in history. Unknown and queued
        // states stay visible; individual plan tiles remain separate.
        const indexedPlans = line.plans.map((plan, planIndex) => ({ plan, planIndex }));
        const current = indexedPlans.filter(({ plan }) => !isTerminatedPlanStatus(plan.status));
        const activeOrOther = current.filter(({ plan }) => !isQueuedPlanStatus(plan.status));
        const queued = current.filter(({ plan }) => isQueuedPlanStatus(plan.status));
        const queuedSummary = queued.length > 0 ? summarizePlanBucket(queued.map(({ plan }) => plan)) : null;
        const combinedSummary = queued.length > 0 && activeOrOther.length > 0
          ? summarizePlanBucket(current.map(({ plan }) => plan))
          : null;
        const history = indexedPlans.filter(({ plan }) => isTerminatedPlanStatus(plan.status));
        const historyGroups = new Map<string, typeof indexedPlans>();
        for (const entry of history) {
          const key = entry.plan.planId ? `plan:${entry.plan.planId}` : `instance:${entry.plan.userPlanId}`;
          const group = historyGroups.get(key) ?? [];
          group.push(entry);
          historyGroups.set(key, group);
        }
        const renderPlan = ({ plan, planIndex }: typeof indexedPlans[number]) => (
          <PlanBalanceTile key={plan.userPlanId} plan={plan} planIndex={planIndex} lineIndex={lineIndex} unavailable={unavailable} />
        );
        return (
          <section key={line.lineKey} className="space-y-2" data-testid={`plan-balance-line-${lineIndex}`}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium break-all">Line: {line.lineKey}</span>
              <Badge variant={unavailable || stale ? "secondary" : "outline"}>
                {unavailable ? "Unavailable" : stale ? "Stale" : "Current"}
              </Badge>
              {updated && Number.isFinite(updated.getTime()) && (
                <span className="text-muted-foreground">Updated {updated.toLocaleString()}</span>
              )}
            </div>
            {(unavailable || stale || line.error) && (
              <p className="text-xs text-amber-700 dark:text-amber-400" role={line.error ? "alert" : "status"}>
                {unavailable ? "Remaining data balance unavailable." : stale ? "Showing last known balance; it may be out of date." : ""}
                {line.error ? ` ${line.error}` : ""}
              </p>
            )}
            {showTotal && current.length > 0 && (
              <p className="text-2xl font-semibold tabular-nums" data-testid={`plan-balance-total-${lineIndex}`}>
                {formatBucketSummary(summarizePlanBucket(current.map(({ plan }) => plan)), unavailable)}
                <span className="text-sm font-normal text-muted-foreground"> left{queued.length > 0 ? ", including plans waiting to start" : ""}</span>
              </p>
            )}
            {line.plans.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {unavailable ? "Plan balances are unknown." : "No carrier plans found for this line."}
              </p>
            ) : (
              <>
                {activeOrOther.map(renderPlan)}
                {queuedSummary && (
                  <div className="rounded-md border bg-muted/30 px-3 py-2.5 space-y-1" data-testid={`plan-balance-queued-summary-${lineIndex}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-medium">
                        Queued plans total <span className="text-muted-foreground font-normal">({queuedSummary.planCount})</span>
                      </span>
                      <span className="font-semibold font-mono tabular-nums" data-testid={`plan-balance-queued-total-${lineIndex}`}>
                        {formatBucketSummary(queuedSummary, unavailable)}
                      </span>
                    </div>
                    {combinedSummary && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>Total available (active + queued)</span>
                        <span className="font-medium font-mono tabular-nums text-foreground" data-testid={`plan-balance-combined-total-${lineIndex}`}>
                          {formatBucketSummary(combinedSummary, unavailable)}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {queued.map(renderPlan)}
                {history.length > 0 && (
                  <details className="rounded-md border bg-muted/20" data-testid={`plan-balance-history-${lineIndex}`}>
                    <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2">
                      Terminated plans <span className="text-muted-foreground">({history.length})</span>
                    </summary>
                    <div className="space-y-3 px-3 pb-3">
                      <p className="text-xs text-muted-foreground">Historical allocations only—not available data.</p>
                      {[...historyGroups.entries()].map(([key, entries], groupIndex) => (
                        <details key={key} className="rounded-md border bg-background" data-testid={`plan-balance-history-stack-${lineIndex}-${groupIndex}`}>
                          <summary className="cursor-pointer px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2">
                            {entries[0].plan.displayName || "Carrier plan"} <span className="text-muted-foreground">({entries.length})</span>
                          </summary>
                          <div className="space-y-2 border-l-2 mx-3 mb-3 pl-2">{entries.map(renderPlan)}</div>
                        </details>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function PlanBalanceTile({ plan, planIndex, lineIndex, unavailable }: {
  plan: PlanBalancesResponse["lines"][number]["plans"][number];
  planIndex: number;
  lineIndex: number;
  unavailable: boolean;
}) {
  return (
              <div className="rounded-md border p-3 space-y-2" data-testid={`plan-balance-plan-${lineIndex}-${planIndex}`}>
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <span className="text-sm font-medium">{plan.displayName || "Carrier plan"}</span>
                  {plan.status && <Badge variant="outline" className="text-[10px]">{plan.status.replace(/^USERPLAN_/, "").replace(/_/g, " ")}</Badge>}
                </div>
                <div className="text-[11px] text-muted-foreground break-all space-y-0.5">
                  <div>Plan ID: <span className="font-mono">{plan.planId || "Unknown"}</span></div>
                  <div>User plan ID: <span className="font-mono">{plan.userPlanId}</span></div>
                </div>
                {plan.dataBalances.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Remaining data: Unknown</p>
                ) : plan.dataBalances.map((balance, index) => (
                  <div key={`${balance.labelId ?? "data"}-${index}`} className="flex flex-wrap items-start justify-between gap-2 text-sm" data-testid={`plan-balance-entry-${lineIndex}-${planIndex}-${index}`}>
                    <div className="min-w-0">
                      <div className="text-xs text-muted-foreground break-all">{balance.labelId ? `Data · ${balance.labelId}` : "Data"}</div>
                      <div className="font-semibold">
                        {unavailable ? "Unknown" : balance.unlimited ? "Unlimited" : formatDataBalanceKB(balance.remainingKB)}
                        <span className="font-normal text-muted-foreground"> remaining</span>
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Initial allocation: {unavailable ? "Unknown" : balance.unlimited ? "Unlimited" : formatDataBalanceKB(balance.initialKB)}
                    </div>
                  </div>
                ))}
              </div>
  );
}

export function SubscriberPlanBalances() {
  return <PlanBalancesCard />;
}

export function StaffPlanBalances({ userId, cpniExpiresAt, onAcknowledge }: StaffProps) {
  // Key the consent state by target so navigating between profile records can
  // never carry a prior account's acknowledgement to the next one.
  return <StaffBalanceConsent key={userId} userId={userId} cpniExpiresAt={cpniExpiresAt} onAcknowledge={onAcknowledge} />;
}

function StaffBalanceConsent({ userId, cpniExpiresAt, onAcknowledge }: StaffProps) {
  const actor = useQuery<BalanceActor>({ queryKey: ["/api/auth/user"] });
  const [consent, setConsent] = useState<{ actorId: string; expiresAt: string } | null>(null);
  const [reason, setReason] = useState("");
  const ack = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/agent-crm/users/${encodeURIComponent(userId)}/cpni-ack`, { reason: reason.trim() });
      const body = await response.json();
      if (typeof body.expiresAt !== "string" || !Number.isFinite(Date.parse(body.expiresAt))) {
        throw new Error("CPNI acknowledgement expiry was not returned. Please try again.");
      }
      return { actorId: actor.data!.id, expiresAt: body.expiresAt as string };
    },
    onSuccess: (data) => { setConsent(data); setReason(""); },
  });
  const expiry = cpniExpiresAt ?? (consent?.actorId === actor.data?.id ? consent?.expiresAt : undefined);
  return (
    <PlanBalancesCard
      userId={userId}
      cpniExpiresAt={expiry}
      acknowledgement={onAcknowledge ? (
        <Button size="sm" variant="outline" onClick={onAcknowledge} data-testid="button-balance-cpni-ack">
          <ShieldCheck className="h-4 w-4 mr-1.5" /> Acknowledge CPNI access
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Confirm a legitimate customer-support reason to access protected network information. This acknowledgement is audited and expires after 30 minutes.
          </p>
          <Label htmlFor={`balance-cpni-reason-${userId}`}>Business reason</Label>
          <Textarea id={`balance-cpni-reason-${userId}`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={2} placeholder="e.g. Customer support ticket — checking plan data balance" data-testid="input-balance-cpni-reason" />
          {ack.isError && <p role="alert" className="text-sm text-destructive">{ack.error.message}</p>}
          <Button size="sm" variant="outline" onClick={() => ack.mutate()} disabled={reason.trim().length < 3 || ack.isPending || !actor.data || actor.isError} data-testid="button-balance-cpni-ack">
            <ShieldCheck className="h-4 w-4 mr-1.5" /> {ack.isPending ? "Acknowledging…" : "Acknowledge & view balances"}
          </Button>
        </div>
      )}
    />
  );
}

function PlanBalancesCard({ userId, cpniExpiresAt, acknowledgement }: { userId?: string; cpniExpiresAt?: string; acknowledgement?: React.ReactNode }) {
  const client = useQueryClient();
  const actor = useQuery<BalanceActor>({ queryKey: ["/api/auth/user"] });
  const actorRole = actor.data ? `${actor.data.role}:${actor.data.viewAsRole ?? actor.data.role}` : undefined;
  const roleAllowed = !userId || ["agent", "admin", "owner"].includes(actor.data?.role ?? "");
  const [now, setNow] = useState(Date.now);
  const expiresAt = cpniExpiresAt ? Date.parse(cpniExpiresAt) : NaN;
  // Gate rendering as well as requests when the acknowledgement expires,
  // even with previously cached data or without another user interaction.
  useEffect(() => {
    setNow(Date.now());
    if (!Number.isFinite(expiresAt)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const cpniAllowed = !userId || (Number.isFinite(expiresAt) && now < expiresAt && Date.now() < expiresAt);
  const authorized = !!actor.data?.id && !actor.isError && roleAllowed && cpniAllowed;
  const endpoint = planBalanceEndpoint(userId);
  const queryKey = planBalanceQueryKey(actor.data?.id, actorRole, userId);
  const balances = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchPlanBalances(endpoint, false, signal),
    enabled: authorized,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
  });
  const denied = isPlanBalanceAccessDenied(balances.error);
  const needsAck = !!userId && (!cpniAllowed || (balances.error as { status?: number } | null)?.status === 428);
  const showData = authorized && !denied && !!balances.data;
  const refresh = () => {
    // fetchQuery uses the same identity and in-flight promise across surfaces.
    // A rejected request is surfaced below; do not turn it into a zero balance.
    void client.fetchQuery({
      queryKey,
      queryFn: ({ signal }) => fetchPlanBalances(endpoint, true, signal),
      staleTime: 0,
      retry: false,
    }).catch(() => { /* Query error is rendered by this card. */ });
  };
  // A new CPNI acknowledgement must revalidate a previously denied cache.
  useEffect(() => {
    if (authorized && (balances.error as { status?: number } | null)?.status === 428) {
      void balances.refetch();
    }
  }, [cpniExpiresAt, authorized]);

  return (
    <Card data-testid="card-plan-balances">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2"><Wifi className="h-4 w-4 text-muted-foreground" /> Remaining plan data</CardTitle>
          {authorized && !denied && (
            <Button size="sm" variant="outline" onClick={refresh} disabled={balances.isFetching} data-testid="button-refresh-plan-balances">
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${balances.isFetching ? "animate-spin" : ""}`} /> Refresh
            </Button>
          )}
        </div>
        <CardDescription className="text-xs">
          Carrier balance for each plan, not daily consumption or wallet funds. 1 GB = 1,048,576 KB.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {actor.isLoading ? <Skeleton className="h-12 w-full" /> : actor.isError || !actor.data ? (
          <p role="alert" className="text-sm text-muted-foreground">Sign in to view data balances.</p>
        ) : !roleAllowed ? (
          <p role="alert" className="text-sm text-destructive">You do not have permission to view these data balances.</p>
        ) : needsAck ? (
          <div className="space-y-3" data-testid="plan-balance-cpni-required">
            <p className="text-sm text-muted-foreground flex items-center gap-2"><ShieldCheck className="h-4 w-4 shrink-0" /> CPNI acknowledgement required to view plan balances.</p>
            {acknowledgement}
          </div>
        ) : balances.isLoading ? <Skeleton className="h-16 w-full" /> : (
          <>
            {balances.isError && (
              <p role="alert" className="text-sm text-amber-700 dark:text-amber-400" data-testid="plan-balance-request-error">
                <AlertTriangle className="h-3.5 w-3.5 inline mr-1" />
                {balances.error.message}{showData ? " Showing last known balances; they may be out of date." : ""}
              </p>
            )}
            {showData && <PlanBalanceLines data={balances.data!} requestFailed={balances.isError} showTotal={!!userId} />}
            {!balances.isError && !showData && <p className="text-sm text-muted-foreground">Data balances are unknown.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}