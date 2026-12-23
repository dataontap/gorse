import { Redirect } from "wouter";
import { useLanguage } from "@/components/LanguageProvider";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Skeleton } from "@/components/ui/skeleton";
import { RewardsCard } from "@/dot/Rewards";
import { isPortalPreviewSession, usePortalContext } from "@/hooks/use-portal";

export default function MeWallet() {
  const { t } = useLanguage();
  const portal = usePortalContext();
  if (isPortalPreviewSession() || portal.data?.preview) return <Redirect to="/me" />;

  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-wallet">
          {t("subscriber.nav.wallet")}
        </h1>
        {portal.isLoading ? <Skeleton className="h-64 w-full" /> : <RewardsCard showWalletActions />}
      </div>
    </SubscriberLayout>
  );
}
