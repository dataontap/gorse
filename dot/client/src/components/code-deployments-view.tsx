import React from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Calendar,
  Code,
  ExternalLink,
  Flame,
  GitBranch,
  GitCommit,
  GitFork,
  Loader2,
  RefreshCw,
  Rocket,
  Star,
  Tag,
  TrendingUp,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLanguage } from "@/components/LanguageProvider";
import { CodeActivityBranches } from "@/components/code-activity-branches";
import {
  ACTIVITY_PERIOD_HOURS,
  isActivityPeriodHours,
  type ActivityPeriodHours,
  type GitActivityPeriodSnapshot as SharedGitActivityPeriodSnapshot,
} from "@shared/git-activity-period";

/**
 * In operational period mode this endpoint is deliberately the only activity
 * request made by the view. Keep this key stable: generatedAt belongs to the
 * response, not the query identity. This lets WNOC and Admin share the same
 * cache entry for an interval without creating a new request on every render.
 */
export const GIT_ACTIVITY_PERIOD_HOURS = ACTIVITY_PERIOD_HOURS;
export type GitActivityPeriodHours = ActivityPeriodHours;
export const GIT_ACTIVITY_PERIOD_API = "/api/admin/git-activity/period";

export function gitActivityPeriodQueryKey(hours: GitActivityPeriodHours) {
  return [GIT_ACTIVITY_PERIOD_API, hours] as const;
}

export interface CodeActivityOverview {
  totalCommits: number;
  commitsThisWeek?: number;
  commitsToday?: number;
  commitsInPeriod?: number;
  activeContributorsThisWeek?: number;
  activeContributors?: number;
  averageCommitsPerDay: number;
  longestStreakDays: number;
  currentStreakDays: number;
  totalBranches: number;
  totalTags?: number;
  linesOfCode: number | null;
  trackedFiles: number | null;
  generatedAt?: string;
  branch?: string;
  periodCommitCount?: number;
  periodContributorCount?: number;
  periodAverageCommitsPerDay?: number;
  repositoryTotalCommits?: number | null;
  repositoryTotalBranches?: number | null;
  repositoryTotalTags?: number | null;
  source?: "gitlab" | "local" | string;
  repoUrl?: string | null;
}

export interface CodeActivityCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  date: string;
}

export interface CodeActivityDeployment {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  date: string;
  tag: string | null;
  source?: "tag" | "commit" | string;
  inferred?: boolean;
  eventDate?: string | null;
  timestampSource?: "event" | "commit" | "tag";
  timestampProvenance?: string;
}

export interface CodeActivityContributor {
  authorName: string;
  authorEmail: string;
  commitCount: number;
  linesAdded: number;
  linesRemoved: number;
  daily: number[];
}

export interface CodeActivityBranch {
  name: string;
  isRemote: boolean;
  isCurrent: boolean;
  lastCommit: {
    shortSha: string;
    subject: string;
    authorName: string;
    date: string;
  } | null;
  ahead: number;
  behind: number;
}

export interface CodeActivityHeatmapPoint {
  date: string;
  count: number;
}

export interface CodeActivityGraphNode {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  date: string;
  parents: string[];
  isMerge: boolean;
  mergedBranch: string | null;
}

export interface GitActivityPeriodSnapshot extends Omit<SharedGitActivityPeriodSnapshot, "overview" | "deployments" | "period" | "source" | "repoUrl" | "generatedAt"> {
  overview: CodeActivityOverview;
  commits: CodeActivityCommit[];
  heatmap: CodeActivityHeatmapPoint[];
  contributors: CodeActivityContributor[];
  branches: CodeActivityBranch[];
  deployments: CodeActivityDeployment[];
  graph: CodeActivityGraphNode[];
  period: {
    from: string;
    to: string;
    hours: GitActivityPeriodHours;
  };
  source: "gitlab" | "local" | string;
  repoUrl: string | null;
  generatedAt: string;
}

export function isGitActivityPeriodHours(value: number): value is GitActivityPeriodHours {
  return isActivityPeriodHours(value);
}

export function formatGitActivityPeriod(hours: GitActivityPeriodHours): string {
  if (hours < 24) return `${hours}h`;
  if (hours === 24) return "24h";
  if (hours === 168) return "7d";
  if (hours === 720) return "30d";
  return `${hours / 24}d`;
}

