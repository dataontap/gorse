import { db } from "@shared/db";
import { repositoryProvenance } from "./git-activity-provenance";
import { GITHUB_BRANCH, GITHUB_REPOSITORY, githubActivity, githubTransportConfigured } from "./github-transport";
import { sql } from "drizzle-orm";
import {
  activityPeriodCacheKey,
  activityPeriodDays,
  getActivityPeriodBounds,
  type ActivityPeriod,
  type ActivityPeriodHours,
  type ActivityStatus,
  type GitActivityPeriodSnapshot,
} from "@shared/git-activity-period";
import type {
  CommitInfo,
  DeploymentInfo,
  ContributorInfo,
  BranchInfo,
  OverviewStats,
  HeatmapPoint,
  GraphNode,
} from "./git-activity";

export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPOSITORY}`;

const MAX_COMMIT_PAGES = 100; // up to 10,000 detailed commits (with stats)
const MAX_COUNT_PAGES = 500; // up to 50,000 commits for the exact total count
const TTL_MS = 5 * 60_000;

export function isGithubConfigured(): boolean {
  return githubTransportConfigured();
}

interface CacheEntry<T> {
  value: T;
  expires: number;
}
const cache = new Map<string, CacheEntry<unknown>>();
// One in-flight promise per cache key so concurrent callers (the 7 tab
// queries all hitting the same underlying commit pagination) share a single
// GitHub fetch instead of each starting their own.
const inflight = new Map<string, Promise<unknown>>();

interface CacheOptions<T> {
  persist?: boolean;
  /**
   * Period snapshots with incomplete provider history must not replace the
   * last complete response.  The predicate is intentionally opt-in so legacy
   * endpoint caching keeps its existing behavior.
   */
  accept?: (value: T) => boolean;
  /**
   * Preserve a prior value when a refresh fails or returns an unacceptable
   * value.  This keeps the data visible while exposing the refresh problem.
   */
  preserve?: (previous: T, attempted: T | undefined, error?: unknown) => T;
}
/** Saved copies belong to one branch, so a branch change never shows old data. */
function snapshotKey(key: string): string {
  return key.startsWith("gh:") ? `${GITHUB_BRANCH}:${key}` : key;
}

async function loadSnapshot(key: string): Promise<{ value: unknown } | null> {
  try {
    const res: any = await db.execute(
      sql`SELECT payload FROM git_activity_snapshots WHERE cache_key = ${snapshotKey(key)}`,
    );
    const row = (res?.rows ?? res)?.[0];
    if (!row?.payload) return null;
    return { value: JSON.parse(String(row.payload)) };
  } catch {
    return null;
  }
}

function saveSnapshot(key: string, value: unknown): void {
  void (async () => {
    try {
      await db.execute(sql`
        INSERT INTO git_activity_snapshots (cache_key, payload, generated_at)
        VALUES (${snapshotKey(key)}, ${JSON.stringify(value)}, ${new Date().toISOString()})
        ON CONFLICT (cache_key)
        DO UPDATE SET payload = EXCLUDED.payload, generated_at = EXCLUDED.generated_at
      `);
    } catch (err: any) {
      console.error(`[github-activity] snapshot save failed for ${key}: ${err?.message || err}`);
    }
  })();
}

function refresh<T>(
  key: string,
  fn: () => Promise<T>,
  persist: boolean,
  options: CacheOptions<T> = {},
): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const p = (async () => {
    try {
      const value = await fn();
      const previous = cache.get(key)?.value as T | undefined;
      if (options.accept && !options.accept(value) && previous !== undefined) {
        const retained = options.preserve
          ? options.preserve(previous, value)
          : previous;
        cache.set(key, { value: retained, expires: 0 });
        if (persist) saveSnapshot(key, retained);
        return retained;
      }
      const accepted = !options.accept || options.accept(value);
      cache.set(key, { value, expires: accepted ? Date.now() + TTL_MS : 0 });
      if (persist && accepted) saveSnapshot(key, value);
      return value;
    } catch (error) {
      const previous = cache.get(key)?.value as T | undefined;
      if (previous !== undefined && options.preserve) {
        const retained = options.preserve(previous, undefined, error);
        cache.set(key, { value: retained, expires: 0 });
        if (persist) saveSnapshot(key, retained);
        return retained;
      }
      throw error;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/**
 * Stale-while-revalidate cache: a fresh hit is returned directly; a stale
 * hit is returned immediately while one deduplicated background refresh
 * runs; a cold miss first tries the persisted DB snapshot (returning it as
 * stale data while refreshing) before finally awaiting a live fetch.
 */
async function cached<T>(key: string, fn: () => Promise<T>, opts: CacheOptions<T> = {}): Promise<T> {
  const persist = opts.persist ?? false;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  if (hit) {
    refresh(key, fn, persist, opts).catch((err: any) => {
      console.error(`[github-activity] background refresh failed for ${key}: ${err?.message || err}`);
    });
    return hit.value as T;
  }
  if (persist) {
    const snap = await loadSnapshot(key);
    if (snap) {
      cache.set(key, { value: snap.value, expires: 0 });
      refresh(key, fn, persist, opts).catch((err: any) => {
        console.error(`[github-activity] background refresh failed for ${key}: ${err?.message || err}`);
      });
      return snap.value as T;
    }
  }
  return refresh(key, fn, persist, opts);
}

async function ghFetch(pathname: string, params: Record<string, string> = {}): Promise<{ json: unknown; headers: Headers }> {
  const res = await githubActivity.fetch(pathname, params);
  if (!res.ok) {
    const detail = await res.json().then((body: any) => body?.message, () => null);
    throw Object.assign(new Error(`GitHub API ${pathname} failed: ${res.status} ${detail || res.statusText}`), { status: res.status });
  }
  return { json: await res.json(), headers: res.headers };
}

/**
 * Fetch every page from a GitHub list endpoint. A partial list is not useful
 * as evidence: callers would otherwise mistake a pagination cap, malformed
 * next-page header, or non-list response for an empty tail. Fail explicitly
 * instead of returning a silently incomplete result.
 */
async function ghFetchAll<T>(pathname: string, params: Record<string, string>, maxPages: number): Promise<T[]> {
  const all: T[] = [];
  let page = 1;
  while (page <= maxPages) {
    const { json, headers } = await ghFetch(pathname, { ...params, per_page: "100", page: String(page) });
    const arr = json as T[];
    if (!Array.isArray(arr)) {
      throw new Error(`GitHub API ${pathname} returned a non-list response on page ${page}`);
    }
    const next = headers.get("x-next-page");
    if (arr.length === 0) {
      if (next) {
        throw new Error(`GitHub API ${pathname} returned an empty page ${page} with a next-page cursor`);
      }
      return all;
    }
    all.push(...arr);
    if (!next) return all;
    if (!/^\d+$/.test(next) || Number(next) <= page) {
      throw new Error(`GitHub API ${pathname} returned an invalid next-page cursor "${next}" on page ${page}`);
    }
    if (page >= maxPages) {
      throw new Error(`GitHub API ${pathname} pagination exceeded the ${maxPages}-page evidence limit`);
    }
    page = Number(next);
  }
  throw new Error(`GitHub API ${pathname} pagination exceeded the ${maxPages}-page evidence limit`);
}

interface BoundedFetchResult<T> {
  items: T[];
  complete: boolean;
  error: string | null;
}
interface GhCommit {
  id: string;
  short_id: string;
  title: string;
  author_name: string;
  author_email: string;
  /** GitHub account, when GitHub can match the commit email to one. */
  author_login?: string;
  created_at: string;
  parent_ids?: string[];
  stats?: { additions: number; deletions: number };
}

/** One person can commit with several emails; their GitHub account joins them. */
function contributorKey(commit: GhCommit): string {
  return commit.author_login ? `github:${commit.author_login.toLowerCase()}` : (commit.author_email || "").toLowerCase();
}

interface GhBranch {
  name: string;
  default: boolean;
  commit: { id: string; short_id: string; title: string; author_name: string; committed_date: string };
}

interface GhTag {
  name: string;
  commit: { id: string; short_id: string; title: string; author_name: string; created_at: string };
  /** Some GitHub versions include a release/tag event timestamp. */
  created_at?: string;
  taggerdate?: string;
  release?: {
    created_at?: string | null;
    released_at?: string | null;
  } | null;
}

interface TagTimestamp {
  date: string;
  source: "event" | "tag";
}
const INITIAL_COMMIT_PAGES = 10; // 1,000 detailed commits on first load
const INITIAL_FETCH_BUDGET_MS = 25_000;

interface CommitFetchResult {
  commits: GhCommit[];
  truncated: boolean;
}

async function fetchCommits(maxPages: number, budgetMs?: number): Promise<CommitFetchResult> {
  const deadline = budgetMs ? Date.now() + budgetMs : Infinity;
  const all: GhCommit[] = [];
  let page = 1;
  let truncated = false;
  while (true) {
    const { json, headers } = await ghFetch("/commits", {
      ref_name: GITHUB_BRANCH,
      with_stats: "true",
      per_page: "100",
      page: String(page),
    });
    const arr = json as GhCommit[];
    if (!Array.isArray(arr)) {
      throw new Error(`GitHub API /commits returned a non-list response on page ${page}`);
    }
    const next = headers.get("x-next-page");
    if (arr.length === 0) {
      if (next) throw new Error(`GitHub API /commits returned an empty page ${page} with a next-page cursor`);
      break;
    }
    all.push(...arr);
    if (!next) break;
    if (!/^\d+$/.test(next) || Number(next) <= page) {
      throw new Error(`GitHub API /commits returned an invalid next-page cursor "${next}" on page ${page}`);
    }
    page = Number(next);
    if (page > maxPages || Date.now() > deadline) {
      truncated = true;
      break;
    }
  }
  return { commits: all, truncated };
}

let deepFetchDone = false;
let deepFetchRunning = false;

/** Test isolation hook; production callers should rely on TTL/SWR behavior. */
export function resetGithubActivityCachesForTests(): void {
  cache.clear();
  inflight.clear();
  deepFetchDone = false;
  deepFetchRunning = false;
}
function scheduleDeepFetch(): void {
  if (deepFetchDone || deepFetchRunning) return;
  deepFetchRunning = true;
  void (async () => {
    try {
      const full = await fetchCommits(MAX_COMMIT_PAGES);
      deepFetchDone = true;
      cache.set("gh:commits", { value: full, expires: Date.now() + TTL_MS });
    } catch (err: any) {
      console.error(`[github-activity] background deep commit fetch failed: ${err?.message || err}`);
    } finally {
      deepFetchRunning = false;
    }
  })();
}

async function getCommitFetch(): Promise<CommitFetchResult> {
  const result = await cached<CommitFetchResult>("gh:commits", () =>
    deepFetchDone
      ? fetchCommits(MAX_COMMIT_PAGES)
      : fetchCommits(INITIAL_COMMIT_PAGES, INITIAL_FETCH_BUDGET_MS),
  );
  if (result.truncated) scheduleDeepFetch();
  return result;
}

async function getAllCommits(): Promise<GhCommit[]> {
  return (await getCommitFetch()).commits;
}

const PERIOD_COMMIT_PAGE_CAP = 200;
/** Exact commit count on the activity branch. */
async function countCommits(): Promise<number> {
  return cached("gh:commit-count", async () => {
    const { commits: detailed, truncated } = await getCommitFetch();
    if (!truncated) return detailed.length;
    // Cheap path: the project statistics endpoint reports the commit count
    // directly, avoiding a long stats-free pagination run.
    try {
      const { json } = await ghFetch("", { statistics: "true" });
      const cc = (json as any)?.statistics?.commit_count;
      if (typeof cc === "number" && cc > 0) return cc;
    } catch {
      // fall through to pagination count
    }
    let count = 0;
    let page = 1;
    while (page <= MAX_COUNT_PAGES) {
      const { json, headers } = await ghFetch("/commits", {
        ref_name: GITHUB_BRANCH,
        per_page: "100",
        page: String(page),
      });
      const arr = json as unknown[];
      if (!Array.isArray(arr)) {
        throw new Error(`GitHub API /commits returned a non-array count page ${page}`);
      }
      const next = headers.get("x-next-page");
      if (arr.length === 0) {
        if (next) throw new Error(`GitHub API /commits returned an empty page ${page} with a next-page cursor`);
        break;
      }
      count += arr.length;
      if (!next) break;
      if (!/^\d+$/.test(next) || Number(next) <= page) {
        throw new Error(`GitHub API /commits returned an invalid next-page cursor "${next}" on page ${page}`);
      }
      const nextPage = Number(next);
      if (nextPage > MAX_COUNT_PAGES) {
        throw new Error(`GitHub API /commits exceeded the ${MAX_COUNT_PAGES}-page count cap`);
      }
      page = nextPage;
    }
    return count;
  });
}
function dayKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function startOfDayUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * Period-bounded commit fetch: pages GitHub's /commits with
 * since/until so the result is complete for the window regardless of how
 * deep the repository history is (no fixed recent-history cap).
 */
export async function getGithubCommitsBetween(
  sinceIso: string,
  untilIso: string,
  opts?: { fresh?: boolean },
): Promise<CommitInfo[]> {
  const key = `gh:between:${sinceIso}:${untilIso}`;
  const fn = async () => {
    const result = await ghFetchAllBounded<GhCommit>(
      "/commits",
      { ref_name: GITHUB_BRANCH, since: sinceIso, until: untilIso },
      200,
    );
    if (!result.complete) throw new Error(result.error || "GitHub commit pagination was incomplete");
    const since = Date.parse(sinceIso);
    const until = Date.parse(untilIso);
    if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) {
      throw new Error("Invalid GitHub commit evidence window");
    }
    return result.items
      .map((c) => {
        const at = Date.parse(c.created_at);
        if (!c.id || !c.short_id || !Number.isFinite(at)) {
          throw new Error("GitHub returned a commit with incomplete evidence fields");
        }
        return {
          sha: c.id,
          shortSha: c.short_id,
          subject: c.title,
          authorName: c.author_name,
          authorEmail: c.author_email,
          date: c.created_at,
        };
      })
      .filter((c) => {
        const at = Date.parse(c.date);
        return at >= since && at < until;
      });
  };
  if (opts?.fresh) return refresh(key, fn, true);
  return cached(key, fn, { persist: true });
}

/**
 * Newest commit date on the mirror's activity branch (ISO string), or null
 * when the mirror is empty. Transport/API failures deliberately reject so a
 * digest generator can fail closed rather than claim coverage it lacks. Used to detect digests generated
 * while the mirror was behind. `fresh` bypasses the SWR cache so a
 * post-repair check sees the caught-up mirror immediately.
 */
export async function getGithubLatestCommitDate(opts?: { fresh?: boolean }): Promise<string | null> {
  const key = "gh:latest-commit-date";
  const fn = async () => {
    const { json } = await ghFetch("/commits", {
      ref_name: GITHUB_BRANCH,
      per_page: "1",
      page: "1",
    });
    const arr = json as GhCommit[];
    if (!Array.isArray(arr)) throw new Error("GitHub latest-commit endpoint returned a non-list response");
    return arr[0]?.created_at || null;
  };
  if (opts?.fresh) return refresh(key, fn, true);
  return cached(key, fn, { persist: true });
}

/**
 * Period-bounded deployments: all tags whose commit falls inside the window
 * plus every in-window commit whose subject marks a publish/deploy.
 */
export async function getGithubDeploymentsBetween(
  sinceIso: string,
  untilIso: string,
  opts?: { fresh?: boolean },
): Promise<DeploymentInfo[]> {
  const [tags, commits] = await Promise.all([
    // Reject as soon as tags fail, without waiting for the commit request.
    ghFetchAllBounded<GhTag>("/tags", {}, 20).then((result) => {
      if (!result.complete) throw new Error(result.error || "GitHub tag pagination was incomplete");
      return result.items;
    }),
    getGithubCommitsBetween(sinceIso, untilIso, opts),
  ]);
  const sinceT = new Date(sinceIso).getTime();
  const untilT = new Date(untilIso).getTime();
  const items: DeploymentInfo[] = [];
  const seen = new Set<string>();
  for (const t of tags) {
    const tagTimestampValue = tagTimestamp(t);
    const tagDate = t.taggerdate || t.created_at || null;
    const commitDate = t.commit.created_at || null;
    const timestamp = tagTimestampValue?.date || commitDate;
    const ts = timestamp ? new Date(timestamp).getTime() : Number.NaN;
    if (!timestamp || !Number.isFinite(ts) || ts < sinceT || ts >= untilT) continue;
    if (seen.has(t.commit.id)) continue;
    seen.add(t.commit.id);
    items.push({
      sha: t.commit.id,
      shortSha: t.commit.short_id,
      subject: t.commit.title,
      authorName: t.commit.author_name,
      date: timestamp,
      tag: t.name,
      source: "tag",
      eventDate: tagTimestampValue?.source === "event" ? tagTimestampValue.date : null,
      commitDate,
      tagDate,
      timestampSource: tagTimestampValue?.source || "commit",
      inferred: true,
    });
  }
  for (const c of commits) {
    if (seen.has(c.sha)) continue;
    if (/publish(ed)?\s+(your\s+)?app|deploy/i.test(c.subject)) {
      seen.add(c.sha);
      items.push({
        sha: c.sha,
        shortSha: c.shortSha,
        subject: c.subject,
        authorName: c.authorName,
        date: c.date,
        tag: null,
        source: "commit",
        eventDate: null,
        commitDate: c.date,
        tagDate: null,
        timestampSource: "commit",
        inferred: true,
      });
    }
  }
  items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  return items;
}

export async function getGithubRecentCommits(limit = 50): Promise<CommitInfo[]> {
  return cached(`gh:recent:${limit}`, () => computeRecentCommits(limit), { persist: true });
}

async function computeRecentCommits(limit: number): Promise<CommitInfo[]> {
  const commits = await getAllCommits();
  return commits.slice(0, limit).map((c) => ({
    sha: c.id,
    shortSha: c.short_id,
    subject: c.title,
    authorName: c.author_name,
    authorEmail: c.author_email,
    date: c.created_at,
  }));
}

export async function getGithubHeatmap(days = 84): Promise<HeatmapPoint[]> {
  return cached(`gh:heatmap:${days}`, () => computeHeatmap(days), { persist: true });
}

async function computeHeatmap(days: number): Promise<HeatmapPoint[]> {
  const commits = await getAllCommits();
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - (days - 1));
  const start = startOfDayUtc(since);
  const buckets = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    buckets.set(dayKey(d), 0);
  }
  for (const c of commits) {
    const key = dayKey(new Date(c.created_at));
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return Array.from(buckets.entries()).map(([date, count]) => ({ date, count }));
}

export async function getGithubContributors(days = 30, limit = 25): Promise<ContributorInfo[]> {
  return cached(`gh:contributors:${days}:${limit}`, () => computeContributors(days, limit), { persist: true });
}

async function computeContributors(days: number, limit: number): Promise<ContributorInfo[]> {
  const commits = await getAllCommits();
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - (days - 1));
  const start = startOfDayUtc(since);
  const map = new Map<string, ContributorInfo>();
  for (const c of commits) {
    const when = new Date(c.created_at);
    if (when.getTime() < start.getTime()) continue;
    const email = (c.author_email || "").toLowerCase();
    const key = contributorKey(c);
    if (!map.has(key)) {
      map.set(key, {
        authorName: c.author_name || email,
        authorEmail: email,
        commitCount: 0,
        linesAdded: 0,
        linesRemoved: 0,
        daily: new Array(days).fill(0),
      });
    }
    const entry = map.get(key)!;
    entry.commitCount += 1;
    if (c.stats) {
      entry.linesAdded += c.stats.additions || 0;
      entry.linesRemoved += c.stats.deletions || 0;
    }
    const dayIdx = Math.floor((startOfDayUtc(when).getTime() - start.getTime()) / 86_400_000);
    if (dayIdx >= 0 && dayIdx < days) entry.daily[dayIdx] += 1;
  }
  return Array.from(map.values())
    .sort((a, b) => b.commitCount - a.commitCount)
    .slice(0, limit);
}

/** Cap for ahead/behind counts — anything at or above renders as "100+". */
const DIVERGENCE_CAP = 100;

/**
 * Ahead/behind counts for a branch against the activity branch. The second page
 * is requested because only the first one carries the full file list. Branches
 * with no shared history are reported as fully diverged. Cached by the two tips.
 */
async function getDivergence(branchTipSha: string, mainTipSha: string): Promise<{ ahead: number; behind: number }> {
  if (branchTipSha === mainTipSha) return { ahead: 0, behind: 0 };
  return cached(`gh:divergence:${mainTipSha}:${branchTipSha}`, async () => {
    try {
      const { json } = await ghFetch(`/compare/${mainTipSha}...${branchTipSha}`, { per_page: "1", page: "2" });
      const { ahead_by: ahead, behind_by: behind } = json as { ahead_by: number; behind_by: number };
      return { ahead: Math.min(ahead || 0, DIVERGENCE_CAP), behind: Math.min(behind || 0, DIVERGENCE_CAP) };
    } catch (error: any) {
      return error?.status === 404 ? { ahead: DIVERGENCE_CAP, behind: DIVERGENCE_CAP } : { ahead: 0, behind: 0 };
    }
  });
}

export async function getGithubBranches(limit = 0): Promise<BranchInfo[]> {
  return cached(`gh:branches:${limit}`, async () => {
    return computeBranches(limit);
  }, { persist: true });
}

async function computeBranches(limit: number): Promise<BranchInfo[]> {
  {
    const branches = await ghFetchAll<GhBranch>("/branches", {}, 20);
    const sorted = branches
      .sort((a, b) => new Date(b.commit.committed_date).getTime() - new Date(a.commit.committed_date).getTime())
      .slice(0, limit > 0 ? limit : branches.length);

    const mainBranch = branches.find((b) => b.name === GITHUB_BRANCH);
    const mainTipSha = mainBranch?.commit?.id || "";

    const results: BranchInfo[] = sorted.map((b) => ({
      name: b.name,
      isRemote: true,
      isCurrent: b.name === GITHUB_BRANCH,
      lastCommit: {
        shortSha: b.commit.short_id,
        subject: b.commit.title,
        authorName: b.commit.author_name,
        date: b.commit.committed_date,
      },
      ahead: 0,
      behind: 0,
    }));

    if (mainTipSha) {
      // Bounded concurrency so many branches don't fan out into a request storm.
      const CONCURRENCY = 4;
      let idx = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, sorted.length) }, async () => {
        while (idx < sorted.length) {
          const i = idx++;
          const b = sorted[i];
          if (b.name === GITHUB_BRANCH) continue;
          const div = await getDivergence(b.commit.id, mainTipSha);
          results[i].ahead = div.ahead;
          results[i].behind = div.behind;
        }
      });
      await Promise.all(workers);
    }

    return results;
  }
}

export async function getGithubCommitGraph(limit = 20): Promise<GraphNode[]> {
  return cached(`gh:graph:${limit}`, () => computeCommitGraph(limit), { persist: true });
}

async function computeCommitGraph(limit: number): Promise<GraphNode[]> {
  const commits = await getAllCommits();
  return commits.slice(0, limit).map((c) => {
    const parents = c.parent_ids || [];
    const isMerge = parents.length > 1;
    const mergedBranchMatch = c.title.match(/Merge (?:branch|pull request[^']+from) ['"]?([^'"\s]+)/i);
    return {
      sha: c.id,
      shortSha: c.short_id,
      subject: c.title,
      authorName: c.author_name,
      date: c.created_at,
      parents,
      isMerge,
      mergedBranch: mergedBranchMatch ? mergedBranchMatch[1] : null,
    };
  });
}

export async function getGithubDeployments(limit = 20): Promise<DeploymentInfo[]> {
  return cached(`gh:deployments:${limit}`, async () => {
    return computeDeployments(limit);
  }, { persist: true });
}

async function computeDeployments(limit: number): Promise<DeploymentInfo[]> {
  {
    const [tags, commits] = await Promise.all([
      ghFetchAll<GhTag>("/tags", {}, PERIOD_TAG_PAGE_CAP),
      getAllCommits(),
    ]);
    const items: DeploymentInfo[] = [];
    const seen = new Set<string>();
    for (const t of tags) {
      if (seen.has(t.commit.id)) continue;
      seen.add(t.commit.id);
      const tagTimestampValue = tagTimestamp(t);
      const tagDate = t.taggerdate || t.created_at || null;
      const commitDate = t.commit.created_at || null;
      const timestamp = tagTimestampValue?.date || commitDate;
      if (!timestamp) continue;
      items.push({
        sha: t.commit.id,
        shortSha: t.commit.short_id,
        subject: t.commit.title,
        authorName: t.commit.author_name,
        date: timestamp,
        tag: t.name,
        source: "tag",
        eventDate: tagTimestampValue?.source === "event" ? tagTimestampValue.date : null,
        commitDate,
        tagDate,
        timestampSource: tagTimestampValue?.source || "commit",
        inferred: true,
      });
    }
    for (const c of commits) {
      if (seen.has(c.id)) continue;
      if (/publish(ed)?\s+(your\s+)?app|deploy/i.test(c.title)) {
        seen.add(c.id);
        items.push({
          sha: c.id,
          shortSha: c.short_id,
          subject: c.title,
          authorName: c.author_name,
          date: c.created_at,
          tag: null,
          source: "commit",
          eventDate: null,
          commitDate: c.created_at,
          tagDate: null,
          timestampSource: "commit",
          inferred: true,
        });
      }
    }
    return items
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, limit);
  }
}

export interface GithubOverviewStats extends Omit<OverviewStats, "linesOfCode" | "trackedFiles"> {
  linesOfCode: number | null;
  trackedFiles: number | null;
  source: "github";
  repoUrl: string;
  branch: string;
}

export async function getGithubOverviewStats(): Promise<GithubOverviewStats> {
  return cached("gh:overview", async () => {
    return computeOverviewStats();
  }, { persist: true });
}

async function computeOverviewStats(): Promise<GithubOverviewStats> {
  {
    const [totalCommits, heatmap84, contribs7, branches, tags] = await Promise.all([
      countCommits(),
      getGithubHeatmap(84),
      getGithubContributors(7, 100),
      getGithubBranches(),
      ghFetchAll<GhTag>("/tags", {}, PERIOD_TAG_PAGE_CAP),
    ]);
    const totalBranches = branches.length;
    const last7 = heatmap84.slice(-7).reduce((s, p) => s + p.count, 0);
    const today = heatmap84.length > 0 ? heatmap84[heatmap84.length - 1].count : 0;
    const totalIn84 = heatmap84.reduce((s, p) => s + p.count, 0);
    const avgPerDay = heatmap84.length ? totalIn84 / heatmap84.length : 0;
    let longest = 0;
    let run = 0;
    for (const pt of heatmap84) {
      if (pt.count > 0) {
        run += 1;
        if (run > longest) longest = run;
      } else run = 0;
    }
    let current = 0;
    for (let i = heatmap84.length - 1; i >= 0; i--) {
      if (heatmap84[i].count > 0) current += 1;
      else break;
    }
    return {
      totalCommits,
      commitsThisWeek: last7,
      commitsToday: today,
      activeContributorsThisWeek: contribs7.length,
      averageCommitsPerDay: Math.round(avgPerDay * 10) / 10,
      longestStreakDays: longest,
      currentStreakDays: current,
      totalBranches,
      totalTags: tags.length,
      linesOfCode: null,
      trackedFiles: null,
      generatedAt: new Date().toISOString(),
      source: "github" as const,
      repoUrl: GITHUB_REPO_URL,
      branch: GITHUB_BRANCH,
      periodCommitCount: totalIn84,
      periodContributorCount: contribs7.length,
      periodAverageCommitsPerDay: Math.round(avgPerDay * 10) / 10,
      repositoryTotalCommits: totalCommits,
      repositoryTotalBranches: totalBranches,
      repositoryTotalTags: tags.length,
      scope: {
        commits: "period",
        contributors: "period",
        heatmap: "period",
        deployments: "period",
        graph: "period",
        branches: "repository",
        tags: "repository",
        linesOfCode: "repository",
        trackedFiles: "repository",
      },
    };
  }
}

const PERIOD_BRANCH_PAGE_CAP = 20;

function periodGraph(commits: GhCommit[]): GraphNode[] {
  return commits
    .filter((commit) => Boolean(commit.created_at))
    .slice(0, 20)
    .map((commit) => {
      const parents = commit.parent_ids || [];
      const mergedBranch = commit.title.match(/Merge (?:branch|pull request[^']+from) ['"]?([^'"\s]+)/i)?.[1] || null;
      return {
        sha: commit.id,
        shortSha: commit.short_id,
        subject: commit.title,
        authorName: commit.author_name,
        date: commit.created_at,
        parents,
        isMerge: parents.length > 1,
        mergedBranch,
      };
    });
}

async function computeGithubActivityPeriod(
  period: ActivityPeriod,
): Promise<GitActivityPeriodSnapshot> {
  const errors: string[] = [];
  // Read current branch tips once, then pin every commit page to that exact
  // revision. Never mix this snapshot with the legacy branch SWR cache.
  const boundedBranches = await ghFetchAllBounded<GhBranch>("/branches", {}, PERIOD_BRANCH_PAGE_CAP);
  const tip = boundedBranches.items.find((branch) => branch.name === GITHUB_BRANCH)?.commit.id || null;
  if (!tip) errors.push(`GitHub reporting branch ${GITHUB_BRANCH} tip is unavailable`);
  const [commitsResult, tagsResult, totalResult] = await Promise.all([
    ghFetchAllBounded<GhCommit>(
      "/commits",
      { ref_name: tip || GITHUB_BRANCH, since: period.from, until: period.to, with_stats: "true" },
      PERIOD_COMMIT_PAGE_CAP,
      { throwOnFirstPageError: true },
    ),
    ghFetchAllBounded<GhTag>("/tags", {}, PERIOD_TAG_PAGE_CAP),
    ghFetch("", { statistics: "true" }).then(({ json }) => {
      const count = (json as any)?.statistics?.commit_count;
      return Number.isInteger(count) && count >= 0 ? count as number : null;
    }).catch((error: any) => {
      errors.push(`GitHub repository commit count: ${error?.message || String(error)}`);
      return null;
    }),
  ]);
  if (commitsResult.error) errors.push(`GitHub commits: ${commitsResult.error}`);
  if (tagsResult.error) errors.push(`GitHub tags: ${tagsResult.error}`);
  if (boundedBranches.error) errors.push(`GitHub branches: ${boundedBranches.error}`);
  const commits = commitsResult.items.filter((commit) => isInPeriod(commit.created_at, period));
  const tags = tagsResult.items;
  const heatmap = periodHeatmap(commits, period);
  const allContributors = periodContributors(commits, period);
  const contributors = allContributors.slice(0, 25);
  const periodDays = activityPeriodDays(period.hours);
  const endDate = new Date(new Date(period.to).getTime() - 1);
  const streaks = periodStreaks(heatmap);
  const weekStats = periodWeekStats(commits, period);
  const branchCount = boundedBranches.items.length;
  const tagCount = tags.length;
  const generatedAt = new Date().toISOString();
  const incomplete = errors.length > 0;
  const status: ActivityStatus = {
    stale: false,
    incomplete,
    error: errors[0] || null,
    errors,
  };
  const overview: OverviewStats = {
    totalCommits: commits.length,
    commitsThisWeek: weekStats.commitCount,
    commitsToday: commits.filter((commit) => dayKey(new Date(commit.created_at)) === dayKey(endDate)).length,
    activeContributorsThisWeek: weekStats.contributorCount,
    averageCommitsPerDay: Math.round((commits.length / periodDays) * 10) / 10,
    longestStreakDays: streaks.longest,
    currentStreakDays: streaks.current,
    totalBranches: branchCount,
    totalTags: tagCount,
    linesOfCode: null,
    trackedFiles: null,
    generatedAt,
    periodCommitCount: commits.length,
    periodContributorCount: allContributors.length,
    periodAverageCommitsPerDay: Math.round((commits.length / periodDays) * 10) / 10,
    repositoryTotalCommits: totalResult,
    repositoryTotalBranches: boundedBranches.complete ? branchCount : null,
    repositoryTotalTags: tagsResult.complete ? tagCount : null,
    scope: {
      commits: "period",
      contributors: "period",
      heatmap: "period",
      deployments: "period",
      graph: "period",
      branches: "repository",
      tags: "repository",
      linesOfCode: "repository",
      trackedFiles: "repository",
    },
  };
  return {
    provenance: repositoryProvenance(GITHUB_BRANCH, tip, generatedAt),
    period,
    overview,
    commits: commits.slice(0, 50).map((commit) => ({
      sha: commit.id,
      shortSha: commit.short_id,
      subject: commit.title,
      authorName: commit.author_name,
      authorEmail: commit.author_email,
      date: commit.created_at,
    })),
    heatmap,
    contributors,
    branches: boundedBranches.items.map((branch) => ({
      name: branch.name,
      isRemote: true,
      isCurrent: branch.name === GITHUB_BRANCH,
      lastCommit: branch.commit ? {
        shortSha: branch.commit.short_id,
        subject: branch.commit.title,
        authorName: branch.commit.author_name,
        date: branch.commit.committed_date,
      } : null,
      ahead: 0,
      behind: 0,
    })),
    deployments: periodDeployments(commits, tags, period),
    graph: periodGraph(commits),
    source: "github",
    repoUrl: GITHUB_REPO_URL,
    generatedAt,
    ...status,
    status,
  };
}

/**
 * A range identity is intentionally the only cache key. In particular, do
 * not key this snapshot by `from`, `to`, or generatedAt: doing so creates an
 * unbounded timestamp history in the persistent snapshot table.
 */
function normalizePeriodSnapshot(snapshot: GitActivityPeriodSnapshot): GitActivityPeriodSnapshot {
  const status: ActivityStatus = {
    stale: Boolean(snapshot.stale),
    incomplete: Boolean(snapshot.incomplete),
    error: snapshot.error || null,
    errors: Array.isArray(snapshot.errors) ? snapshot.errors : [],
  };
  return { ...snapshot, ...status, status };
}

function preservePeriodSnapshot(
  previous: GitActivityPeriodSnapshot,
  attempted?: GitActivityPeriodSnapshot,
  error?: unknown,
): GitActivityPeriodSnapshot {
  const refreshError = error instanceof Error ? error.message : error ? String(error) : null;
  const errors = attempted?.errors?.length
    ? attempted.errors
    : [...(previous.errors || []), refreshError ? `GitHub period refresh failed: ${refreshError}` : "GitHub period refresh was incomplete"];
  return normalizePeriodSnapshot({
    ...previous,
    stale: true,
    incomplete: true,
    error: attempted?.error || errors[0] || refreshError,
    errors,
    status: {
      stale: true,
      incomplete: true,
      error: attempted?.error || errors[0] || refreshError,
      errors,
    },
  });
}

function periodDayKeys(period: ActivityPeriod): string[] {
  const from = startOfDayUtc(new Date(period.from));
  const end = new Date(new Date(period.to).getTime() - 1);
  const keys: string[] = [];
  for (let cursor = from; cursor.getTime() <= end.getTime(); cursor = new Date(cursor.getTime() + 86_400_000)) {
    keys.push(dayKey(cursor));
  }
  return keys;
}

function periodHeatmap(commits: GhCommit[], period: ActivityPeriod): HeatmapPoint[] {
  const buckets = new Map(periodDayKeys(period).map((date) => [date, 0]));
  for (const commit of commits) {
    if (!isInPeriod(commit.created_at, period)) continue;
    const key = dayKey(new Date(commit.created_at));
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return Array.from(buckets, ([date, count]) => ({ date, count }));
}

export async function getGithubActivityPeriod(
  hours: ActivityPeriodHours,
  fresh = false,
): Promise<GitActivityPeriodSnapshot> {
  // Version the persisted contract so pre-provenance snapshots cannot masquerade
  // as a verified response. Expired snapshots await the refresh, not SWR.
  const key = `v2:github:${GITHUB_REPOSITORY}:${GITHUB_BRANCH}:${activityPeriodCacheKey(hours)}`;
  if (!cache.has(key)) {
    const persisted = await loadSnapshot(key);
    if (persisted) cache.set(key, { value: persisted.value, expires: 0 });
  }
  const hit = cache.get(key);
  const value = !fresh && hit && hit.expires > Date.now() ? hit.value as GitActivityPeriodSnapshot : await refresh<GitActivityPeriodSnapshot>(
    key,
    () => computeGithubActivityPeriod(getActivityPeriodBounds(hours)),
    true,
    {
      accept: (snapshot) => !snapshot.incomplete,
      preserve: preservePeriodSnapshot,
    },
  );
  const normalized = normalizePeriodSnapshot(value);
  const generatedTime = Date.parse(normalized.generatedAt);
  const stale = !Number.isFinite(generatedTime) || Date.now() - generatedTime > TTL_MS;
  return stale
    ? markPeriodStale(normalized)
    : normalized;
}

/**
 * Period readers use this variant instead of turning a failed/capped
 * pagination run into an apparently valid empty array. Partial data remains
 * useful, but its incompleteness is carried into the response status.
 */
async function ghFetchAllBounded<T>(
  pathname: string,
  params: Record<string, string>,
  maxPages: number,
  options: { throwOnFirstPageError?: boolean } = {},
): Promise<BoundedFetchResult<T>> {
  const items: T[] = [];
  let page = 1;
  while (page <= maxPages) {
    try {
      const { json, headers } = await ghFetch(pathname, {
        ...params,
        per_page: "100",
        page: String(page),
      });
      const arr = json as T[];
      if (!Array.isArray(arr)) {
        if (options.throwOnFirstPageError && page === 1 && items.length === 0) {
          throw new Error(`GitHub ${pathname} returned a non-array page ${page}`);
        }
        return {
          items,
          complete: false,
          error: `GitHub ${pathname} returned a non-array page ${page}`,
        };
      }
      if (arr.length === 0) {
        if (headers.get("x-next-page")) throw new Error(`GitHub ${pathname} returned an empty page with a next-page cursor`);
        return { items, complete: true, error: null };
      }
      items.push(...arr);
      const next = headers.get("x-next-page");
      if (!next) return { items, complete: true, error: null };
      const nextPage = Number.parseInt(next, 10);
      if (!Number.isInteger(nextPage) || nextPage <= page) {
        if (options.throwOnFirstPageError && page === 1) {
          throw new Error(`GitHub ${pathname} returned an invalid next page ${next}`);
        }
        return {
          items,
          complete: false,
          error: `GitHub ${pathname} returned an invalid next page ${next}`,
        };
      }
      if (nextPage > maxPages) {
        if (options.throwOnFirstPageError && page === 1) {
          throw new Error(`GitHub ${pathname} exceeded the ${maxPages}-page activity cap`);
        }
        return {
          items,
          complete: false,
          error: `GitHub ${pathname} exceeded the ${maxPages}-page activity cap`,
        };
      }
      page = nextPage;
    } catch (error: any) {
      if (options.throwOnFirstPageError && page === 1 && items.length === 0) {
        throw new Error(`GitHub ${pathname} page ${page} failed: ${error?.message || String(error)}`);
      }
      return {
        items,
        complete: false,
        error: `GitHub ${pathname} page ${page} failed: ${error?.message || String(error)}`,
      };
    }
  }
  return {
    items,
    complete: false,
    error: `GitHub ${pathname} exceeded the ${maxPages}-page activity cap`,
  };
}

function markPeriodStale(snapshot: GitActivityPeriodSnapshot): GitActivityPeriodSnapshot {
  const normalized = normalizePeriodSnapshot(snapshot);
  const status: ActivityStatus = {
    stale: true,
    incomplete: normalized.incomplete,
    error: normalized.error,
    errors: normalized.errors,
  };
  return { ...normalized, ...status, status };
}

function tagTimestamp(tag: GhTag): TagTimestamp | null {
  if (tag.release?.released_at) return { date: tag.release.released_at, source: "event" };
  if (tag.release?.created_at) return { date: tag.release.created_at, source: "event" };
  if (tag.taggerdate) return { date: tag.taggerdate, source: "tag" };
  if (tag.created_at) return { date: tag.created_at, source: "tag" };
  return null;
}

function periodContributors(
  commits: GhCommit[],
  period: ActivityPeriod,
  limit = Number.POSITIVE_INFINITY,
): ContributorInfo[] {
  const days = periodDayKeys(period);
  const dayIndex = new Map(days.map((date, index) => [date, index]));
  const map = new Map<string, ContributorInfo>();
  for (const commit of commits) {
    if (!isInPeriod(commit.created_at, period)) continue;
    const email = (commit.author_email || "").toLowerCase();
    const key = contributorKey(commit);
    if (!map.has(key)) {
      map.set(key, {
        authorName: commit.author_name || email,
        authorEmail: email,
        commitCount: 0,
        linesAdded: 0,
        linesRemoved: 0,
        daily: new Array(days.length).fill(0),
      });
    }
    const contributor = map.get(key)!;
    contributor.commitCount += 1;
    contributor.linesAdded += commit.stats?.additions || 0;
    contributor.linesRemoved += commit.stats?.deletions || 0;
    const index = dayIndex.get(dayKey(new Date(commit.created_at)));
    if (index !== undefined) contributor.daily[index] += 1;
  }
  return Array.from(map.values())
    .sort((a, b) => b.commitCount - a.commitCount || a.authorEmail.localeCompare(b.authorEmail))
    .slice(0, limit);
}

function periodWeekStats(
  commits: GhCommit[],
  period: ActivityPeriod,
): { commitCount: number; contributorCount: number } {
  const periodEnd = new Date(period.to).getTime();
  const weekFrom = Math.max(new Date(period.from).getTime(), periodEnd - 7 * 86_400_000);
  const recent = commits.filter((commit) => {
    const time = new Date(commit.created_at).getTime();
    return Number.isFinite(time) && time >= weekFrom && time < periodEnd;
  });
  return {
    commitCount: recent.length,
    contributorCount: new Set(recent.map(contributorKey)).size,
  };
}

const PERIOD_TAG_PAGE_CAP = 20;

function isInPeriod(iso: string | null | undefined, period: ActivityPeriod): boolean {
  if (!iso) return false;
  const time = new Date(iso).getTime();
  return Number.isFinite(time) &&
    time >= new Date(period.from).getTime() &&
    time < new Date(period.to).getTime();
}

function periodStreaks(heatmap: HeatmapPoint[]): { longest: number; current: number } {
  let longest = 0;
  let run = 0;
  for (const point of heatmap) {
    if (point.count > 0) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  let current = 0;
  for (let index = heatmap.length - 1; index >= 0 && heatmap[index].count > 0; index--) current += 1;
  return { longest, current };
}

function periodDeployments(commits: GhCommit[], tags: GhTag[], period: ActivityPeriod): DeploymentInfo[] {
  const bySha = new Map(commits.map((commit) => [commit.id, commit]));
  const items: DeploymentInfo[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const commit = bySha.get(tag.commit.id);
    const tagTimestampValue = tagTimestamp(tag);
    const tagDate = tag.taggerdate || tag.created_at || null;
    const commitDate = commit?.created_at || tag.commit.created_at || null;
    const timestamp = tagTimestampValue?.date || commitDate;
    if (!timestamp || !isInPeriod(timestamp, period) || seen.has(tag.commit.id)) continue;
    seen.add(tag.commit.id);
    items.push({
      sha: tag.commit.id,
      shortSha: commit?.short_id || tag.commit.short_id,
      subject: commit?.title || tag.commit.title,
      authorName: commit?.author_name || tag.commit.author_name,
      date: timestamp,
      tag: tag.name,
      source: "tag",
      eventDate: tagTimestampValue?.source === "event" ? tagTimestampValue.date : null,
      commitDate,
      tagDate,
      timestampSource: tagTimestampValue?.source || "commit",
      inferred: true,
    });
  }
  for (const commit of commits) {
    if (seen.has(commit.id) || !isInPeriod(commit.created_at, period)) continue;
    if (!/publish(ed)?\s+(your\s+)?app|deploy/i.test(commit.title)) continue;
    seen.add(commit.id);
    items.push({
      sha: commit.id,
      shortSha: commit.short_id,
      subject: commit.title,
      authorName: commit.author_name,
      date: commit.created_at,
      tag: null,
      source: "commit",
      eventDate: null,
      commitDate: commit.created_at,
      tagDate: null,
      timestampSource: "commit",
      inferred: true,
    });
  }
  return items
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 20);
}
