import { GLOBAL_PAYG_ID } from '@shared/global-templates';
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import type { Plan, UserSubscription } from "@shared/schema";
import { useLanguage } from "@/components/LanguageProvider";
import { Button } from "@/components/ui/button";

type TopUpSubscription = Pick<UserSubscription, "id" | "planId" | "status" | "metadata" | "expiresAt"> & {
  serviceType?: string | null;
};
type TopUpOptions = {
  eligible: boolean;
  reason: string | null;
  plan: Pick<Plan, "id" | "name" | "price" | "currency"> | null;
};

/** Opens Stripe checkout for more data. Manual purchases do not depend on auto-reload preferences or readiness. */
export function ManualTopUp({ subscriptions, hasLine }: {
  subscriptions: readonly TopUpSubscription[];
  hasLine: boolean;
}) {
  const { t } = useLanguage();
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

  if (!hasOwnedBase && !showUnavailable) return null;

  return (
    <>
      {(hasOwnedBase || showUnavailable) && (
        <div className="flex flex-col items-end gap-1">
          <Button
            size="sm"
            onClick={() => window.location.assign("/checkout?plan=global-payg")}
            disabled={!canTopUp}
            data-testid="button-top-up"
          >
            <Sparkles className="h-3.5 w-3.5 mr-1.5" />
            {t("subscriber.plans.topUp")}
          </Button>
          {canTopUp && paygPlan?.id === GLOBAL_PAYG_ID && (
            <p className="max-w-xs text-xs text-muted-foreground text-right">{t("subscriber.plans.paygValidity")}</p>
          )}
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
    </>
  );
}