// Task #731 — flagship "new number + GLOBAL PAYG" promotional offer.
//
// Rendered on every role's landing surface (subscriber home/plans, partner,
// curp, agent, admin/owner). STRICTLY gated server-side: the banner only
// renders after GET /api/v1/me/payg-offer POSITIVELY confirms the signed-in
// user has no current-environment, non-archived line (canonical oxio_lines
// check). Pending or erroring lookups render nothing (fail closed), and the
// banner disappears as soon as activation completes (offer refetch flips
// eligible to false) — the success panel is held in local state so the user
// still sees their new number + eSIM details.
//
// Accepting runs ONE guided server orchestration (POST /me/payg-offer/accept):
// Dot end user ensured, GLOBAL PAYG subscription created-or-reused (never
// duplicated), line provisioned via the shared provisioner, 30-day validity
// stamped, plan attached — ending with the new number and eSIM QR/LPA.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/components/LanguageProvider";
import { EsimPhoneSettings } from "@/components/EsimPhoneSettings";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Check, Copy, Globe, Loader2, Phone, Sparkles } from "lucide-react";

interface PaygOfferState {
  eligible: boolean;
  hasLine: boolean;
  hasPaygSubscription: boolean;
  paygSubscriptionStatus: string | null;
  plan: { id: string; name: string | null; price: string | null; currency: string | null } | null;
  prerequisites: { oxioConfigured: boolean; hasEndUserId: boolean };
}

interface AcceptResult {
  subscription?: { id: number; status: string };
  line?: {
    phoneNumber?: string | null;
    iccid?: string | null;
    activationCode?: string | null;
    activationUrl?: string | null;
    qrCodeDataUrl?: string | null;
  };
}

export function PaygOfferBanner({ className = "" }: { className?: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [areaCode, setAreaCode] = useState("");
  const [result, setResult] = useState<AcceptResult | null>(null);
  const [copied, setCopied] = useState(false);

  // Fail closed: nothing renders unless the server POSITIVELY says eligible.
  const offerQuery = useQuery<PaygOfferState>({ queryKey: ["/api/v1/me/payg-offer"] });
  const offer = offerQuery.data;

  const accept = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {};
      if (areaCode.trim()) body.preferredAreaCode = areaCode.trim();
      const res = await apiRequest("POST", "/api/v1/me/payg-offer/accept", body);
      return (await res.json()) as AcceptResult;
    },
    onSuccess: async (data) => {
      setResult(data);
      toast({ title: t("paygOffer.successTitle") });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/v1/me/payg-offer"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/me/line"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/v1/me/subscriptions"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/v1/me/oxio/history"] }),
      ]);
    },
    onError: (err: Error) =>
      toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const line = result?.line ?? null;
  const lpa = line
    ? line.activationUrl
      ? line.activationUrl.startsWith("LPA:")
        ? line.activationUrl
        : `LPA:${line.activationUrl}`
      : line.activationCode
        ? `LPA:${line.activationCode}`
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

  // Success panel survives the offer flipping to ineligible after activation.
  if (result) {
    return (
      <Card
        className={`border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20 ${className}`}
        data-testid="card-payg-offer-success"
      >
        <CardContent className="pt-6">
          <div className="flex flex-col items-center text-center space-y-3">
            <div className="flex items-center gap-2 font-semibold">
              <Check className="h-5 w-5 text-emerald-600" />
              {t("paygOffer.successTitle")}
            </div>
            {line?.qrCodeDataUrl && (
              <img
                src={line.qrCodeDataUrl}
                alt="eSIM activation QR"
                className="rounded-lg border bg-white p-2"
                width={180}
                height={180}
                data-testid="img-payg-offer-qr"
              />
            )}
            <p className="text-xs text-muted-foreground">{t("paygOffer.scanQr")}</p>
            {lpa && (
              <code
                className="block text-xs font-mono break-all text-muted-foreground"
                data-testid="text-payg-offer-lpa"
              >
                {lpa}
              </code>
            )}
            {lpa && (
              <Button variant="outline" size="sm" onClick={handleCopy} data-testid="button-copy-payg-offer-lpa">
                {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                {copied ? t("subscriber.esim.copied") : t("subscriber.esim.copyCode")}
              </Button>
            )}
            <div className="text-xs text-muted-foreground space-y-0.5">
              {line?.phoneNumber && (
                <div data-testid="text-payg-offer-phone">
                  {t("subscriber.home.phone")}: {line.phoneNumber}
                </div>
              )}
              {line?.iccid && (
                <div className="font-mono" data-testid="text-payg-offer-iccid">ICCID: {line.iccid}</div>
              )}
            </div>
            <EsimPhoneSettings className="w-full max-w-lg" />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (offer?.eligible !== true) return null;

  const priceLabel = offer.plan?.price
    ? `$${offer.plan.price} ${offer.plan.currency || "USD"}`
    : null;

  return (
    <Card
      className={`relative overflow-hidden border-primary/30 bg-gradient-to-br from-primary/10 via-background to-primary/5 ${className}`}
      data-testid="card-payg-offer"
    >
      <CardContent className="pt-6">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4">
          <div className="flex-1 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Badge className="gap-1" data-testid="badge-payg-offer">
                <Sparkles className="h-3 w-3" />
                {t("paygOffer.badge")}
              </Badge>
              {priceLabel && (
                <span className="text-xs text-muted-foreground">
                  {priceLabel} · {t("paygOffer.payg")}
                </span>
              )}
            </div>
            <h2 className="text-lg md:text-xl font-bold tracking-tight flex items-center gap-2">
              <Phone className="h-5 w-5 text-primary" />
              {t("paygOffer.title")}
            </h2>
            <p className="text-sm text-muted-foreground max-w-2xl">
              {offer.hasPaygSubscription ? t("paygOffer.existingSub") : t("paygOffer.subtitle")}
            </p>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Globe className="h-3.5 w-3.5" />
              {t("paygOffer.coverage")}
            </div>
          </div>
          <div className="w-full lg:w-72 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="payg-offer-area-code" className="text-xs">
                {t("paygOffer.areaCode")}
              </Label>
              <Input
                id="payg-offer-area-code"
                inputMode="numeric"
                maxLength={3}
                placeholder="415"
                value={areaCode}
                onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, "").slice(0, 3))}
                disabled={accept.isPending}
                data-testid="input-payg-offer-area-code"
              />
              <p className="text-xs text-muted-foreground">{t("paygOffer.areaCodeHint")}</p>
            </div>
            <Button
              className="w-full"
              onClick={() => accept.mutate()}
              disabled={accept.isPending}
              data-testid="button-accept-payg-offer"
            >
              {accept.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4 mr-2" />
              )}
              {accept.isPending ? t("paygOffer.activating") : t("paygOffer.accept")}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export default PaygOfferBanner;
