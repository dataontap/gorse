import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { ESIM_APN } from "@shared/esim-setup";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";

/** The APN and roaming settings a phone needs once the eSIM is installed. */
export function EsimPhoneSettings({ className = "" }: { className?: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(ESIM_APN);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    }
  }

  return (
    <section className={`rounded-lg border bg-card text-card-foreground p-4 text-left text-sm space-y-3 ${className}`} data-testid="esim-phone-settings">
      <div>
        <h3 className="font-semibold">{t("subscriber.esim.setupTitle")}</h3>
        <p className="text-muted-foreground mt-1">{t("subscriber.esim.setupIntro")}</p>
      </div>
      <dl className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt>APN</dt>
          <dd className="flex items-center gap-2">
            <code className="font-mono font-semibold" data-testid="text-esim-apn">{ESIM_APN}</code>
            <Button type="button" variant="outline" size="sm" onClick={() => void copy()} data-testid="button-copy-apn">
              {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
              {copied ? t("subscriber.esim.copied") : t("subscriber.esim.setupCopy")}
            </Button>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt>{t("subscriber.esim.setupRoaming")}</dt>
          <dd className="font-semibold">{t("subscriber.esim.setupOn")}</dd>
        </div>
      </dl>
      <div className="space-y-2 text-muted-foreground">
        <p><strong className="text-foreground">iPhone:</strong> {t("subscriber.esim.setupIphone", { apn: ESIM_APN })}</p>
        <p><strong className="text-foreground">Android:</strong> {t("subscriber.esim.setupAndroid", { apn: ESIM_APN })}</p>
        <p>{t("subscriber.esim.setupFinish")}</p>
      </div>
    </section>
  );
}
