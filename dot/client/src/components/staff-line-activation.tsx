import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2, ShieldCheck } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type ActivationPlan = {
  id: string; name: string; description?: string | null; price: string | number;
  currency: string; recurrence?: string | null; generalDataAmount?: number | null;
  generalDataUnit?: string | null; voiceType?: string | null; country?: string | null;
  countryCode?: string | null;
};
type ActivationOptions = {
  hasLine: boolean; eligible: boolean; plans: ActivationPlan[]; paymentMode: string;
  paymentLabel: string; environment?: string | null; brandId?: string | null;
  pendingActivation?: {
    orderId?: number | null;
    operation?: "new_number" | "port_in" | null;
    planId?: string | null;
    countryCode?: string | null;
    preferredAreaCode?: string | null;
    carrierStage?: string | null;
    message: string;
    canResume: boolean;
    idempotencyKey?: string | null;
    requiresPortCredentials: boolean;
  } | null;
};
type Props = { userId: string; base: "/api/crm/users" | "/api/agent-crm/users"; onSuccess?: () => void };

function money(value: string | number, currency: string) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return `${currency} ${value}`;
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount); }
  catch { return `${currency} ${amount.toFixed(2)}`; }
}
function newKey() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export function StaffLineActivation({ userId, base, onSuccess }: Props) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState("");
  const [operation, setOperation] = useState<"new_number" | "port_in">("new_number");
  const [countryCode, setCountryCode] = useState("");
  const [areaCode, setAreaCode] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [pin, setPin] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [consent, setConsent] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const optionsQ = useQuery<ActivationOptions>({
    queryKey: [`${base}/${userId}/activation-options`],
    queryFn: async () => (await apiRequest("GET", `${base}/${userId}/activation-options`)).json(),
  });
  const areaCodesQ = useQuery<{
    suggestions?: Array<{ areaCode: string; city?: string; state?: string; distanceKm?: number }>;
    originLabel?: string;
  }>({
    queryKey: [`${base}/${userId}/activation-area-codes`],
    queryFn: async () =>
      (await apiRequest("GET", `${base}/${userId}/activation-area-codes?limit=3`)).json(),
    enabled: open && operation === "new_number" && countryCode === "US",
    retry: false,
  });
  const plans = optionsQ.data?.plans ?? [];
  const selected = useMemo(() => plans.find((p) => p.id === planId), [plans, planId]);
  useEffect(() => {
    if (plans.length && !planId) {
      setPlanId(plans[0].id);
      setCountryCode(plans[0].countryCode || "US");
    }
  }, [plans, planId]);
  const activate = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${base}/${userId}/activate`, {
        idempotencyKey, planId, operation, countryCode: countryCode.trim(),
        ...(areaCode.trim() ? { preferredAreaCode: areaCode.trim() } : {}),
        ...(phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
        ...(operation === "port_in" ? { pin: pin.trim(), accountNumber: accountNumber.trim() || undefined, consentAcknowledged: consent } : {}),
      });
      return res.json();
    },
    onSuccess: (data) => {
      setOpen(false);
      toast({
        title:
          data?.status === "pending"
            ? "Activation pending"
            : data?.status === "failed"
              ? "Activation failed"
              : "Line activated",
        description: data?.message || "Carrier activation was submitted.",
        variant: data?.status === "failed" ? "destructive" : "default",
      });
      queryClient.invalidateQueries({ queryKey: [base, userId] });
      queryClient.invalidateQueries({ queryKey: [`${base}/${userId}/activation-options`] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/users", userId, "payments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/v1/me/payments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders/stats"] });
      onSuccess?.();
    },
    onError: (error: Error) => toast({ title: "Activation failed", description: error.message, variant: "destructive" }),
  });
  const reconcile = useMutation({
    mutationFn: async () => {
      const pendingKey = optionsQ.data?.pendingActivation?.idempotencyKey;
      if (!pendingKey) throw new Error("This pending activation belongs to another staff workflow.");
      const res = await apiRequest("POST", `${base}/${userId}/activate`, {
        idempotencyKey: pendingKey,
        reconcile: true,
      });
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title:
          data?.status === "succeeded"
            ? "Activation completed"
            : data?.status === "failed"
              ? "Activation failed"
              : "Status refreshed",
        description: data?.message || "The carrier status was refreshed.",
        variant: data?.status === "failed" ? "destructive" : "default",
      });
      queryClient.invalidateQueries({ queryKey: [`${base}/${userId}/activation-options`] });
      queryClient.invalidateQueries({ queryKey: [base, userId] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/crm/orders/stats"] });
      onSuccess?.();
    },
    onError: (error: Error) =>
      toast({ title: "Could not refresh activation", description: error.message, variant: "destructive" }),
  });
  const canSubmit = !!selected && !!countryCode.trim() && !!idempotencyKey &&
    (operation === "new_number" || (!!phoneNumber.trim() && !!pin.trim() && consent));

  if (optionsQ.isLoading) return <Card data-testid="activation-loading"><CardContent className="p-4 text-sm text-muted-foreground">Loading activation options…</CardContent></Card>;
  if (optionsQ.isError) return <Card data-testid="activation-error"><CardContent className="p-4 text-sm text-destructive">Activation options are unavailable. Refresh the customer record and try again.</CardContent></Card>;
  if (!optionsQ.data) return null;
  const pending = optionsQ.data.pendingActivation;
  if (optionsQ.data.hasLine && !pending) return null;
  if (!pending && !optionsQ.data.eligible) return <Card data-testid="activation-ineligible"><CardContent className="p-4 text-sm text-muted-foreground">This customer is not eligible for staff-assisted activation.</CardContent></Card>;
  if (!pending && !plans.length) return <Card data-testid="activation-empty"><CardContent className="p-4 text-sm text-muted-foreground">No activation plans are currently available.</CardContent></Card>;

  const begin = () => {
    setIdempotencyKey(newKey());
    setOperation("new_number");
    setPhoneNumber("");
    setPin("");
    setAccountNumber("");
    setConsent(false);
    setOpen(true);
  };
  const resume = () => {
    if (!pending?.canResume || !pending.idempotencyKey || !pending.planId || !pending.operation) return;
    setIdempotencyKey(pending.idempotencyKey);
    setPlanId(pending.planId);
    setOperation(pending.operation);
    setCountryCode(pending.countryCode || "US");
    setAreaCode(pending.preferredAreaCode || "");
    setPhoneNumber("");
    setPin("");
    setAccountNumber("");
    setConsent(false);
    setOpen(true);
  };
  return (
    <Card data-testid="staff-activation">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">
              {pending ? "Activation in progress" : "Activate a line"}
            </CardTitle>
            <CardDescription>
              {pending
                ? pending.message
                : "Review the customer and plan before submitting the carrier action."}
            </CardDescription>
          </div>
          <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400" data-testid="activation-payment-badge">
            Simulated test payment — no money collected
          </Badge>
        </div>
        <div className="text-xs text-muted-foreground">Environment: {optionsQ.data.environment || "—"} · Brand: {optionsQ.data.brandId || "—"} · Payment: {optionsQ.data.paymentLabel || optionsQ.data.paymentMode}</div>
      </CardHeader>
      <CardContent className="space-y-3">
        {pending ? (
          <>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              {pending.orderId && <Badge variant="secondary">Order {pending.orderId}</Badge>}
              {pending.operation && (
                <Badge variant="secondary">
                  {pending.operation === "port_in" ? "Port in" : "New number"}
                </Badge>
              )}
              {pending.carrierStage && (
                <Badge variant="outline">{pending.carrierStage.replace(/_/g, " ")}</Badge>
              )}
            </div>
            {pending.canResume ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => reconcile.mutate()}
                  disabled={reconcile.isPending}
                  data-testid="activation-reconcile"
                >
                  {reconcile.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Check carrier status
                </Button>
                {pending.requiresPortCredentials && (
                  <Button
                    variant="outline"
                    onClick={resume}
                    disabled={!pending.planId}
                    data-testid="activation-resume"
                  >
                    Re-enter port details
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                The staff member who started this activation must resume it.
              </p>
            )}
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {plans.map((plan) => (
                <button key={plan.id} type="button" onClick={() => {
                  setPlanId(plan.id);
                  setCountryCode(plan.countryCode || "US");
                }}
                  className={`rounded-md border p-3 text-left transition-colors ${plan.id === planId ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent"}`}
                  data-testid={`activation-plan-${plan.id}`}>
                  <div className="flex items-start justify-between gap-2"><span className="font-medium">{plan.name}</span><span className="font-semibold">{money(plan.price, plan.currency)}</span></div>
                  {plan.description && <p className="mt-1 text-xs text-muted-foreground">{plan.description}</p>}
                  <p className="mt-2 text-xs text-muted-foreground">{plan.generalDataAmount != null ? `${plan.generalDataAmount} ${plan.generalDataUnit || "GB"} data` : "Data allowance varies"}{plan.voiceType ? ` · ${plan.voiceType} voice` : ""}{plan.recurrence ? ` · ${plan.recurrence}` : ""}</p>
                </button>
              ))}
            </div>
            <Button onClick={begin} data-testid="activation-start">Start activation</Button>
          </>
        )}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="activation-dialog">
          <DialogHeader><DialogTitle>Confirm staff-assisted activation</DialogTitle><DialogDescription>{selected?.name} · {selected ? money(selected.price, selected.currency) : "—"}. This submits an irreversible carrier action; no eSIM credentials are returned here.</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-xs"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" /><span>Simulated test payment — no money collected. Verify the customer, plan, and number details before continuing.</span></div>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={operation === "new_number" ? "default" : "outline"} onClick={() => setOperation("new_number")} data-testid="activation-new-number">New number</Button>
              <Button type="button" variant={operation === "port_in" ? "default" : "outline"} onClick={() => setOperation("port_in")} data-testid="activation-port-in">Port in</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="activation-country">Country code</Label><Input id="activation-country" maxLength={2} value={countryCode} onChange={(e) => setCountryCode(e.target.value.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 2))} data-testid="activation-country" /></div>
              {operation === "new_number" ? <div><Label htmlFor="activation-area">Preferred area code</Label><Input id="activation-area" inputMode="numeric" placeholder="Optional" value={areaCode} maxLength={3} onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, "").slice(0, 3))} data-testid="activation-area" /></div> : <div><Label htmlFor="activation-phone">Number to port</Label><Input id="activation-phone" type="tel" placeholder="+14165550123" value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} data-testid="activation-phone" /></div>}
            </div>
            {operation === "new_number" && countryCode === "US" && (areaCodesQ.data?.suggestions?.length ?? 0) > 0 && (
              <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-testid="activation-area-suggestions">
                <p className="text-xs text-muted-foreground">
                  Nearby area codes{areaCodesQ.data?.originLabel ? ` near ${areaCodesQ.data.originLabel}` : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  {areaCodesQ.data!.suggestions!.map((suggestion) => (
                    <Button
                      key={suggestion.areaCode}
                      type="button"
                      size="sm"
                      variant={areaCode === suggestion.areaCode ? "default" : "outline"}
                      onClick={() => setAreaCode(suggestion.areaCode)}
                      data-testid={`activation-area-suggestion-${suggestion.areaCode}`}
                    >
                      {suggestion.areaCode}{suggestion.city ? ` · ${suggestion.city}` : ""}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {operation === "port_in" && <div className="space-y-3">
              <div><Label htmlFor="activation-pin">Transfer PIN</Label><Input id="activation-pin" value={pin} onChange={(e) => setPin(e.target.value)} data-testid="activation-pin" /></div>
              <div><Label htmlFor="activation-account">Losing-carrier account number <span className="text-muted-foreground">(optional)</span></Label><Input id="activation-account" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} data-testid="activation-account" /></div>
              <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="activation-consent" /><span>I confirm the customer authorized this port and the details are accurate. Porting may be irreversible.</span></label>
            </div>}
          </div>
          <DialogFooter className="gap-2 sm:gap-0"><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={() => activate.mutate()} disabled={!canSubmit || activate.isPending} data-testid="activation-submit">{activate.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}Submit carrier activation</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}