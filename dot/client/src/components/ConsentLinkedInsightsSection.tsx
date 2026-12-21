import { AlertTriangle, HelpCircle, ShieldCheck, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { consentIntroCopy, consentLinkedInsights } from "@/lib/consent-insights-definitions";

export function InfoPopover({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0 text-muted-foreground"
          aria-label={`Definition: ${title}`}
          data-testid={testId}
        >
          <HelpCircle className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[90vw] max-h-96 overflow-y-auto text-sm" align="end">
        <div className="font-medium mb-2">{title}</div>
        <div className="space-y-2 text-muted-foreground">{children}</div>
      </PopoverContent>
    </Popover>
  );
}

export function ConsentLinkedInsightsSection({ framing }: { framing: "brandiq" | "risk" }) {
  const accent = framing === "risk" ? "text-red-600" : "text-fuchsia-600";
  return (
    <Card data-testid={`consent-linked-section-${framing}`}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 flex-wrap">
          <ShieldCheck className={`h-5 w-5 ${accent}`} />
          Consent-Linked Data Reports and Insights
          <Badge variant="outline" className="ml-1">Coming soon</Badge>
        </CardTitle>
        <CardDescription className="max-w-full break-words">{consentIntroCopy[framing]}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 grid-cols-1 md:grid-cols-2 min-w-0">
        {consentLinkedInsights.map((item) => {
          const emphasized = framing === "risk" && item.fraudRelevant;
          return (
            <div
              key={item.id}
              className={`min-w-0 rounded-lg border p-3 space-y-2 ${emphasized ? "border-red-200 bg-red-50/40 dark:border-red-900/50 dark:bg-red-950/20" : ""}`}
              data-testid={`consent-insight-${item.id}`}
            >
              <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="min-w-0">
                  <div className="font-medium break-words flex items-center gap-2 flex-wrap">
                    {item.title}
                    {emphasized && (
                      <Badge className="bg-red-600 text-white">Fraud signal</Badge>
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground mt-1 break-words">{item.summary}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Badge variant="secondary" className="whitespace-nowrap">
                    <Sparkles className="h-3 w-3 mr-1" />
                    Stub
                  </Badge>
                  <InfoPopover title={item.title} testId={`info-consent-${item.id}`}>
                    <div>
                      <span className="font-medium text-foreground">Description / value: </span>
                      {item.valueForClients}
                    </div>
                    <div>
                      <span className="font-medium text-foreground">Dot explanation: </span>
                      {item.oxioExplanation}
                    </div>
                    {item.calloutNote && (
                      <div>
                        <span className="font-medium text-foreground">Constraint note: </span>
                        {item.calloutNote}
                      </div>
                    )}
                  </InfoPopover>
                </div>
              </div>
              {item.calloutNote && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20 p-2 text-xs text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  <span className="break-words">{item.calloutNote}</span>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
