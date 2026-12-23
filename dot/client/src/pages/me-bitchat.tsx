import { ExternalLink, Users } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

// Official listings linked from https://bitchat.free/
const downloads = [
  { platform: "iphone", href: "https://apps.apple.com/us/app/bitchat-mesh/id6748219622" },
  { platform: "android", href: "https://play.google.com/store/apps/details?id=com.bitchat.droid" },
];

export default function MeBitchat() {
  const { t, language } = useLanguage();
  return (
    <SubscriberLayout>
      <article lang={language} className="max-w-2xl mx-auto space-y-6">
        <header>
          <h1 className="text-2xl font-bold">{t("subscriber.nav.bitchat")}</h1>
          <p className="mt-2 text-muted-foreground">{t("subscriber.bitchat.intro")}</p>
        </header>
        <Card>
          <CardContent className="p-4 sm:p-6 space-y-3">
            <h2 className="text-lg font-semibold">{t("subscriber.bitchat.download")}</h2>
            <p>{t("subscriber.bitchat.install")}</p>
            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3">
              {downloads.map(({ platform, href }) => (
                <Button key={platform} asChild variant="outline" className="min-h-11 h-auto whitespace-normal">
                  <a href={href} target="_blank" rel="noopener noreferrer" data-testid={`link-bitchat-${platform}`}>
                    {t(`subscriber.bitchat.${platform}`)}
                    <ExternalLink aria-hidden className="ml-2 h-4 w-4 shrink-0" />
                  </a>
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">{t("subscriber.bitchat.first")}</h2>
          <p className="flex gap-3 rounded-md bg-muted p-3 text-sm leading-relaxed">
            <Users aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
            {t("subscriber.bitchat.public")}
          </p>
          <ol className="list-decimal pl-6 space-y-3 marker:font-semibold">
            {["permissions", "nicknames", "mesh", "send"].map(step => (
              <li key={step} className="pl-1">{t(`subscriber.bitchat.${step}`)}</li>
            ))}
          </ol>
        </section>
        <section className="border-t pt-4">
          <h2 className="font-semibold">{t("subscriber.bitchat.empty")}</h2>
          <p className="mt-1 text-muted-foreground">{t("subscriber.bitchat.checks")}</p>
        </section>
      </article>
    </SubscriberLayout>
  );
}
