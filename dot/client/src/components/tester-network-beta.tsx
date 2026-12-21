import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  FlaskConical,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";

type AuthUser = {
  role: string;
  viewAsRole?: string | null;
};

type BetaOrder = {
  id?: string | null;
  operation?: "suspend" | "resume" | string | null;
  state?: string | null;
  pending?: boolean;
  failureCode?: string | null;
  submittedAt?: string | null;
  updatedAt?: string | null;
};

type TesterNetworkBetaData = {
  beta: {
    eligible: boolean;
    actionsAllowed: boolean;
    allowedOperations: Array<"suspend" | "resume">;
    reason: string | null;
  };
  status: {
    requestedState: Record<string, unknown> | null;
    confirmedState: Record<string, unknown> | null;
    source: {
      name: string;
      freshness: string;
      lastCheckedAt: string | null;
    };
    order: BetaOrder | null;
  };
  services?: Array<{
    name?: string;
    label?: string;
    eligible?: boolean;
    testable?: boolean;
    explanation?: string | null;
    requestedState?: Record<string, unknown> | null;
    confirmedState?: Record<string, unknown> | null;
    source?: { name?: string; freshness?: string; lastCheckedAt?: string | null } | string | null;
    freshness?: string | null;
    checkedAt?: string | null;
    order?: BetaOrder | null;
  }>;
};

type TesterNetworkBetaActionResponse = {
  accepted: boolean;
  pending: boolean;
  replayed: boolean;
  status: TesterNetworkBetaData["status"];
};

const BETA_ENDPOINT = "/api/v1/me/network/beta";
const PENDING_STATES = new Set(["accepted", "queued", "pending", "in_progress", "processing"]);
const SUCCESS_STATES = new Set(["confirmed", "completed", "succeeded", "active"]);
const FAILED_STATES = new Set(["failed", "partial", "cancelled", "rejected"]);

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Not reported";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}: ${displayValue(item)}`)
      .join(", ");
  }
  return String(value).replaceAll("_", " ");
}

function formatTime(value?: string | null): string {
  if (!value) return "Not reported";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not reported" : date.toLocaleString();
}

function createAttemptKey(): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `tester-network-${randomPart}`;
}

function statusClass(status: string): string {
  if (SUCCESS_STATES.has(status)) return "border-emerald-300 bg-emerald-50 text-emerald-800";
  if (FAILED_STATES.has(status)) return "border-red-300 bg-red-50 text-red-800";
  if (PENDING_STATES.has(status)) return "border-amber-300 bg-amber-50 text-amber-800";
  return "border-slate-300 bg-slate-50 text-slate-700";
}

