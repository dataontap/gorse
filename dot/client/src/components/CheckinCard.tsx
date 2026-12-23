import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import type { CheckinStep } from "@shared/checkins";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EsimPhoneSettings } from "@/components/EsimPhoneSettings";
import { ScoreButtons } from "@/components/ScoreButtons";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

const LATER_KEY = "dot-checkin-later";
const DAY_MS = 24 * 60 * 60 * 1000;

function isWaiting(): boolean {
  try {
    return Date.now() < Number(window.localStorage.getItem(LATER_KEY) || 0);
  } catch {
    return false;
  }
}

/** One short question at a time while a new customer gets started. */
export function CheckinCard() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [waiting, setWaiting] = useState(isWaiting);
  // Kept until the customer finishes, because the next step opens as soon as this one is saved.
  const [answered, setAnswered] = useState<{ step: CheckinStep; ok: boolean } | null>(null);
  const checkin = useQuery<{ step: CheckinStep | "addPlan" | null; dataSeen: boolean }>({ queryKey: ["/api/v1/me/checkin"] });

  const later = () => {
    try { window.localStorage.setItem(LATER_KEY, String(Date.now() + DAY_MS)); } catch { /* Ask again next time. */ }
    setAnswered(null);
    setWaiting(true);
  };
  const finish = async () => {
    // After asking for help, give the customer a day before asking the same thing again.
    if (answered && !answered.ok) later();
    await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/checkin"] });
    setAnswered(null);
  };
  const save = useMutation({
    mutationFn: (answer: { step: CheckinStep; ok: boolean; score?: number }) => apiRequest("POST", "/api/v1/me/checkin", answer),
    onSuccess: async (_result, { step, ok, score }) => {
      if (score === undefined) return setAnswered({ step, ok });
      toast({ title: t("subscriber.checkin.thanks") });
      await finish();
    },
    onError: () => toast({ title: t("subscriber.checkin.failed"), variant: "destructive" }),
  });

  if (waiting) return null;
  const step = answered?.step ?? checkin.data?.step;
  if (!step) return null;

  if (answered) {
    return (
      <Card data-testid="card-checkin">
        <CardContent className="p-4 md:p-6 space-y-4">
          {!answered.ok && (
            <div className="space-y-3" data-testid="checkin-help">
              <h2 className="font-semibold">{t(`subscriber.checkin.${step}.help`)}</h2>
              {(step === "install" || step === "data") && <EsimPhoneSettings />}
              <div className="flex flex-wrap gap-2">
                {step === "install" && <Button asChild><Link href="/me/plans">{t("subscriber.checkin.openEsim")}</Link></Button>}
                <Button asChild variant="outline"><Link href="/me/support" data-testid="link-checkin-support">{t("subscriber.checkin.support")}</Link></Button>
              </div>
            </div>
          )}
          <div className="space-y-2">
            <h2 className="text-sm font-medium">{t("subscriber.checkin.recommend")}</h2>
            <ScoreButtons disabled={save.isPending} onSelect={(score) => save.mutate({ ...answered, score })} testIdPrefix="button-checkin-score" />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{t("subscriber.checkin.notLikely")}</span>
              <span>{t("subscriber.checkin.veryLikely")}</span>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void finish()} data-testid="button-checkin-skip">{t("subscriber.checkin.skip")}</Button>
        </CardContent>
      </Card>
    );
  }

  const seen = step === "data" && checkin.data?.dataSeen;
  return (
    <Card data-testid="card-checkin">
      <CardContent className="p-4 md:p-6 space-y-4">
        <h2 className="font-semibold" data-testid="text-checkin-question">{t(`subscriber.checkin.${seen ? "dataSeen" : step}.question`)}</h2>
        <div className="flex flex-wrap gap-2">
          {step === "addPlan" ? (
            <Button asChild><a href="/checkout?plan=global-payg" data-testid="link-checkin-add-plan">{t("subscriber.checkin.addPlan.action")}</a></Button>
          ) : (
            <>
              <Button disabled={save.isPending} onClick={() => save.mutate({ step, ok: true })} data-testid="button-checkin-yes">{t("subscriber.checkin.yes")}</Button>
              <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate({ step, ok: false })} data-testid="button-checkin-help">{t("subscriber.checkin.needHelp")}</Button>
            </>
          )}
          <Button variant="ghost" onClick={later} data-testid="button-checkin-later">{t("subscriber.checkin.later")}</Button>
        </div>
      </CardContent>
    </Card>
  );
}
