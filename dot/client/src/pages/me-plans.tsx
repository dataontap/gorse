import { isDefaultTemplate, GLOBAL_PAYG_ID, hasLongPaygValidity } from "@shared/global-templates";
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Smartphone, ArrowRight, PauseCircle, PlayCircle, XCircle, Repeat, QrCode, Loader2, Wifi, Download, Copy, Check, Sparkles, RefreshCw, History, ArrowLeftRight, SlidersHorizontal, AlertCircle, Phone, CreditCard, MapPin, Layers3, Clock3, ChevronDown } from "lucide-react";
import { isValidCurp, normalizeCurp, CURP_FORMAT_MESSAGE } from "@shared/curp";
import { Link } from "wouter";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/components/LanguageProvider";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { MetricInfo } from "@/components/metric-info";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";
import { CheckinCard } from "@/components/CheckinCard";
import { NpsPrompt } from "@/components/FeedbackPrompts";
import { EsimPhoneSettings } from "@/components/EsimPhoneSettings";
import { ManualTopUp } from "@/components/ManualTopUp";
import { PortalCheckoutButton } from "@/components/PortalCheckoutButton";
import {
  FulfillmentStatus,
  isFulfillmentPending,
  type FulfillmentOrderStatus,
} from "@/components/fulfillment-status";
import { buildSubscriptionStacks, formatDataTotal, dataAmountMb } from "@/lib/subscription-stacks";
import type { UserSubscription, Plan } from "@shared/schema";

type EnrichedSub = UserSubscription & {
  effectiveExpiresAt?: string | null;
  planName: string | null;
  planPrice: string | null;
  planCurrency: string | null;
  generalDataAmount: number | null;
  generalDataUnit: string | null;
};

type UsageRemaining = {
  data: { used: number; limit: number; remaining: number; unit: string; unlimited: boolean };
};

// Task #667: shape of GET /api/me/line as consumed by the SIM section. The
// line (phone number, ICCID, eSIM) belongs to the user, independent of any
// plan subscription.
type LineView = {
  hasLine: boolean;
  line?: {
    lineId?: string | null;
    phoneNumber?: string | null;
    iccid?: string | null;
    status?: string | null;
  } | null;
};