function HeatmapCell({ count, max, date }: { count: number; max: number; date: string }) {
  const intensity = count === 0 ? 0 : Math.min(4, Math.ceil((count / Math.max(max, 1)) * 4));
  const colors = [
    "bg-muted",
    "bg-emerald-200 dark:bg-emerald-900",
    "bg-emerald-300 dark:bg-emerald-700",
    "bg-emerald-500 dark:bg-emerald-500",
    "bg-emerald-600 dark:bg-emerald-400",
  ];
  return (
    <div
      className={`h-3 w-3 rounded-sm ${colors[intensity]}`}
      title={`${date}: ${count} commit${count === 1 ? "" : "s"}`}
      data-testid={`heatmap-cell-${date}`}
    />
  );
}

function MiniSparkline({ values, color = "rgb(99 102 241)" }: { values: number[]; color?: string }) {
  if (values.length < 2) return <div className="h-6 w-20" />;
  const max = Math.max(...values, 1);
  const width = 80;
  const height = 24;
  const step = width / (values.length - 1);
  const points = values
    .map((value, index) => `${(index * step).toFixed(1)},${(height - (value / max) * height).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-6 w-20" preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke={color} strokeWidth={1.5} points={points} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function CommitsBarChart({ heatmap, days }: { heatmap: CodeActivityHeatmapPoint[]; days?: number }) {
  const values = days ? heatmap.slice(-days) : heatmap;
  const max = Math.max(...values.map((point) => point.count), 1);
  return (
    <div className="flex h-32 items-end gap-1" data-testid="commits-bar-chart">
      {values.map((point) => (
        <div
          key={point.date}
          className="min-h-[2px] flex-1 rounded-t bg-indigo-500 transition-colors hover:bg-indigo-600 dark:bg-indigo-400"
          style={{ height: `${(point.count / max) * 100}%` }}
          title={`${point.date}: ${point.count} commit${point.count === 1 ? "" : "s"}`}
        />
      ))}
    </div>
  );
}

function CommitGraph({ nodes }: { nodes: CodeActivityGraphNode[] }) {
  if (nodes.length === 0) return null;
  const rowHeight = 28;
  const laneX = 16;
  const branchX = 56;
  const totalHeight = nodes.length * rowHeight + 8;
  return (
    <div className="max-h-96 overflow-y-auto" data-testid="commit-graph">
      <svg viewBox={`0 0 320 ${totalHeight}`} className="w-full" style={{ height: totalHeight }} role="img" aria-label="Commit branch graph">
        <line x1={laneX} y1={4} x2={laneX} y2={totalHeight - 4} stroke="hsl(var(--border))" strokeWidth={2} />
        {nodes.map((node, index) => {
          const cy = index * rowHeight + rowHeight / 2 + 2;
          return (
            <g key={node.sha}>
              {node.isMerge && (
                <>
                  <path d={`M ${laneX} ${cy} Q ${branchX} ${cy} ${branchX} ${cy - 8}`} fill="none" stroke="rgb(168 85 247)" strokeWidth={1.5} />
                  <circle cx={branchX} cy={cy - 10} r={3} fill="rgb(168 85 247)" />
                </>
              )}
              <circle cx={laneX} cy={cy} r={node.isMerge ? 6 : 4} fill={node.isMerge ? "rgb(168 85 247)" : "rgb(99 102 241)"} stroke="hsl(var(--background))" strokeWidth={2} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function readStatus(snapshot: GitActivityPeriodSnapshot) {
  const nested = snapshot.status;
  return {
    stale: snapshot.stale === true || nested?.stale === true,
    incomplete: snapshot.incomplete === true || nested?.incomplete === true,
    message: snapshot.error || nested?.error || null,
  };
}

export interface CodeDeploymentsViewProps {
  /**
   * The parent surface owns this selector. Developers intentionally omits it
   * to preserve its original seven progressive, unparameterized endpoints.
   */
  periodHours?: GitActivityPeriodHours;
  /** WNOC's Live setting refreshes the same stable period key. */
  isLive?: boolean;
  /** Required to prevent repository queries on non-admin WNOC viewers. */
  authorized: boolean;
  className?: string;
}

export function CodeDeploymentsView({
  periodHours,
  isLive = false,
  authorized,
  className,
}: CodeDeploymentsViewProps) {
  const { t } = useLanguage();
  const legacyMode = periodHours === undefined;
  const validHours = periodHours !== undefined && isGitActivityPeriodHours(periodHours) ? periodHours : 24;
  const activity = useQuery<GitActivityPeriodSnapshot>({
    queryKey: gitActivityPeriodQueryKey(validHours),
    enabled: authorized && !legacyMode,
    retry: false,
    staleTime: 30_000,
    refetchOnMount: "always",
    refetchInterval: authorized && !legacyMode && isLive ? 30000 : false,
    queryFn: async () => {
      const response = await fetch(`${GIT_ACTIVITY_PERIOD_API}?hours=${validHours}&refresh=1`, { credentials: "include", cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message || body?.error || `Repository activity request failed (${response.status})`);
      }
      return response.json() as Promise<GitActivityPeriodSnapshot>;
    },
  });
  // Keep Developers' default behavior intact: each panel progressively reads
  // its existing unparameterized endpoint. Destinations use the single
  // period snapshot above instead.
  const legacyQueryOptions: Array<{ queryKey: string[] }> = legacyMode && authorized
    ? [
        { queryKey: ["/api/admin/git-activity/overview"] },
        { queryKey: ["/api/admin/git-activity/commits"] },
        { queryKey: ["/api/admin/git-activity/heatmap"] },
        { queryKey: ["/api/admin/git-activity/contributors"] },
        { queryKey: ["/api/admin/git-activity/branches"] },
        { queryKey: ["/api/admin/git-activity/deployments"] },
        { queryKey: ["/api/admin/git-activity/graph"] },
      ]
    : [];
  const legacyQueries = useQueries({ queries: legacyQueryOptions });
  const legacyOverview = legacyQueries[0] as UseQueryResult<CodeActivityOverview> | undefined;
  const legacyCommits = legacyQueries[1] as UseQueryResult<CodeActivityCommit[]> | undefined;
  const legacyHeatmap = legacyQueries[2] as UseQueryResult<CodeActivityHeatmapPoint[]> | undefined;
  const legacyContributors = legacyQueries[3] as UseQueryResult<CodeActivityContributor[]> | undefined;
  const legacyBranches = legacyQueries[4] as UseQueryResult<CodeActivityBranch[]> | undefined;
  const legacyDeployments = legacyQueries[5] as UseQueryResult<CodeActivityDeployment[]> | undefined;
  const legacyGraph = legacyQueries[6] as UseQueryResult<CodeActivityGraphNode[]> | undefined;
  // Do not render an unauthorized state by fetching an error payload. The
  // parent role guard owns the page; this guard only protects repository data.
  if (!authorized) return null;

  const snapshot = legacyMode ? undefined : activity.data;
  const overview = legacyMode ? legacyOverview?.data : snapshot?.overview;
  const commits = legacyMode ? legacyCommits?.data : snapshot?.commits;
  const heatmap = legacyMode ? legacyHeatmap?.data : snapshot?.heatmap;
  const contributors = legacyMode ? legacyContributors?.data : snapshot?.contributors;
  const branches = legacyMode ? legacyBranches?.data : snapshot?.branches;
  const deployments = legacyMode ? legacyDeployments?.data : snapshot?.deployments;
  const graph = legacyMode ? legacyGraph?.data : snapshot?.graph;
  const hasOverview = !!overview;
  const hasCommits = !!commits;
  const hasHeatmap = !!heatmap;
  const hasContributors = !!contributors;
  const hasBranches = !!branches;
  const hasDeployments = !!deployments;
  const hasGraph = !!graph;
  const commitValues = commits ?? [];
  const heatmapValues = heatmap ?? [];
  const contributorValues = contributors ?? [];
  const branchValues = branches ?? [];
  const reportingName = snapshot?.provenance?.branch || overview?.branch;
  const reportingBranch = reportingName ? branchValues.find(b => b.name === reportingName) : branchValues.find(b => b.isCurrent);
  const tipDate = reportingBranch?.lastCommit?.date;
  const deploymentValues = deployments ?? [];
  const graphValues = graph ?? [];
  const anyFetching = legacyMode
    ? legacyQueries.some((query) => query.isFetching)
    : activity.isFetching;
  const anyLoading = legacyMode ? !!legacyOverview?.isLoading : activity.isLoading;
  const overviewError = legacyMode ? !!legacyOverview?.isError : activity.isError;
  const snapshotStatus = snapshot ? readStatus(snapshot) : { stale: false, incomplete: false, message: null };
  const status = {
    // A failed refresh with retained data is a last-good snapshot, not a
    // current empty interval. Keep that distinction visible to operators.
    stale: snapshotStatus.stale || (!legacyMode && activity.isError && !!snapshot),
    incomplete: snapshotStatus.incomplete || (!legacyMode && activity.isError && !!snapshot),
    message: snapshotStatus.message || (!legacyMode && activity.isError ? (activity.error as Error)?.message || null : null),
  };
  const periodLabel = formatGitActivityPeriod(validHours);
  const emptyCommitMessage = !legacyMode && (status.stale || status.incomplete || snapshot?.provenance?.synchronization !== "matched")
    ? "No commits returned by this source for this window; authoritative history coverage is not verified."
    : t("developers.codeDeployments.noCommits");
  const commitEmptyState = <div className="text-sm text-muted-foreground">{emptyCommitMessage}</div>;
  const formatNumber = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString());
  const heatmapWeeks: CodeActivityHeatmapPoint[][] = [];
  for (let index = 0; index < heatmapValues.length; index += 7) heatmapWeeks.push(heatmapValues.slice(index, index + 7));
  const heatmapMax = Math.max(...heatmapValues.map((point) => point.count), 1);
  const stats = overview
    ? legacyMode
      ? [
          { label: t("developers.codeDeployments.statTotalCommits"), value: formatNumber(overview.totalCommits), icon: <GitCommit className="h-4 w-4" />, tone: "text-foreground", testId: "stat-total-commits" },
          { label: t("developers.codeDeployments.statCommitsWeek"), value: formatNumber(overview.commitsThisWeek), icon: <Calendar className="h-4 w-4" />, tone: "text-emerald-600 dark:text-emerald-400", testId: "stat-commits-week" },
          { label: t("developers.codeDeployments.statContributors"), value: formatNumber(overview.activeContributorsThisWeek), icon: <Users className="h-4 w-4" />, tone: "text-blue-600 dark:text-blue-400", testId: "stat-active-contributors" },
          { label: t("developers.codeDeployments.statAvgCommits"), value: formatNumber(overview.averageCommitsPerDay), icon: <TrendingUp className="h-4 w-4" />, tone: "text-indigo-600 dark:text-indigo-400", testId: "stat-avg-commits" },
          { label: t("developers.codeDeployments.statCurrentStreak"), value: `${overview.currentStreakDays}d`, icon: <Flame className="h-4 w-4" />, tone: "text-orange-600 dark:text-orange-400", testId: "stat-current-streak" },
          { label: t("developers.codeDeployments.statLongestStreak"), value: `${overview.longestStreakDays}d`, icon: <Flame className="h-4 w-4" />, tone: "text-amber-600 dark:text-amber-400", testId: "stat-longest-streak" },
          { label: t("developers.codeDeployments.statBranches"), value: formatNumber(overview.totalBranches), icon: <GitBranch className="h-4 w-4" />, tone: "text-purple-600 dark:text-purple-400", testId: "stat-total-branches" },
          ...(overview.linesOfCode != null
            ? [{ label: t("developers.codeDeployments.statLoc"), value: formatNumber(overview.linesOfCode), icon: <Code className="h-4 w-4" />, tone: "text-sky-600 dark:text-sky-400", testId: "stat-loc" }]
            : []),
        ]
      : [
          { label: t("developers.codeDeployments.statCommitsRepository"), value: formatNumber(overview.repositoryTotalCommits), icon: <GitCommit className="h-4 w-4" />, tone: "text-foreground", testId: "stat-total-commits" },
          { label: t("developers.codeDeployments.statCommitsPeriod", { period: periodLabel }), value: formatNumber(overview.periodCommitCount ?? overview.commitsInPeriod ?? overview.commitsThisWeek), icon: <Calendar className="h-4 w-4" />, tone: "text-emerald-600 dark:text-emerald-400", testId: "stat-commits-period" },
          { label: t("developers.codeDeployments.statContributorsPeriod", { period: periodLabel }), value: formatNumber(overview.periodContributorCount ?? overview.activeContributors ?? overview.activeContributorsThisWeek), icon: <Users className="h-4 w-4" />, tone: "text-blue-600 dark:text-blue-400", testId: "stat-active-contributors" },
          { label: t("developers.codeDeployments.statAvgCommitsPeriod", { period: periodLabel }), value: (overview.periodAverageCommitsPerDay ?? overview.averageCommitsPerDay).toString(), icon: <TrendingUp className="h-4 w-4" />, tone: "text-indigo-600 dark:text-indigo-400", testId: "stat-avg-commits" },
          { label: `${t("developers.codeDeployments.statCurrentStreak")} (${periodLabel})`, value: `${overview.currentStreakDays}d`, icon: <Flame className="h-4 w-4" />, tone: "text-orange-600 dark:text-orange-400", testId: "stat-current-streak" },
          { label: `${t("developers.codeDeployments.statLongestStreak")} (${periodLabel})`, value: `${overview.longestStreakDays}d`, icon: <Flame className="h-4 w-4" />, tone: "text-amber-600 dark:text-amber-400", testId: "stat-longest-streak" },
          { label: t("developers.codeDeployments.statBranchesRepository"), value: formatNumber(overview.totalBranches), icon: <GitBranch className="h-4 w-4" />, tone: "text-purple-600 dark:text-purple-400", testId: "stat-total-branches" },
          ...(overview.linesOfCode != null
            ? [{ label: t("developers.codeDeployments.statLocRepository"), value: formatNumber(overview.linesOfCode), icon: <Code className="h-4 w-4" />, tone: "text-sky-600 dark:text-sky-400", testId: "stat-loc" }]
            : []),
        ]
    : [];

  const primaryError = legacyMode ? legacyOverview?.error : activity.error;
  const deploymentDescription = legacyMode
    ? t("developers.codeDeployments.deploymentTimelineDesc")
    : t("developers.codeDeployments.deploymentTimelineDescPeriod", { period: periodLabel });
  const activityDescription = legacyMode
    ? t("developers.codeDeployments.commitActivityDesc")
    : t("developers.codeDeployments.commitActivityDescPeriod", { period: periodLabel });
  const recentCommitsDescription = legacyMode
    ? t("developers.codeDeployments.recentCommitsDesc")
    : t("developers.codeDeployments.recentCommitsDescPeriod", { period: periodLabel });
  const graphDescription = legacyMode
    ? t("developers.codeDeployments.commitGraphDesc")
    : t("developers.codeDeployments.commitGraphDescPeriod", { period: periodLabel });
  const branchesDescription = legacyMode
    ? t("developers.codeDeployments.branchesDesc")
    : t("developers.codeDeployments.branchesDescRepository");
  const leaderboardDescription = legacyMode
    ? t("developers.codeDeployments.leaderboardDesc")
    : t("developers.codeDeployments.leaderboardDescPeriod", { period: periodLabel });
  if (overviewError && !hasOverview) {
    return (
      <Card data-testid="git-activity-error" className={className}>
        <CardContent className="space-y-3 py-12 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-amber-500" />
          <div className="text-sm font-medium text-foreground">{t("developers.codeDeployments.errorTitle")}</div>
          <div className="mx-auto max-w-xl break-words text-xs text-muted-foreground">
            {t("developers.codeDeployments.errorDesc")} {(primaryError as Error)?.message ? `(${(primaryError as Error).message})` : ""}
          </div>
          {!legacyMode && <Button variant="outline" size="sm" disabled={anyFetching} onClick={() => void activity.refetch()}><RefreshCw className="mr-1 h-3 w-3" />Retry</Button>}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className={`min-w-0 space-y-6 [&>div]:min-w-0 ${className || ""}`} data-testid={legacyMode ? "tab-code-deployments-content" : "code-deployments-view"}>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2"><Rocket className="h-5 w-5 text-indigo-500" />{t("developers.codeDeployments.title")}</CardTitle>
              <CardDescription className="mt-1">{t("developers.codeDeployments.subtitle")}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!legacyMode && <Button variant="outline" size="sm" disabled={anyFetching} onClick={() => void activity.refetch()} data-testid="refresh-git-activity"><RefreshCw className="mr-1 h-3 w-3" />Refresh</Button>}
              {(snapshot?.repoUrl || overview?.repoUrl) && <a href={snapshot?.repoUrl || overview?.repoUrl || undefined} target="_blank" rel="noopener noreferrer" data-testid="link-gitlab-repo"><Badge variant="secondary" className="cursor-pointer"><ExternalLink className="mr-1 h-3 w-3" />{(snapshot?.source || overview?.source) === "local" ? t("developers.codeDeployments.sourceLocal") : t("developers.codeDeployments.sourceGitlab")}</Badge></a>}
              {(legacyMode || overview) && <Badge variant="outline"><GitCommit className="mr-1 h-3 w-3" />{t("developers.codeDeployments.updated")} {overview ? (legacyMode ? new Date(overview.generatedAt || "").toLocaleTimeString() : formatDate(snapshot?.generatedAt || overview.generatedAt || "")) : "—"}</Badge>}
              {status.stale && <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">{t("developers.codeDeployments.stale")}</Badge>}
              {status.incomplete && <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">{t("developers.codeDeployments.incomplete")}</Badge>}
              {anyFetching && <Badge variant="outline" className="text-muted-foreground" data-testid="badge-updating"><Loader2 className="mr-1 h-3 w-3 animate-spin" />{t("developers.codeDeployments.updating")}</Badge>}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 break-words text-xs text-muted-foreground">
            {!legacyMode && <span>{t("developers.codeDeployments.window", { period: periodLabel })}</span>}
            {!legacyMode && snapshot?.period && <span>· {formatDate(snapshot.period.from)} – {formatDate(snapshot.period.to)}</span>}
            {status.message && <span>· {status.message}</span>}
          </div>
          {!legacyMode && <div className="mt-2 min-w-0 space-y-1 break-words text-xs text-muted-foreground" data-testid="repository-provenance">
            <p>Source: {snapshot?.source || "pending"} · Branch: {snapshot?.provenance?.branch || overview?.branch || "unverified"} · Fetched: {snapshot?.provenance?.fetchedAt ? formatDate(snapshot.provenance.fetchedAt) : "unverified"}</p>
            <p className="break-all">Source tip: {snapshot?.provenance?.tipSha || "unverified"} · Checkout/build: {snapshot?.provenance?.expectedSha || "unverified"}</p>
            <p>Synchronization: {snapshot?.provenance?.synchronization || "unverified"}. {snapshot?.provenance?.message || "Local fallback or legacy snapshot; live remote synchronization is not verified."}</p>
            <p>Release tags and publish/deploy commit subjects are repository markers, not verified production deployments.</p>
          </div>}
        </CardHeader>
        <CardContent>
          {anyLoading && <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("developers.codeDeployments.loadingActivity")}</div>}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="overview-stats">
            {stats.map((stat) => <div key={stat.testId} className="rounded-md border bg-muted/30 p-3" data-testid={stat.testId}><div className={`flex items-center gap-2 text-xs font-medium ${stat.tone}`}>{stat.icon}{stat.label}</div><div className="mt-1 text-2xl font-semibold text-foreground">{stat.value}</div></div>)}
          </div>
          {!legacyMode && overview && <p className="mt-3 text-xs text-muted-foreground">{t("developers.codeDeployments.repositoryContext", { branch: overview.branch || "current branch", files: formatNumber(overview.trackedFiles) })}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Rocket className="h-5 w-5 text-emerald-500" />{t("developers.codeDeployments.deploymentTimeline")}</CardTitle><CardDescription>{deploymentDescription}</CardDescription></CardHeader>
        <CardContent>
          {!hasDeployments ? <div className="py-8 text-center text-sm text-muted-foreground">{t("developers.codeDeployments.loadingActivity")}</div> : deploymentValues.length === 0 ? <div className="py-8 text-center text-sm text-muted-foreground">{t(legacyMode ? "developers.codeDeployments.noDeploymentsLegacy" : "developers.codeDeployments.noDeployments")}</div> : (
            <ol className="relative ml-3 space-y-4 border-l border-border" data-testid="deployment-timeline">
              {deploymentValues.map((deployment, index) => {
                const inferred = !legacyMode && (deployment.inferred === true || deployment.source === "tag" || deployment.source === "commit");
                return <li key={`${deployment.sha}-${deployment.date}`} className="ml-4" data-testid={`deployment-${deployment.shortSha}`}>
                  <div className={`absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border ${index === 0 ? "border-emerald-600 bg-emerald-500 ring-2 ring-emerald-200 dark:ring-emerald-900" : "border-border bg-background"}`} />
                  <div className="flex flex-wrap items-center gap-2"><time className="text-xs text-muted-foreground">{formatDate(deployment.eventDate || deployment.date)}</time>{index === 0 && <Badge variant="default" className="py-0 text-[10px]">{t("developers.codeDeployments.latest")}</Badge>}{deployment.tag && <Badge variant="outline" className="py-0 text-[10px]"><Tag className="mr-1 h-3 w-3" />{deployment.tag}</Badge>}<code className="rounded bg-muted px-1.5 py-0.5 text-xs">{deployment.shortSha}</code>{inferred && <Badge variant="outline" className="py-0 text-[10px]">{t("developers.codeDeployments.inferred")}</Badge>}</div>
                  <div className="mt-1 text-sm font-medium text-foreground">{deployment.subject}</div>
                   <div className="text-xs text-muted-foreground">{t("developers.codeDeployments.byAuthor", { author: deployment.authorName })}{!legacyMode && <> · {deployment.timestampProvenance || (deployment.timestampSource === "event" ? t("developers.codeDeployments.eventTimestamp") : deployment.timestampSource === "tag" ? t("developers.codeDeployments.tagTimestamp") : t("developers.codeDeployments.commitTimestamp"))}</>}</div>
                </li>;
              })}
            </ol>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-500" />{t("developers.codeDeployments.commitActivity")}</CardTitle><CardDescription>{activityDescription}</CardDescription></CardHeader>
          <CardContent className="space-y-6">
             {!legacyMode && snapshot && <div className="space-y-1 break-words text-xs text-muted-foreground" data-testid="activity-source-date">
               <p>Latest commit on <strong className="break-all text-foreground">{reportingName || reportingBranch?.name || "reporting branch"}</strong>: {tipDate && Number.isFinite(Date.parse(tipDate)) ? formatDate(tipDate) : "unavailable"}</p>
               {(status.stale || status.incomplete) && <p className="text-amber-700 dark:text-amber-300">The snapshot is stale or incomplete. Refresh to retry.</p>}
               {snapshot.provenance?.synchronization === "different" && <p className="text-amber-700 dark:text-amber-300">The reporting branch differs from this build. Refresh checks the branch but does not sync missing commits.</p>}
             </div>}
             <div><div className="mb-2 text-xs text-muted-foreground">{legacyMode ? t("developers.codeDeployments.heatmap12w") : t("developers.codeDeployments.heatmapPeriod", { period: periodLabel })}</div>{!hasHeatmap && <div className="text-sm text-muted-foreground">…</div>}<div className="flex gap-1 overflow-x-auto" data-testid="commit-heatmap">{heatmapWeeks.map((week, weekIndex) => <div key={weekIndex} className="flex flex-col gap-1">{week.map((point) => <HeatmapCell key={point.date} count={point.count} max={heatmapMax} date={point.date} />)}</div>)}</div><div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><span>{t("developers.codeDeployments.less")}</span>{[0, 1, 2, 3, 4].map((index) => <div key={index} className={`h-3 w-3 rounded-sm ${["bg-muted", "bg-emerald-200 dark:bg-emerald-900", "bg-emerald-300 dark:bg-emerald-700", "bg-emerald-500", "bg-emerald-600 dark:bg-emerald-400"][index]}`} />)}<span>{t("developers.codeDeployments.more")}</span></div></div>
             <div><div className="mb-2 text-xs text-muted-foreground">{legacyMode ? t("developers.codeDeployments.commitsPerDay30") : t("developers.codeDeployments.commitsPerDayPeriod", { period: periodLabel })}</div>{heatmapValues.length > 0 && <CommitsBarChart heatmap={heatmapValues} days={legacyMode ? 30 : undefined} />}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><GitCommit className="h-5 w-5 text-indigo-500" />{t("developers.codeDeployments.recentCommits")}</CardTitle><CardDescription>{recentCommitsDescription}</CardDescription></CardHeader>
          <CardContent className="min-w-0 break-words">{!hasCommits ? <div className="text-sm text-muted-foreground">{t("developers.codeDeployments.loadingActivity")}</div> : commitValues.length === 0 ? commitEmptyState : <div className="max-h-96 space-y-2 overflow-y-auto pr-1" data-testid="recent-commits">{commitValues.slice(0, 15).map((commit) => <div key={commit.sha} className="border-b border-border/50 pb-2 text-xs last:border-0"><div className="flex flex-wrap items-center gap-2"><code className="rounded bg-muted px-1.5 py-0.5">{commit.shortSha}</code><span className="text-muted-foreground">{formatDate(commit.date)}</span></div><div className="mt-1 break-words text-sm font-medium text-foreground">{commit.subject}</div><div className="text-muted-foreground">{commit.authorName}</div></div>)}</div>}</CardContent>
        </Card>
      </div>

      <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><GitFork className="h-5 w-5 text-purple-500" />{t("developers.codeDeployments.commitGraph")}</CardTitle><CardDescription>{graphDescription}</CardDescription></CardHeader>
          <CardContent className="min-w-0">{!hasGraph ? <div className="text-sm text-muted-foreground">{t("developers.codeDeployments.loadingActivity")}</div> : graphValues.length === 0 ? commitEmptyState : <div className="grid min-w-0 gap-2 md:grid-cols-[80px_minmax(0,1fr)]"><div className="hidden md:block"><CommitGraph nodes={graphValues} /></div><div className="min-w-0 space-y-2">{graphValues.map((node) => <div key={node.sha} className="flex min-w-0 flex-wrap items-center gap-2 break-words text-xs md:h-7 md:flex-nowrap" data-testid={`graph-row-${node.shortSha}`}><code className="shrink-0 rounded bg-muted px-1.5 py-0.5">{node.shortSha}</code>{node.isMerge && <Badge variant="outline" className="max-w-full whitespace-normal break-all border-purple-500/40 py-0 text-[10px] text-purple-600 dark:text-purple-400">{t("developers.codeDeployments.merge")}{node.mergedBranch ? `: ${node.mergedBranch}` : ""}</Badge>}<span className="min-w-0 basis-full break-words text-foreground md:flex-1 md:basis-auto md:truncate" title={node.subject}>{node.subject}</span><span className="hidden shrink-0 text-muted-foreground lg:inline">{node.authorName}</span></div>)}</div></div>}</CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><GitBranch className="h-5 w-5 text-purple-500" />{t("developers.codeDeployments.branches")}</CardTitle><CardDescription>{branchesDescription}</CardDescription></CardHeader>
          <CardContent className="min-w-0">{!hasBranches ? <div className="text-sm text-muted-foreground">{t("developers.codeDeployments.loadingActivity")}</div> : branchValues.length === 0 ? <div className="text-sm text-muted-foreground">{status.incomplete ? "Branch history unavailable or incomplete." : t("developers.codeDeployments.noBranches")}</div> : <CodeActivityBranches branches={branchValues} />}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Star className="h-5 w-5 text-yellow-500" />{t("developers.codeDeployments.leaderboard")}</CardTitle><CardDescription>{leaderboardDescription}</CardDescription></CardHeader>
          <CardContent>{!hasContributors ? <div className="text-sm text-muted-foreground">{t("developers.codeDeployments.loadingActivity")}</div> : contributorValues.length === 0 ? <div className="text-sm text-muted-foreground">{t("developers.codeDeployments.noContributors")}</div> : <div className="space-y-2" data-testid="contributors-leaderboard">{contributorValues.slice(0, 10).map((contributor, index) => <div key={contributor.authorEmail} className="flex items-center justify-between gap-3 rounded-md p-2 hover:bg-muted/50"><div className="flex min-w-0 items-center gap-3"><div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-purple-500 text-xs font-bold text-white">{index + 1}</div><div className="min-w-0"><div className="truncate text-sm font-medium text-foreground">{contributor.authorName}</div><div className="text-xs text-muted-foreground"><span className="text-emerald-600 dark:text-emerald-400">+{contributor.linesAdded}</span>{" "}<span className="text-red-600 dark:text-red-400">-{contributor.linesRemoved}</span></div></div></div><div className="flex shrink-0 items-center gap-3"><MiniSparkline values={contributor.daily} /><div className="text-right"><div className="text-base font-bold text-indigo-600 dark:text-indigo-400">{contributor.commitCount}</div><div className="text-[10px] text-muted-foreground">{t("developers.codeDeployments.commits")}</div></div></div></div>)}</div>}</CardContent>
        </Card>
      </div>

      {!legacyMode && <Card className="border-amber-200 bg-amber-50/40 dark:bg-amber-950/10">
        <CardContent className="py-4 text-xs text-amber-900 dark:text-amber-200">{t("developers.codeDeployments.noCausalAttribution")}</CardContent>
      </Card>}

    </div>
  );
}

export default CodeDeploymentsView;