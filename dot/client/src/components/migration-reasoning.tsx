import { useState } from "react";
import { BrainCircuit, Loader2, ShieldCheck } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

type ReasoningSurface = "cohort-selection" | "migration-control";

type ReasoningResponse = {
  available: boolean;
  answer?: string;
  reason?: string;
  observationVersion?: string;
};

const surfaceCopy: Record<ReasoningSurface, { title: string; description: string; placeholder: string }> = {
  "cohort-selection": {
    title: "Cohort selection reasoning",
    description: "Aggregate cohort observations only. This advisor cannot select members or freeze a cohort.",
    placeholder: "Ask about aggregate cohort readiness or what is unavailable…",
  },
  "migration-control": {
    title: "Migration control reasoning",
    description: "Versioned observations and approved policy outcomes only. This advisor cannot approve or dispatch.",
    placeholder: "Ask about approved policy outcomes, evidence status, or wave counts…",
  },
};

export function MigrationReasoningPanel({
  projectId,
  surface,
  className,
}: {
  projectId: string;
  surface: ReasoningSurface;
  className?: string;
}) {
  const copy = surfaceCopy[surface];
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<ReasoningResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function ask() {
    const trimmed = question.trim();
    if (!trimmed || isLoading) return;
    setIsLoading(true);
    setResult(null);
    try {
      const response = await apiRequest(
        "POST",
        `/api/admin/migration/projects/${projectId}/reasoning/${surface}`,
        { question: trimmed },
      );
      setResult(await response.json() as ReasoningResponse);
    } catch (error) {
      setResult({
        available: false,
        reason: error instanceof Error ? error.message : "Migration reasoning is unavailable.",
      });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Card className={className} data-testid={`migration-reasoning-${surface}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <BrainCircuit className="h-4 w-4" /> {copy.title}
            </CardTitle>
            <CardDescription className="mt-1">{copy.description}</CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0">Read-only</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <Textarea
          value={question}
          onChange={(event) => setQuestion(event.target.value.slice(0, 800))}
          placeholder={copy.placeholder}
          maxLength={800}
          aria-label={`${copy.title} question`}
        />
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">{question.length}/800</span>
          <Button onClick={ask} disabled={!question.trim() || isLoading}>
            {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
            Ask advisor
          </Button>
        </div>
        {result && (
          <Alert variant={result.available ? "default" : "destructive"}>
            <AlertTitle>{result.available ? "Read-only reasoning" : "Reasoning unavailable"}</AlertTitle>
            <AlertDescription className="whitespace-pre-wrap">
              {result.available ? result.answer : result.reason}
              {result.observationVersion ? <span className="mt-2 block text-xs">Observation: {result.observationVersion}</span> : null}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

/** Render both isolated reasoning contexts for a selected migration project. */
export function MigrationReasoning({ projectId, className }: { projectId: string; className?: string }) {
  return (
    <section className={className} aria-label="Migration reasoning">
      <div className="grid gap-4 xl:grid-cols-2">
        <MigrationReasoningPanel projectId={projectId} surface="cohort-selection" />
        <MigrationReasoningPanel projectId={projectId} surface="migration-control" />
      </div>
    </section>
  );
}