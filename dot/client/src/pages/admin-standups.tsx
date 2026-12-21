// Task #764 — StandUps & Meetings hub: recurring Platform Change Digests.
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  ArrowLeft,
  CalendarClock,
  CalendarDays,
  Download,
  FileText,
  FileSpreadsheet,
  Rocket,
  GitCommitHorizontal,
  Wrench,
  Lightbulb,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  History,
  CheckCircle2,
  CircleHelp,
  XCircle,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { DigestAudio } from "@/components/digest-audio";
import { DigestRefresh } from "@/components/digest-refresh";

interface Headline {
  deployCount: number;
  commitCount: number;
  mopCount: number;
  retroCount: number;
  alertOccurrences: number;
}

interface DigestCoverage {
  periodStart: string;
  periodEnd: string;
  commits: { bounded: true; complete: boolean; through: string | null };
  deployments: { bounded: true; complete: boolean; through: string | null };
  operationalInputs: { bounded: true; capturedForPeriod: boolean | null };
}

interface DigestProvenance {
  commits: { source: string; method: string };
  deployments: { source: string; method: string };
  operationalInputs: { source: string };
}

interface DigestSummary {
  id: string;
  periodType: "weekly" | "monthly";
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  status: string;
  headline: Headline;
  aiGenerated: boolean;
  generatedBy: string;
  generatedAt: string;
  mirrorStale?: boolean;
  regenerationWouldHelp?: boolean;
  evidence?: DigestEvidence;
  coverage?: DigestCoverage | null;
  provenance?: DigestProvenance | null;
}

interface MirrorInfo {
  configured: boolean | null;
  latestCommitDate: string | null;
  staleCount: number;
  checkedAt?: string | null;
  error?: string;
}

interface DigestEvidence {
  source: {
    kind: "gitlab-mirror" | "local-git" | "unknown" | string;
    label: string;
    configured: boolean | null;
    latestCommitAt: string | null;
    checkedAt: string | null;
    error?: string;
  };
  commits: CoverageEvidence;
  deploymentCoverage: CoverageEvidence;
  operationalInputs: {
    trustworthy: boolean;
    capturedForPeriod: boolean | null;
    reason: string;
  };
  deployments: {
    inferredCount: number;
    releaseTagCount: number;
    unknownProvenanceCount?: number;
    label: "inferred" | "unknown" | string;
    disclaimer: string;
  };
}

interface CoverageEvidence {
  coverage: "complete" | "partial" | "unknown" | string;
  trustworthy: boolean;
  coverageThrough: string | null;
  expectedThrough: string;
  reason: string;
}

interface DigestDetail extends DigestSummary {
  mirrorStale?: boolean;
  narrative: string | null;
  sourceData: {
    commits: { shortSha: string; subject: string; authorName: string; date: string }[];
    deployments: {
      shortSha: string;
      subject: string;
      authorName: string;
      date: string;
      tag: string | null;
      source?: string;
      evidence?: string;
    }[];
    mops: { mopNumber: string; title: string; changeType: string; status: string }[];
    retrospectives: { title: string; sourceType: string; sourceLabel: string | null; eureka: string | null }[];
    alerts: { occurrenceCount: number; distinctAlerts: number; criticalCount: number };
    mirrorLatestCommitAt?: string | null;
    provenance?: {
      commits?: { source?: string; method?: string };
      deployments?: { source?: string; method?: string };
      operationalInputs?: { source?: string };
    };
  };
  source?: MirrorInfo;
}

function fmtDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "unknown date"
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function coverageLabel(coverage: CoverageEvidence | undefined): string {
  if (!coverage || coverage.coverage === "unknown") return "coverage unknown";
  if (coverage.coverage === "partial") return "partial coverage";
  return "full coverage";
}

function CoverageBadge({ coverage, label }: { coverage?: CoverageEvidence; label?: string }) {
  const state = coverage?.coverage || "unknown";
  const Icon = state === "complete" ? CheckCircle2 : state === "partial" ? AlertTriangle : CircleHelp;
  return (
    <Badge
      variant="outline"
      className={
        state === "complete"
          ? "text-[10px] gap-1 border-emerald-500 text-emerald-700 dark:text-emerald-400"
          : state === "partial"
            ? "text-[10px] gap-1 border-amber-500 text-amber-700 dark:text-amber-400"
            : "text-[10px] gap-1 border-slate-400 text-slate-600 dark:text-slate-300"
      }
      data-testid={`badge-coverage-${state}`}
    >
      <Icon className="h-3 w-3" /> {label ? `${label}: ` : ""}{coverageLabel(coverage)}
    </Badge>
  );
}

