import { ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { CommunicationsReviewPanel } from "@/components/communications/communications-settings";
import { useLanguage } from "@/components/LanguageProvider";

export default function CallRulesPage() {
  const { t } = useLanguage();
  return (
    <SubscriberLayout>
      <div className="mx-auto w-full max-w-5xl space-y-5">
        <Link href="/communications-review" className="inline-flex items-center gap-2 text-sm underline underline-offset-4"><ArrowLeft className="h-4 w-4" />{t("subscriber.assistant.back")}</Link>
        <h1 className="text-2xl font-bold">{t("subscriber.assistant.rules")}</h1>
        <CommunicationsReviewPanel />
      </div>
    </SubscriberLayout>
  );
}
