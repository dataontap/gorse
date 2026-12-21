import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import type { Plan, UserSubscription } from "@shared/schema";
import { useLanguage } from "@/components/LanguageProvider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

type TopUpSubscription = Pick<UserSubscription, "id" | "planId" | "status" | "metadata" | "expiresAt"> & {
  serviceType?: string | null;
};
type TopUpOptions = {
  eligible: boolean;
  reason: string | null;
  plan: Pick<Plan, "id" | "name" | "price" | "currency"> | null;
};

const MAX_QUEUE_QUANTITY = 5;
const QUEUE_QUANTITIES = [1, 2, 3, 4, 5] as const;

function formatPrice(plan: TopUpOptions["plan"], language: string, quantity = 1) {
  if (plan?.price == null || plan.price === "") return "—";
  const amount = Number(plan.price) * quantity;
  if (!Number.isFinite(amount)) return "—";
  const currency = plan.currency || "USD";
  try {
    return new Intl.NumberFormat(language, { style: "currency", currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

type TopUpBatchResult = {
  requested: number;
  completed: number;
  confirmedCount: number;
  lastResult: any;
};

/** Manual purchases do not depend on auto-reload preferences or readiness. */
export function ManualTopUp({ subscriptions, hasLine }: {
  subscriptions: readonly TopUpSubscription[];
  hasLine: boolean;
}) {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState<number>(1);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const submitting = useRef(false);
  const optionsQuery = useQuery<TopUpOptions>({
    queryKey: ["/api/v1/me/subscriptions/topup-options"],
    enabled: hasLine,
  });
  const paygPlan = optionsQuery.data?.plan ?? null;
  const hasCurrentWirelessBase = subscriptions.some((sub) =>
    (sub.serviceType ?? "wireless") === "wireless" && sub.status === "active"
    && (sub.metadata as Record<string, unknown> | null)?.topUp !== true,
  );
  const hasOwnedBase = hasLine && !!paygPlan
    && subscriptions.some((sub) =>
      (sub.serviceType ?? "wireless") === "wireless"
      && sub.status === "active"
      && sub.planId === paygPlan.id
      && (sub.metadata as Record<string, unknown> | null)?.topUp !== true,
    );
  // Local validity dates are display-only; the canonical server options decide
  // whether an active line can buy another allowance after the original window.
  const canTopUp = hasOwnedBase && optionsQuery.isSuccess && !optionsQuery.isError
    && optionsQuery.data?.eligible === true;
  const unavailableReason = optionsQuery.isError
    ? optionsQuery.error.message
    : optionsQuery.data?.reason;
  const showUnavailable = hasLine && hasCurrentWirelessBase && optionsQuery.isError;

  const invalidateTopUpCaches = () =>
    Promise.all([
      ["/api/v1/me/subscriptions"],
      ["/api/v1/me/line/plan-status"],
      ["/api/v1/me/plan-balances"],
      ["/api/v1/me/auto-reload"],
      ["/api/v1/me/subscriptions/topup-options"],
    ].map((queryKey) => client.invalidateQueries({ queryKey })));

  const mutation = useMutation<TopUpBatchResult, Error, number>({
    mutationFn: async (count: number) => {
      const targetCount = Math.max(1, Math.min(MAX_QUEUE_QUANTITY, Math.floor(count)));
      let completed = 0;
      let confirmedCount = 0;
      let lastResult: any = null;
      for (let i = 0; i < targetCount; i++) {
        if (targetCount > 1) setProgress({ current: i + 1, total: targetCount });
        try {
          const response = await apiRequest("POST", "/api/v1/me/subscriptions/topup");
          lastResult = await response.json().catch(() => null);
          completed += 1;
          if (["attached", "already_attached"].includes(lastResult?.oxioPlan?.outcome)) {
            confirmedCount += 1;
          }
        } catch (err) {
          if (completed > 0) {
            await invalidateTopUpCaches();
            const message = err instanceof Error ? err.message : "Top-up failed.";
            throw new Error(`Completed ${completed} of ${targetCount} allotments before stopping: ${message}`);
          }
          throw err;
        }
      }
      return { requested: targetCount, completed, confirmedCount, lastResult };
    },
    onSuccess: async (batch) => {
      setOpen(false);
      setQuantity(1);
      await invalidateTopUpCaches();
      const allConfirmed = batch.confirmedCount === batch.completed;
      if (batch.completed === 1) {
        toast({
          title: t(allConfirmed ? "subscriber.plans.topUpSuccess" : "subscriber.plans.topUpMockRecorded"),
          description: t(allConfirmed ? "subscriber.plans.topUpConfirmedDescription" : "subscriber.plans.topUpUnconfirmedDescription"),
        });
      } else {
        toast({
          title: allConfirmed
            ? `${batch.completed} data top-ups queued on your line (+${batch.completed} GB).`
            : `${batch.completed} mock top-ups recorded (${batch.confirmedCount} carrier-confirmed).`,
          description: t(allConfirmed ? "subscriber.plans.topUpConfirmedDescription" : "subscriber.plans.topUpUnconfirmedDescription"),
        });
      }
    },
    onError: (error: Error) =>
      toast({ title: t("common.error"), description: error.message, variant: "destructive" }),
    onSettled: () => {
      submitting.current = false;
      setProgress(null);
    },
  });

  // The ref also rejects a second click before React renders pending state.
  const confirm = () => {
    if (!canTopUp || mutation.isPending || submitting.current) return;
    submitting.current = true;
    mutation.mutate(quantity);
  };
  const unitPrice = formatPrice(paygPlan, language, 1);
  const totalPrice = formatPrice(paygPlan, language, quantity);

  if (!hasOwnedBase && !showUnavailable && !open) return null;

  return (
    <>
      {(hasOwnedBase || showUnavailable) && (
        <div className="flex flex-col items-end gap-1">
          <Button
            size="sm"
            onClick={() => { setQuantity(1); setOpen(true); }}
            disabled={!canTopUp || mutation.isPending}
            data-testid="button-top-up"
          >
            <Sparkles className="h-3.5 w-3.5 mr-1.5" />
            {t("subscriber.plans.topUp")}
          </Button>
          {!canTopUp && unavailableReason && (
            <p className="max-w-xs text-xs text-muted-foreground text-right" role="status" data-testid="manual-top-up-unavailable">
              {unavailableReason}
            </p>
          )}
          {optionsQuery.isError && (
            <Button variant="outline" size="sm" disabled={optionsQuery.isFetching}
              onClick={() => void optionsQuery.refetch()} data-testid="retry-top-up-options">
              {optionsQuery.isFetching ? "Retrying…" : "Try again"}
            </Button>
          )}
        </div>
      )}
      <Dialog open={open} onOpenChange={(next) => { if (!mutation.isPending) setOpen(next); }}>
        <DialogContent className="max-w-md" data-testid="dialog-top-up">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5" />
              {t("subscriber.plans.topUpTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("subscriber.plans.topUpDescription", { plan: paygPlan?.name || "Global PAYG", price: totalPrice })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">How many +1 GB allotments to buy &amp; queue</p>
              <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Top-up quantity">
                {QUEUE_QUANTITIES.map((count) => {
                  const selected = quantity === count;
                  return (
                    <Button
                      key={count}
                      type="button"
                      size="sm"
                      variant={selected ? "default" : "outline"}
                      disabled={mutation.isPending}
                      onClick={() => setQuantity(count)}
                      aria-pressed={selected}
                      data-testid={`button-top-up-qty-${count}`}
                    >
                      +{count} GB
                    </Button>
                  );
                })}
              </div>
            </div>
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs space-y-1" data-testid="top-up-summary">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Allotments queued</span>
                <span className="font-medium font-mono">{quantity} × 1 GB ({unitPrice} each)</span>
              </div>
              <div className="flex justify-between gap-2 text-sm">
                <span className="text-muted-foreground">Total</span>
                <span className="font-semibold font-mono" data-testid="top-up-total-price">{totalPrice}</span>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={mutation.isPending} data-testid="button-top-up-cancel">
              {t("common.cancel")}
            </Button>
            <Button onClick={confirm} disabled={!canTopUp || mutation.isPending} data-testid="button-top-up-confirm">
              {mutation.isPending
                ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                : <Sparkles className="h-4 w-4 mr-2" />}
              {progress
                ? `Queueing ${progress.current} of ${progress.total}…`
                : quantity > 1
                  ? `Confirm ${quantity} top-ups (${totalPrice})`
                  : t("subscriber.plans.topUpConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}