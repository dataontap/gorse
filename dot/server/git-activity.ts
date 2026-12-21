import { execFile } from "child_process";
import { promisify } from "util";
import { readRepositoryReadme } from "./repository-readme";
import * as fs from "fs";
import * as path from "path";
import type {
  ActivityBranch,
  ActivityCommit,
  ActivityContributor,
  ActivityDeployment,
  ActivityGraphNode,
  ActivityHeatmapPoint,
  ActivityOverview,
  ActivityStatus,
} from "@shared/git-activity-period";
import {
  activityPeriodCacheKey,
  activityPeriodDays,
  getActivityPeriodBounds,
  type ActivityPeriod,
  type ActivityPeriodHours,
  type GitActivityPeriodSnapshot,
} from "@shared/git-activity-period";

const execFileAsync = promisify(execFile);

const REPO_ROOT = process.cwd();

async function git(args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: REPO_ROOT,
    maxBuffer: opts.maxBuffer ?? 10 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return stdout;
}

interface CacheEntry<T> {
  value: T;
  expires: number;
}
const cache = new Map<string, CacheEntry<unknown>>();
const TTL_MS = 30_000;

async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as T;
  const value = await fn();
  cache.set(key, { value, expires: now + TTL_MS });
  return value;
}

interface LocalPeriodCacheEntry {
  value: GitActivityPeriodSnapshot;
  expires: number;
}

const localPeriodCache = new Map<string, LocalPeriodCacheEntry>();
const localPeriodInflight = new Map<string, Promise<GitActivityPeriodSnapshot>>();

function withPeriodStatus(
  snapshot: GitActivityPeriodSnapshot,
  status: Partial<ActivityStatus>,
): GitActivityPeriodSnapshot {
  const nextStatus: ActivityStatus = {
    stale: status.stale ?? snapshot.stale,
    incomplete: status.incomplete ?? snapshot.incomplete,
    error: status.error === undefined ? snapshot.error : status.error,
    errors: status.errors ?? snapshot.errors,
  };
  return { ...snapshot, ...nextStatus, status: nextStatus };
}

function localPeriodFailure(
  previous: GitActivityPeriodSnapshot,
  error: unknown,
): GitActivityPeriodSnapshot {
  const message = error instanceof Error ? error.message : String(error);
  const errors = [...(previous.errors || []), `local period refresh failed: ${message}`];
  return withPeriodStatus(previous, {
    stale: true,
    incomplete: true,
    error: errors[errors.length - 1] || message,
    errors,
  });
}

function localPeriodRefresh(
  key: string,
  fn: () => Promise<GitActivityPeriodSnapshot>,
): Promise<GitActivityPeriodSnapshot> {
  const existing = localPeriodInflight.get(key);
  if (existing) return existing;
  const promise = (async () => {
    try {
      const value = await fn();
      // An incomplete refresh must not replace the last complete snapshot.
      // It is returned to a cold caller for truthful diagnostics, but a
      // warm caller continues to see the last-good data marked stale.
      if (!value.incomplete) {
        localPeriodCache.set(key, { value, expires: Date.now() + TTL_MS });
      } else {
        const previous = localPeriodCache.get(key)?.value;
        if (previous) {
          const retained = withPeriodStatus(previous, {
            stale: true,
            incomplete: true,
            error: value.error,
            errors: value.errors,
          });
          localPeriodCache.set(key, { value: retained, expires: 0 });
          return retained;
        }
      }
      return value;
    } catch (error) {
      const previous = localPeriodCache.get(key)?.value;
      if (previous) {
        const retained = localPeriodFailure(previous, error);
        localPeriodCache.set(key, { value: retained, expires: 0 });
        return retained;
      }
      throw error;
    } finally {
      localPeriodInflight.delete(key);
    }
  })();
  localPeriodInflight.set(key, promise);
  return promise;
}

async function cachedLocalPeriod(
  key: string,
  fn: () => Promise<GitActivityPeriodSnapshot>,
  fresh = false,
): Promise<GitActivityPeriodSnapshot> {
  const hit = localPeriodCache.get(key);
  if (!fresh && hit && hit.expires > Date.now()) return hit.value;
  return localPeriodRefresh(key, fn);
}