export function TesterNetworkBeta() {
  const { toast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [attemptKey, setAttemptKey] = useState<string | null>(null);
  const [selectedOperation, setSelectedOperation] = useState<"suspend" | "resume" | null>(null);

  const authQuery = useQuery<AuthUser>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });
  const effectiveRole = authQuery.data?.viewAsRole ?? authQuery.data?.role;
  const isTester = effectiveRole === "tester";

  const betaQuery = useQuery<TesterNetworkBetaData>({
    queryKey: [BETA_ENDPOINT],
    enabled: isTester,
    retry: false,
    staleTime: 0,
    refetchInterval: (query) => {
      const data = query.state.data as TesterNetworkBetaData | undefined;
      return data?.status.order?.pending ? 2_000 : false;
    },
  });

  const order = betaQuery.data?.status.order;
  const orderStatus = String(order?.state ?? "").toLowerCase();
  const actionAllowed = betaQuery.data?.beta.actionsAllowed === true;

  const actionMutation = useMutation({
    mutationFn: async ({
      idempotencyKey,
      operation,
    }: {
      idempotencyKey: string;
      operation: "suspend" | "resume";
    }) => {
      const response = await fetch(`${BETA_ENDPOINT}/actions`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          operation,
          confirmation: "CONFIRM_STAGING_NETWORK_ACTION",
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const message = body?.message ?? body?.error ?? response.statusText;
        throw new Error(message || "The beta action could not be requested.");
      }
      return body as TesterNetworkBetaActionResponse;
    },
    onSuccess: async (result) => {
      setConfirmOpen(false);
      await queryClient.invalidateQueries({ queryKey: [BETA_ENDPOINT] });
      const status = String(result.status.order?.state ?? "pending").toLowerCase();
      if (SUCCESS_STATES.has(status)) {
        toast({ title: "Beta action confirmed" });
        setAttemptKey(null);
      } else if (FAILED_STATES.has(status)) {
        toast({
          title: "Beta action failed",
          description: "Review the reported order state before trying again.",
          variant: "destructive",
        });
        setAttemptKey(null);
      } else {
        // HTTP 202 / "accepted" is only an acknowledgement. Poll the read
        // endpoint and do not present it as a successful network change.
        toast({
          title: "Request submitted",
          description: "Waiting for the network to confirm or fail the order.",
        });
      }
    },
    onError: async (error: Error) => {
      // A lost gateway acknowledgement can still leave a durable pending
      // order. Refresh immediately so the UI shows "unknown / reconciling"
      // instead of implying that no request exists.
      await queryClient.invalidateQueries({ queryKey: [BETA_ENDPOINT] });
      toast({
        title: "Beta action unavailable",
        description: `${error.message} Status was refreshed in case the network acknowledgement was delayed.`,
        variant: "destructive",
      });
    },
  });

  const warnings = useMemo(() => {
    const data = betaQuery.data;
    if (!data) return [];
    const items: Array<{ label: string; destructive?: boolean }> = [];
    if (data.beta.reason === "operation_allowlist_empty") {
      items.push({ label: "Unsupported", destructive: true });
    }
    if (data.beta.reason === "source_unhealthy_or_stale") {
      items.push({ label: "Unavailable", destructive: true });
    }
    if (data.status.source.freshness === "stale") items.push({ label: "Stale data" });
    if (data.beta.reason === "rollout_stage_blocked") items.push({ label: "Simulated" });
    // This beta contract is staging-only even while its allowlisted actions
    // are available. Never let an open staging gate imply production access.
    items.push({ label: "Production disabled" });
    return items;
  }, [betaQuery.data]);

  if (!isTester) return null;

  const data = betaQuery.data;
  const requestedState = data?.status.requestedState;
  const confirmedState = data?.status.confirmedState;
  const source = data?.status.source.name;
  const checkedAt = data?.status.source.lastCheckedAt;
  const isPending = order?.pending === true || actionMutation.isPending;
  const contextualService = data?.services?.find((service) => service.eligible && service.testable) ?? data?.services?.[0];

  return (
    <>
      <Card
        className="border-violet-300 bg-violet-50/40 dark:border-violet-900 dark:bg-violet-950/20"
        data-testid="card-tester-network-beta"
      >
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-violet-600 p-2 text-white">
                <FlaskConical className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                  Tester network
                  <Badge className="bg-violet-600 text-white">Beta</Badge>
                </CardTitle>
                <CardDescription className="mt-1 max-w-2xl">
                  Inspect your tester line’s staging network state. Results may be simulated or
                  unavailable and are not proof of a production change.
                </CardDescription>
              </div>
            </div>
            {data && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => betaQuery.refetch()}
                disabled={betaQuery.isFetching}
                aria-label="Refresh tester network beta status"
              >
                <RefreshCw className={`mr-2 h-4 w-4 ${betaQuery.isFetching ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {betaQuery.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading beta status">
              {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="h-16 rounded-lg" />
              ))}
            </div>
          ) : betaQuery.isError ? (
            <div
              className="flex items-start gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900"
              role="alert"
            >
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-medium">Beta status unavailable</p>
                <p className="text-sm">No network state can be verified right now. Try refreshing later.</p>
              </div>
            </div>
          ) : data ? (
            <div className="space-y-4">
              {warnings.length > 0 && (
                <div className="flex flex-wrap gap-2" aria-label="Beta limitations">
                  {warnings.map((warning) => (
                    <Badge
                      key={warning.label}
                      variant="outline"
                      className={
                        warning.destructive
                          ? "border-red-300 bg-red-50 text-red-800"
                          : "border-amber-300 bg-amber-50 text-amber-800"
                      }
                    >
                      <AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />
                      {warning.label}
                    </Badge>
                  ))}
                </div>
              )}

              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {([
                  ["Eligibility", data.beta.eligible ? "Eligible" : data.beta.reason ?? "Not eligible"],
                  [
                    "Testability",
                    data.beta.actionsAllowed
                      ? `Available: ${data.beta.allowedOperations.join(", ")}`
                      : data.beta.reason ?? "Not testable",
                  ],
                  ["Requested state", requestedState],
                  ["Confirmed state", confirmedState],
                  ["Source", source],
                  ["Freshness", data.status.source.freshness],
                  ["Checked time", formatTime(checkedAt)],
                ] as Array<[string, unknown]>).map(([label, value]) => (
                  <div key={String(label)} className="min-w-0 rounded-lg border bg-background/80 p-3">
                    <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {label}
                    </dt>
                    <dd className="mt-1 break-words text-sm font-medium capitalize">
                      {displayValue(value)}
                    </dd>
                  </div>
                ))}
              </dl>

              {contextualService && (
                <section className="rounded-lg border border-violet-200 bg-background/80 p-4 dark:border-violet-900" aria-labelledby="tester-beta-service-title">
                  <h3 id="tester-beta-service-title" className="text-sm font-semibold">
                    {contextualService.label ?? contextualService.name ?? "Eligible tester service"}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {contextualService.explanation ??
                      "This service is shown because it is the first eligible, testable service returned for your tester account."}
                  </p>
                  <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {([
                      ["Eligibility", contextualService.eligible],
                      ["Testability", contextualService.testable],
                      ["Requested state", contextualService.requestedState],
                      ["Confirmed state", contextualService.confirmedState],
                      ["Source", typeof contextualService.source === "string" ? contextualService.source : contextualService.source?.name],
                      ["Freshness", contextualService.freshness ?? (typeof contextualService.source === "object" ? contextualService.source?.freshness : null)],
                      ["Checked time", formatTime(contextualService.checkedAt ?? (typeof contextualService.source === "object" ? contextualService.source?.lastCheckedAt : null))],
                      ["Order", contextualService.order?.state],
                    ] as Array<[string, unknown]>).map(([label, value]) => (
                      <div key={label} className="min-w-0 rounded-md border p-3">
                        <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                        <dd className="mt-1 break-words text-sm font-medium capitalize">{displayValue(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              {order && (
                <div className="rounded-lg border bg-background/80 p-4" aria-live="polite">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">Active / failed order</h3>
                    <Badge variant="outline" className={statusClass(orderStatus)}>
                      {isPending && <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />}
                      {SUCCESS_STATES.has(orderStatus) && (
                        <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />
                      )}
                      {FAILED_STATES.has(orderStatus) && (
                        <XCircle className="mr-1 h-3 w-3" aria-hidden="true" />
                      )}
                      {displayValue(order.state)}
                    </Badge>
                  </div>
                  {order.failureCode && (
                    <p className="mt-2 text-sm text-red-700">{displayValue(order.failureCode)}</p>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Updated {formatTime(order.updatedAt)}
                    {order.id ? ` · Order ${order.id}` : ""}
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">
                  This beta action is allowlisted and reversible. It does not accept a subscriber,
                  brand, environment, or target override.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  {data.beta.allowedOperations.map((operation) => (
                    <Button
                      key={operation}
                      className="sm:shrink-0"
                      variant={operation === "suspend" ? "destructive" : "default"}
                      disabled={!actionAllowed || isPending}
                      onClick={() => {
                        setSelectedOperation(operation);
                        setAttemptKey(createAttemptKey());
                        setConfirmOpen(true);
                      }}
                      data-testid={`button-tester-beta-${operation}`}
                    >
                      {isPending ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Clock3 className="mr-2 h-4 w-4" aria-hidden="true" />
                      )}
                      {isPending ? "Awaiting confirmation" : `${operation === "suspend" ? "Suspend" : "Resume"} tester service`}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open && !actionMutation.isPending) setAttemptKey(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm beta network action</DialogTitle>
            <DialogDescription>
              Request a staging {selectedOperation ?? "network"} action for your own tester line?
              The paired suspend/resume actions are reversible. The request is not complete until
              the network reports a confirmed or failed order.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Beta results can be stale, simulated, unavailable, or disabled in production.
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              disabled={actionMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                attemptKey &&
                selectedOperation &&
                actionMutation.mutate({ idempotencyKey: attemptKey, operation: selectedOperation })
              }
              disabled={!attemptKey || !selectedOperation || actionMutation.isPending}
              data-testid="button-confirm-tester-beta-action"
            >
              {actionMutation.isPending && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Confirm request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}