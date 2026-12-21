import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, CircleAlert, Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const API = "/api/admin/migration";
type StudyOptionState = { limit: string; maxAgeSeconds: string; nearRenewalWindowSeconds: string };
type Coverage = { dimension: string; available: number; missing: number; unknown: number; unsupported: number; coverage: number | null };
type Recommendation = {
  rank: number; path: string; disposition: string; matchedCount: number; excludedCount: number; unknownCount: number;
  confidence: { level: string; reasons: string[] }; tradeoffs: string[];
};
type StudyResponse = {
  report: {
    evaluatedAt: string; coverage: Coverage[]; joinCoverage: { joinCoverage: number | null; approvedRule: boolean | null; message: string };
    freshness: { maxAgeSeconds: number | null; states: Record<string, number> };
    cohorts: Array<{ name: string; counts: Record<string, number> }>;
    recommendations: Recommendation[]; explanation: string[];
  };
  sample: { totalAcceptedSyntheticRecords: number; returnedRecords: number; limit: number; truncated: boolean; coverageStatement: string; sourceApproval: string };
  unavailableEvidence: { sourceHealth: string; priorMigrationOutcomes: string; reason: string };
  persistence: { status: string; reason: string };
};

function requestError(error: unknown) {
  return error instanceof Error ? error.message : "The cohort study could not be loaded.";
}
function percent(value: number | null) {
  return value === null ? "Unknown" : `${Math.round(value * 100)}%`;
}

/**
 * Standalone display component.  The migration page agent can render it for a
 * selected project without granting any selection, approval, or dispatch path.
 */
