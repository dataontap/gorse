import { ClipboardCheck } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { CommunicationsReviewPanel } from "@/components/communications/communications-settings";

export default function CommunicationsReviewPage() {
  return (
    <SubscriberLayout>
      <main className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <ClipboardCheck className="h-6 w-6 text-primary" />
            Communications review & governance
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage your personal communications preferences and save changes to your profile. Organization controls and review queues are available only to authorized accounts.
          </p>
        </header>
        <CommunicationsReviewPanel />
      </main>
    </SubscriberLayout>
  );
}