function deploymentLabel(dep: DigestDetail["sourceData"]["deployments"][number]): string {
  const evidence = String(dep.evidence || dep.source || "").toLowerCase();
  if (dep.source === "tag" || dep.tag || evidence === "tag") return "inferred release/tag activity";
  if (dep.source === "commit" || evidence === "commit" || evidence === "publish" || evidence === "release") {
    return "inferred publish/release activity";
  }
  return "inferred publish/release activity (provenance unknown)";
}

function narrativeReliability(evidence: DigestEvidence | undefined): { reliable: boolean; note: string } {
  const gaps: string[] = [];
  if (!evidence || evidence.commits.coverage !== "complete") {
    gaps.push(`commit coverage is ${evidence?.commits.coverage || "unknown"}`);
  }
  if (!evidence || evidence.deploymentCoverage.coverage !== "complete") {
    gaps.push(`inferred publish/release coverage is ${evidence?.deploymentCoverage.coverage || "unknown"}`);
  }
  if (!evidence || evidence.operationalInputs.capturedForPeriod !== true) {
    gaps.push("operational-input coverage is incomplete or unknown");
  }
  return gaps.length
    ? {
        reliable: false,
        note: `UNRELIABLE NARRATIVE — ${gaps.join("; ")}. Do not treat statements about absence, shipping, or completion as established facts.`,
      }
    : {
        reliable: true,
        note: "Narrative is bounded by complete recorded evidence coverage; publish/release entries remain inference, not deployment confirmation.",
      };
}

function HeadlineChips({ h, coverage, deploymentCoverage }: { h: Headline; coverage?: CoverageEvidence; deploymentCoverage?: CoverageEvidence }) {
  const chips = [
    { icon: Rocket, label: `${h.deployCount} inferred publish/release activity` },
    {
      icon: GitCommitHorizontal,
      label: `${h.commitCount} commits${coverage?.trustworthy === true ? "" : " (coverage incomplete/unknown)"}`,
    },
    { icon: Wrench, label: `${h.mopCount} MOP records` },
    { icon: Lightbulb, label: `${h.retroCount} retro records` },
    { icon: AlertTriangle, label: `${h.alertOccurrences} alerts` },
  ];
  return (
    <div className="flex items-center gap-2 flex-wrap">
      {chips.map((c, i) => (
        <Badge key={i} variant="secondary" className="text-[11px] gap-1">
          <c.icon className="h-3 w-3" /> {c.label}
        </Badge>
      ))}
      <CoverageBadge coverage={coverage} label="commits" />
      {deploymentCoverage && <CoverageBadge coverage={deploymentCoverage} label="deployments" />}
    </div>
  );
}