export function MigrationStudies({ projectId, className }: { projectId: string; className?: string }) {
  const [draft, setDraft] = useState<StudyOptionState>({ limit: "100", maxAgeSeconds: "", nearRenewalWindowSeconds: "" });
  const [options, setOptions] = useState<StudyOptionState>(draft);
  const queryKey = [API, "projects", projectId, "studies", options];
  const result = useQuery<StudyResponse>({
    queryKey,
    enabled: Boolean(projectId),
    queryFn: async () => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options)) if (value.trim()) params.set(key, value.trim());
      const response = await fetch(`${API}/projects/${projectId}/studies?${params.toString()}`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
  });
  const data = result.data;

  return (
    <section className={className} aria-label="Migration cohort study" data-testid={`migration-studies-${projectId}`}>
      <Alert className="mb-4 border-amber-300 bg-amber-50/50 dark:bg-amber-950/15">
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>Owner-only synthetic cohort study — read only</AlertTitle>
        <AlertDescription>Study candidates are not safe, approved, selected, or executable. This view makes no provider, network, migration, or persistence write.</AlertDescription>
      </Alert>
      <Card className="mb-4">
        <CardHeader><CardTitle className="text-base">Bounded study options</CardTitle><CardDescription>These display options do not create an approval, threshold, grouping rule, or pilot size.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="study-limit">Sample limit (1–250)</Label><Input id="study-limit" className="mt-1 w-32" type="number" min="1" max="250" value={draft.limit} onChange={(event) => setDraft({ ...draft, limit: event.target.value })} /></div>
          <div><Label htmlFor="study-age">Maximum age seconds (optional)</Label><Input id="study-age" className="mt-1 w-48" type="number" min="1" value={draft.maxAgeSeconds} onChange={(event) => setDraft({ ...draft, maxAgeSeconds: event.target.value })} /></div>
          <div><Label htmlFor="study-renewal">Near-renewal seconds (optional)</Label><Input id="study-renewal" className="mt-1 w-48" type="number" min="0" value={draft.nearRenewalWindowSeconds} onChange={(event) => setDraft({ ...draft, nearRenewalWindowSeconds: event.target.value })} /></div>
          <Button onClick={() => setOptions(draft)} disabled={result.isFetching}><RefreshCw className="mr-1.5 h-4 w-4" />Refresh study</Button>
        </CardContent>
      </Card>
      {result.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>}
      {result.error && <Alert variant="destructive"><CircleAlert className="h-4 w-4" /><AlertTitle>Study unavailable</AlertTitle><AlertDescription>{requestError(result.error)}</AlertDescription></Alert>}
      {data && <div className="space-y-4">
        <Card><CardHeader><CardTitle className="flex items-center gap-2 text-base"><BarChart3 className="h-4 w-4" />Sample coverage</CardTitle><CardDescription>{data.sample.coverageStatement}</CardDescription></CardHeader><CardContent className="space-y-2 text-sm">
          <p>{data.sample.returnedRecords} displayed of {data.sample.totalAcceptedSyntheticRecords} accepted synthetic record(s){data.sample.truncated ? " (bounded sample)" : ""}. Source approval: <Badge variant="secondary">{data.sample.sourceApproval}</Badge></p>
          <p className="text-muted-foreground">Health: {data.unavailableEvidence.sourceHealth} · Prior outcomes: {data.unavailableEvidence.priorMigrationOutcomes}. {data.unavailableEvidence.reason}</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="text-base">Typed field and join coverage</CardTitle><CardDescription>{data.report.joinCoverage.message}</CardDescription></CardHeader><CardContent className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-sm"><thead className="border-b text-muted-foreground"><tr><th className="p-2">Field</th><th className="p-2">Available</th><th className="p-2">Missing</th><th className="p-2">Unknown</th><th className="p-2">Unsupported</th><th className="p-2">Coverage</th></tr></thead><tbody>{data.report.coverage.map((item) => <tr key={item.dimension} className="border-b"><td className="p-2 font-medium">{item.dimension}</td><td className="p-2">{item.available}</td><td className="p-2">{item.missing}</td><td className="p-2">{item.unknown}</td><td className="p-2">{item.unsupported}</td><td className="p-2">{percent(item.coverage)}</td></tr>)}</tbody></table>
          <p className="mt-3 text-xs text-muted-foreground">Account join coverage: {percent(data.report.joinCoverage.joinCoverage)}. Approved whole-account rule: {data.report.joinCoverage.approvedRule === null ? "not applicable to line study" : String(data.report.joinCoverage.approvedRule)}.</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="text-base">Cohort signals and freshness</CardTitle><CardDescription>Counts describe the displayed sample only; they do not set a pilot size or select members.</CardDescription></CardHeader><CardContent className="space-y-3 text-sm">
          <p>Maximum age: {data.report.freshness.maxAgeSeconds ?? "not evaluated"}. {Object.entries(data.report.freshness.states).map(([state, count]) => `${state}: ${count}`).join(" · ")}</p>
          <div className="grid gap-2 md:grid-cols-3">{data.report.cohorts.map((cohort) => <div key={cohort.name} className="rounded-md border p-3"><p className="font-medium">{cohort.name.replace(/_/g, " ")}</p><p className="mt-1 text-xs text-muted-foreground">{Object.entries(cohort.counts).map(([state, count]) => `${state}: ${count}`).join(" · ")}</p></div>)}</div>
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="text-base">Ranked planning paths</CardTitle><CardDescription>Rank is deterministic study-signal ordering, not a success prediction, causal claim, or execution recommendation.</CardDescription></CardHeader><CardContent className="space-y-3">{data.report.recommendations.map((item) => <div key={item.path} className="rounded-md border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">#{item.rank} {item.path.replace(/_/g, " ")}</p><Badge variant={item.disposition === "study_candidate" ? "secondary" : "destructive"}>{item.disposition.replace(/_/g, " ")}</Badge></div><p className="mt-1 text-sm text-muted-foreground">Coverage confidence: {item.confidence.level}; matched {item.matchedCount}, excluded {item.excludedCount}, unknown {item.unknownCount}.</p><ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">{[...item.confidence.reasons, ...item.tradeoffs].map((reason, index) => <li key={`${item.path}-${index}`}>{reason}</li>)}</ul></div>)}</CardContent></Card>
        <Alert><CircleAlert className="h-4 w-4" /><AlertTitle>Study limits</AlertTitle><AlertDescription><ul className="list-disc pl-5">{[...data.report.explanation, `Report persistence: ${data.persistence.status}. ${data.persistence.reason}`].map((item, index) => <li key={index}>{item}</li>)}</ul></AlertDescription></Alert>
      </div>}
    </section>
  );
}