function formatCurrency(amount: string | number | null | undefined, currency = "USD", locale = "en") {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = typeof amount === "string" ? parseFloat(amount) : amount;
  if (Number.isNaN(n)) return "—";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

// Task #689: human-readable subscription validity ("Valid until <date> · N
// days left" or "Expired <date>") from the expires_at stamp set on activation.
function describeValidity(
  expiresAt: string | Date | null | undefined,
  language: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): { text: string; expired: boolean } | null {
  if (!expiresAt) return null;
  const exp = new Date(expiresAt);
  if (Number.isNaN(exp.getTime())) return null;
  const locale = language === "en" ? undefined : language;
  const dateStr = exp.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  const msLeft = exp.getTime() - Date.now();
  if (msLeft <= 0) {
    return { text: t("subscriber.plans.expiredOn", { date: dateStr }), expired: true };
  }
  const daysLeft = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  return {
    text: `${t("subscriber.plans.validUntil", { date: dateStr })} · ${t("subscriber.plans.daysLeft", { count: daysLeft })}`,
    expired: false,
  };
}

function ActiveAllocationUsage({ subscriptionId }: { subscriptionId: number }) {
  const { t } = useLanguage();
  const summaryQuery = useQuery<{ totalRecords: number }>({
    queryKey: ["/api/v1/me/usage", subscriptionId],
  });
  const remainingQuery = useQuery<UsageRemaining>({
    queryKey: ["/api/v1/me/usage", subscriptionId, "remaining"],
    enabled: (summaryQuery.data?.totalRecords ?? 0) > 0,
  });
  const usage = remainingQuery.data?.data;
  if (!usage || (summaryQuery.data?.totalRecords ?? 0) === 0) return null;
  return (
    <div className="text-xs text-muted-foreground mt-1" data-testid={`text-stack-usage-${subscriptionId}`}>
      {usage.unlimited
        ? t("subscriber.plans.usageUsed", { used: usage.used.toFixed(2), unit: usage.unit })
        : t("subscriber.plans.usageUsedRemaining", {
            used: usage.used.toFixed(2),
            remaining: usage.remaining.toFixed(2),
            unit: usage.unit,
          })}
    </div>
  );
}

function PlanCard({ plan, onSelect, currentPlanId, disabled, subscribed }: {
  plan: Plan;
  onSelect: (plan: Plan) => void;
  currentPlanId?: string | null;
  disabled?: boolean;
  subscribed?: boolean;
}) {
  const { t, language } = useLanguage();
  const isCurrent = currentPlanId === plan.id;
  const isSubscribed = subscribed && !isCurrent;
  return (
    <Card
      className={isCurrent ? "border-primary" : ""}
      data-testid={`card-plan-${plan.id}`}
    >
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">{plan.name}</CardTitle>
            {plan.description && (
              <CardDescription className="line-clamp-2 mt-1">{plan.id === GLOBAL_PAYG_ID && plan.generalDataAmount === 10 ? t("subscriber.plans.paygValidity") : plan.description}</CardDescription>
            )}
          </div>
          {isCurrent && <Badge data-testid={`badge-current-plan-${plan.id}`}>{t("subscriber.plans.current")}</Badge>}
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-3xl font-bold mb-2" data-testid={`text-plan-price-${plan.id}`}>
          {formatCurrency(plan.price, plan.currency || "USD", language)}
        </div>
        <ul className="text-sm text-muted-foreground space-y-1 mb-4">
          {plan.generalDataAmount !== null && (
            <li>
              {plan.generalDataAmount} {plan.generalDataUnit || "GB"} {t("subscriber.usage.data").toLowerCase()}
            </li>
          )}
          {(plan.voiceType === "Unlimited" || plan.markVoiceUnlimited) && (
            <li>{t("subscriber.plans.unlimitedVoice")}</li>
          )}
          {plan.voiceMinutes && (
            <li>{plan.voiceMinutes} {t("subscriber.usage.voice").toLowerCase()} {t("subscriber.plans.minutes")}</li>
          )}
          {plan.country && plan.country.length > 0 && (
            <li>{t("subscriber.plans.countries")}: {plan.country.join(", ")}</li>
          )}
        </ul>
        <Button
          className="w-full"
          variant={isCurrent ? "secondary" : "default"}
          onClick={() => onSelect(plan)}
          disabled={isCurrent || isSubscribed || disabled}
          data-testid={`button-select-plan-${plan.id}`}
        >
          {isCurrent
            ? t("subscriber.plans.current")
            : isSubscribed
              ? t("subscriber.plans.subscribedLabel")
              : t("subscriber.plans.choosePlan")}
        </Button>
        <PortalCheckoutButton plan={plan} disabled={isCurrent || isSubscribed || disabled} />
      </CardContent>
    </Card>
  );
}

interface EsimPayload {
  subscriptionId: number | null;
  requested: boolean;
  iccid?: string | null;
  msisdn?: string | null;
  activationCode?: string;
  smdpAddress?: string;
  matchingId?: string;
  universalLink?: string;
  qrCodeDataUrl?: string | null;
  status?: string;
  homeCountry?: string | null;
  requiresCurp?: boolean;
  curpOnFile?: boolean;
  // Task #728: the line's activation code is known-dead (post-swap ICCID
  // changed but the carrier kept the old code). Credentials are withheld.
  simCredentialFault?: boolean;
  // Task #738: whether these details were just re-verified live against the
  // carrier. "failed"/"timeout" → shown from the local copy, may be outdated.
  liveSync?: "refreshed" | "skipped" | "failed" | "timeout";
}

function SimSwapDialog({ open, onOpenChange, mutation, subscriptionId, sub }: { open: boolean; onOpenChange: (v: boolean) => void; mutation: any; subscriptionId: number | null; sub: EnrichedSub | null }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [newSimType, setNewSimType] = useState<"PHYSICAL" | "EMBEDDED">("EMBEDDED");
  const [newIccid, setNewIccid] = useState("");
  const [imei, setImei] = useState("");

  // Reset form when dialog closes
  useEffect(() => {
    if (!open) {
      setNewSimType("EMBEDDED");
      setNewIccid("");
      setImei("");
    }
  }, [open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (newSimType === "PHYSICAL" && !newIccid.trim()) {
      toast({ title: t("subscriber.line.simSwapIccidRequired"), variant: "destructive" });
      return;
    }
    // Task #668: subscriptionId is optional — with zero subscriptions the
    // server resolves the caller's line directly.
    mutation.mutate({
      ...(subscriptionId !== null ? { subscriptionId } : {}),
      newSimType,
      ...(newSimType === "PHYSICAL" ? { newIccid: newIccid.trim() } : {}),
      ...(imei.trim() ? { imei: imei.trim() } : {}),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="dialog-sim-swap">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5" />
            {t("subscriber.line.simSwapTitle")}
          </DialogTitle>
          <DialogDescription>
            {sub ? `${sub.planName ?? t("subscriber.plans.plan")}${sub.msisdn ? ` · ${sub.msisdn}` : ""}` : t("subscriber.line.simSwapSubtitle")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label>{t("subscriber.line.simSwapTypeLabel")}</Label>
            <Select value={newSimType} onValueChange={(v) => setNewSimType(v as "PHYSICAL" | "EMBEDDED")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="EMBEDDED">{t("subscriber.line.simSwapTypeEmbedded")}</SelectItem>
                <SelectItem value="PHYSICAL">{t("subscriber.line.simSwapTypePhysical")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {newSimType === "PHYSICAL" && (
            <div className="space-y-2">
              <Label htmlFor="sim-swap-iccid">{t("subscriber.line.simSwapIccid")}</Label>
              <Input
                id="sim-swap-iccid"
                value={newIccid}
                onChange={(e) => setNewIccid(e.target.value)}
                placeholder={t("subscriber.line.simSwapIccidPlaceholder")}
                disabled={mutation.isPending}
                data-testid="input-sim-swap-iccid"
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="sim-swap-imei">{t("subscriber.line.simSwapImei")}</Label>
            <Input
              id="sim-swap-imei"
              value={imei}
              onChange={(e) => setImei(e.target.value)}
              placeholder={t("subscriber.line.simSwapImeiPlaceholder")}
              disabled={mutation.isPending}
              data-testid="input-sim-swap-imei"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <CreditCard className="h-4 w-4 mr-2" />
              )}
              {t("subscriber.line.simSwapSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NumberChangeDialog({ open, onOpenChange, mutation, subscriptionId, sub }: { open: boolean; onOpenChange: (v: boolean) => void; mutation: any; subscriptionId: number | null; sub: EnrichedSub | null }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [phoneNumber, setPhoneNumber] = useState("");
  const [preferredAreaCode, setPreferredAreaCode] = useState("");

  // Reset form when dialog closes
  useEffect(() => {
    if (!open) {
      setPhoneNumber("");
      setPreferredAreaCode("");
    }
  }, [open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneNumber.trim() && !preferredAreaCode.trim()) {
      toast({ title: t("subscriber.line.numberChangeRequired"), variant: "destructive" });
      return;
    }
    // Task #668: subscriptionId is optional — with zero subscriptions the
    // server resolves the caller's line directly.
    mutation.mutate({
      ...(subscriptionId !== null ? { subscriptionId } : {}),
      ...(phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
      ...(preferredAreaCode.trim() ? { preferredAreaCode: preferredAreaCode.trim() } : {}),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="dialog-number-change">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Phone className="h-5 w-5" />
            {t("subscriber.line.numberChangeTitle")}
          </DialogTitle>
          <DialogDescription>
            {sub ? `${sub.planName ?? t("subscriber.plans.plan")}${sub.msisdn ? ` · ${sub.msisdn}` : ""}` : t("subscriber.line.numberChangeSubtitle")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="number-change-phone">{t("subscriber.line.numberChangePhone")}</Label>
            <Input
              id="number-change-phone"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder={t("subscriber.line.numberChangePhonePlaceholder")}
              disabled={mutation.isPending}
              data-testid="input-number-change-phone"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="number-change-area">{t("subscriber.line.numberChangeAreaCode")}</Label>
            <Input
              id="number-change-area"
              value={preferredAreaCode}
              onChange={(e) => setPreferredAreaCode(e.target.value)}
              maxLength={3}
              placeholder={t("subscriber.line.numberChangeAreaCodePlaceholder")}
              disabled={mutation.isPending}
              data-testid="input-number-change-area"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Phone className="h-4 w-4 mr-2" />
              )}
              {t("subscriber.line.numberChangeSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EsimDialog({ subscriptionId, open, onOpenChange }: { subscriptionId: number | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [curp, setCurp] = useState("");
  // Task #668: line-scoped mode — a user can hold a line with zero
  // subscriptions. With no subscriptionId the dialog reads the line-scoped
  // activation endpoint instead, so the eSIM QR reveal never needs a plan.
  const esimQueryKey =
    subscriptionId !== null
      ? ["/api/v1/me/subscriptions", subscriptionId, "esim-activation"]
      : ["/api/v1/me/line/esim-activation"];
  const { data, isLoading } = useQuery<EsimPayload>({
    queryKey: esimQueryKey,
    enabled: open,
  });

  // Task #738: explicit "check again" — force a live re-fetch of the eSIM
  // details from the carrier (bypasses the server-side throttle) and swap the
  // fresh payload into the query cache.
  const refreshMutation = useMutation({
    mutationFn: async () => {
      const path =
        subscriptionId !== null
          ? `/api/v1/me/subscriptions/${subscriptionId}/esim-activation`
          : `/api/v1/me/line/esim-activation`;
      const res = await apiRequest("GET", `${path}?refresh=1`);
      return (await res.json()) as EsimPayload;
    },
    onSuccess: (fresh) => {
      queryClient.setQueryData(esimQueryKey, fresh);
      if (fresh.liveSync === "refreshed") {
        toast({ title: t("subscriber.esim.refreshed") });
      }
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const requiresCurp = !!data?.requiresCurp;
  const curpValid = isValidCurp(normalizeCurp(curp));

  const requestMutation = useMutation({
    mutationFn: async () =>
      apiRequest("POST", `/api/v1/me/esim/request`, {
        ...(subscriptionId !== null ? { subscriptionId } : {}),
        ...(requiresCurp ? { curp: normalizeCurp(curp) } : {}),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: esimQueryKey });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  // Self-serve resend (Task #364): re-fetches the LPA + QR from Dot via the
  // shared agent-action path, scoped to the caller, and refreshes the dialog.
  const resendMutation = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/v1/me/oxio/resend-esim`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: esimQueryKey });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
      toast({ title: t("subscriber.esim.resent") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const handleCopy = async () => {
    if (!data?.activationCode) return;
    try {
      await navigator.clipboard.writeText(data.activationCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    }
  };

  const handleDownload = () => {
    if (!data?.qrCodeDataUrl) return;
    const a = document.createElement("a");
    a.href = data.qrCodeDataUrl;
    a.download = `esim-qr-${data.iccid || data.subscriptionId}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const qrSrc = data?.qrCodeDataUrl || null;
  const showDetails = !!data?.requested;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg grid-cols-[minmax(0,1fr)] max-h-[90dvh] overflow-y-auto" data-testid="dialog-esim">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5" />
            {t("subscriber.esim.title")}
          </DialogTitle>
          <DialogDescription>{t("subscriber.esim.subtitle")}</DialogDescription>
        </DialogHeader>
        {isLoading || !data ? (
          <div className="flex justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : data.simCredentialFault ? (
          // Task #728: never render a dead QR — the swap left the carrier
          // serving the OLD, already-consumed activation code for the NEW SIM.
          <div className="flex flex-col items-center text-center py-8 space-y-4" data-testid="esim-fault-panel">
            <div className="rounded-full bg-destructive/10 p-4">
              <AlertCircle className="h-8 w-8 text-destructive" />
            </div>
            <div className="space-y-1">
              <p className="font-medium">{t("subscriber.esim.faultHeading")}</p>
              <p className="text-sm text-muted-foreground max-w-sm">{t("subscriber.esim.faultBody")}</p>
            </div>
            {data.iccid && (
              <p className="text-xs font-mono text-muted-foreground break-all">ICCID: {data.iccid}</p>
            )}
          </div>
        ) : !showDetails ? (
          <div className="flex flex-col items-center text-center py-8 space-y-4">
            <div className="rounded-full bg-primary/10 p-4">
              <Sparkles className="h-8 w-8 text-primary" />
            </div>
            <div className="space-y-1">
              <p className="font-medium">{t("subscriber.esim.requestHeading")}</p>
              <p className="text-sm text-muted-foreground max-w-xs">
                {t("subscriber.esim.requestSubtitle")}
              </p>
            </div>
            {requiresCurp && (
              <div className="w-full max-w-xs space-y-2 text-left">
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-100">
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                  <span>{t("subscriber.esim.curpRequired")}</span>
                </div>
                <Input
                  placeholder={t("subscriber.esim.curpPlaceholder")}
                  value={curp}
                  onChange={(e) => setCurp(e.target.value.toUpperCase())}
                  maxLength={18}
                  className="uppercase font-mono tracking-wide"
                  data-testid="input-activation-curp"
                />
                {curp.trim().length > 0 && !curpValid && (
                  <p className="text-xs text-rose-600 dark:text-rose-400" data-testid="text-activation-curp-error">
                    {CURP_FORMAT_MESSAGE}
                  </p>
                )}
              </div>
            )}
            <Button
              onClick={() => requestMutation.mutate()}
              disabled={requestMutation.isPending || (requiresCurp && !curpValid)}
              data-testid="button-request-esim"
            >
              {requestMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <QrCode className="h-4 w-4 mr-2" />
              )}
              {t("subscriber.esim.request")}
            </Button>
          </div>
        ) : (
          <Tabs defaultValue="ios">
            {(data.liveSync === "failed" || data.liveSync === "timeout") && (
              <div
                className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-100 mb-4"
                data-testid="esim-stale-warning"
              >
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <div className="flex-1 space-y-2">
                  <span>{t("subscriber.esim.staleWarning")}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs w-full sm:w-auto"
                    onClick={() => refreshMutation.mutate()}
                    disabled={refreshMutation.isPending}
                    data-testid="button-refresh-esim"
                  >
                    {refreshMutation.isPending ? (
                      <Loader2 className="h-3 w-3 mr-1.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3 mr-1.5" />
                    )}
                    {t("subscriber.esim.checkAgain")}
                  </Button>
                </div>
              </div>
            )}
            <TabsList className="grid grid-cols-2 mb-4">
              <TabsTrigger value="ios" data-testid="tab-esim-ios">iOS</TabsTrigger>
              <TabsTrigger value="android" data-testid="tab-esim-android">Android</TabsTrigger>
            </TabsList>
            <div className="flex flex-col items-center mb-4">
              {qrSrc && (
                <img
                  src={qrSrc}
                  alt="eSIM activation QR"
                  className="rounded-lg border bg-white p-2"
                  width={240}
                  height={240}
                  data-testid="img-esim-qr"
                />
              )}
              <div className="flex items-center gap-2 mt-3">
                <code className="block text-xs font-mono break-all text-center text-muted-foreground" data-testid="text-activation-code">
                  {data.activationCode}
                </code>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 mt-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCopy}
                  data-testid="button-copy-lpa"
                >
                  {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                  {copied ? t("subscriber.esim.copied") : t("subscriber.esim.copyCode")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownload}
                  disabled={!data.qrCodeDataUrl}
                  data-testid="button-download-qr"
                >
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  {t("subscriber.esim.downloadQr")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => resendMutation.mutate()}
                  disabled={resendMutation.isPending}
                  data-testid="button-resend-esim"
                >
                  {resendMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  {t("subscriber.esim.resend")}
                </Button>
              </div>
              {(data.msisdn || data.iccid) && (
                <div className="text-xs text-muted-foreground mt-3 space-y-0.5 text-center">
                  {data.msisdn && <div data-testid="text-esim-msisdn">{t("subscriber.home.phone")}: {data.msisdn}</div>}
                  {data.iccid && <div className="font-mono" data-testid="text-esim-iccid">ICCID: {data.iccid}</div>}
                </div>
              )}
            </div>
            <TabsContent value="ios" className="space-y-2 text-sm">
              <a
                href={data.universalLink}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full"
                data-testid="link-universal-esim"
              >
                <Button className="w-full" variant="outline">
                  {t("subscriber.esim.openInSettings")} <ArrowRight className="ml-2 h-3.5 w-3.5" />
                </Button>
              </a>
              <ol className="list-decimal pl-5 space-y-1 text-muted-foreground">
                <li>{t("subscriber.esim.iosStep1")}</li>
                <li>{t("subscriber.esim.iosStep2")}</li>
                <li>{t("subscriber.esim.iosStep3")}</li>
                <li>{t("subscriber.esim.iosStep4")}</li>
              </ol>
            </TabsContent>
            <TabsContent value="android" className="space-y-2 text-sm">
              <ol className="list-decimal pl-5 space-y-1 text-muted-foreground">
                <li>{t("subscriber.esim.androidStep1")}</li>
                <li>{t("subscriber.esim.androidStep2")}</li>
                <li>{t("subscriber.esim.androidStep3")}</li>
                <li>{t("subscriber.esim.androidStep4")}</li>
              </ol>
            </TabsContent>
            <EsimPhoneSettings className="mt-4" />
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface LineHistoryEvent {
  actionId: string;
  label: string;
  status: string;
  createdAt: string | null;
  phoneNumber?: string | null;
  iccid?: string | null;
  portingStatus?: string | null;
}

interface PortInStatusPayload {
  data?: {
    lineId: string | null;
    portingRequests: { portingRequestId: string | null; status: string | null; phoneNumber: string | null; type: string | null }[];
  };
}

// Task #364 — subscriber-facing view of their own eSIM & number history plus
// live port-in status. All data comes from the self-serve endpoints scoped to
// the calling user; this surface is read-only.
function LineActivityCard() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const historyQuery = useQuery<{ data?: { events: LineHistoryEvent[] } }>({
    queryKey: ["/api/v1/me/oxio/history"],
  });
  const portInQuery = useQuery<PortInStatusPayload>({
    queryKey: ["/api/v1/me/oxio/port-in-status"],
  });

  const events = historyQuery.data?.data?.events ?? [];
  const portingRequests = portInQuery.data?.data?.portingRequests ?? [];

  const [portForm, setPortForm] = useState({ phoneNumber: "", pin: "", accountNumber: "" });

  const portInMutation = useMutation({
    mutationFn: async () =>
      apiRequest("POST", `/api/v1/me/oxio/port-in`, {
        phoneNumber: portForm.phoneNumber.trim(),
        pin: portForm.pin.trim(),
        accountNumber: portForm.accountNumber.trim() || undefined,
        idempotencyKey: crypto.randomUUID(),
        retryFailedPort: true,
      }),
    onSuccess: async () => {
      setPortForm({ phoneNumber: "", pin: "", accountNumber: "" });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/port-in-status"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
      toast({ title: t("subscriber.line.portInSuccess") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const handlePortInSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!portForm.phoneNumber.trim()) {
      toast({ title: t("subscriber.line.portInPhoneRequired"), variant: "destructive" });
      return;
    }
    if (!portForm.pin.trim()) {
      toast({ title: t("subscriber.line.portInPinRequired"), variant: "destructive" });
      return;
    }
    portInMutation.mutate();
  };

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
    queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/port-in-status"] });
  };

  const fmtDate = (d: string | null) =>
    d ? new Date(d).toLocaleString(language === "en" ? undefined : language) : "";

  return (
    <Card data-testid="card-line-activity">
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="flex items-center gap-2">
            <History className="h-5 w-5 text-muted-foreground" />
            {t("subscriber.line.activityTitle")}
            <MetricInfo metricId="me-line-activity" />
          </CardTitle>
          <CardDescription>{t("subscriber.line.activitySubtitle")}</CardDescription>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={handleRefresh}
          disabled={historyQuery.isFetching || portInQuery.isFetching}
          data-testid="button-refresh-line-activity"
        >
          {historyQuery.isFetching || portInQuery.isFetching ? (
            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          )}
          {t("subscriber.line.refresh")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* Port-in status */}
        <div>
          <h3 className="text-sm font-semibold mb-2 flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 text-muted-foreground" />
            {t("subscriber.line.portInTitle")}
          </h3>
          {portInQuery.isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : portingRequests.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-no-port-in">
              {t("subscriber.line.noPortIn")}
            </p>
          ) : (
            <div className="space-y-2">
              {portingRequests.map((p, i) => (
                <div
                  key={p.portingRequestId || i}
                  className="flex items-center justify-between gap-2 p-2 border rounded-md text-sm"
                  data-testid={`row-port-in-${i}`}
                >
                  <span className="font-mono">{p.phoneNumber || "—"}</span>
                  <Badge variant="secondary">{(p.status || "").replace(/_/g, " ") || "—"}</Badge>
                </div>
              ))}
            </div>
          )}

          {/* Self-serve port-in form (Task #367) */}
          <form
            onSubmit={handlePortInSubmit}
            className="mt-4 space-y-3 rounded-md border p-3"
            data-testid="form-port-in"
          >
            <div>
              <p className="text-sm font-medium">{t("subscriber.line.startPortIn")}</p>
              <p className="text-xs text-muted-foreground">{t("subscriber.line.startPortInDesc")}</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="port-in-phone" className="text-xs">
                {t("subscriber.line.portInPhone")}
              </Label>
              <Input
                id="port-in-phone"
                value={portForm.phoneNumber}
                onChange={(e) => setPortForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                placeholder={t("subscriber.line.portInPhonePlaceholder")}
                disabled={portInMutation.isPending}
                data-testid="input-port-in-phone"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="port-in-pin" className="text-xs">
                {t("subscriber.line.portInPin")}
              </Label>
              <Input
                id="port-in-pin"
                value={portForm.pin}
                onChange={(e) => setPortForm((f) => ({ ...f, pin: e.target.value }))}
                placeholder={t("subscriber.line.portInPinPlaceholder")}
                disabled={portInMutation.isPending}
                data-testid="input-port-in-pin"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="port-in-account" className="text-xs">
                {t("subscriber.line.portInAccount")}
              </Label>
              <Input
                id="port-in-account"
                value={portForm.accountNumber}
                onChange={(e) => setPortForm((f) => ({ ...f, accountNumber: e.target.value }))}
                placeholder={t("subscriber.line.portInAccountPlaceholder")}
                disabled={portInMutation.isPending}
                data-testid="input-port-in-account"
              />
            </div>
            <p className="text-xs text-muted-foreground">{t("subscriber.line.portInAsyncNote")}</p>
            <Button
              type="submit"
              size="sm"
              disabled={portInMutation.isPending}
              data-testid="button-submit-port-in"
            >
              {portInMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <ArrowLeftRight className="h-4 w-4 mr-2" />
              )}
              {portInMutation.isPending
                ? t("subscriber.line.portInSubmitting")
                : t("subscriber.line.portInSubmit")}
            </Button>
          </form>
        </div>

        {/* eSIM & number history */}
        <div>
          {historyQuery.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : events.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-no-line-activity">
              {t("subscriber.line.noActivity")}
            </p>
          ) : (
            <div className="space-y-2">
              {events.map((e, i) => (
                <div
                  key={`${e.actionId}-${i}`}
                  className="flex items-center justify-between gap-3 p-2 border rounded-md"
                  data-testid={`row-line-event-${i}`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{e.label}</div>
                    <div className="text-xs text-muted-foreground">
                      {fmtDate(e.createdAt)}
                      {e.phoneNumber ? ` · ${e.phoneNumber}` : ""}
                      {e.portingStatus ? ` · ${e.portingStatus.replace(/_/g, " ")}` : ""}
                    </div>
                  </div>
                  <Badge
                    variant={e.status === "succeeded" ? "default" : "destructive"}
                    className="capitalize shrink-0"
                  >
                    {e.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}


// Task #659 — self-service "Get a new number" activation. Default action needs
// zero input (Dot assigns a random number). Optional refinements: detect
// location (up to 3 nearby area-code chips, browser coords with IP fallback)
// or a manual 3-digit area code. On success, eSIM LPA/QR details render inline
// exactly like the admin Line Management dialog.
interface ActivatedLinePayload {
  lineId?: string;
  phoneNumber?: string | null;
  iccid?: string | null;
  activationCode?: string | null;
  activationUrl?: string | null;
  qrCodeDataUrl?: string | null;
}

function NewNumberCard() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [areaCode, setAreaCode] = useState("");
  const [suggestions, setSuggestions] = useState<
    Array<{ areaCode: string; city: string; state: string; distanceMi: number }>
  >([]);
  const [origin, setOrigin] = useState<{ source: "browser" | "ip" | "none"; label: string | null }>({
    source: "none",
    label: null,
  });
  const [detecting, setDetecting] = useState(false);
  const [result, setResult] = useState<ActivatedLinePayload | null>(null);
  const [copied, setCopied] = useState(false);

  const activate = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {};
      if (areaCode.trim()) body.preferredAreaCode = areaCode.trim();
      const res = await apiRequest("POST", "/api/v1/me/oxio/activate-line", body);
      return (await res.json()) as ActivatedLinePayload;
    },
    onSuccess: async (line) => {
      setResult(line);
      await queryClient.invalidateQueries({ queryKey: ["/api/me/line"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
      toast({ title: t("subscriber.line.newNumberSuccess") });
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  async function detectAreaCodes() {
    setDetecting(true);
    try {
      let url = "/api/v1/me/oxio/area-codes/nearest?limit=3";
      const coords = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
        if (!("geolocation" in navigator)) return resolve(null);
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve(null),
          { timeout: 6000, maximumAge: 5 * 60 * 1000 },
        );
      });
      if (coords) url += `&lat=${coords.lat}&lng=${coords.lng}`;
      const res = await fetch(url, { credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `Lookup failed (${res.status})`);
      const list = Array.isArray(data?.suggestions) ? data.suggestions : [];
      setSuggestions(list);
      setOrigin({ source: data?.source ?? "none", label: data?.originLabel ?? null });
      if (list.length > 0 && !areaCode.trim()) setAreaCode(list[0].areaCode);
      if (list.length === 0) {
        toast({ title: t("subscriber.line.newNumberNoLocation") });
      }
    } catch (err) {
      toast({ title: t("common.error"), description: (err as Error).message, variant: "destructive" });
    } finally {
      setDetecting(false);
    }
  }

  const lpa = result
    ? result.activationUrl
      ? result.activationUrl.startsWith("LPA:")
        ? result.activationUrl
        : `LPA:${result.activationUrl}`
      : result.activationCode
        ? `LPA:${result.activationCode}`
        : null
    : null;

  const handleCopy = async () => {
    if (!lpa) return;
    try {
      await navigator.clipboard.writeText(lpa);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    }
  };

  return (
    <Card data-testid="card-new-number">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Phone className="h-5 w-5 text-muted-foreground" />
          {t("subscriber.line.newNumberTitle")}
        </CardTitle>
        <CardDescription>{t("subscriber.line.newNumberSubtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {result ? (
          <div className="flex flex-col items-center text-center space-y-3" data-testid="new-number-success">
            {result.qrCodeDataUrl && (
              <img
                src={result.qrCodeDataUrl}
                alt="eSIM activation QR"
                className="rounded-lg border bg-white p-2"
                width={200}
                height={200}
                data-testid="img-new-number-qr"
              />
            )}
            {lpa && (
              <code className="block text-xs font-mono break-all text-muted-foreground" data-testid="text-new-number-lpa">
                {lpa}
              </code>
            )}
            <div className="flex items-center gap-2">
              {lpa && (
                <Button variant="outline" size="sm" onClick={handleCopy} data-testid="button-copy-new-number-lpa">
                  {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                  {copied ? t("subscriber.esim.copied") : t("subscriber.esim.copyCode")}
                </Button>
              )}
            </div>
            <div className="text-xs text-muted-foreground space-y-0.5">
              {result.phoneNumber && (
                <div data-testid="text-new-number-phone">
                  {t("subscriber.home.phone")}: {result.phoneNumber}
                </div>
              )}
              {result.iccid && (
                <div className="font-mono" data-testid="text-new-number-iccid">ICCID: {result.iccid}</div>
              )}
            </div>
            <EsimPhoneSettings className="w-full" />
          </div>
        ) : (
          <>
            <Button
              className="w-full"
              onClick={() => activate.mutate()}
              disabled={activate.isPending}
              data-testid="button-activate-new-number"
            >
              {activate.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4 mr-2" />
              )}
              {activate.isPending
                ? t("subscriber.line.newNumberActivating")
                : t("subscriber.line.newNumberActivate")}
            </Button>
            <p className="text-xs text-muted-foreground">{t("subscriber.line.newNumberRandomNote")}</p>
            <div className="rounded-md border p-3 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <Label htmlFor="new-number-area-code" className="text-xs">
                  {t("subscriber.line.newNumberAreaCode")}
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={detectAreaCodes}
                  disabled={detecting || activate.isPending}
                  data-testid="button-detect-my-area-code"
                >
                  {detecting ? (
                    <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> {t("subscriber.line.newNumberDetecting")}</>
                  ) : (
                    <><MapPin className="mr-2 h-3.5 w-3.5" /> {t("subscriber.line.newNumberDetect")}</>
                  )}
                </Button>
              </div>
              {suggestions.length > 0 && (
                <div className="space-y-2" data-testid="new-number-area-code-suggestions">
                  <p className="text-xs text-muted-foreground">
                    {origin.source === "browser"
                      ? t("subscriber.line.newNumberNearYou")
                      : `${t("subscriber.line.newNumberNearIp")}${origin.label ? ` (${origin.label})` : ""}`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((sg) => {
                      const active = areaCode.trim() === sg.areaCode;
                      return (
                        <button
                          type="button"
                          key={sg.areaCode}
                          onClick={() => setAreaCode(sg.areaCode)}
                          className={`rounded-md border px-3 py-2 text-left text-xs transition ${
                            active
                              ? "border-primary bg-primary/10 ring-1 ring-primary"
                              : "border-border hover:bg-muted"
                          }`}
                          data-testid={`chip-my-area-code-${sg.areaCode}`}
                        >
                          <div className="font-mono text-sm font-semibold">{sg.areaCode}</div>
                          <div className="text-muted-foreground">
                            {sg.city}, {sg.state} · {Math.round(sg.distanceMi)} mi
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <Input
                id="new-number-area-code"
                value={areaCode}
                onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, "").slice(0, 3))}
                placeholder={t("subscriber.line.newNumberAreaCodePlaceholder")}
                maxLength={3}
                inputMode="numeric"
                disabled={activate.isPending}
                data-testid="input-my-area-code"
              />
              <p className="text-xs text-muted-foreground">{t("subscriber.line.newNumberAreaCodeHint")}</p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function MePlans() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [changeDialog, setChangeDialog] = useState<{ open: boolean; sub: EnrichedSub | null; planId: string }>({
    open: false,
    sub: null,
    planId: "",
  });
  const [cancelDialog, setCancelDialog] = useState<{ open: boolean; subId: number | null; reason: string }>({
    open: false,
    subId: null,
    reason: "",
  });
  const [esim, setEsim] = useState<{ open: boolean; subscriptionId: number | null }>({
    open: false,
    subscriptionId: null,
  });
  // A completed internal free checkout reaches installation through a
  // server-authorized same-origin destination. The hash contains no eSIM
  // credentials; it only asks this existing authenticated reveal UI to open.
  useEffect(() => {
    if (window.location.hash === "#esim-installation") {
      setEsim({ open: true, subscriptionId: null });
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);
  const [simSwap, setSimSwap] = useState<{ open: boolean; subId: number | null; sub: EnrichedSub | null }>({
    open: false,
    subId: null,
    sub: null,
  });
  const [numberChange, setNumberChange] = useState<{ open: boolean; subId: number | null; sub: EnrichedSub | null }>({
    open: false,
    subId: null,
    sub: null,
  });
  // Task #661: optional post-subscribe continuation into line activation.
  const [activateOffer, setActivateOffer] = useState(false);

  const subsQuery = useQuery<EnrichedSub[]>({ queryKey: ["/api/v1/me/subscriptions"] });
  // Fulfillment is intentionally polled only while an order or one of its
  // targets is pending. A confirmed order should not create a background
  // request loop, while an accepted order must converge without a refresh.
  const fulfillmentQuery = useQuery<FulfillmentOrderStatus[]>({
    queryKey: ["/api/v1/me/fulfillment-orders"],
    staleTime: 15_000,
    refetchInterval: (query) => {
      const orders = query.state.data;
      if (!orders) return 5_000;
      return orders.some(isFulfillmentPending) ? 5_000 : false;
    },
  });
  const catalogQuery = useQuery<Plan[]>({ queryKey: ["/api/v1/catalog/plans"] });
  // Task #731: template-driven featured plans. Entries whose Dot plan id is
  // verified AND present in the catalog already render as subscribable plan
  // cards above, so only the rest show here as featured previews.
  const featuredQuery = useQuery<
    Array<{
      templateId: number;
      templateUid: string | null;
      name: string;
      description: string | null;
      price: string | null;
      currency: string | null;
      generalDataAmount: number | null;
      generalDataUnit: string | null;
      voiceType: string | null;
      smsType: string | null;
      recurrence: string | null;
      duration: string | null;
      subscribable: boolean;
      catalogPlanId: string | null;
      checkoutUrl?: string | null;
    }>
  >({ queryKey: ["/api/v1/catalog/featured"] });
  const catalogIds = new Set((catalogQuery.data || []).map((p) => p.id));
  const featuredPreviews = (featuredQuery.data || []).filter(
    (f) => !(f.subscribable && f.catalogPlanId && catalogIds.has(f.catalogPlanId)),
  );

  // Task #659: does the caller already have an active line? 404 = no line
  // (not an error) — used to show/hide the "Get a new number" card and the
  // gentle no-line hint. Plan subscription is NEVER gated on this.
  // Task #667: the same lookup now also feeds the dedicated SIM section, so
  // keep the line details (phone number, ICCID, status) from the response.
  const lineQuery = useQuery<LineView>({
    queryKey: ["/api/me/line"],
    queryFn: async () => {
      const res = await fetch("/api/me/line", { credentials: "include" });
      if (res.status === 404) return { hasLine: false };
      if (!res.ok) throw new Error(`Failed: ${res.status}`);
      const data = await res.json().catch(() => ({}));
      return { hasLine: data?.hasLine !== false, line: data?.line ?? null };
    },
  });
  const hasLine = lineQuery.data?.hasLine === true;
  const line = hasLine ? lineQuery.data?.line ?? null : null;

  // Task #698: carrier-reported plan status (live Dot user-plans) so the
  // subscriber can see their plan really is active on the network.
  const planStatusQuery = useQuery<{
    lines: Array<{
      lineId: string;
      userPlans: Array<{ planId: string | null; planName: string | null; status: string | null }>;
      lookupError: string | null;
    }>;
  }>({
    queryKey: ["/api/v1/me/line/plan-status"],
    enabled: hasLine,
    staleTime: 60_000,
  });
  const carrierPlans = (planStatusQuery.data?.lines ?? []).flatMap((l) => l.userPlans);
  // Fail closed (Task #667): only a confirmed 404/hasLine:false counts as "no
  // line". Lookup errors or pending state must NEVER surface activation offers.
  const confirmedNoLine = lineQuery.data?.hasLine === false;
  const showNewNumberCard = confirmedNoLine;

  // Task #230: Inside the existing add-service surface we surface a Home
  // Internet entry, but ONLY when (a) a broadband catalog plan is
  // published, (b) the user has no broadband sub yet, and (c) the
  // server-side eligibility endpoint confirms availability for one of
  // the user's registered addresses. Users without confirmed coverage
  // see no Home Internet UI at all.
  // Task #231: list ALL active broadband plans (admin may publish multiple
  // tiers — Basic, Premium, etc.). Each renders its own "Add Home
  // Internet" card and links to availability with ?planId so the user
  // ends up subscribing to the plan they actually clicked.
  const broadbandPlans = (catalogQuery.data || []).filter(
    (p) => p.serviceType === "broadband" && p.status === "active",
  );
  const hasBroadbandSub = (subsQuery.data || []).some(
    (s) => s.serviceType === "broadband",
  );
  const eligibilityQuery = useQuery<{ eligible: boolean; addressId?: number }>({
    queryKey: ["/api/v1/me/broadband/eligibility"],
    enabled: broadbandPlans.length > 0 && !hasBroadbandSub,
  });
  const showHomeInternetEntry =
    broadbandPlans.length > 0 && !hasBroadbandSub && eligibilityQuery.data?.eligible === true;

  // Wireless-only view. Broadband subscriptions live in their own surface
  // (see /me/broadband/*) and must NEVER appear in the wireless lifecycle
  // UI on this page (eSIM, suspend/resume/cancel, change plan, currentPlanId
  // for change-plan dialogs). Filter at the source so every consumer below
  // — activeSub, the subs list, the change-plan dialog — stays wireless.
  const subs = (subsQuery.data || []).filter(
    (s) => (s.serviceType ?? "wireless") === "wireless",
  );
  const fulfillmentBySubscription = new Map<number, FulfillmentOrderStatus>();
  for (const fulfillment of fulfillmentQuery.data || []) {
    if (fulfillment.subscriptionId !== null && !fulfillmentBySubscription.has(fulfillment.subscriptionId)) {
      fulfillmentBySubscription.set(fulfillment.subscriptionId, fulfillment);
    }
  }
  const subscriptionStacks = buildSubscriptionStacks(subs);
  const currentStacks = subscriptionStacks.filter((stack) => stack.current.length > 0);
  const historyTime = (sub: EnrichedSub) =>
    new Date(sub.cancelledAt || sub.expiresAt || sub.activatedAt || sub.createdAt || 0).getTime();
  const historyStacks = subscriptionStacks
    .filter((stack) => stack.history.length > 0)
    .map((stack) => ({ ...stack, history: [...stack.history].sort((a, b) => historyTime(b) - historyTime(a)) }))
    .sort((a, b) => historyTime(b.history[0]) - historyTime(a.history[0]));
  const historyCount = historyStacks.reduce((count, stack) => count + stack.history.length, 0);
  const activeSub = subs.find((s) => s.status === "active") || subs[0];
  // Task #659: plans the user already holds a non-cancelled subscription to —
  // rendered as "Subscribed" (disabled) instead of "Choose plan".
  const subscribedPlanIds = new Set(
    subs.filter((s) => s.status !== "cancelled").map((s) => s.planId),
  );
  // Task #667: the SIM section's eSIM / SIM swap / New number actions need a
  // subscription id for the existing self-serve endpoints; use the active
  // (or any non-cancelled) wireless subscription.
  const lineActionSub =
    subs.find((s) => s.status === "active") ||
    subs.find((s) => s.status !== "cancelled") ||
    null;

  const lifecycleMutation = useMutation({
    mutationFn: async ({ id, action, body }: { id: number; action: string; body?: any }) =>
      apiRequest("POST", `/api/v1/me/subscriptions/${id}/${action}`, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/fulfillment-orders"] });
      toast({ title: t("subscriber.plans.actionSuccess") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const subscribeMutation = useMutation({
    mutationFn: async (planId: string) => apiRequest("POST", `/api/v1/me/subscriptions`, { planId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/fulfillment-orders"] });
      toast({
        title: t("subscriber.plans.orderAccepted"),
        description: t("subscriber.plans.orderAcceptedDescription"),
      });
      // Task #661: guided continuation — after subscribing with no active
      // line, OFFER (never force) inline line activation so new users don't
      // land in the plan-but-no-line state. Reuses the exact NewNumberCard
      // (same POST /api/v1/me/oxio/activate-line path); port-in stays
      // available via a shortcut that scrolls to the existing card.
      // Re-resolve the line state at success time (the cached query may still
      // be pending or stale when the user subscribes right after page load);
      // if the lookup can't be determined, stay silent — subscription is
      // never blocked or annotated by line status.
      // Task #667: fail closed — only a fresh, successful lookup that
      // positively confirms "no line" may trigger the offer. Errors or stale
      // data are treated as "has line" so active-line users never see it.
      try {
        const fresh = await lineQuery.refetch();
        if (fresh.isSuccess && !fresh.error && fresh.data?.hasLine === false) setActivateOffer(true);
      } catch {
        /* line status unknown — skip the offer, never block subscription */
      }
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const changePlanMutation = useMutation({
    mutationFn: async ({ id, newPlanId }: { id: number; newPlanId: string }) =>
      apiRequest("POST", `/api/v1/me/subscriptions/${id}/change-plan`, { newPlanId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/fulfillment-orders"] });
      setChangeDialog({ open: false, sub: null, planId: "" });
      toast({
        title: t("subscriber.plans.orderAccepted"),
        description: t("subscriber.plans.orderAcceptedDescription"),
      });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const handlePlanSelect = (plan: Plan) => {
    if (subscribedPlanIds.has(plan.id)) return; // already subscribed — idempotent no-op
    if (!activeSub) {
      subscribeMutation.mutate(plan.id);
    } else {
      setChangeDialog({ open: true, sub: activeSub, planId: plan.id });
    }
  };

  const simSwapMutation = useMutation({
    mutationFn: async (body: { subscriptionId?: number; newSimType: string; newIccid?: string; imei?: string }) =>
      apiRequest("POST", `/api/v1/me/oxio/sim-swap`, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
      setSimSwap({ open: false, subId: null, sub: null });
      toast({ title: t("subscriber.line.simSwapSuccess") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const numberChangeMutation = useMutation({
    mutationFn: async (body: { subscriptionId?: number; phoneNumber?: string; preferredAreaCode?: string }) =>
      apiRequest("POST", `/api/v1/me/oxio/number-change`, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] });
      setNumberChange({ open: false, subId: null, sub: null });
      toast({ title: t("subscriber.line.numberChangeSuccess") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  return (
    <SubscriberLayout>
      <NpsPrompt />
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-plans">
            {t("subscriber.plans.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("subscriber.plans.subtitle")}</p>
        </div>

        <CheckinCard />

        {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
            when the server positively confirms the user has no line. */}
        <fieldset className="min-w-0"><PaygOfferBanner /></fieldset>

        {/* Task #667: dedicated SIM / line section. The Dot line (phone
            number, ICCID, eSIM) belongs to the user, not to any subscription,
            so its details and actions live here — never in subscription rows.
            Rendered only when the user has an active line. */}
        {hasLine && (
          <Card data-testid="card-sim-line">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-muted-foreground" />
                {t("subscriber.line.simSectionTitle")}
              </CardTitle>
              <CardDescription>{t("subscriber.line.simSectionSubtitle")}</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="text-sm space-y-0.5">
                  {line?.phoneNumber && (
                    <div data-testid="text-sim-phone">
                      {t("subscriber.home.phone")}: {line.phoneNumber}
                    </div>
                  )}
                  {line?.iccid && (
                    <div className="font-mono text-xs text-muted-foreground" data-testid="text-sim-iccid">
                      ICCID: {line.iccid}
                    </div>
                  )}
                  {line?.status && (
                    <div className="pt-1">
                      <Badge variant="secondary" className="capitalize" data-testid="badge-sim-status">
                        {String(line.status).toLowerCase().replace(/_/g, " ")}
                      </Badge>
                    </div>
                  )}
                  {/* Task #698: carrier-reported live plan(s) on the line. */}
                  {carrierPlans.length > 0 && (
                    <div className="pt-1 flex flex-wrap gap-1" data-testid="badge-carrier-plan">
                      {carrierPlans.map((p, i) => (
                        <Badge
                          key={i}
                          variant="outline"
                          className={
                            p.status === "USERPLAN_ACTIVE"
                              ? "border-green-600/40 text-green-700 dark:text-green-400"
                              : ""
                          }
                        >
                          {p.planName || "Plan"} · on network
                          {p.status && p.status !== "USERPLAN_ACTIVE"
                            ? ` (${p.status.replace(/^USERPLAN_/, "").toLowerCase()})`
                            : ""}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                {/* Task #668: SIM actions render whenever a line exists — a
                    subscription is NOT required. When there is no non-cancelled
                    subscription the dialogs run in line-scoped mode (no
                    subscriptionId) against line-scoped endpoints. */}
                <fieldset className="flex items-center gap-2 flex-wrap">
                  <ManualTopUp subscriptions={subs} hasLine={lineQuery.isSuccess && !lineQuery.isError && hasLine} />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEsim({ open: true, subscriptionId: lineActionSub?.id ?? null })}
                    data-testid="button-sim-esim"
                  >
                    <QrCode className="h-3.5 w-3.5 mr-1.5" />
                    {t("subscriber.plans.esim")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setSimSwap({ open: true, subId: lineActionSub?.id ?? null, sub: lineActionSub })}
                    disabled={simSwapMutation.isPending || numberChangeMutation.isPending}
                    data-testid="button-sim-swap"
                  >
                    <CreditCard className="h-3.5 w-3.5 mr-1.5" />
                    {t("subscriber.line.simSwap")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setNumberChange({ open: true, subId: lineActionSub?.id ?? null, sub: lineActionSub })}
                    disabled={simSwapMutation.isPending || numberChangeMutation.isPending}
                    data-testid="button-sim-number-change"
                  >
                    <Phone className="h-3.5 w-3.5 mr-1.5" />
                    {t("subscriber.line.numberChange")}
                  </Button>
                </fieldset>
              </div>
            </CardContent>
          </Card>
        )}

        {hasLine && <EsimPhoneSettings />}

        {/* Current subscriptions */}
        <Card data-testid="card-current-subs">
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              {t("subscriber.plans.yourSubscriptions")}
              <MetricInfo metricId="me-subscriptions" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {subs.filter(sub => sub.status === "active" && sub.effectiveExpiresAt).map(sub => {
              const validity = describeValidity(sub.effectiveExpiresAt, language, t);
              return validity ? (
                <div key={sub.id} className="text-sm text-muted-foreground mb-3" data-testid={`text-line-validity-${sub.id}`}>
                  {sub.planName ?? sub.planId}: {validity.text}
                </div>
              ) : null;
            })}
            {fulfillmentQuery.isError && (
              <div
                className="mb-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
                role="alert"
                data-testid="fulfillment-error"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="flex-1">
                  <p>{t("subscriber.plans.fulfillmentError")}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={() => fulfillmentQuery.refetch()}
                    disabled={fulfillmentQuery.isFetching}
                    data-testid="button-retry-fulfillment"
                  >
                    {fulfillmentQuery.isFetching && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    {t("subscriber.plans.fulfillmentRetry")}
                  </Button>
                </div>
              </div>
            )}
            {subsQuery.isLoading ? (
              <Skeleton className="h-20 w-full" />
            ) : subs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("subscriber.plans.noSubscriptions")}</p>
            ) : (
              <div className="space-y-4">
                {currentStacks.map((stack) => {
                  const lead = stack.current[0];
                  return (
                  <div key={stack.planId} className="relative" data-testid={`plan-stack-${stack.planId}`}>
                    {stack.current.length > 1 && <div className="absolute inset-x-3 -bottom-2 h-4 rounded-md border bg-muted/60" />}
                    <div className="relative border rounded-lg bg-card p-3 sm:p-4">
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Layers3 className="h-4 w-4 text-muted-foreground" />
                            <span className="font-semibold">{lead.planName ?? lead.planId}</span>
                            <Badge>{t("subscriber.plans.activeCount", { count: stack.activeCount })}</Badge>
                            {stack.queuedCount > 0 && (
                              <Badge className="bg-amber-500 text-white hover:bg-amber-500" data-testid={`badge-queued-${stack.planId}`}>
                                <Clock3 className="h-3 w-3 mr-1" />
                                {t("subscriber.plans.queuedCount", { count: stack.queuedCount })}
                              </Badge>
                            )}
                          </div>
                          <div className="text-sm font-medium mt-2" data-testid={`text-stack-summary-${stack.planId}`}>
                            {t("subscriber.plans.stackSummary", {
                              active: stack.activeCount,
                              queued: stack.queuedCount,
                              data: formatDataTotal(stack.totalDataMb),
                            })}
                          </div>
                          <div className="text-xs text-muted-foreground mt-1">
                            {formatCurrency(lead.planPrice, lead.planCurrency || "USD", language)}
                          </div>
                          {lead.status === "active" && hasLongPaygValidity(lead) && <div className="mt-1 text-sm" data-testid="payg-validity">
                            {t("subscriber.plans.paygValidity")} {describeValidity(lead.expiresAt, language, t)?.text}
                          </div>}
                          {lead.status === "active" && <ActiveAllocationUsage subscriptionId={lead.id} />}
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          {lead.status === "active" && (
                            <Button asChild variant="outline" size="sm" data-testid={`button-customize-${lead.id}`}>
                              <Link href={`/create-plan?id=${lead.planId}&source=subscriber&subscriptionId=${lead.id}&from=/me/plans`}>
                                <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" />
                                {t("subscriber.plans.customize")}
                              </Link>
                            </Button>
                          )}
                        </div>
                      </div>
                      <details className="mt-3 group" data-testid={`stack-details-${stack.planId}`}>
                        <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium text-primary py-1">
                          {t("subscriber.plans.viewAllocations")}
                          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
                        </summary>
                        <div className="mt-2 space-y-2">
                          {stack.current.map((sub) => {
                            const validity = describeValidity(sub.expiresAt, language, t);
                            return (
                            <div key={sub.id} className="rounded-md border p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3" data-testid={`row-subscription-${sub.id}`}>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-medium">
                                    {sub.displayState === "active"
                                      ? t("subscriber.plans.inUseNow")
                                      : t("subscriber.plans.queuePosition", { position: sub.queuePosition })}
                                  </span>
                                  <Badge variant={sub.displayState === "active" ? "default" : "outline"} className={sub.displayState === "queued" ? "border-amber-500 text-amber-700 dark:text-amber-400" : ""}>
                                    {sub.displayState === "active" ? t("subscriber.plans.active") : t("subscriber.plans.queued")}
                                  </Badge>
                                  {sub.status !== "active" && (
                                    <Badge variant="secondary" className="capitalize" data-testid={`badge-lifecycle-${sub.id}`}>
                                      {sub.status.replace(/_/g, " ")}
                                    </Badge>
                                  )}
                                  {(sub.metadata as Record<string, unknown> | null)?.topUp === true && <Badge variant="secondary">{t("subscriber.plans.topUpBadge")}</Badge>}
                                </div>
                                <div className="text-xs text-muted-foreground mt-1">
                                  {t("subscriber.plans.includedData")}: {formatDataTotal(dataAmountMb(sub))}
                                  {sub.activatedAt ? ` · ${t("subscriber.plans.activated")}: ${new Date(sub.activatedAt).toLocaleDateString(language)}` : ""}
                                </div>
                                {validity && <div className="text-xs text-muted-foreground mt-0.5" data-testid={`text-validity-${sub.id}`}>{validity.text}</div>}
                                {fulfillmentBySubscription.get(sub.id) && (
                                  <FulfillmentStatus
                                    fulfillment={fulfillmentBySubscription.get(sub.id)!}
                                    isRefreshing={fulfillmentQuery.isFetching}
                                  />
                                )}
                              </div>
                              <fieldset className="flex items-center gap-2 flex-wrap">
                      {sub.status === "created" && confirmedNoLine && (
                        <Button
                          size="sm"
                          onClick={() => lifecycleMutation.mutate({ id: sub.id, action: "activate" })}
                          disabled={lifecycleMutation.isPending}
                          data-testid={`button-activate-${sub.id}`}
                        >
                          <PlayCircle className="h-3.5 w-3.5 mr-1.5" />
                          {t("subscriber.plans.activate")}
                        </Button>
                      )}
                      {sub.displayState === "active" && sub.status === "active" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => lifecycleMutation.mutate({ id: sub.id, action: "suspend", body: { reason: "user_request" } })}
                          disabled={lifecycleMutation.isPending}
                          data-testid={`button-suspend-${sub.id}`}
                        >
                          <PauseCircle className="h-3.5 w-3.5 mr-1.5" />
                          {t("subscriber.plans.suspend")}
                        </Button>
                      )}
                      {sub.status === "suspended" && (
                        <Button
                          size="sm"
                          onClick={() => lifecycleMutation.mutate({ id: sub.id, action: "resume" })}
                          disabled={lifecycleMutation.isPending}
                          data-testid={`button-resume-${sub.id}`}
                        >
                          <PlayCircle className="h-3.5 w-3.5 mr-1.5" />
                          {t("subscriber.plans.resume")}
                        </Button>
                      )}
                      {sub.status !== "cancelled" && (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => setCancelDialog({ open: true, subId: sub.id, reason: "" })}
                          disabled={lifecycleMutation.isPending}
                          data-testid={`button-cancel-${sub.id}`}
                        >
                          <XCircle className="h-3.5 w-3.5 mr-1.5" />
                          {t("subscriber.plans.cancel")}
                        </Button>
                      )}
                              </fieldset>
                            </div>
                          )})}
                        </div>
                      </details>
                    </div>
                  </div>
                )})}
                {historyCount > 0 && (
                  <details className="border-t pt-3" data-testid="subscription-history">
                    <summary className="cursor-pointer list-none flex items-center gap-2 font-medium py-2">
                      <History className="h-4 w-4 text-muted-foreground" />
                      {t("subscriber.plans.history")} ({historyCount})
                      <ChevronDown className="h-4 w-4 ml-auto" />
                    </summary>
                    <div className="space-y-3 mt-2">
                      {historyStacks.map((stack) => (
                        <details key={stack.planId} className="rounded-lg border bg-muted/20" data-testid={`history-plan-stack-${stack.planId}`}>
                          <summary className="cursor-pointer list-none flex items-center gap-2 p-3">
                            <Layers3 className="h-4 w-4 shrink-0 text-muted-foreground" />
                            <span className="font-medium text-sm">{stack.history[0].planName ?? stack.planId}</span>
                            <Badge variant="secondary">{t("subscriber.plans.historyCount", { count: stack.history.length })}</Badge>
                            <ChevronDown className="h-4 w-4 ml-auto shrink-0" />
                          </summary>
                          <div className="border-t divide-y">
                            {stack.history.map((sub) => (
                              <div key={sub.id} className="px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2" data-testid={`history-subscription-${sub.id}`}>
                                <div className="text-xs text-muted-foreground">
                                  {formatDataTotal(dataAmountMb(sub))} · {sub.status.replace(/_/g, " ")}
                                  {sub.expiresAt && <span className="block mt-0.5">{describeValidity(sub.expiresAt, language, t)?.text}</span>}
                                </div>
                                {(sub.metadata as Record<string, unknown> | null)?.topUp === true && <Badge variant="outline">{t("subscriber.plans.topUpBadge")}</Badge>}
                              </div>
                            ))}
                          </div>
                        </details>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* eSIM & number section: "Get a new number" (Task #659) beside the
            port-in / history card. The activation card only renders when the
            user has no active line in the current Dot environment. */}
        {showNewNumberCard ? (
          <fieldset id="esim-number-section" className="min-w-0 grid gap-6 lg:grid-cols-2 items-start">
            <NewNumberCard />
            <LineActivityCard />
          </fieldset>
        ) : (
          <fieldset className="min-w-0"><LineActivityCard /></fieldset>
        )}

        {/* Catalog */}
        <div>
          <h2 className="text-xl font-semibold mb-3 flex items-center gap-2">
            <Repeat className="h-5 w-5 text-muted-foreground" />
            {t("subscriber.plans.browseCatalog")}
          </h2>
          {showNewNumberCard && (
            <p className="text-sm text-muted-foreground mb-3" data-testid="hint-no-line">
              {t("subscriber.plans.noLineHint")}
            </p>
          )}
          {catalogQuery.isLoading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3].map((i) => <Skeleton key={i} className="h-64 w-full" />)}
            </div>
          ) : (catalogQuery.data?.length ?? 0) === 0 && featuredPreviews.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-muted-foreground">
                {t("subscriber.plans.noCatalog")}
              </CardContent>
            </Card>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {(catalogQuery.data || [])
                .filter((p) => p.serviceType !== "broadband")
                .map((plan) => (
                  <PlanCard
                    key={plan.id}
                    plan={plan}
                    onSelect={handlePlanSelect}
                    currentPlanId={activeSub?.planId}
                    disabled={subscribeMutation.isPending || changePlanMutation.isPending}
                    subscribed={subscribedPlanIds.has(plan.id)}
                  />
                ))}
              {/* Task #230: Add Home Internet entry — only renders when the
                  broadband catalog plan is published and the user does not
                  already have a broadband subscription. The availability
                  check itself happens on the destination page. */}
              {/* Task #731: featured (template-driven) preview entries — not
                  subscribable until their Dot plan id enters the verified
                  allowlist and a matching catalog plan exists. */}
              {featuredPreviews.map((f) => (
                <Card key={`featured-${f.templateId}`} className="border-dashed" data-testid={`card-featured-plan-${f.templateId}`}>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-base">{f.name}</CardTitle>
                      <Badge variant="secondary" data-testid={`badge-featured-${f.templateId}`}>
                        {isDefaultTemplate(f) ? t("subscriber.plans.default") : t("subscriber.plans.featured")}
                      </Badge>
                    </div>
                    <CardDescription>{isDefaultTemplate(f) && f.checkoutUrl ? t("subscriber.plans.paygValidity") : f.description}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {(f.generalDataAmount || (f.voiceType && f.voiceType !== "NoVoice")) && (
                      <div className="text-xs text-muted-foreground mb-2">
                        {f.generalDataAmount ? `${f.generalDataAmount} ${f.generalDataUnit || "GB"}` : null}
                        {f.generalDataAmount && f.voiceType && f.voiceType !== "NoVoice" ? " · " : ""}
                        {f.voiceType && f.voiceType !== "NoVoice" ? `${f.voiceType} voice` : null}
                      </div>
                    )}
                    {f.price && (
                      <div className="text-2xl font-bold mb-3">
                        {formatCurrency(f.price, f.currency || "USD", language)}
                        <span className="text-sm font-normal text-muted-foreground ml-1">
                          {f.currency || "USD"}
                          {f.recurrence === "PayAsYouGo" ? "" : f.duration === "365Days" ? "/yr" : "/mo"}
                        </span>
                      </div>
                    )}
                    {f.checkoutUrl ? (
                      <Button asChild className="w-full" data-testid={`button-featured-${f.templateId}`}>
                        <a href={f.checkoutUrl}>{t("subscriber.plans.choosePlan")}</a>
                      </Button>
                    ) : (
                      <Button variant="outline" disabled className="w-full" data-testid={`button-featured-${f.templateId}`}>
                        {t("subscriber.plans.featuredComingSoon")}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              ))}
              {showHomeInternetEntry && broadbandPlans.map((bp) => (
                <Card
                  key={bp.id}
                  data-testid={`card-add-home-internet-${bp.id}`}
                  className="border-dashed"
                >
                  <CardHeader>
                    <div className="flex items-center gap-2">
                      <Wifi className="h-5 w-5 text-muted-foreground" />
                      <CardTitle className="text-base">{bp.name}</CardTitle>
                    </div>
                    <CardDescription>{bp.description}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {(bp.downloadMbps || bp.uploadMbps) && (
                      <div className="text-xs text-muted-foreground mb-2">
                        Up to {bp.downloadMbps ?? "—"} Mbps down
                        {bp.uploadMbps ? ` / ${bp.uploadMbps} Mbps up` : ""}
                      </div>
                    )}
                    <div className="text-2xl font-bold mb-3">
                      {formatCurrency(bp.price, bp.currency || "USD", language)}
                      <span className="text-sm font-normal text-muted-foreground ml-1">/mo</span>
                    </div>
                    <Link to={`/me/broadband/availability?planId=${bp.id}`}>
                      <Button data-testid={`button-add-home-internet-${bp.id}`}>
                        Check availability <ArrowRight className="ml-2 h-4 w-4" />
                      </Button>
                    </Link>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Task #661: optional post-subscribe continuation. Reuses the exact
          NewNumberCard (shared activate-line endpoint + provisioner) inside a
          dialog. Dismissible — plan subscription is never gated on a line. */}
      <Dialog open={activateOffer} onOpenChange={setActivateOffer}>
        <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="dialog-activate-offer">
          <DialogHeader>
            <DialogTitle>{t("subscriber.plans.activateOfferTitle")}</DialogTitle>
            <DialogDescription>{t("subscriber.plans.activateOfferSubtitle")}</DialogDescription>
          </DialogHeader>
          <NewNumberCard />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setActivateOffer(false);
                // Jump to the existing port-in card for keep-my-number users.
                setTimeout(() => {
                  document
                    .getElementById("esim-number-section")
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 100);
              }}
              data-testid="button-activate-offer-port"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 mr-1.5" />
              {t("subscriber.plans.activateOfferPort")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setActivateOffer(false)}
              data-testid="button-activate-offer-later"
            >
              {t("subscriber.plans.activateOfferLater")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Change plan dialog */}
      <Dialog
        open={changeDialog.open}
        onOpenChange={(open) => setChangeDialog((d) => ({ ...d, open }))}
      >
        <DialogContent data-testid="dialog-change-plan">
          <DialogHeader>
            <DialogTitle>{t("subscriber.plans.confirmChange")}</DialogTitle>
            <DialogDescription>{t("subscriber.plans.prorationNote")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChangeDialog({ open: false, sub: null, planId: "" })}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() =>
                changeDialog.sub &&
                changePlanMutation.mutate({ id: changeDialog.sub.id, newPlanId: changeDialog.planId })
              }
              disabled={changePlanMutation.isPending}
              data-testid="button-confirm-change-plan"
            >
              {changePlanMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              {t("subscriber.plans.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel dialog */}
      <Dialog
        open={cancelDialog.open}
        onOpenChange={(open) => setCancelDialog((d) => ({ ...d, open }))}
      >
        <DialogContent data-testid="dialog-cancel-sub">
          <DialogHeader>
            <DialogTitle>{t("subscriber.plans.confirmCancel")}</DialogTitle>
            <DialogDescription>{t("subscriber.plans.cancelWarning")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="cancel-reason">{t("subscriber.plans.cancelReason")}</Label>
            <Textarea
              id="cancel-reason"
              value={cancelDialog.reason}
              onChange={(e) => setCancelDialog((d) => ({ ...d, reason: e.target.value }))}
              data-testid="input-cancel-reason"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCancelDialog({ open: false, subId: null, reason: "" })}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (cancelDialog.subId !== null) {
                  lifecycleMutation.mutate(
                    { id: cancelDialog.subId, action: "cancel", body: { reason: cancelDialog.reason || undefined } },
                    { onSuccess: () => setCancelDialog({ open: false, subId: null, reason: "" }) }
                  );
                }
              }}
              disabled={lifecycleMutation.isPending}
              data-testid="button-confirm-cancel"
            >
              {t("subscriber.plans.confirmCancel")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* SIM swap dialog */}
      <SimSwapDialog
        open={simSwap.open}
        onOpenChange={(open) => setSimSwap((s) => ({ ...s, open }))}
        mutation={simSwapMutation}
        subscriptionId={simSwap.subId}
        sub={simSwap.sub}
      />

      {/* Number change dialog */}
      <NumberChangeDialog
        open={numberChange.open}
        onOpenChange={(open) => setNumberChange((s) => ({ ...s, open }))}
        mutation={numberChangeMutation}
        subscriptionId={numberChange.subId}
        sub={numberChange.sub}
      />

      <EsimDialog
        subscriptionId={esim.subscriptionId}
        open={esim.open}
        onOpenChange={(open) => setEsim((s) => ({ ...s, open }))}
      />
    </SubscriberLayout>
  );
}

// Suppress unused warning
void Smartphone;