// These aliases keep the legacy endpoints source-compatible while making the
// period endpoint and GitLab reader share one wire-level contract.
export type CommitInfo = ActivityCommit;
export type DeploymentInfo = ActivityDeployment;
export type ContributorInfo = ActivityContributor;
export type BranchInfo = ActivityBranch;
export type OverviewStats = ActivityOverview;
export type HeatmapPoint = ActivityHeatmapPoint;

function dayKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function startOfDayUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function getRecentCommits(limit = 50): Promise<CommitInfo[]> {
  return cached(`commits:${limit}`, async () => {
    const sep = "\u001f";
    const recSep = "\u001e";
    const fmt = ["%H", "%h", "%s", "%an", "%ae", "%aI"].join(sep) + recSep;
    let out: string;
    try {
      out = await git(["log", `--max-count=${limit}`, `--pretty=format:${fmt}`]);
    } catch {
      return [];
    }
    return out
      .split(recSep)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, subject, authorName, authorEmail, date] = line.split(sep);
        return { sha, shortSha, subject, authorName, authorEmail, date };
      });
  });
}

export async function getCommitHeatmap(days = 84): Promise<HeatmapPoint[]> {
  return cached(`heatmap:${days}`, async () => {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - (days - 1));
    const start = startOfDayUtc(since);
    let out = "";
    try {
      out = await git(["log", `--since=${start.toISOString()}`, "--pretty=format:%aI"]);
    } catch {
      return [];
    }
    const buckets = new Map<string, number>();
    for (let i = 0; i < days; i++) {
      const d = new Date(start);
      d.setUTCDate(start.getUTCDate() + i);
      buckets.set(dayKey(d), 0);
    }
    for (const iso of out.split("\n").map((s) => s.trim()).filter(Boolean)) {
      const d = new Date(iso);
      const key = dayKey(d);
      if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + 1);
    }
    return Array.from(buckets.entries()).map(([date, count]) => ({ date, count }));
  });
}

export async function getContributors(days = 30, limit = 25): Promise<ContributorInfo[]> {
  return cached(`contributors:${days}:${limit}`, async () => {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - (days - 1));
    const start = startOfDayUtc(since);
    let out = "";
    try {
      out = await git([
        "log",
        `--since=${start.toISOString()}`,
        "--numstat",
        "--pretty=format:__C__%aI%x09%an%x09%ae",
      ]);
    } catch {
      return [];
    }
    const map = new Map<string, ContributorInfo>();
    let curEmail = "";
    let curDay = "";
    const lines = out.split("\n");
    for (const raw of lines) {
      const line = raw.trimEnd();
      if (!line) continue;
      if (line.startsWith("__C__")) {
        const rest = line.slice(5);
        const [iso, name, email] = rest.split("\t");
        curEmail = (email || "").toLowerCase();
        curDay = dayKey(new Date(iso));
        if (!map.has(curEmail)) {
          map.set(curEmail, {
            authorName: name || curEmail,
            authorEmail: curEmail,
            commitCount: 0,
            linesAdded: 0,
            linesRemoved: 0,
            daily: new Array(days).fill(0),
          });
        }
        const c = map.get(curEmail)!;
        c.commitCount += 1;
        const dayIdx = Math.floor(
          (Date.UTC(
            parseInt(curDay.slice(0, 4)),
            parseInt(curDay.slice(5, 7)) - 1,
            parseInt(curDay.slice(8, 10)),
          ) -
            start.getTime()) /
            86_400_000,
        );
        if (dayIdx >= 0 && dayIdx < days) c.daily[dayIdx] += 1;
      } else {
        const parts = line.split("\t");
        if (parts.length >= 3 && curEmail) {
          const added = parseInt(parts[0]);
          const removed = parseInt(parts[1]);
          const c = map.get(curEmail)!;
          if (!isNaN(added)) c.linesAdded += added;
          if (!isNaN(removed)) c.linesRemoved += removed;
        }
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.commitCount - a.commitCount)
      .slice(0, limit);
  });
}

