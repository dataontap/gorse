/**
 * Shared contract for the period-aware Git activity snapshot.
 *
 * The server is the only place that chooses the interval bounds.  Clients
 * select one of these bounded ranges; they do not send arbitrary dates.
 */
export const ACTIVITY_PERIOD_HOURS = [1, 6, 12, 24, 48, 168, 720] as const;

export type ActivityPeriodHours = (typeof ACTIVITY_PERIOD_HOURS)[number];

export type ActivitySource = "github" | "local";

export interface ActivityPeriod {
  from: string;
  to: string;
  hours: ActivityPeriodHours;
}

export interface ActivityStatus {
  /**
   * True when the returned value is a previously generated snapshot rather
   * than the result of the current refresh attempt.
   */
  stale: boolean;
  /**
   * True when a bounded reader hit an error or pagination cap, or when the
   * response had to fall back to a different source.
   */
  incomplete: boolean;
  /** A concise, user-visible primary error/warning, if any. */
  error: string | null;
  /** Individual provider/reader errors retained for diagnostics. */
  errors: string[];
}

export interface ActivityCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  date: string;
}

export interface ActivityDeployment {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  /** Compatibility/display timestamp. See timestampSource for its meaning. */
  date: string;
  tag: string | null;
  source: "tag" | "commit";
  /**
   * Timestamp of an observed deployment/release event, when the provider
   * exposes one. It is never populated by copying the commit timestamp.
   */
  eventDate?: string | null;
  /** Timestamp of the commit associated with this deployment inference. */
  commitDate?: string | null;
  /** Timestamp of the tag event, when one is available. */
  tagDate?: string | null;
  /**
   * Which timestamp date represents. A tag without a tagger timestamp is
   * explicitly marked as commit-timestamped instead of silently substituted.
   */
  timestampSource?: "event" | "commit" | "tag";
  /** Tags and publish/deploy subjects are inferences, not runtime proof. */
  inferred?: boolean;
}

export interface ActivityContributor {
  authorName: string;
  authorEmail: string;
  commitCount: number;
  linesAdded: number;
  linesRemoved: number;
  daily: number[];
}

export interface ActivityBranch {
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

export interface ActivityHeatmapPoint {
  date: string;
  count: number;
}

export interface ActivityGraphNode {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  date: string;
  parents: string[];
  isMerge: boolean;
  mergedBranch: string | null;
}

export interface ActivityOverview {
  /** The commit/activity values in the selected half-open period. */
  totalCommits: number;
  commitsThisWeek: number;
  commitsToday: number;
  activeContributorsThisWeek: number;
  averageCommitsPerDay: number;
  longestStreakDays: number;
  currentStreakDays: number;
  /**
   * These are current repository state, not historical values in the
   * selected period. They remain in the legacy overview shape for callers
   * that already render the developer activity panel.
   */
  totalBranches: number;
  totalTags: number;
  linesOfCode: number | null;
  trackedFiles: number | null;
  generatedAt: string;
  /** Explicit period/current-state labels for new consumers. */
  periodCommitCount: number;
  periodContributorCount: number;
  periodAverageCommitsPerDay: number;
  repositoryTotalCommits: number | null;
  repositoryTotalBranches: number | null;
  repositoryTotalTags: number | null;
  scope: {
    commits: "period";
    contributors: "period";
    heatmap: "period";
    deployments: "period";
    graph: "period";
    branches: "repository";
    tags: "repository";
    linesOfCode: "repository";
    trackedFiles: "repository";
  };
}

export interface GitActivityPeriodSnapshot extends ActivityStatus {
  provenance?: {
    branch: string;
    tipSha: string | null;
    fetchedAt: string;
    expectedSha: string | null;
    synchronization: "matched" | "different" | "unverified";
    message: string;
  };
  /**
   * The same status is also exposed as a nested object for consumers that
   * render a single status banner.  The flattened fields above remain part
   * of the contract for callers that already read `snapshot.stale`.
   */
  status: ActivityStatus;
  period: ActivityPeriod;
  overview: ActivityOverview;
  commits: ActivityCommit[];
  heatmap: ActivityHeatmapPoint[];
  contributors: ActivityContributor[];
  branches: ActivityBranch[];
  deployments: ActivityDeployment[];
  graph: ActivityGraphNode[];
  source: ActivitySource;
  repoUrl: string;
  generatedAt: string;
}

export function isActivityPeriodHours(value: unknown): value is ActivityPeriodHours {
  if (typeof value !== "number" && typeof value !== "string") return false;
  if (typeof value === "string" && !/^(?:1|6|12|24|48|168|720)$/.test(value)) return false;
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isInteger(numeric) &&
    (ACTIVITY_PERIOD_HOURS as readonly number[]).includes(numeric);
}

/**
 * Parse a query value without silently coercing unsupported ranges.  The
 * route uses this to return a 400 rather than turning a typo into one of the
 * supported windows.
 */
export function parseActivityPeriodHours(value: unknown): ActivityPeriodHours | null {
  return isActivityPeriodHours(value)
    ? (typeof value === "number" ? value : Number(value)) as ActivityPeriodHours
    : null;
}

/** Return the only stable cache key allowed for an activity range. */
export function activityPeriodCacheKey(hours: ActivityPeriodHours): string {
  return `git-activity:period:${hours}`;
}

/** Number of selected 24-hour intervals used for rate calculations. */
export function activityPeriodDays(hours: ActivityPeriodHours): number {
  if (!isActivityPeriodHours(hours)) {
    throw new Error(`Unsupported activity period: ${String(hours)}`);
  }
  return hours / 24;
}

/**
 * Calculate a UTC half-open interval from a server clock.  Both bounds are
 * aligned to the start of a minute so adjacent requests never disagree
 * about an event exactly on a boundary.
 */
export function getActivityPeriodBounds(
  hours: ActivityPeriodHours,
  now: Date = new Date(),
): ActivityPeriod {
  if (!isActivityPeriodHours(hours)) {
    throw new Error(`Unsupported activity period: ${String(hours)}`);
  }
  if (Number.isNaN(now.getTime())) throw new Error("Invalid activity period clock");
  const toMs = Math.floor(now.getTime() / 60_000) * 60_000;
  const to = new Date(toMs);
  const from = new Date(toMs - hours * 60 * 60_000);
  return { from: from.toISOString(), to: to.toISOString(), hours };
}