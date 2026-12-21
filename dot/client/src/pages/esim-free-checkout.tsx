import { useEffect } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import {
  ArrowLeft, ArrowRight, CheckCircle2, Clock3, CreditCard, Loader2,
  LockKeyhole, ShieldCheck, Smartphone, TriangleAlert,
} from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

type CheckoutStatus =
  | "draft" | "quoted" | "awaiting_identity" | "awaiting_confirmation"
  | "confirmed" | "subscription_creating" | "line_provisioning"
  | "esim_ready" | "completed" | "failed" | "cancelled";

interface Checkout {
  id: string;
  apiVersion: string;
  status: CheckoutStatus;
  quote: {
    subtotalCents: 0;
    taxCents: 0;
    totalCents: 0;
    currency: string;
    paymentRequired: false;
  };
  failure: { code: string; message: string } | null;
  subscriptionId: number | null;
  lineId: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

const API = "/api/external/v1/free-esim";
const labels: Record<CheckoutStatus, string> = {
  draft: "Session created",
  quoted: "Quote ready",
  awaiting_identity: "Identity pending",
  awaiting_confirmation: "Ready to confirm",
  confirmed: "Confirmed",
  subscription_creating: "Creating subscription",
  line_provisioning: "Provisioning line",
  esim_ready: "eSIM ready",
  completed: "Checkout complete",
  failed: "Checkout failed",
  cancelled: "Checkout cancelled",
};
const progressStatuses: CheckoutStatus[] = [
  "confirmed", "subscription_creating", "line_provisioning", "esim_ready",
];

function idempotencyKey(prefix: string, id: string) {
  return `${prefix}-${id}`;
}

async function jsonRequest(method: string, url: string, body?: unknown, key?: string) {
  const response = await fetch(url, {
    method,
    credentials: "include",
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || data?.message || `Request failed (${response.status})`);
  }
  return data;
}

export default function EsimFreeCheckout() {
  const { sessionId } = useParams<{ sessionId?: string }>();
  // Wouter's location value omits the search string in this app. Read it from
  // the browser so opaque resume links survive the protected-route handoff.
  const resumeToken = new URLSearchParams(window.location.search).get("resume");
  const { toast } = useToast();
  const queryKey = [API, "checkout-session", sessionId || resumeToken || "missing"];

  const checkoutQuery = useQuery<{ checkout: Checkout }>({
    queryKey,
    enabled: !!sessionId || !!resumeToken,
    queryFn: () => sessionId
      ? jsonRequest("GET", `${API}/checkouts/${encodeURIComponent(sessionId)}`)
      : jsonRequest("POST", `${API}/resume`, { resumeToken }),
    staleTime: 0,
  });
  const checkout = checkoutQuery.data?.checkout;

  const confirm = useMutation({
    mutationFn: () => jsonRequest(
      "POST",
      `${API}/checkouts/${checkout!.id}/actions`,
      { action: "confirm" },
      idempotencyKey("web-confirm", checkout!.id),
    ) as Promise<{ checkout: Checkout }>,
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
    onError: (error: Error) =>
      toast({ title: "Could not confirm checkout", description: error.message, variant: "destructive" }),
  });

  const progress = useMutation({
    mutationFn: () => jsonRequest(
      "POST",
      `${API}/checkouts/${checkout!.id}/progress`,
      { mode: "simulate" },
      idempotencyKey(`web-progress-${checkout!.status}`, checkout!.id),
    ) as Promise<{ checkout: Checkout }>,
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
    onError: (error: Error) =>
      toast({ title: "Provisioning paused", description: error.message, variant: "destructive" }),
  });

  const prepare = useMutation({
    mutationFn: async () => {
      const actions: Partial<Record<CheckoutStatus, string>> = {
        draft: "quote",
        quoted: "submit_identity",
        awaiting_identity: "verify_current_identity",
      };
      const action = actions[checkout!.status];
      return jsonRequest(
        "POST",
        `${API}/checkouts/${checkout!.id}/actions`,
        { action },
        idempotencyKey(`web-${action}`, checkout!.id),
      ) as Promise<{ checkout: Checkout }>;
    },
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
    onError: (error: Error) =>
      toast({ title: "Checkout preparation paused", description: error.message, variant: "destructive" }),
  });

  // Internal handoffs may arrive at any pre-confirmation state. Prepare the
  // fixed $0 quote without asking the user for identity or payment fields.
  useEffect(() => {
    if (!checkout || !["draft", "quoted", "awaiting_identity"].includes(checkout.status) || prepare.isPending) return;
    const timer = window.setTimeout(() => prepare.mutate(), 500);
    return () => window.clearTimeout(timer);
  }, [checkout?.status, prepare.isPending]);

  // The internal pilot advances visibly through its safe simulated lifecycle.
  useEffect(() => {
    if (!checkout || !progressStatuses.includes(checkout.status) || progress.isPending) return;
    const timer = window.setTimeout(() => progress.mutate(), 900);
    return () => window.clearTimeout(timer);
  }, [checkout?.status, progress.isPending]);

  const installation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `${API}/checkouts/${checkout!.id}/installation`, {});
      return (await response.json()) as { destination: string };
    },
    onSuccess: ({ destination }) => window.location.assign(destination),
    onError: (error: Error) =>
      toast({ title: "Installation is not available", description: error.message, variant: "destructive" }),
  });

  const total = checkout ? (checkout.quote.totalCents / 100).toFixed(2) : "0.00";
  const terminalError = checkout?.status === "failed" || checkout?.status === "cancelled";
  const simulationComplete =
    checkout?.status === "completed" &&
    checkout.subscriptionId == null &&
    checkout.lineId == null;

  return (
    <SubscriberLayout>
      <div className="mx-auto max-w-3xl space-y-6" data-testid="page-esim-free-checkout">
        <div>
          <Link to="/me/plans">
            <Button variant="ghost" size="sm" className="-ml-3 mb-3" data-testid="button-back-to-plans">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> Back to plans
            </Button>
          </Link>
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-primary/10 p-3 text-primary"><Smartphone className="h-6 w-6" /></div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl" data-testid="heading-free-checkout">
                Internal eSIM checkout
              </h1>
              <p className="mt-1 text-muted-foreground">Short-lived authenticated checkout hosted by gorse.dotmobile.app.</p>
            </div>
          </div>
        </div>

        {checkoutQuery.isLoading ? (
          <Card data-testid="checkout-loading"><CardContent className="space-y-4 p-6">
            <Skeleton className="h-7 w-48" /><Skeleton className="h-20 w-full" /><Skeleton className="h-10 w-full" />
          </CardContent></Card>
        ) : checkoutQuery.isError || !checkout ? (
          <Alert variant="destructive" data-testid="alert-checkout-error">
            <TriangleAlert className="h-4 w-4" />
            <AlertTitle>Checkout session unavailable</AlertTitle>
            <AlertDescription>
              {checkoutQuery.error instanceof Error ? checkoutQuery.error.message : "This checkout link is invalid or expired."}
            </AlertDescription>
          </Alert>
        ) : (
          <Card data-testid="card-free-checkout-summary">
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div><CardTitle>Free internal test</CardTitle><CardDescription className="mt-1">Internal eSIM provisioning test</CardDescription></div>
                <Badge variant={terminalError ? "destructive" : checkout.status === "completed" ? "default" : "secondary"} data-testid="badge-checkout-status">
                  {checkout.status === "completed" ? <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> : <Clock3 className="mr-1 h-3.5 w-3.5" />}
                  {labels[checkout.status]}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="rounded-lg border bg-muted/30 p-4">
                <div className="flex items-end justify-between gap-4">
                  <span className="font-medium">Total due</span>
                  <span className="text-4xl font-bold tracking-tight" data-testid="text-checkout-total">${total}</span>
                </div>
                <div className="mt-3 flex items-center gap-2 border-t pt-3 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="h-4 w-4" /> No real charge will be made
                </div>
              </div>

              <div className="rounded-lg border border-dashed p-4" data-testid="visual-test-card">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3"><CreditCard className="h-5 w-5 text-muted-foreground" />
                    <div><div className="text-sm font-medium">Test card</div><div className="font-mono text-sm text-muted-foreground">•••• 4242</div></div>
                  </div>
                  <Badge variant="outline">Visual only</Badge>
                </div>
              </div>

              <Alert data-testid="alert-no-payment-data">
                <LockKeyhole className="h-4 w-4" />
                <AlertTitle>No payment information needed</AlertTitle>
                <AlertDescription>This page has no card fields. No payment information is collected or stored.</AlertDescription>
              </Alert>

              {checkout.failure && (
                <Alert variant="destructive" data-testid="alert-checkout-failure">
                  <TriangleAlert className="h-4 w-4" /><AlertTitle>Checkout could not finish</AlertTitle>
                  <AlertDescription>{checkout.failure.message}</AlertDescription>
                </Alert>
              )}

              {checkout.status === "awaiting_confirmation" ? (
                <Button size="lg" className="w-full" onClick={() => confirm.mutate()} disabled={confirm.isPending} data-testid="button-confirm-free-checkout">
                  {confirm.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Confirm free checkout — $0.00
                </Button>
              ) : checkout.status === "completed" ? (
                <div className="space-y-3 rounded-lg border border-emerald-500/40 bg-emerald-50/50 p-4 dark:bg-emerald-950/20">
                  <div className="flex items-center gap-2 font-semibold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="h-5 w-5" />
                    {simulationComplete ? "Simulation complete" : "Free checkout confirmed"}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {simulationComplete
                      ? "The test lifecycle completed. No real eSIM was issued."
                      : "Continue through this secure authenticated action to reveal your eSIM installation details."}
                  </p>
                  <Button onClick={() => installation.mutate()} disabled={installation.isPending} data-testid="button-open-esim-installation">
                    {installation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    {simulationComplete ? "Return to dashboard" : "Continue to eSIM installation"}
                    {!installation.isPending && <ArrowRight className="ml-2 h-4 w-4" />}
                  </Button>
                </div>
              ) : !terminalError ? (
                <div className="flex items-center gap-3 rounded-lg border p-4 text-sm" data-testid="checkout-lifecycle-progress">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  <div><div className="font-medium">{labels[checkout.status]}</div><div className="text-muted-foreground">Your checkout status will update here.</div></div>
                </div>
              ) : null}

              <p className="text-center text-xs text-muted-foreground" data-testid="text-checkout-session">
                Session {checkout.id.slice(0, 8)} · API {checkout.apiVersion} · Expires {new Date(checkout.expiresAt).toLocaleString()}
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </SubscriberLayout>
  );
}