export async function getBranches(
  limit = 25,
  options: { strict?: boolean } = {},
): Promise<BranchInfo[]> {
  const strict = options.strict === true;
  return cached(`branches:${limit}${strict ? ":strict" : ""}`, async () => {
    let currentBranch = "";
    try {
      currentBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    } catch (error) {
      if (strict) throw error;
      currentBranch = "";
    }
    const sep = "\u001f";
    const fmt = ["%(refname)", "%(refname:short)", "%(objectname:short)", "%(subject)", "%(authorname)", "%(committerdate:iso-strict)"].join(sep);
    let out = "";
    try {
      const refArgs = [
        "for-each-ref",
        "--sort=-committerdate",
        `--format=${fmt}`,
        "refs/heads",
        "refs/remotes",
      ];
      if (limit > 0) refArgs.splice(2, 0, `--count=${limit * 2}`);
      out = await git(refArgs);
    } catch (error) {
      if (strict) throw error;
      return [];
    }
    const seenShortNames = new Set<string>();
    const branches: BranchInfo[] = [];
    for (const line of out.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const [refname, shortName, shortSha, subject, authorName, date] = line.split(sep);
      const isRemote = refname.startsWith("refs/remotes/");
      // skip remotes/origin/HEAD pointer rows
      if (isRemote && /\/HEAD$/.test(shortName)) continue;
      const dedupeKey = isRemote ? shortName.replace(/^[^/]+\//, "") : shortName;
      if (seenShortNames.has(dedupeKey)) continue;
      seenShortNames.add(dedupeKey);
      let ahead = 0;
      let behind = 0;
      const isMain = shortName === "main" || shortName.endsWith("/main");
      if (!isMain) {
        try {
          const counts = (await git(["rev-list", "--left-right", "--count", `main...${refname}`])).trim();
          const [b, a] = counts.split(/\s+/).map((n) => parseInt(n) || 0);
          behind = b;
          ahead = a;
        } catch (error) {
          if (strict) throw error;
          ahead = 0;
          behind = 0;
        }
      }
      branches.push({
        name: shortName,
        isRemote,
        isCurrent: shortName === currentBranch,
        lastCommit: { shortSha, subject, authorName, date },
        ahead,
        behind,
      });
      if (limit > 0 && branches.length >= limit) break;
    }
    return branches;
  });
}

export type GraphNode = ActivityGraphNode;

export async function getCommitGraph(limit = 20): Promise<GraphNode[]> {
  return cached(`graph:${limit}`, async () => {
    const sep = "\u001f";
    const recSep = "\u001e";
    const fmt = ["%H", "%h", "%P", "%s", "%an", "%aI"].join(sep) + recSep;
    let out = "";
    try {
      out = await git(["log", "main", `--max-count=${limit}`, `--pretty=format:${fmt}`]);
    } catch {
      try {
        out = await git(["log", `--max-count=${limit}`, `--pretty=format:${fmt}`]);
      } catch {
        return [];
      }
    }
    return out
      .split(recSep)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, parentStr, subject, authorName, date] = line.split(sep);
        const parents = (parentStr || "").split(/\s+/).filter(Boolean);
        const isMerge = parents.length > 1;
        const mergedBranchMatch = subject.match(/Merge (?:branch|pull request[^']+from) ['"]?([^'"\s]+)/i);
        return {
          sha,
          shortSha,
          subject,
          authorName,
          date,
          parents,
          isMerge,
          mergedBranch: mergedBranchMatch ? mergedBranchMatch[1] : null,
        };
      });
  });
}

export async function getDeployments(limit = 20): Promise<DeploymentInfo[]> {
  return cached(`deployments:${limit}`, async () => {
    const sep = "\u001f";
    const recSep = "\u001e";
    const out = await git([
      "log",
      `--max-count=${limit * 6}`,
      `--pretty=format:%H${sep}%h${sep}%s${sep}%an${sep}%aI${sep}%D${recSep}`,
    ]).catch(() => "");
    const items: DeploymentInfo[] = [];
    for (const raw of out.split(recSep).map((l) => l.trim()).filter(Boolean)) {
      const [sha, shortSha, subject, authorName, date, refs] = raw.split(sep);
      const tagMatch = (refs || "").match(/tag:\s*([^,]+)/);
      const looksLikeDeploy = /publish(ed)?\s+(your\s+)?app|deploy/i.test(subject);
      if (tagMatch || looksLikeDeploy) {
        items.push({
          sha,
          shortSha,
          subject,
          authorName,
          date,
          tag: tagMatch ? tagMatch[1].trim() : null,
          source: tagMatch ? "tag" : "commit",
          eventDate: null,
          commitDate: date,
          tagDate: null,
          timestampSource: "commit",
          inferred: true,
        });
      }
      if (items.length >= limit) break;
    }
    return items;
  });
}