function DownloadButtons({ id, size = "sm" }: { id: string; size?: "sm" | "default" }) {
  return (
    <div className="flex items-center gap-1.5">
      <Button variant="outline" size={size} asChild data-testid={`button-download-md-${id}`}>
        <a href={`/api/platform-digests/${id}/export.md`} download>
          <FileText className="h-3.5 w-3.5 mr-1" /> MD
        </a>
      </Button>
      <Button variant="outline" size={size} asChild data-testid={`button-download-csv-${id}`}>
        <a href={`/api/platform-digests/${id}/export.csv`} download>
          <FileSpreadsheet className="h-3.5 w-3.5 mr-1" /> CSV
        </a>
      </Button>
      <Button variant="outline" size={size} asChild data-testid={`button-download-pdf-${id}`}>
        <a href={`/api/platform-digests/${id}/export.pdf`} download>
          <Download className="h-3.5 w-3.5 mr-1" /> PDF
        </a>
      </Button>
    </div>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function AdminStandups() {
  const { toast } = useToast();
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [sourceRefreshNonce, setSourceRefreshNonce] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [genType, setGenType] = useState<"weekly" | "monthly">("weekly");
  const [genDate, setGenDate] = useState<string>("");
  const [backfillYearVal, setBackfillYearVal] = useState<string>(String(new Date().getFullYear()));

  // Deep link from notifications: /admin/standups?digest=<id>
  useEffect(() => {
    if (typeof window === "undefined") return;
    const id = new URLSearchParams(window.location.search).get("digest");
    if (id) {
      setOpenId(id);
      window.history.replaceState({}, "", "/admin/standups");
    }
  }, []);

  const {
    data,
    isLoading,
    isError: isListError,
    error: listError,
    refetch: refetchList,
    isFetching: isListFetching,
  } = useQuery<{ digests: DigestSummary[]; total: number; mirror?: MirrorInfo; source?: MirrorInfo }>({
    queryKey: ["/api/platform-digests", typeFilter, sourceRefreshNonce],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (typeFilter !== "all") params.set("periodType", typeFilter);
      if (sourceRefreshNonce > 0) params.set("refresh", "true");
      const query = params.toString();
      const qs = query ? `?${query}` : "";
      const res = await fetch(`/api/platform-digests${qs}`, { credentials: "include" });
      if (!res.ok) {
        let message = "Failed to fetch digests";
        try {
          const body = await res.json();
          message = body?.error || message;
        } catch {
          // Keep the actionable fallback when the server did not return JSON.
        }
        throw new Error(message);
      }
      return res.json();
    },
  });

  const {
    data: detail,
    isError: isDetailError,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery<DigestDetail>({
    queryKey: ["/api/platform-digests", "detail", openId],
    enabled: !!openId,
    queryFn: async () => {
      const res = await fetch(`/api/platform-digests/${openId}`, { credentials: "include" });
      if (!res.ok) {
        let message = "Digest could not be loaded";
        try {
          const body = await res.json();
          message = body?.error || message;
        } catch {
          // Keep the actionable fallback when the server did not return JSON.
        }
        throw new Error(message);
      }
      return res.json();
    },
  });

  const generateMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/platform-digests/generate", {
        periodType: genType,
        date: genDate,
      });
      return res.json();
    },
    onSuccess: (d: DigestDetail) => {
      toast({ title: "Digest generated", description: d.periodLabel });
      queryClient.invalidateQueries({ queryKey: ["/api/platform-digests"] });
      setOpenId(d.id);
    },
    onError: (e: any) => {
      toast({ title: "Generation failed", description: e?.message || "Try a completed past period.", variant: "destructive" });
    },
  });

  const backfillMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/platform-digests/backfill", {
        year: parseInt(backfillYearVal),
      });
      return res.json();
    },
    onSuccess: (r: any) => {
      const failedPeriods = Array.isArray(r.periods)
        ? r.periods.filter((p: any) => p.action === "failed").map((p: any) => p.label).slice(0, 3)
        : [];
      const failedSuffix = failedPeriods.length
        ? ` Failed: ${failedPeriods.join(", ")}${r.failed > failedPeriods.length ? "…" : ""}. Retry backfill.`
        : "";
      toast({
        title: r.failed ? `Backfill for ${r.year} incomplete` : `Backfill for ${r.year} complete`,
        description: `${r.generated} generated · ${r.skipped} already existed · ${r.failed} failed.${failedSuffix}`,
        variant: r.failed ? "destructive" : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/platform-digests"] });
    },
    onError: (e: any) => {
      toast({
        title: "Backfill failed",
        description: `${e?.message || "The backfill request failed."} Existing digests are kept; retry backfill.`,
        variant: "destructive",
      });
    },
  });

  const regenerateStaleMutation = useMutation({
    // The server processes one bounded batch per request and reports
    // `remaining` — keep calling until everything is repaired so one click
    // covers all affected digests.
    mutationFn: async () => {
      let repaired = 0;
      let partial = 0;
      let failed = 0;
      let remaining = 0;
      let pending = 0;
      let fresh = true;
      let continuationError: string | null = null;
      let stoppedWithoutProgress = false;
      let calls = 0;
      const failedLabels: string[] = [];
      for (let i = 0; i < 50; i++) {
        calls++;
        let r: any;
        try {
          const res = await apiRequest("POST", "/api/platform-digests/regenerate-stale", { fresh });
          r = await res.json();
        } catch (e: any) {
          // Preserve the successful batches already processed. A transient
          // failure on continuation must not be reported as if repair never
          // started; the next click can safely resume from the server state.
          continuationError = e?.message || "A repair continuation request failed.";
          break;
        }
        repaired += r.repaired ?? 0;
        partial += r.partial ?? 0;
        failed += r.failed ?? 0;
        remaining = r.remaining ?? 0;
        pending = r.pendingMirrorCatchup ?? 0;
        if (Array.isArray(r.results)) {
          failedLabels.push(
            ...r.results
              .filter((item: any) => item?.action === "failed" && item.periodLabel)
              .map((item: any) => item.periodLabel),
          );
        }
        fresh = false;
        // Continue while there is still actionable work AND the batch made progress.
        const progress = (r.repaired ?? 0) + (r.partial ?? 0) > 0;
        if (remaining === 0 || !progress) {
          stoppedWithoutProgress = remaining > 0 && !progress;
          break;
        }
      }
      return { repaired, partial, failed, remaining, pending, continuationError, stoppedWithoutProgress, calls, failedLabels };
    },
    onSuccess: (r) => {
      const bits = [`${r.repaired} fully repaired`];
      if (r.partial) bits.push(`${r.partial} refreshed but still waiting on the mirror`);
      if (r.failed) bits.push(`${r.failed} failed`);
      if (r.failedLabels?.length) {
        bits.push(`Failed periods: ${r.failedLabels.slice(0, 3).join(", ")}${r.failedLabels.length > 3 ? "…" : ""}`);
      }
      if (r.remaining) bits.push(`${r.remaining} still pending — run again`);
      if (r.pending) bits.push(`${r.pending} flagged until the mirror catches up further`);
      if (r.continuationError) bits.push(`Continuation stopped: ${r.continuationError}. Run repair again.`);
      if (r.stoppedWithoutProgress) bits.push("No progress was reported; verify the mirror tip before retrying.");
      toast({
        title: r.continuationError || r.remaining || r.failed || r.stoppedWithoutProgress ? "Repair incomplete" : "Stale digests repaired",
        description: bits.join(" · "),
        variant: r.continuationError || r.failed || r.remaining || r.stoppedWithoutProgress ? "destructive" : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/platform-digests"] });
    },
    onError: (e: any) => {
      toast({
        title: "Repair failed",
        description: `${e?.message || "The repair request failed."} Retry repair; no digest is reported as repaired unless the server confirms it.`,
        variant: "destructive",
      });
    },
  });

  const digests = data?.digests ?? [];
  const mirror = data?.source ?? data?.mirror;
  const staleDigests = digests.filter((d) => d.mirrorStale);
  const regenerableCount = staleDigests.filter((d) => d.regenerationWouldHelp).length;
  const detailNarrativeReliability = detail?.narrative ? narrativeReliability(detail.evidence) : null;

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto py-6 px-4 max-w-6xl">
        <div className="flex items-center justify-between gap-3 mb-6 flex-wrap">
          <div>
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="mb-2 -ml-2" data-testid="button-back-to-admin">
                <ArrowLeft className="h-4 w-4 mr-1" /> Back to Admin
              </Button>
            </Link>
            <h1 className="text-3xl font-bold flex items-center gap-2" data-testid="heading-standups">
              <CalendarClock className="h-7 w-7 text-blue-600" />
              StandUps &amp; Meetings
            </h1>
            <p className="text-muted-foreground mt-1 max-w-3xl">
              Recurring Platform Change Digests — a readable weekly (Mon–Sun) and month-end snapshot of everything
              observed: inferred publish/release activity, code changes, MOP records, retrospectives, and alert activity. New weekly
              digests arrive every Monday 6am ET; Owners and Admins are notified in-app.
            </p>
          </div>
        </div>

        <DigestRefresh />
        {mirror && (
          <Card className="mb-4 border-slate-300/70 dark:border-slate-700" data-testid="card-source-status">
            <CardContent className="pt-3 pb-3 flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2 min-w-0">
                <GitCommitHorizontal className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
                <div className="text-xs">
                  <p className="font-medium">Evidence source: {mirror.configured === true ? "GitLab mirror" : mirror.configured === false ? "GitLab mirror not configured" : "source status unknown"}</p>
                  <p className="text-muted-foreground mt-0.5">
                    Latest source commit: {mirror.latestCommitDate ? fmtDate(mirror.latestCommitDate) : "unknown"}.
                    {mirror.checkedAt ? ` Live tip checked ${fmtDate(mirror.checkedAt)}.` : " Live source check unavailable."}
                  </p>
                  {mirror.error && <p className="text-amber-700 dark:text-amber-400 mt-1">{mirror.error}</p>}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSourceRefreshNonce((n) => n + 1)}
                disabled={isListFetching}
                data-testid="button-refresh-source-tip"
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${isListFetching ? "animate-spin" : ""}`} />
                {isListFetching ? "Checking source…" : "Refresh source tip"}
              </Button>
            </CardContent>
          </Card>
        )}

        {mirror?.configured === true && staleDigests.length > 0 && (
          <Card className="mb-6 border-amber-400/60 bg-amber-50 dark:bg-amber-950/20" data-testid="card-mirror-stale">
            <CardContent className="pt-4 pb-4 flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-3 min-w-0">
                <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-sm">
                     {staleDigests.length} digest{staleDigests.length === 1 ? " was" : "s were"} generated while the
                     source mirror was behind
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Commit and inferred publish/release activity may be incomplete for the flagged periods.
                    {mirror.latestCommitDate
                      ? ` Mirror's newest commit: ${fmtDate(mirror.latestCommitDate)}.`
                      : ""}
                    {regenerableCount > 0
                       ? ` The mirror now has newer data — repair will refresh ${regenerableCount} digest${regenerableCount === 1 ? "" : "s"}.`
                       : " The mirror has not caught up past these periods yet — repair once it syncs."}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="border-amber-500 text-amber-700 dark:text-amber-400"
                onClick={() => regenerateStaleMutation.mutate()}
                disabled={regenerateStaleMutation.isPending || regenerableCount === 0}
                data-testid="button-regenerate-stale"
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${regenerateStaleMutation.isPending ? "animate-spin" : ""}`} />
                 {regenerateStaleMutation.isPending ? "Repairing evidence…" : "Repair affected evidence"}
              </Button>
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
          <Card data-testid="card-generate-period">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <RefreshCw className="h-4 w-4" /> Generate for a period
              </CardTitle>
              <CardDescription className="text-xs">
                Pick any date inside a completed past week or month. Manual generation replaces that period's digest;
                use the repair control above for stale source evidence.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex items-end gap-2 flex-wrap">
              <div>
                <Label className="text-xs">Type</Label>
                <Select value={genType} onValueChange={(v) => setGenType(v as any)}>
                  <SelectTrigger className="w-28" data-testid="select-generate-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Date in period</Label>
                <Input type="date" value={genDate} onChange={(e) => setGenDate(e.target.value)} className="w-40" data-testid="input-generate-date" />
              </div>
              <Button
                onClick={() => generateMutation.mutate()}
                disabled={!genDate || generateMutation.isPending}
                data-testid="button-generate-digest"
              >
                {generateMutation.isPending ? "Generating…" : "Generate"}
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="card-backfill">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <History className="h-4 w-4" /> Backfill a year
              </CardTitle>
              <CardDescription className="text-xs">
                One click generates every missing weekly and monthly digest for the chosen year from git history and
                operational records. Existing digests are skipped and kept; this is not a repair of stale evidence.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex items-end gap-2">
              <div>
                <Label className="text-xs">Year</Label>
                <Input
                  type="number"
                  min={2020}
                  max={2100}
                  value={backfillYearVal}
                  onChange={(e) => setBackfillYearVal(e.target.value)}
                  className="w-28"
                  data-testid="input-backfill-year"
                />
              </div>
              <Button
                variant="secondary"
                onClick={() => backfillMutation.mutate()}
                disabled={backfillMutation.isPending}
                data-testid="button-backfill-year"
              >
                 {backfillMutation.isPending ? "Backfilling… (this can take a minute)" : "Backfill missing digests"}
              </Button>
            </CardContent>
          </Card>
        </div>

        <div className="flex items-center gap-2 mb-4">
          {[
            { v: "all", label: "All" },
            { v: "weekly", label: "Weekly" },
            { v: "monthly", label: "Monthly" },
          ].map((t) => (
            <Button
              key={t.v}
              size="sm"
              variant={typeFilter === t.v ? "default" : "outline"}
              onClick={() => setTypeFilter(t.v)}
              data-testid={`filter-${t.v}`}
            >
              {t.label}
            </Button>
          ))}
          <span className="text-xs text-muted-foreground ml-2">{digests.length} digest{digests.length === 1 ? "" : "s"}</span>
        </div>

        {isListError ? (
          <Card className="border-destructive/50" data-testid="card-digests-list-error">
            <CardContent className="py-8 text-center">
              <XCircle className="h-8 w-8 mx-auto mb-3 text-destructive" />
              <p className="font-medium">Digests could not be loaded</p>
              <p className="text-sm text-muted-foreground mt-1">{errorMessage(listError, "The digest list request failed.")}</p>
              <Button className="mt-4" variant="outline" onClick={() => refetchList()} data-testid="button-retry-digest-list">
                <RefreshCw className="h-3.5 w-3.5 mr-1" /> Retry list
              </Button>
            </CardContent>
          </Card>
        ) : isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        ) : digests.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center text-muted-foreground">
              <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No digests yet</p>
              <p className="text-sm mt-1">
                The first weekly digest arrives automatically Monday 6am ET — or generate one now for a past period,
                or backfill a whole year above.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {digests.map((d) => (
              <Card key={d.id} className="hover:border-primary/40 transition-colors" data-testid={`card-digest-${d.id}`}>
                <CardContent className="pt-4 pb-4">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <button className="text-left min-w-0" onClick={() => setOpenId(d.id)} data-testid={`button-open-digest-${d.id}`}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant={d.periodType === "weekly" ? "default" : "outline"} className="text-[10px] uppercase">
                          {d.periodType}
                        </Badge>
                        <span className="font-semibold">{d.periodLabel}</span>
                        <CoverageBadge coverage={d.evidence?.commits} label="commits" />
                        {d.aiGenerated && (
                          <Badge variant="secondary" className="text-[10px] gap-1">
                            <Sparkles className="h-3 w-3" /> AI narrative
                          </Badge>
                        )}
                        {d.mirrorStale && (
                          <Badge
                            variant="outline"
                            className="text-[10px] gap-1 border-amber-500 text-amber-700 dark:text-amber-400"
                            data-testid={`badge-mirror-stale-${d.id}`}
                          >
                             <AlertTriangle className="h-3 w-3" /> source was behind
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {fmtDate(d.periodStart)} → {fmtDate(new Date(new Date(d.periodEnd).getTime() - 1).toISOString())} · generated{" "}
                        {fmtDate(d.generatedAt)} ({d.generatedBy})
                      </div>
                      <div className="mt-2">
                        <HeadlineChips
                          h={d.headline}
                          coverage={d.evidence?.commits}
                          deploymentCoverage={d.evidence?.deploymentCoverage}
                        />
                      </div>
                      {d.evidence?.commits.coverage !== "complete" && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                          {d.evidence?.commits.reason || "Coverage is unknown; zero counts are not trustworthy evidence of no activity."}
                        </p>
                      )}
                      {d.evidence?.deploymentCoverage && d.evidence.deploymentCoverage.coverage !== "complete" && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                          Deployment evidence: {d.evidence.deploymentCoverage.reason}
                        </p>
                      )}
                    </button>
                    <DownloadButtons id={d.id} />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <Dialog open={!!openId} onOpenChange={(o) => { if (!o) setOpenId(null); }}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
            {isDetailError ? (
              <div className="py-8 text-center" data-testid="card-digest-detail-error">
                <XCircle className="h-8 w-8 mx-auto mb-3 text-destructive" />
                <DialogTitle>Digest could not be loaded</DialogTitle>
                <p className="text-sm text-muted-foreground mt-2">{errorMessage(detailError, "The digest detail request failed.")}</p>
                <div className="flex items-center justify-center gap-2 mt-4">
                  <Button variant="outline" onClick={() => refetchDetail()} data-testid="button-retry-digest-detail">
                    <RefreshCw className="h-3.5 w-3.5 mr-1" /> Retry detail
                  </Button>
                  <Button variant="ghost" onClick={() => setOpenId(null)}>Close</Button>
                </div>
              </div>
            ) : !detail ? (
              <div className="space-y-3 py-6">
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2" data-testid="heading-digest-detail">
                    <CalendarClock className="h-5 w-5 text-blue-600" />
                    Platform Change Digest — {detail.periodLabel}
                  </DialogTitle>
                  <DialogDescription>
                    {detail.periodType === "weekly" ? "Weekly (Mon–Sun ET)" : "Monthly"} · {fmtDate(detail.periodStart)} →{" "}
                    {fmtDate(new Date(new Date(detail.periodEnd).getTime() - 1).toISOString())}
                  </DialogDescription>
                  {detail.mirrorStale && (
                    <Badge
                      variant="outline"
                      className="w-fit text-[10px] gap-1 border-amber-500 text-amber-700 dark:text-amber-400"
                      data-testid="badge-detail-mirror-stale"
                    >
                       <AlertTriangle className="h-3 w-3" /> Generated while the source mirror was behind — evidence
                      may be incomplete
                    </Badge>
                  )}
                </DialogHeader>

                <HeadlineChips
                  h={detail.headline}
                  coverage={detail.evidence?.commits}
                  deploymentCoverage={detail.evidence?.deploymentCoverage}
                />
                <Card className="border-slate-300/70 dark:border-slate-700">
                  <CardContent className="pt-3 pb-3 text-xs">
                    <div className="flex items-center gap-2 font-medium">
                      <GitCommitHorizontal className="h-4 w-4 text-slate-500" />
                      Source and coverage
                      <CoverageBadge coverage={detail.evidence?.commits} label="commits" />
                    </div>
                    <p className="text-muted-foreground mt-1">
                      {detail.evidence?.source.label || "Source unknown"} · latest source commit{" "}
                      {detail.evidence?.source.latestCommitAt ? fmtDate(detail.evidence.source.latestCommitAt) : "unknown"}.
                      {detail.evidence?.source.checkedAt
                        ? ` Live tip checked ${fmtDate(detail.evidence.source.checkedAt)}.`
                        : " Live source check unavailable."}
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Generation-time source tip: {detail.sourceData.mirrorLatestCommitAt ? fmtDate(detail.sourceData.mirrorLatestCommitAt) : "unknown"}.
                    </p>
                    {detail.sourceData.provenance && (
                      <p className="mt-1 text-muted-foreground">
                        Commit method: {detail.sourceData.provenance.commits?.method || "unknown"} · deployment method:{" "}
                        {detail.sourceData.provenance.deployments?.method || "unknown"} · operational source:{" "}
                        {detail.sourceData.provenance.operationalInputs?.source || "unknown"}.
                      </p>
                    )}
                    <p className="mt-1 text-muted-foreground">
                      {detail.evidence?.commits.reason || "Coverage metadata is unavailable; zero counts are not trustworthy evidence of no activity."}
                    </p>
                    {detail.evidence?.commits.coverageThrough && (
                      <p className="mt-1 text-muted-foreground">
                        Covered through {fmtDate(detail.evidence.commits.coverageThrough)}; expected through{" "}
                        {detail.evidence.commits.expectedThrough ? fmtDate(detail.evidence.commits.expectedThrough) : "period end"}.
                      </p>
                    )}
                    {detail.evidence?.deploymentCoverage && (
                      <p className="mt-1 text-muted-foreground">
                        Deployment evidence coverage: {coverageLabel(detail.evidence.deploymentCoverage)}.{" "}
                        {detail.evidence.deploymentCoverage.reason}
                      </p>
                    )}
                    {detail.evidence?.operationalInputs && (
                      <p className="mt-1 text-muted-foreground">
                        Operational inputs: {detail.evidence.operationalInputs.reason}
                      </p>
                    )}
                    {detail.evidence?.source.error && (
                      <p className="mt-1 text-amber-700 dark:text-amber-400">{detail.evidence.source.error}</p>
                    )}
                  </CardContent>
                </Card>
                <Separator />

                <DigestAudio key={`${detail.id}:${detail.generatedAt}`} id={detail.id} generatedAt={detail.generatedAt} />
                {detail.narrative && (
                  <div>
                    <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                      {detail.aiGenerated ? <Sparkles className="h-4 w-4 text-violet-500" /> : <FileText className="h-4 w-4" />}
                      Summary {detail.aiGenerated ? "" : "(structured — AI unavailable)"}
                    </h3>
                    <p className={`text-xs mb-2 ${detailNarrativeReliability?.reliable ? "text-muted-foreground" : "font-semibold text-amber-700 dark:text-amber-400"}`}>
                      {detailNarrativeReliability?.note}
                    </p>
                    <div className={`text-sm whitespace-pre-wrap text-muted-foreground ${detailNarrativeReliability?.reliable ? "" : "border-l-2 border-amber-500 pl-2"}`} data-testid="text-digest-narrative">
                      {detail.narrative}
                    </div>
                  </div>
                )}

                <Separator />
                <div>
                  <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                     <Rocket className="h-4 w-4 text-emerald-600" /> Inferred publish/release activity ({detail.sourceData.deployments.length})
                  </h3>
                  {detail.sourceData.deployments.length === 0 ? (
                     <p className="text-xs text-muted-foreground">
                        No inferred publish/release activity recorded; {detail.evidence?.deploymentCoverage?.trustworthy
                          ? "the source covers the full period, but this is still an inference count rather than a deployment confirmation."
                          : "coverage is unknown or partial, so this is not proof that no deployment occurred."}
                     </p>
                  ) : (
                    <ul className="text-sm space-y-1">
                      {detail.sourceData.deployments.map((dep, i) => (
                        <li key={i} className="flex gap-2">
                          <span className="text-xs text-muted-foreground shrink-0 mt-0.5">{fmtDate(dep.date)}</span>
                          <span>
                              <Badge variant="outline" className="text-[10px] ml-1">
                               {deploymentLabel(dep)}
                             </Badge>
                             {dep.tag && <Badge variant="outline" className="text-[10px] font-mono ml-1">{dep.tag}</Badge>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                   {detail.evidence?.deployments.disclaimer && (
                     <p className="text-xs text-muted-foreground mt-2">{detail.evidence.deployments.disclaimer}</p>
                   )}
                </div>

                <div>
                  <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                    <GitCommitHorizontal className="h-4 w-4 text-blue-600" /> Code changes ({detail.sourceData.commits.length})
                  </h3>
                  {detail.sourceData.commits.length === 0 ? (
                     <p className="text-xs text-muted-foreground">
                       No commits recorded. {detail.evidence?.commits.trustworthy
                         ? "The source covers the full period."
                         : "Coverage is unknown or partial, so this is not evidence of zero commits."}
                     </p>
                  ) : (
                    <ul className="text-sm space-y-0.5 max-h-56 overflow-y-auto pr-1">
                      {detail.sourceData.commits.map((c, i) => (
                        <li key={i} className="flex gap-2 items-baseline">
                          <code className="text-[10px] text-muted-foreground shrink-0">{c.shortSha}</code>
                          <span className="min-w-0">{c.subject}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                    <Wrench className="h-4 w-4 text-orange-600" /> Maintenance operations ({detail.sourceData.mops.length})
                  </h3>
                  {detail.sourceData.mops.length === 0 ? (
                     <p className="text-xs text-muted-foreground">
                       No MOP records returned; {detail.evidence?.operationalInputs?.trustworthy
                         ? "the database query covered the period, so no records were found."
                         : "source coverage is not established, so this is not proof that none executed."}
                     </p>
                  ) : (
                    <ul className="text-sm space-y-1">
                      {detail.sourceData.mops.map((m, i) => (
                        <li key={i}>
                          <Badge variant="outline" className="font-mono text-[10px] mr-1">{m.mopNumber}</Badge>
                          {m.title} <span className="text-xs text-muted-foreground">({m.changeType}, {m.status})</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                    <Lightbulb className="h-4 w-4 text-amber-500" /> Retrospectives ({detail.sourceData.retrospectives.length})
                  </h3>
                  {detail.sourceData.retrospectives.length === 0 ? (
                     <p className="text-xs text-muted-foreground">
                       No retrospective records returned; {detail.evidence?.operationalInputs?.trustworthy
                         ? "the database query covered the period, so no records were found."
                         : "source coverage is not established, so this is not proof that none were written."}
                     </p>
                  ) : (
                    <ul className="text-sm space-y-1">
                      {detail.sourceData.retrospectives.map((r, i) => (
                        <li key={i}>
                          {r.title}
                          {r.sourceLabel && <Badge variant="outline" className="font-mono text-[10px] ml-1">{r.sourceLabel}</Badge>}
                          {r.eureka && <div className="text-xs text-amber-700 dark:text-amber-400 ml-2">💡 {r.eureka}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="font-semibold text-sm mb-1 flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 text-red-600" /> Alert activity
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {detail.sourceData.alerts.occurrenceCount} occurrences across {detail.sourceData.alerts.distinctAlerts} distinct
                     alerts ({detail.sourceData.alerts.criticalCount} critical/high).{" "}
                     {detail.evidence?.operationalInputs?.trustworthy
                       ? "The alert query covered the period."
                       : "Alert-source coverage is incomplete or unknown."}
                  </p>
                </div>

                <DialogFooter className="sm:justify-between gap-2 flex-wrap">
                  <DownloadButtons id={detail.id} size="default" />
                  <Button variant="outline" onClick={() => setOpenId(null)}>Close</Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
