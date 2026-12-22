import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, CreditCard, RefreshCw, Repeat2, Save } from "lucide-react";
import type { AutoReloadPolicyEdit, AutoReloadState, AutoReloadThreshold } from "@shared/auto-reload";
import { AUTO_RELOAD_THRESHOLDS } from "@shared/auto-reload";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  AutoReloadRequestError,
  autoReloadLiveStatusQueryKey,
  autoReloadQueryKey,
  formatReloadAmount,
  optionalReloadLimit,
  requestAutoReload,
  requestAutoReloadLiveStatus,
  type AutoReloadLiveStatus,
} from "@/lib/auto-reload";

const readinessLabels: Record<AutoReloadState["readiness"], string> = {
  disabled: "Disabled",
  ineligible: "Not eligible",
  awaiting_provider_setup: "Awaiting provider setup",
  ready: "Ready",
};
const historyLabels: Record<AutoReloadState["history"][number]["status"], string> = {
  reserved: "Reserved",
  submitted: "Submitted",
  simulated: "Simulated reload",
  pending_reconciliation: "Pending reconciliation",
  failed: "Failed",
  paused: "Paused",
  limit_reached: "Limit reached",
};

function displayDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

/** Personal settings only: no target-user field may choose a different account. */
export function AutoReloadSettings() {
  const actor = useQuery<{ id: string; role?: string; viewAsRole?: string | null }>({ queryKey: ["/api/auth/user"] });
  const queryKey = autoReloadQueryKey(actor.data?.id);
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => requestAutoReload(undefined, signal),
    enabled: !!actor.data?.id && !actor.isError,
    staleTime: 30_000,
    retry: false,
  });
  const liveQueryKey = autoReloadLiveStatusQueryKey(actor.data?.id);
  const liveStatus = useQuery({
    queryKey: liveQueryKey,
    queryFn: ({ signal }) => requestAutoReloadLiveStatus(signal),
    enabled: !!actor.data?.id && !actor.isError,
    staleTime: 15_000,
    refetchInterval: actor.data?.id && !actor.isError ? 15_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const denied = (settings.error instanceof AutoReloadRequestError &&
    [401, 403].includes(settings.error.status)) ||
    (liveStatus.error instanceof AutoReloadRequestError && [401, 403].includes(liveStatus.error.status));
  const authorized = !!actor.data?.id && !actor.isError && !denied;

  if (actor.isLoading || (authorized && (settings.isLoading || liveStatus.isLoading))) {
    return (
      <Card data-testid="card-auto-reload">
        <CardHeader><CardTitle className="text-base">Automatic 1 GB reloads</CardTitle></CardHeader>
        <CardContent><Skeleton className="h-32 w-full" /></CardContent>
      </Card>
    );
  }
  if (!authorized || !settings.data) {
    return (
      <Card data-testid="card-auto-reload">
        <CardHeader><CardTitle className="text-base">Automatic 1 GB reloads</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p role="alert" className="text-sm text-destructive" data-testid="auto-reload-load-error">
            {!authorized ? "Sign in to manage your auto-reload settings." :
              settings.error?.message ?? "Auto-reload settings are unavailable."}
          </p>
          {authorized && <Button variant="outline" size="sm" onClick={() => void settings.refetch()} disabled={settings.isFetching}>Try again</Button>}
        </CardContent>
      </Card>
    );
  }
  return (
    <AutoReloadEditor
      key={actor.data!.id}
      state={settings.data}
      queryKey={queryKey}
      refreshing={settings.isFetching || liveStatus.isFetching}
      requestError={settings.error?.message}
      liveStatus={liveStatus.data}
      liveError={liveStatus.error?.message}
      liveQueryKey={liveQueryKey}
      orderHistoryHref={["owner", "admin", "agent"].includes(actor.data?.viewAsRole ?? actor.data?.role ?? "")
        ? "/admin/orders" : "/me/plans"}
      refetch={async () => {
        const [result] = await Promise.all([settings.refetch(), liveStatus.refetch()]);
        if (result.error) throw result.error;
        return result.data!;
      }}
    />
  );
}

function AutoReloadEditor({ state, queryKey, refreshing, requestError, liveStatus, liveError, liveQueryKey, orderHistoryHref, refetch }: {
  state: AutoReloadState;
  queryKey: ReturnType<typeof autoReloadQueryKey>;
  refreshing: boolean;
  requestError?: string;
  liveStatus?: AutoReloadLiveStatus;
  liveError?: string;
  liveQueryKey: ReturnType<typeof autoReloadLiveStatusQueryKey>;
  orderHistoryHref: string;
  refetch: () => Promise<AutoReloadState>;
}) {
  const client = useQueryClient();
  const { toast } = useToast();
  const id = useId();
  const [draft, setDraft] = useState(state.policy);
  const [countLimit, setCountLimit] = useState(String(state.policy.maxReloads ?? ""));
  const [spendLimit, setSpendLimit] = useState(String(state.policy.maxSpendMinor ?? ""));
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const acceptedVersion = useRef(state.policy.version);
  const liveMode = !!liveStatus?.available && liveStatus.items.some((item) => item.state !== "excluded");
  const preserveNormalPolicy = liveMode || !!liveError;

  const applyPolicy = (next: AutoReloadState) => {
    acceptedVersion.current = next.policy.version;
    setDraft(next.policy);
    setCountLimit(String(next.policy.maxReloads ?? ""));
    setSpendLimit(String(next.policy.maxSpendMinor ?? ""));
    setDirty(false);
    setConflict(false);
    setError(null);
  };
  useEffect(() => {
    // Background refresh may update history, but must never overwrite unsaved edits.
    // The ref also protects an explicit refetch from a delayed effect for its response.
    if (state.policy.version === acceptedVersion.current) return;
    if (!dirty && !conflict) applyPolicy(state);
    else setConflict(true);
  }, [state.policy.version]);

  const save = useMutation({
    mutationFn: (edit: AutoReloadPolicyEdit) => requestAutoReload(edit),
    onSuccess: (next) => {
      client.setQueryData(queryKey, next);
      applyPolicy(next);
      toast({
        title: "Auto-reload settings saved",
        description: liveMode ? "Your saved opt-out is respected by live automation. Customer payment remains mocked."
          : "Mock enrollment does not authorize real charges.",
      });
      if (liveStatus?.available) void client.invalidateQueries({ queryKey: liveQueryKey });
    },
    onError: (failure: Error) => {
      if (failure instanceof AutoReloadRequestError && failure.status === 409) setConflict(true);
      if (failure instanceof AutoReloadRequestError && [401, 403].includes(failure.status)) {
        void client.invalidateQueries({ queryKey });
      }
      setError(failure.message);
    },
  });
  const reloadLatest = async () => {
    try { applyPolicy(await refetch()); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not reload the latest settings."); }
  };
  const change = (patch: Partial<typeof draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    setError(null);
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (conflict || save.isPending) return;
    try {
      const maxReloads = preserveNormalPolicy ? state.policy.maxReloads : optionalReloadLimit(countLimit, "Reload count limit");
      const maxSpendMinor = preserveNormalPolicy ? state.policy.maxSpendMinor : optionalReloadLimit(spendLimit, "Spending limit");
      setError(null);
      save.mutate({
        version: draft.version,
        enabled: draft.enabled,
        thresholdPercent: preserveNormalPolicy ? state.policy.thresholdPercent : draft.thresholdPercent,
        maxReloads,
        maxSpendMinor,
        resetPeriod: preserveNormalPolicy ? state.policy.resetPeriod : draft.resetPeriod,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Check your limits.");
    }
  };

  return (
    <Card data-testid="card-auto-reload">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base flex items-center gap-2"><Repeat2 className="h-4 w-4 text-muted-foreground" /> Automatic 1 GB reloads</CardTitle>
          <Badge variant={state.readiness === "ready" ? "outline" : "secondary"} data-testid="badge-auto-reload-readiness">
            {liveError ? "Live status unavailable" : liveMode ? state.policy.enabled ? "Live test" : "Disabled" : readinessLabels[state.readiness]}
          </Badge>
        </div>
        <CardDescription>{liveMode
          ? "Recurring 1 GB top-ups for eligible lines using your saved threshold and limits, with mock customer payment and real carrier data."
          : "Keep your reload preference separate from usage alerts. Each qualifying crossing can request one fixed 1 GB top-up."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {liveError ? (
          <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive" data-testid="auto-reload-live-error">
            Could not refresh your live automatic top-up status: {liveError} Live activity and carrier delivery are not confirmed by this page.
          </p>
        ) : liveMode ? (
          <LiveReloadStatus status={liveStatus!} enabled={state.policy.enabled} orderHistoryHref={orderHistoryHref} />
        ) : <div className="rounded-md border bg-muted/30 p-3 space-y-1 text-sm" data-testid="auto-reload-readiness">
          {state.blockedReason && <p>{state.blockedReason}</p>}
          {state.readiness === "awaiting_provider_setup" && (
            <p className="text-amber-700 dark:text-amber-400">Automatic carrier writes are blocked until provider setup and depletion/rearm behavior are verified. Enabling the preference does not mean delivery is active.</p>
          )}
          {state.readiness === "disabled" && <p>New automatic requests are off. Already-submitted work is still reconciled.</p>}
          {state.readiness === "ineligible" && <p>Your preference is saved, but this account cannot currently receive automatic reloads.</p>}
          {state.readiness === "ready" && <p>Ready for the configured reload flow. Mock payment approval alone never confirms carrier delivery.</p>}
          <p className="text-xs text-muted-foreground" data-testid="auto-reload-authentication">
            Webhook Basic authentication: {state.receiver?.authenticationConfigured === true ? "Configured" : state.receiver?.authenticationConfigured === false ? "Not configured" : "Status unavailable"}. Provider receipt and automatic purchases remain blocked.
          </p>
          <p className="text-xs text-muted-foreground">Provider contract: {state.providerContract}. Simulated results are not genuine carrier balances.</p>
        </div>}

        {requestError && <p role="alert" className="text-sm text-destructive">Refresh failed: {requestError}. Showing the last saved settings.</p>}
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={save.isPending} className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor={`${id}-enabled`}>Enable auto-reload</Label>
                <p className="text-xs text-muted-foreground mt-1">{preserveNormalPolicy
                  ? "Your saved preference is the live opt-out. Turn off and save to stop new automatic top-ups for your lines."
                  : "Default: on at 20% remaining, with no automatic count or spending cap."}</p>
              </div>
              <Switch id={`${id}-enabled`} checked={draft.enabled} onCheckedChange={(enabled) => change({ enabled })} data-testid="switch-auto-reload-enabled" />
            </div>
            {preserveNormalPolicy ? (
              <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1" data-testid="auto-reload-live-policy">
                {liveMode ? <>
                  <p>Saved remaining threshold: {state.policy.thresholdPercent}% · recurring 1 GB · count limit: {state.policy.maxReloads ?? "No cap"} · spending cap: {state.policy.maxSpendMinor == null ? "No cap" : `${state.policy.maxSpendMinor} minor units`} per {state.policy.resetPeriod}.</p>
                  <p className="text-xs text-muted-foreground">Your saved threshold and limits apply. Duplicate-depletion protection still applies; legitimate repeat depletion cycles may receive another top-up within your limits.</p>
                </> : <p>Live status is unavailable. Threshold and quota controls are hidden until status can be confirmed; your saved values are preserved. You can still save your opt-out.</p>}
              </div>
            ) : <><div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-threshold`}>Remaining-data threshold</Label>
                <Select value={String(draft.thresholdPercent)} onValueChange={(value) => change({ thresholdPercent: Number(value) as AutoReloadThreshold })} disabled={save.isPending}>
                  <SelectTrigger id={`${id}-threshold`} data-testid="select-auto-reload-threshold"><SelectValue /></SelectTrigger>
                  <SelectContent>{AUTO_RELOAD_THRESHOLDS.map((threshold) => <SelectItem key={threshold} value={String(threshold)}>{threshold}% remaining</SelectItem>)}</SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{draft.thresholdPercent}% remaining corresponds to {100 - draft.thresholdPercent}% consumed, not daily usage.</p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">Reload size</p>
                <p className="text-lg font-semibold">{state.policy.reloadGB} GB <span className="text-xs font-normal text-muted-foreground">fixed</span></p>
                <p className="text-xs text-muted-foreground">Duplicate protection and verified recovery always apply, even with no cap.</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-count`}>Reload count limit</Label>
                <Input id={`${id}-count`} type="number" min="1" step="1" inputMode="numeric" value={countLimit} onChange={(event) => { setCountLimit(event.target.value); setDirty(true); setError(null); }} placeholder="No cap" data-testid="input-auto-reload-count" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-spend`}>Spending cap (minor units)</Label>
                <Input id={`${id}-spend`} type="number" min="1" step="1" inputMode="numeric" value={spendLimit} onChange={(event) => { setSpendLimit(event.target.value); setDirty(true); setError(null); }} placeholder="No cap" data-testid="input-auto-reload-spend" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-period`}>Limit reset period</Label>
                <Select value={draft.resetPeriod} onValueChange={(value) => change({ resetPeriod: value as "day" | "month" })} disabled={save.isPending}>
                  <SelectTrigger id={`${id}-period`} data-testid="select-auto-reload-period"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="day">Daily · UTC</SelectItem><SelectItem value="month">Monthly · UTC</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Leave either limit blank for no cap. Minor units are cents for USD: 100 = $1.00. Limits apply only to automatic reloads; manual top-ups remain independent.</p>
            </>}
          </fieldset>
          {(conflict || error) && (
            <div role="alert" className="rounded-md border border-destructive/30 p-3 space-y-2 text-sm" data-testid="auto-reload-save-error">
              {conflict ? (
                <>
                  <p>Your settings changed in another session. Your unsaved edits have not overwritten the newer version.</p>
                  <Button type="button" variant="outline" size="sm" onClick={() => void reloadLatest()} disabled={refreshing} data-testid="button-auto-reload-refetch">Load latest settings & discard my edits</Button>
                </>
              ) : <p className="text-destructive">{error}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!dirty || save.isPending || conflict} data-testid="button-save-auto-reload"><Save className="h-3.5 w-3.5 mr-1.5" />{save.isPending ? "Saving…" : "Save preference"}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void reloadLatest()} disabled={refreshing || save.isPending} data-testid="button-refresh-auto-reload"><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${refreshing ? "animate-spin" : ""}`} />Refresh & reset edits</Button>
          </div>
        </form>

        <section className="rounded-md border p-3 space-y-2" data-testid="auto-reload-funding">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium"><CreditCard className="h-4 w-4 text-muted-foreground" /> Test saved-payment method <Badge variant="secondary">Mock · {state.funding.status}</Badge></div>
          <p className="text-sm">{state.funding.label}</p>
          <p className="text-xs text-muted-foreground">Mock approvals always succeed. No card details are collected, no money is collected, and this is not consent to future real charges. Payment approval and carrier fulfillment are tracked separately.</p>
        </section>

        {!liveMode && !liveError && <section className="grid gap-3 sm:grid-cols-2 text-sm" data-testid="auto-reload-eligibility">
          <div><p className="text-xs text-muted-foreground">Last eligibility check</p><p className="mt-1">{state.lastEligibility ? displayDate(state.lastEligibility) : "Not yet evaluated"}</p></div>
          <div><p className="text-xs text-muted-foreground">Next eligibility</p><p className="mt-1">{state.nextEligibility}</p></div>
          <div className="sm:col-span-2 rounded-md border p-3 text-xs space-y-1" data-testid="auto-reload-limit-usage">
            <p>Current {state.policy.resetPeriod === "day" ? "daily" : "monthly"} period began {displayDate(state.limits.periodStart)} (UTC reset).</p>
            <p>{state.limits.reloadsReserved} automatic reloads reserved{state.policy.maxReloads === null ? " · No count cap" : ` / ${state.policy.maxReloads} cap`}. {formatReloadAmount(state.limits.spendReservedMinor, state.limits.currency)} reserved{state.policy.maxSpendMinor === null ? " · No spending cap" : ` / ${formatReloadAmount(state.policy.maxSpendMinor, state.limits.currency)} cap`}.</p>
            <p className="text-muted-foreground">Pending work keeps its reservation until its outcome is resolved. These are test amounts, not collected revenue.</p>
          </div>
        </section>}

        {!liveMode && !liveError && <section className="space-y-3" data-testid="auto-reload-history">
          <h3 className="text-sm font-medium">Automatic reload history</h3>
          {state.history.length === 0 ? <p className="text-sm text-muted-foreground">No automatic reload attempts yet.</p> : (
            <ul className="space-y-2">
              {state.history.map((attempt) => (
                <li key={attempt.id} className="rounded-md border p-3 text-sm space-y-1" data-testid={`auto-reload-attempt-${attempt.id}`}>
                  <div className="flex flex-wrap justify-between gap-2"><span className="font-medium">+{attempt.reloadGB} GB · {historyLabels[attempt.status]}</span><span className="text-xs text-muted-foreground">{displayDate(attempt.createdAt)}</span></div>
                  <p className="text-xs text-muted-foreground">{formatReloadAmount(attempt.priceMinor, attempt.currency)} snapshot · {attempt.paymentMode} payment · {attempt.carrierMode} carrier</p>
                  {attempt.reason && <p className="text-xs">{attempt.reason}</p>}
                  {attempt.status === "pending_reconciliation" && <p className="text-xs flex items-start gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />Carrier outcome is not confirmed. No replacement reload is authorized.</p>}
                </li>
              ))}
            </ul>
          )}
        </section>}
        <p className="text-xs text-muted-foreground">Manual 10 GB top-ups remain available when auto-reload is off, with explicit confirmation. <Link href="/me/plans" className="underline underline-offset-2" data-testid="link-auto-reload-manual">Manage plans & manual top-ups</Link></p>
      </CardContent>
    </Card>
  );
}

function LiveReloadStatus({ status, enabled, orderHistoryHref }: {
  status: AutoReloadLiveStatus;
  enabled: boolean;
  orderHistoryHref: string;
}) {
  return (
    <section className="rounded-md border bg-muted/30 p-3 space-y-3 text-sm" data-testid="auto-reload-live-status">
      <div className="space-y-1">
        <p>Live test state: <span className="font-medium">{status.state}</span></p>
        {status.reason && <p>{status.reason}</p>}
        {!enabled && <p>Automatic top-ups are disabled by your saved opt-out. Already-submitted work is still reconciled.</p>}
        <p>Real carrier 1 GB plans can incur carrier costs. Customer payment is mocked; no customer money is collected. Eligibility and your opt-out are checked before new purchases.</p>
        <p className="text-xs text-muted-foreground">Mock payment approval or an order reference does not confirm carrier delivery. Blocked, pending and unknown outcomes are not completed top-ups.</p>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-xs">
        {([
          ["Your test lines", "cohortCount"], ["Eligible", "eligibleCount"],
          ["Completed", "completedCount"], ["Pending", "pendingCount"], ["Blocked", "blockedCount"],
        ] as const).map(([label, key]) => (
          <div key={key}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium" data-testid={`auto-reload-live-${key}`}>{status[key]}</dd></div>
        ))}
      </dl>
      <div className="text-xs text-muted-foreground space-y-1">
        <p>Last callback: {status.lastCallbackAt ? displayDate(status.lastCallbackAt) : "Not reported"} · Last evaluation: {status.lastEvaluationAt ? displayDate(status.lastEvaluationAt) : "Not reported"}</p>
        <p>{status.expiresAt ? `Deadline: ${displayDate(status.expiresAt)}` : "Duration: until disabled"} · Status refreshes every 15 seconds.</p>
      </div>
      <div className="space-y-2" data-testid="auto-reload-live-history">
        <h3 className="font-medium">Your live top-up status & order references</h3>
        <ul className="space-y-2">
          {status.items.map((item) => (
            <li key={item.reference} className="rounded-md border p-2 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs">{item.reference}</span>
                <Badge variant="secondary">{item.state}</Badge>
              </div>
              {item.reason && <p className="text-xs">{item.reason}</p>}
              <p className="text-xs text-muted-foreground">Amount: {item.amount ?? "Not reported"} · Currency: {item.currency ?? "Not reported"} · Mock payment / live carrier</p>
              {item.orderId && <p className="text-xs">Order reference: <span className="font-mono">{item.orderId}</span>{" · "}
                <Link href={orderHistoryHref} className="underline underline-offset-2">View your plans & order status</Link>
              </p>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}