function computeStreaks(heatmap: HeatmapPoint[]): { longest: number; current: number } {
  let longest = 0;
  let run = 0;
  for (const pt of heatmap) {
    if (pt.count > 0) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  let current = 0;
  for (let i = heatmap.length - 1; i >= 0; i--) {
    if (heatmap[i].count > 0) current += 1;
    else break;
  }
  return { longest, current };
}

async function fastLineCount(options: { strict?: boolean } = {}): Promise<{ lines: number; files: number }> {
  const strict = options.strict === true;
  return cached(`loc${strict ? ":strict" : ""}`, async () => {
    let out = "";
    try {
      out = await git(["ls-files"], { maxBuffer: 50 * 1024 * 1024 });
    } catch (error) {
      if (strict) throw error;
      return { lines: 0, files: 0 };
    }
    const files = out.split("\n").map((s) => s.trim()).filter(Boolean);
    const codeExt = new Set([
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
      ".css", ".scss", ".html", ".md", ".json",
      ".sql", ".yml", ".yaml", ".sh",
    ]);
    let lines = 0;
    let counted = 0;
    for (const f of files) {
      const ext = path.extname(f).toLowerCase();
      if (!codeExt.has(ext)) continue;
      const abs = path.join(REPO_ROOT, f);
      try {
        const stat = fs.statSync(abs);
        if (!stat.isFile() || stat.size > 1_000_000) continue;
        const buf = fs.readFileSync(abs);
        let c = 0;
        for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) c++;
        lines += c;
        counted++;
      } catch {
        /* ignore */
      }
    }
    return { lines, files: counted };
  });
}

interface LocalPeriodCommit extends CommitInfo {
  parents: string[];
  linesAdded: number;
  linesRemoved: number;
}

export interface LocalNumstatTotals {
  linesAdded: number;
  linesRemoved: number;
}

/**
 * Parse the machine-readable portion of `git log --numstat`.  The parser
 * accepts both the current line-delimited header and the historical header
 * that appended the record separator to the ISO date.
 */
export function parseLocalNumstat(
  statsOut: string,
  period?: ActivityPeriod,
): Map<string, LocalNumstatTotals> {
  const sep = "\u001f";
  const recSep = "\u001e";
  const totals = new Map<string, LocalNumstatTotals>();
  let currentSha: string | null = null;
  for (const raw of statsOut.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("__C__")) {
      const [sha, rawDate] = line.slice(5).split(sep);
      const date = (rawDate || "").replace(recSep, "");
      currentSha = sha && (!period || inPeriod(date, period)) ? sha : null;
      if (currentSha && !totals.has(currentSha)) {
        totals.set(currentSha, { linesAdded: 0, linesRemoved: 0 });
      }
      continue;
    }
    if (!currentSha) continue;
    const [added, removed] = line.split("\t");
    const additions = Number.parseInt(added, 10);
    const deletions = Number.parseInt(removed, 10);
    const entry = totals.get(currentSha)!;
    if (Number.isFinite(additions)) entry.linesAdded += additions;
    if (Number.isFinite(deletions)) entry.linesRemoved += deletions;
  }
  return totals;
}

function inPeriod(iso: string, period: ActivityPeriod): boolean {
  const time = new Date(iso).getTime();
  return Number.isFinite(time) &&
    time >= new Date(period.from).getTime() &&
    time < new Date(period.to).getTime();
}

function periodDayKeys(period: ActivityPeriod): string[] {
  const from = startOfDayUtc(new Date(period.from));
  const end = new Date(period.to);
  const last = new Date(end.getTime() - 1);
  const keys: string[] = [];
  for (let cursor = from; cursor.getTime() <= last.getTime(); cursor = new Date(cursor.getTime() + 86_400_000)) {
    keys.push(dayKey(cursor));
  }
  return keys;
}

