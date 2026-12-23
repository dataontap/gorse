import { useEffect, useState } from "react";
import { GLOBAL_PAYG_URL } from "@shared/agent-links";
import { ESIM_APN } from "@shared/esim-setup";
import { EsimPhoneSettings } from "@/components/EsimPhoneSettings";
import { Check, Copy, ExternalLink } from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";

// Agents connect from their own servers, so this is always the published address.
const DOT_MCP_ADDRESS = "https://gorse.dotmobile.app/mcp/esim";

interface Agent {
  id: string;
  name?: string;
  url?: string;
  steps: number;
  note?: boolean;
}

const AGENTS: Agent[] = [
  { id: "muse", name: "Muse", url: "https://muse.ai", steps: 2 },
  { id: "claude", name: "Claude", url: "https://claude.ai/customize/connectors", steps: 3, note: true },
  { id: "grok", name: "Grok", url: "https://grok.com/connectors", steps: 3 },
  { id: "gemini", name: "Gemini", url: "https://gemini.google.com/apps", steps: 3, note: true },
  { id: "perplexity", name: "Perplexity", url: "https://www.perplexity.ai/plugins", steps: 3, note: true },
  { id: "instinct", name: "Instinct", url: "https://app.instinct.com", steps: 2, note: true },
  { id: "other", steps: 3 },
];

function CopyButton({ text, label, testId, primary }: { text: string; label: string; testId: string; primary?: boolean }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      toast({ title: t("subscriber.agents.copyFailed"), variant: "destructive" });
    }
  }

  return (
    <Button type="button" className="max-w-full h-auto min-h-10 whitespace-normal" variant={primary ? "default" : "outline"} onClick={() => void copy()} data-testid={testId}>
      {copied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
      <span aria-live="polite">{copied ? t("subscriber.agents.copied") : label}</span>
    </Button>
  );
}

export default function MeAgents() {
  const { t } = useLanguage();
  const steps = ["profile", "install", "register", "data", "settings", "test"].map(key => ({
    key, text: t(`subscriber.agents.${key}`, { apn: ESIM_APN }),
  }));
  const instructions = [
    t("subscriber.agents.prompt"),
    t("subscriber.agents.intro"),
    t("subscriber.agents.skip"),
    steps.map(({ text }, i) => `${i + 1}. ${text}`).join("\n"),
    `${t("subscriber.agents.dataRule")}\n${GLOBAL_PAYG_URL}`,
    t("subscriber.agents.phoneRule"),
    `iPhone: ${t("subscriber.esim.setupIphone", { apn: ESIM_APN })}`,
    `Android: ${t("subscriber.esim.setupAndroid", { apn: ESIM_APN })}`,
    t("subscriber.agents.connector", { address: DOT_MCP_ADDRESS }),
  ].join("\n\n");

  return (
    <SubscriberLayout>
      <div className="p-4 md:p-8 max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold" data-testid="text-agents-title">{t("subscriber.agents.title")}</h1>
          <p className="text-muted-foreground mt-1">{t("subscriber.agents.intro")}</p>
        </div>

        <Card>
          <CardContent className="p-4 md:p-6 space-y-3 text-sm [overflow-wrap:anywhere]">
            <h2 className="text-lg font-semibold">{t("subscriber.agents.path")}</h2>
            <p className="text-muted-foreground">{t("subscriber.agents.skip")}</p>
            <ol className="list-decimal pl-5 space-y-3 marker:font-semibold" data-testid="setup-steps">
              {steps.map(({ key, text }) => (
                <li key={key}>
                  <span>{text}</span>
                  {key === "data" && (
                    <a className="block mt-1 underline font-medium" href={GLOBAL_PAYG_URL} data-testid="link-add-data">
                      {t("subscriber.agents.addData")} · GLOBAL PAYG
                    </a>
                  )}
                  {key === "settings" && (
                    <details className="mt-1">
                      <summary className="cursor-pointer font-medium">{t("subscriber.agents.devices")}</summary>
                      <EsimPhoneSettings className="mt-2" />
                    </details>
                  )}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>

        <div>
          <h2 className="text-lg font-semibold">{t("subscriber.agents.choose")}</h2>
          <p className="text-sm text-muted-foreground">{t("subscriber.agents.guest")}</p>
        </div>
        <Card>
          <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-medium">{t("subscriber.agents.address")}</h2>
              <code className="block mt-1 text-sm break-all select-all" data-testid="text-mcp-address">{DOT_MCP_ADDRESS}</code>
            </div>
            <CopyButton text={DOT_MCP_ADDRESS} label={t("subscriber.agents.copyAddress")} testId="button-copy-mcp-address" />
          </CardContent>
        </Card>

        <Tabs defaultValue="muse">
          <TabsList className="flex flex-wrap h-auto justify-start gap-1" aria-label={t("subscriber.agents.choose")}>
            {AGENTS.map((agent) => (
              <TabsTrigger key={agent.id} value={agent.id} data-testid={`tab-agent-${agent.id}`}>
                {agent.name ?? t("subscriber.agents.other")}
              </TabsTrigger>
            ))}
          </TabsList>

          {AGENTS.map((agent) => (
            <TabsContent key={agent.id} value={agent.id} className="mt-4">
              <Card>
                <CardContent className="p-4 md:p-6 space-y-5">
                  <ol className="list-decimal pl-5 space-y-2 text-sm">
                    {Array.from({ length: agent.steps }, (_, i) => (
                      <li key={i}>{t(`subscriber.agents.${agent.id}.${i + 1}`)}</li>
                    ))}
                  </ol>
                  {agent.note && <p className="text-sm text-muted-foreground">{t(`subscriber.agents.${agent.id}.note`)}</p>}

                  <div className="flex flex-wrap gap-2">
                    <CopyButton primary text={instructions} label={t("subscriber.agents.copyInstructions")} testId={`button-copy-instructions-${agent.id}`} />
                    {agent.url && (
                      <Button variant="outline" asChild>
                        <a href={agent.url} target="_blank" rel="noopener noreferrer" data-testid={`link-open-${agent.id}`}>
                          {t("subscriber.agents.open", { agent: agent.name! })}
                          <ExternalLink className="h-4 w-4 ml-2" />
                        </a>
                      </Button>
                    )}
                  </div>

                  <div>
                    <h2 className="text-sm font-medium mb-2">
                      {t("subscriber.agents.message", { agent: agent.name ?? t("subscriber.agents.anyAgent") })}
                    </h2>
                    <pre className="rounded-md bg-muted p-3 text-sm font-sans whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid={`text-instructions-${agent.id}`}>{instructions}</pre>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          ))}
        </Tabs>

        <p className="text-sm text-muted-foreground" data-testid="text-agents-limits">{t("subscriber.agents.limits")}</p>
      </div>
    </SubscriberLayout>
  );
}