async function getLocalPeriodCommits(period: ActivityPeriod): Promise<LocalPeriodCommit[]> {
  const sep = "\u001f";
  const recSep = "\u001e";
  const fmt = ["%H", "%h", "%P", "%s", "%an", "%ae", "%aI"].join(sep) + recSep;
  const out = await git([
    "log",
    `--since=${period.from}`,
    `--until=${period.to}`,
    `--pretty=format:${fmt}`,
  ]);
  const commits = out
    .split(recSep)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha, shortSha, parentStr, subject, authorName, authorEmail, date] = line.split(sep);
      return {
        sha,
        shortSha,
        subject,
        authorName,
        authorEmail,
        date,
        parents: (parentStr || "").split(/\s+/).filter(Boolean),
        linesAdded: 0,
        linesRemoved: 0,
      };
    })
    .filter((commit) => inPeriod(commit.date, period));

  if (commits.length === 0) return commits;
  const statsFmt = `__C__%H${sep}%aI`;
  const statsOut = await git([
    "log",
    `--since=${period.from}`,
    `--until=${period.to}`,
    "--numstat",
    `--pretty=format:${statsFmt}`,
  ]);
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const stats = parseLocalNumstat(statsOut, period);
  for (const [sha, totals] of stats) {
    const current = bySha.get(sha);
    if (!current) continue;
    current.linesAdded += totals.linesAdded;
    current.linesRemoved += totals.linesRemoved;
  }
  return commits;
}

function localPeriodHeatmap(commits: LocalPeriodCommit[], period: ActivityPeriod): HeatmapPoint[] {
  const buckets = new Map(periodDayKeys(period).map((date) => [date, 0]));
  for (const commit of commits) {
    const key = dayKey(new Date(commit.date));
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return Array.from(buckets, ([date, count]) => ({ date, count }));
}

function localPeriodContributors(
  commits: LocalPeriodCommit[],
  period: ActivityPeriod,
  limit = Number.POSITIVE_INFINITY,
): ContributorInfo[] {
  const days = periodDayKeys(period);
  const dayIndex = new Map(days.map((date, index) => [date, index]));
  const map = new Map<string, ContributorInfo>();
  for (const commit of commits) {
    const email = (commit.authorEmail || "").toLowerCase();
    if (!map.has(email)) {
      map.set(email, {
        authorName: commit.authorName || email,
        authorEmail: email,
        commitCount: 0,
        linesAdded: 0,
        linesRemoved: 0,
        daily: new Array(days.length).fill(0),
      });
    }
    const contributor = map.get(email)!;
    contributor.commitCount += 1;
    contributor.linesAdded += commit.linesAdded;
    contributor.linesRemoved += commit.linesRemoved;
    const index = dayIndex.get(dayKey(new Date(commit.date)));
    if (index !== undefined) contributor.daily[index] += 1;
  }
  return Array.from(map.values())
    .sort((a, b) => b.commitCount - a.commitCount || a.authorEmail.localeCompare(b.authorEmail))
    .slice(0, limit);
}

function periodWeekStats(
  commits: Array<{ authorEmail?: string; date: string }>,
  period: ActivityPeriod,
): { commitCount: number; contributorCount: number } {
  const periodEnd = new Date(period.to).getTime();
  const weekFrom = Math.max(new Date(period.from).getTime(), periodEnd - 7 * 86_400_000);
  const recent = commits.filter((commit) => {
    const time = new Date(commit.date).getTime();
    return Number.isFinite(time) && time >= weekFrom && time < periodEnd;
  });
  return {
    commitCount: recent.length,
    contributorCount: new Set(recent.map((commit) => (commit.authorEmail || "").toLowerCase())).size,
  };
}

interface LocalTag {
  name: string;
  sha: string;
  subject: string;
  tagDate: string | null;
  commitDate: string | null;
}

async function getLocalTags(): Promise<LocalTag[]> {
  const sep = "\u001f";
  const out = await git([
    "for-each-ref",
    `--format=%(refname:short)${sep}%(objectname)${sep}%(*objectname)${sep}%(subject)${sep}%(taggerdate:iso-strict)${sep}%(*authordate:iso-strict)`,
    "refs/tags",
  ]);
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, objectSha, peeledSha, subject, tagDate, commitDate] = line.split(sep);
      return {
        name,
        sha: peeledSha || objectSha,
        subject: subject || "",
        tagDate: tagDate || null,
        commitDate: commitDate || null,
      };
    });
}

function localPeriodDeployments(
  commits: LocalPeriodCommit[],
  tags: LocalTag[],
  period: ActivityPeriod,
): DeploymentInfo[] {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const deployments: DeploymentInfo[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const commit = bySha.get(tag.sha);
    const commitDate = commit?.date || tag.commitDate;
    const timestamp = tag.tagDate || commitDate;
    if (!timestamp || !inPeriod(timestamp, period)) continue;
    if (seen.has(tag.sha)) continue;
    seen.add(tag.sha);
    deployments.push({
      sha: tag.sha,
      shortSha: commit?.shortSha || tag.sha.slice(0, 8),
      subject: commit?.subject || tag.subject,
      authorName: commit?.authorName || "",
      date: timestamp,
      tag: tag.name,
      source: "tag",
      eventDate: null,
      commitDate: commitDate || null,
      tagDate: tag.tagDate,
      timestampSource: tag.tagDate ? "tag" : "commit",
      inferred: true,
    });
  }
  for (const commit of commits) {
    if (seen.has(commit.sha)) continue;
    if (!/publish(ed)?\s+(your\s+)?app|deploy/i.test(commit.subject)) continue;
    seen.add(commit.sha);
    deployments.push({
      sha: commit.sha,
      shortSha: commit.shortSha,
      subject: commit.subject,
      authorName: commit.authorName,
      date: commit.date,
      tag: null,
      source: "commit",
      eventDate: null,
      commitDate: commit.date,
      tagDate: null,
      timestampSource: "commit",
      inferred: true,
    });
  }
  return deployments
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 20);
}

function localPeriodGraph(commits: LocalPeriodCommit[]): GraphNode[] {
  return commits.slice(0, 20).map((commit) => ({
    sha: commit.sha,
    shortSha: commit.shortSha,
    subject: commit.subject,
    authorName: commit.authorName,
    date: commit.date,
    parents: commit.parents,
    isMerge: commit.parents.length > 1,
    mergedBranch: commit.subject.match(/Merge (?:branch|pull request[^']+from) ['"]?([^'"\s]+)/i)?.[1] || null,
  }));
}

async function computeLocalActivityPeriod(
  period: ActivityPeriod,
  repoUrl: string,
): Promise<GitActivityPeriodSnapshot> {
  const commits = await getLocalPeriodCommits(period);
  const errors: string[] = [];
  const [tagsResult, branchesResult, totalResult, locResult] = await Promise.all([
    getLocalTags().catch((error: any) => {
      errors.push(`local tags: ${error?.message || String(error)}`);
      return [] as LocalTag[];
    }),
    getBranches(0, { strict: true }).catch((error: any) => {
      errors.push(`local branches: ${error?.message || String(error)}`);
      return [] as BranchInfo[];
    }),
    git(["rev-list", "--count", "HEAD"]).catch((error: any) => {
      errors.push(`local repository count: ${error?.message || String(error)}`);
      return null;
    }),
    fastLineCount({ strict: true }).catch((error: any) => {
      errors.push(`local source statistics: ${error?.message || String(error)}`);
      return { lines: 0, files: 0 };
    }),
  ]);
  const heatmap = localPeriodHeatmap(commits, period);
  const allContributors = localPeriodContributors(commits, period);
  const contributors = allContributors.slice(0, 25);
  const streaks = computeStreaks(heatmap);
  // This is a rate over the selected interval, not a count divided by the
  // number of UTC calendar buckets touched by a partial-day range.
  const periodAverage = commits.length / activityPeriodDays(period.hours);
  const generatedAt = new Date().toISOString();
  const periodEnd = new Date(new Date(period.to).getTime() - 1);
  const weekStats = periodWeekStats(commits, period);
  const repositoryTotalCommits = totalResult === null
    ? null
    : Number.parseInt(totalResult.trim(), 10) || 0;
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
    commitsToday: commits.filter((commit) => dayKey(new Date(commit.date)) === dayKey(periodEnd)).length,
    activeContributorsThisWeek: weekStats.contributorCount,
    averageCommitsPerDay: Math.round(periodAverage * 10) / 10,
    longestStreakDays: streaks.longest,
    currentStreakDays: streaks.current,
    totalBranches: branchesResult.length,
    totalTags: tagsResult.length,
    linesOfCode: locResult.lines,
    trackedFiles: locResult.files,
    generatedAt,
    periodCommitCount: commits.length,
    periodContributorCount: allContributors.length,
    periodAverageCommitsPerDay: Math.round(periodAverage * 10) / 10,
    repositoryTotalCommits,
    repositoryTotalBranches: branchesResult.length,
    repositoryTotalTags: tagsResult.length,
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
    period,
    overview,
    commits: commits.slice(0, 50),
    heatmap,
    contributors,
    branches: branchesResult,
    deployments: localPeriodDeployments(commits, tagsResult, period),
    graph: localPeriodGraph(commits),
    source: "local",
    repoUrl,
    generatedAt,
    ...status,
    status,
  };
}

/**
 * Local development fallback for the period snapshot. The cache key is the
 * range identity only; it never includes the moving clock timestamp.
 */
export async function getLocalActivityPeriod(
  hours: ActivityPeriodHours,
  repoUrl = "",
  fresh = false,
): Promise<GitActivityPeriodSnapshot> {
  const key = `local:${activityPeriodCacheKey(hours)}`;
  return cachedLocalPeriod(key, () => computeLocalActivityPeriod(getActivityPeriodBounds(hours), repoUrl), fresh);
}

export async function getOverviewStats(): Promise<OverviewStats> {
  return cached("overview", async () => {
    const [heatmap84, contribs7, branchOut, tagOut, totalOut, loc] = await Promise.all([
      getCommitHeatmap(84),
      getContributors(7, 100),
      git(["branch", "--list"]).catch(() => ""),
      git(["tag", "--list"]).catch(() => ""),
      git(["rev-list", "--count", "HEAD"]).catch(() => "0"),
      fastLineCount(),
    ]);

    const last7 = heatmap84.slice(-7).reduce((s, p) => s + p.count, 0);
    const today = heatmap84.length > 0 ? heatmap84[heatmap84.length - 1].count : 0;
    const totalIn84 = heatmap84.reduce((s, p) => s + p.count, 0);
    const avgPerDay = heatmap84.length ? totalIn84 / heatmap84.length : 0;
    const streaks = computeStreaks(heatmap84);
    const branchCount = branchOut.split("\n").map((l) => l.trim()).filter(Boolean).length;
    const tagCount = tagOut.split("\n").map((l) => l.trim()).filter(Boolean).length;
    const totalCommits = parseInt(totalOut.trim()) || 0;

    return {
      totalCommits,
      commitsThisWeek: last7,
      commitsToday: today,
      activeContributorsThisWeek: contribs7.length,
      averageCommitsPerDay: Math.round(avgPerDay * 10) / 10,
      longestStreakDays: streaks.longest,
      currentStreakDays: streaks.current,
      totalBranches: branchCount,
      totalTags: tagCount,
      linesOfCode: loc.lines,
      trackedFiles: loc.files,
      generatedAt: new Date().toISOString(),
      periodCommitCount: totalIn84,
      periodContributorCount: contribs7.length,
      periodAverageCommitsPerDay: Math.round(avgPerDay * 10) / 10,
      repositoryTotalCommits: totalCommits,
      repositoryTotalBranches: branchCount,
      repositoryTotalTags: tagCount,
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
  });
}

export async function getReadme(): Promise<{ content: string; truncated: boolean; totalLines: number }> {
  return cached("readme", async () => {
    const raw = readRepositoryReadme();
    const lines = raw.split("\n");
    const limit = 200;
    const truncated = lines.length > limit;
    return {
      content: truncated ? lines.slice(0, limit).join("\n") : raw,
      truncated,
      totalLines: lines.length,
    };
  });
}

export async function getReadmeFull(): Promise<string> {
  return cached("readme-full", async () => {
    return readRepositoryReadme();
  });
}
