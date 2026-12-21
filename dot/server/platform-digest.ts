// Task #764 — StandUps & Meetings: Platform Change Digest.
//
// Generates weekly (Mon–Sun ET) and monthly snapshots of everything that
// changed on the platform: deployments, commits, executed MOPs,
// retrospectives, and alert activity. Digests are persisted (idempotent per
// period — regenerating replaces, never duplicates), announced to
// Owners/Admins by the scheduler, and downloadable as Markdown/CSV/PDF.
//
// All DB access here goes through sessionPool (pg) — NOT the neon-http
// drizzle client — so timestamps and booleans read back correctly.

import { sessionPool } from "@shared/db";
import { execFile } from "child_process";
import { promisify } from "util";
import { type CommitInfo, type DeploymentInfo } from "./git-activity";
import {
  isGitlabConfigured,
  getGitlabCommitsBetween,
  getGitlabDeploymentsBetween,
  getGitlabLatestCommitDate,
} from "./gitlab-activity";

const execFileAsync = promisify(execFile);

export type DigestPeriodType = "weekly" | "monthly";

export interface DigestMopRow {
  mopNumber: string;
  title: string;
  changeType: string;
  status: string;
  executedAt: string | null;
  completedAt: string | null;
}

export interface DigestRetroRow {
  title: string;
  sourceType: string;
  sourceLabel: string | null;
  eureka: string | null;
  createdAt: string | null;
}

export interface DigestAlertStats {
  occurrenceCount: number;
  distinctAlerts: number;
  criticalCount: number;
}

export interface DigestCoverage {
  /** The end-exclusive UTC window all digest evidence is scoped to. */
  periodStart: string;
  periodEnd: string;
  commits: {
    bounded: true;
    complete: boolean;
    through: string | null;
  };
  deployments: {
    bounded: true;
    complete: boolean;
    through: string | null;
  };
  operationalInputs: {
    bounded: true;
    /**
     * True only when the original digest recorded period-time operational
     * inputs. Null is deliberately retained for legacy rows whose trust was
     * never recorded; a repair must not turn that unknown into false certainty.
     */
    capturedForPeriod: boolean | null;
  };
}

export interface DigestProvenance {
  commits: {
    source: "gitlab" | "local-git";
    method: "gitlab-api-period-bounded" | "local-git-period-bounded";
  };
  deployments: {
    source: "gitlab" | "local-git";
    method: "gitlab-tags-and-commits-period-bounded" | "local-git-commit-subject-period-bounded";
  };
  operationalInputs: {
    source: "database-period-query" | "preserved-from-prior-digest";
  };
}

export interface DigestSourceData {
  commits: CommitInfo[];
  deployments: DeploymentInfo[];
  mops: DigestMopRow[];
  retrospectives: DigestRetroRow[];
  alerts: DigestAlertStats;
  /** Where commit data came from at generation time ("gitlab" | "local-git"). Absent on legacy digests. */
  commitDataFrom?: "gitlab" | "local-git" | null;
  /** Newest GitLab mirror commit date observed at generation time (ISO), null if unknown. */
  mirrorLatestCommitAt?: string | null;
  /**
   * ISO instant through which commit data is known complete:
   * min(periodEnd, mirror latest commit) for gitlab-sourced digests,
   * periodEnd for local-git digests with data. Null when unknowable.
   */
  commitCoverageThrough?: string | null;
  /**
   * Machine-readable evidence contract for list, detail, and exported reports.
   * Legacy scalar fields above remain during the transition for older clients.
   */
  coverage?: DigestCoverage;
  provenance?: DigestProvenance;
}

export interface DigestHeadline {
  deployCount: number;
  commitCount: number;
  mopCount: number;
  retroCount: number;
  alertOccurrences: number;
}

export interface DigestRecord {
  id: string;
  periodType: DigestPeriodType;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  status: string;
  headline: DigestHeadline;
  sourceData: DigestSourceData;
  narrative: string | null;
  aiGenerated: boolean;
  generatedBy: string;
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// America/New_York period math
// ---------------------------------------------------------------------------

const ET = "America/New_York";

function etOffsetMs(utc: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: ET,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(utc)) p[part.type] = part.value;
  const asUtc = Date.UTC(
    parseInt(p.year),
    parseInt(p.month) - 1,
    parseInt(p.day),
    parseInt(p.hour) % 24,
    parseInt(p.minute),
    parseInt(p.second),
  );
  return asUtc - utc.getTime();
}

/** UTC instant for the given ET wall-clock date at 00:00 (DST-safe). */
export function etMidnightUtc(y: number, m: number, d: number): Date {
  const naive = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = new Date(naive - etOffsetMs(new Date(naive)));
  guess = new Date(naive - etOffsetMs(guess));
  return guess;
}

/** ET calendar parts { y, m, d, weekday(0=Sun..6=Sat), hour } for a UTC instant. */
export function etParts(utc: Date): { y: number; m: number; d: number; weekday: number; hour: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: ET,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    weekday: "short",
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(utc)) p[part.type] = part.value;
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    y: parseInt(p.year),
    m: parseInt(p.month),
    d: parseInt(p.day),
    weekday: weekdays[p.weekday] ?? 0,
    hour: parseInt(p.hour) % 24,
  };
}

export interface DigestPeriod {
  periodType: DigestPeriodType;
  start: Date; // inclusive UTC instant
  end: Date; // exclusive UTC instant
  label: string;
}

/** A digest is a historical report; never create or repair an open period. */
export function isCompletedDigestPeriod(period: Pick<DigestPeriod, "start" | "end">, now = new Date()): boolean {
  const start = period.start.getTime();
  const end = period.end.getTime();
  return Number.isFinite(start) && Number.isFinite(end) && start < end && end <= now.getTime();
}

function assertCompletedDigestPeriod(period: DigestPeriod): void {
  if (!isCompletedDigestPeriod(period)) {
    throw new Error("Platform digests cover completed periods only");
  }
}

function fmtEt(d: Date, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: ET, ...opts }).format(d);
}

/** Weekly period (Mon 00:00 ET → next Mon 00:00 ET) containing the given instant. */
export function weeklyPeriodContaining(utc: Date): DigestPeriod {
  const p = etParts(utc);
  // days back to Monday in ET
  const back = (p.weekday + 6) % 7;
  const monday = etMidnightUtc(p.y, p.m, p.d);
  const start = new Date(monday.getTime() - back * 86_400_000);
  // re-anchor to exact ET midnight (crosses DST safely)
  const sp = etParts(new Date(start.getTime() + 12 * 3600_000));
  const exactStart = etMidnightUtc(sp.y, sp.m, sp.d);
  // end = start + 7 ET days (re-anchored so DST transitions stay at ET midnight)
  const gp = etParts(new Date(exactStart.getTime() + 7 * 86_400_000 + 3600_000));
  const end = etMidnightUtc(gp.y, gp.m, gp.d);
  const lastDay = new Date(end.getTime() - 12 * 3600_000);
  const label = `Week of ${fmtEt(exactStart, { month: "short", day: "numeric" })} – ${fmtEt(lastDay, { month: "short", day: "numeric", year: "numeric" })}`;
  return { periodType: "weekly", start: exactStart, end, label };
}

/** Monthly period (1st 00:00 ET → 1st of next month 00:00 ET) for the given ET year/month. */
export function monthlyPeriod(year: number, month: number): DigestPeriod {
  const start = etMidnightUtc(year, month, 1);
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  const end = etMidnightUtc(ny, nm, 1);
  const label = fmtEt(new Date(start.getTime() + 12 * 3600_000), { month: "long", year: "numeric" });
  return { periodType: "monthly", start, end, label };
}

/** Weekly period for the week that ended most recently before `utc` (the prior Mon–Sun week). */
export function previousWeeklyPeriod(utc: Date): DigestPeriod {
  const current = weeklyPeriodContaining(utc);
  return weeklyPeriodContaining(new Date(current.start.getTime() - 3 * 86_400_000));
}

/** Monthly period for the month before the one containing `utc` (ET). */
export function previousMonthlyPeriod(utc: Date): DigestPeriod {
  const p = etParts(utc);
  const y = p.m === 1 ? p.y - 1 : p.y;
  const m = p.m === 1 ? 12 : p.m - 1;
  return monthlyPeriod(y, m);
}

// ---------------------------------------------------------------------------
// Data collection
// ---------------------------------------------------------------------------


/**
 * Local-git fallback, period-bounded via `git log --since/--until` so digest
 * completeness never depends on a fixed recent-history cap.
 */
async function localCommitsBetween(start: Date, end: Date): Promise<CommitInfo[]> {
  const sep = "\u001f";
  const recSep = "\u001e";
  const fmt = ["%H", "%h", "%s", "%an", "%ae", "%aI"].join(sep) + recSep;
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["log", `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, `--pretty=format:${fmt}`],
      { cwd: process.cwd(), maxBuffer: 50 * 1024 * 1024 },
    );
    return stdout
      .split(recSep)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, subject, authorName, authorEmail, date] = line.split(sep);
        return { sha, shortSha, subject, authorName, authorEmail, date };
      })
      .filter((c) => {
        const t = new Date(c.date).getTime();
        return t >= start.getTime() && t < end.getTime();
      });
  } catch (err: any) {
    throw new Error(`Local git commit evidence failed: ${err?.message || err}`);
  }
}

async function collectCommits(
  start: Date,
  end: Date,
  opts?: { fresh?: boolean },
): Promise<{ commits: CommitInfo[]; source: "gitlab" | "local-git" }> {
  // A configured mirror is the authoritative source. Falling back to the
  // local checkout masks mirror/API failures and creates a report from a
  // different repository state, so reject instead.
  if (isGitlabConfigured()) {
    const commits = await getGitlabCommitsBetween(start.toISOString(), end.toISOString(), opts);
    return { commits, source: "gitlab" };
  }
  const local = await localCommitsBetween(start, end);
  return { commits: local, source: "local-git" };
}

async function collectDeployments(
  start: Date,
  end: Date,
  opts?: { fresh?: boolean },
): Promise<{ deployments: DeploymentInfo[]; source: "gitlab" | "local-git" }> {
  if (isGitlabConfigured()) {
    const deployments = await getGitlabDeploymentsBetween(start.toISOString(), end.toISOString(), opts);
    return { deployments, source: "gitlab" };
  }
  // Local fallback: deploy-marking commit subjects inside the window.
  const commits = await localCommitsBetween(start, end);
  return {
    deployments: commits
      .filter((c) => /publish(ed)?\s+(your\s+)?app|deploy/i.test(c.subject))
      .map((c) => ({
        sha: c.sha,
        shortSha: c.shortSha,
        subject: c.subject,
        authorName: c.authorName,
        date: c.date,
        tag: null,
        source: "commit" as const,
      })),
    source: "local-git",
  };
}

async function collectMops(start: Date, end: Date): Promise<DigestMopRow[]> {
  try {
    const res = await sessionPool.query(
      `SELECT mop_number, title, change_type, status,
              executed_at::text AS executed_at, completed_at::text AS completed_at
         FROM maintenance_operations
        WHERE COALESCE(completed_at, executed_at) >= $1
          AND COALESCE(completed_at, executed_at) < $2
          AND status IN ('executed', 'completed', 'in_progress')
        ORDER BY COALESCE(completed_at, executed_at) ASC`,
      [start.toISOString(), end.toISOString()],
    );
    return res.rows.map((r: any) => ({
      mopNumber: r.mop_number,
      title: r.title,
      changeType: r.change_type,
      status: r.status,
      executedAt: r.executed_at,
      completedAt: r.completed_at,
    }));
  } catch (err: any) {
    throw new Error(`MOP evidence query failed: ${err?.message || err}`);
  }
}

async function collectRetros(start: Date, end: Date): Promise<DigestRetroRow[]> {
  try {
    const res = await sessionPool.query(
      `SELECT title, source_type, source_label, eureka, created_at::text AS created_at
         FROM retrospectives
        WHERE created_at >= $1 AND created_at < $2
        ORDER BY created_at ASC`,
      [start.toISOString(), end.toISOString()],
    );
    return res.rows.map((r: any) => ({
      title: r.title,
      sourceType: r.source_type,
      sourceLabel: r.source_label,
      eureka: r.eureka,
      createdAt: r.created_at,
    }));
  } catch (err: any) {
    throw new Error(`Retrospective evidence query failed: ${err?.message || err}`);
  }
}

async function collectAlerts(start: Date, end: Date): Promise<DigestAlertStats> {
  const stats: DigestAlertStats = { occurrenceCount: 0, distinctAlerts: 0, criticalCount: 0 };
  try {
    const occ = await sessionPool.query(
      `SELECT COUNT(*)::int AS cnt, COUNT(DISTINCT alert_id)::int AS distinct_cnt
         FROM network_alert_occurrences
        WHERE created_at >= $1 AND created_at < $2`,
      [start.toISOString(), end.toISOString()],
    );
    stats.occurrenceCount = occ.rows[0]?.cnt || 0;
    stats.distinctAlerts = occ.rows[0]?.distinct_cnt || 0;
    const crit = await sessionPool.query(
      `SELECT COUNT(*)::int AS cnt FROM network_alerts
        WHERE created_at >= $1 AND created_at < $2 AND severity IN ('critical', 'high')`,
      [start.toISOString(), end.toISOString()],
    );
    stats.criticalCount = crit.rows[0]?.cnt || 0;
  } catch (err: any) {
    throw new Error(`Alert evidence query failed: ${err?.message || err}`);
  }
  return stats;
}

export type DigestOperationalInputs = Pick<DigestSourceData, "mops" | "retrospectives" | "alerts"> & {
  /** Trust state retained from the original digest during a code-only repair. */
  capturedForPeriod: boolean | null;
};

/** Extract exactly the mutable operational inputs to retain during a code-evidence repair. */
export function preservedOperationalInputsOf(data: Partial<DigestSourceData>): DigestOperationalInputs {
  const capturedForPeriod = data.coverage?.operationalInputs?.capturedForPeriod;
  return {
    mops: Array.isArray(data.mops) ? data.mops : [],
    retrospectives: Array.isArray(data.retrospectives) ? data.retrospectives : [],
    alerts: data.alerts ?? { occurrenceCount: 0, distinctAlerts: 0, criticalCount: 0 },
    capturedForPeriod: typeof capturedForPeriod === "boolean" ? capturedForPeriod : null,
  };
}

function coverageThrough(period: DigestPeriod, source: "gitlab" | "local-git", mirrorLatest: string | null): string | null {
  if (source === "local-git") return period.end.toISOString();
  if (!mirrorLatest) return null;
  const mirrorTime = Date.parse(mirrorLatest);
  if (!Number.isFinite(mirrorTime)) throw new Error("GitLab mirror returned an invalid latest commit timestamp");
  return mirrorTime >= period.end.getTime() ? period.end.toISOString() : mirrorLatest;
}

export async function collectPeriodData(
  period: DigestPeriod,
  opts?: { fresh?: boolean; preservedOperationalInputs?: DigestOperationalInputs },
): Promise<DigestSourceData> {
  assertCompletedDigestPeriod(period);
  const preservingOperationalInputs = Boolean(opts?.preservedOperationalInputs);
  const [commitsRes, deploymentsRes, mops, retrospectives, alerts, mirrorLatest] = await Promise.all([
    collectCommits(period.start, period.end, opts),
    collectDeployments(period.start, period.end, opts),
    preservingOperationalInputs
      ? Promise.resolve(opts!.preservedOperationalInputs!.mops)
      : collectMops(period.start, period.end),
    preservingOperationalInputs
      ? Promise.resolve(opts!.preservedOperationalInputs!.retrospectives)
      : collectRetros(period.start, period.end),
    preservingOperationalInputs
      ? Promise.resolve(opts!.preservedOperationalInputs!.alerts)
      : collectAlerts(period.start, period.end),
    isGitlabConfigured() ? getGitlabLatestCommitDate(opts) : Promise.resolve(null),
  ]);
  const { commits, source } = commitsRes;
  const commitCoverageThrough = coverageThrough(period, source, mirrorLatest);
  const deploymentCoverageThrough = coverageThrough(period, deploymentsRes.source, mirrorLatest);
  const commitComplete = commitCoverageThrough === period.end.toISOString();
  const deploymentComplete = deploymentCoverageThrough === period.end.toISOString();
  return {
    commits,
    deployments: deploymentsRes.deployments,
    mops,
    retrospectives,
    alerts,
    commitDataFrom: source,
    mirrorLatestCommitAt: mirrorLatest,
    commitCoverageThrough,
    coverage: {
      periodStart: period.start.toISOString(),
      periodEnd: period.end.toISOString(),
      commits: { bounded: true, complete: commitComplete, through: commitCoverageThrough },
      deployments: { bounded: true, complete: deploymentComplete, through: deploymentCoverageThrough },
      operationalInputs: {
        bounded: true,
        capturedForPeriod: preservingOperationalInputs
          ? opts!.preservedOperationalInputs!.capturedForPeriod
          : true,
      },
    },
    provenance: {
      commits: {
        source,
        method: source === "gitlab" ? "gitlab-api-period-bounded" : "local-git-period-bounded",
      },
      deployments: {
        source: deploymentsRes.source,
        method:
          deploymentsRes.source === "gitlab"
            ? "gitlab-tags-and-commits-period-bounded"
            : "local-git-commit-subject-period-bounded",
      },
      operationalInputs: {
        source: preservingOperationalInputs ? "preserved-from-prior-digest" : "database-period-query",
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Narrative composition (AI with structured fallback)
// ---------------------------------------------------------------------------

function aiAvailable(): boolean {
  return Boolean(
    process.env.AI_INTEGRATIONS_GEMINI_API_KEY && process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  );
}

function structuredNarrative(period: DigestPeriod, data: DigestSourceData): string {
  const lines: string[] = [];
  lines.push(
    `During this period the platform saw ${data.deployments.length} deployment${data.deployments.length === 1 ? "" : "s"}, ` +
      `${data.commits.length} commit${data.commits.length === 1 ? "" : "s"}, ` +
      `${data.mops.length} executed maintenance operation${data.mops.length === 1 ? "" : "s"}, ` +
      `${data.retrospectives.length} new retrospective${data.retrospectives.length === 1 ? "" : "s"}, and ` +
      `${data.alerts.occurrenceCount} network alert occurrence${data.alerts.occurrenceCount === 1 ? "" : "s"}.`,
  );
  if (data.deployments.length > 0) {
    lines.push("");
    lines.push("Deployments shipped:");
    for (const d of data.deployments) {
      lines.push(`- ${new Date(d.date).toISOString().slice(0, 10)}: ${d.subject}${d.tag ? ` (${d.tag})` : ""}`);
    }
  }
  if (data.commits.length > 0) {
    lines.push("");
    lines.push("Notable changes (from commit subjects):");
    for (const c of data.commits.slice(0, 25)) {
      lines.push(`- ${c.subject}`);
    }
    if (data.commits.length > 25) lines.push(`- …and ${data.commits.length - 25} more commits.`);
  }
  if (data.mops.length > 0) {
    lines.push("");
    lines.push("Maintenance operations executed:");
    for (const m of data.mops) lines.push(`- ${m.mopNumber}: ${m.title} (${m.changeType}, ${m.status})`);
  }
  if (data.retrospectives.length > 0) {
    lines.push("");
    lines.push("Lessons captured:");
    for (const r of data.retrospectives) {
      lines.push(`- ${r.title}${r.eureka ? ` — 💡 ${r.eureka}` : ""}`);
    }
  }
  return lines.join("\n");
}

async function aiNarrative(period: DigestPeriod, data: DigestSourceData): Promise<string | null> {
  if (!aiAvailable()) return null;
  try {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({
      apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
      httpOptions: { apiVersion: "", baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL },
    });
    const commitList = data.commits.slice(0, 120).map((c) => `- ${c.subject}`).join("\n");
    const deployList = data.deployments
      .map((d) => `- ${new Date(d.date).toISOString().slice(0, 10)}: ${d.subject}${d.tag ? ` (tag ${d.tag})` : ""}`)
      .join("\n");
    const mopList = data.mops.map((m) => `- ${m.mopNumber}: ${m.title} (${m.changeType})`).join("\n");
    const retroList = data.retrospectives
      .map((r) => `- ${r.title}${r.eureka ? ` — eureka: ${r.eureka}` : ""}`)
      .join("\n");
    const prompt = `You are writing the "${period.label}" platform change digest for a telecom operations platform.
Write a readable plain-language narrative (Markdown, no top-level heading) for owners/admins covering:
1. A short "what changed" overview paragraph.
2. Deployments: what shipped, and — inferred from the commit subjects — what changed and how it was implemented, in plain language grouped by theme.
3. Operations: the maintenance operations executed and the lessons/retrospectives captured (mention eureka takeaways).
4. Alert activity: ${data.alerts.occurrenceCount} alert occurrences across ${data.alerts.distinctAlerts} distinct alerts (${data.alerts.criticalCount} critical/high).
Be factual and concise (max ~450 words). Do not invent items not in the lists.

Deployments (${data.deployments.length}):
${deployList || "(none)"}

Commit subjects (${data.commits.length} total, first 120 shown):
${commitList || "(none)"}

Executed maintenance operations (${data.mops.length}):
${mopList || "(none)"}

Retrospectives (${data.retrospectives.length}):
${retroList || "(none)"}`;
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
    });
    const text = (response.text || "").trim();
    return text.length > 0 ? text : null;
  } catch (err: any) {
    console.error(`[platform-digest] AI narrative failed: ${err?.message || err}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

function rowToDigest(r: any): DigestRecord {
  const parse = (v: any) => (typeof v === "string" ? JSON.parse(v) : v || {});
  return {
    id: r.id,
    periodType: r.period_type,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    periodLabel: r.period_label,
    status: r.status,
    headline: parse(r.headline),
    sourceData: parse(r.source_data),
    narrative: r.narrative,
    aiGenerated: r.ai_generated === true || r.ai_generated === "t",
    generatedBy: r.generated_by,
    generatedAt: r.generated_at,
  };
}

export async function getDigest(id: string): Promise<DigestRecord | null> {
  const res = await sessionPool.query(`SELECT * FROM platform_change_digests WHERE id = $1`, [id]);
  return res.rows[0] ? rowToDigest(res.rows[0]) : null;
}

async function getDigestForPeriod(
  periodType: DigestPeriodType,
  periodStartIso: string,
): Promise<DigestRecord | null> {
  const res = await sessionPool.query(
    `SELECT * FROM platform_change_digests WHERE period_type = $1 AND period_start = $2 AND status = 'complete'`,
    [periodType, periodStartIso],
  );
  return res.rows[0] ? rowToDigest(res.rows[0]) : null;
}

export type DigestSummary = Omit<DigestRecord, "sourceData" | "narrative"> & {
  commitDataFrom: string | null;
  commitCoverageThrough: string | null;
  coverage: DigestCoverage | null;
  provenance: DigestProvenance | null;
};

export async function listDigests(periodType?: DigestPeriodType): Promise<DigestSummary[]> {
  const cols = `id, period_type, period_start, period_end, period_label, status, headline,
                ai_generated, generated_by, generated_at,
                source_data->>'commitDataFrom' AS commit_data_from,
                 source_data->>'commitCoverageThrough' AS commit_coverage_through,
                 source_data->'coverage' AS coverage,
                 source_data->'provenance' AS provenance`;
  const res = periodType
    ? await sessionPool.query(
        `SELECT ${cols}
           FROM platform_change_digests WHERE period_type = $1 AND status <> 'generating' ORDER BY period_start DESC`,
        [periodType],
      )
    : await sessionPool.query(
        `SELECT ${cols}
           FROM platform_change_digests WHERE status <> 'generating' ORDER BY period_start DESC`,
      );
  return res.rows.map((r: any) => {
    const d = rowToDigest({ ...r, source_data: "{}" });
    const { sourceData: _sd, narrative: _n, ...rest } = d;
    return {
      ...rest,
      commitDataFrom: r.commit_data_from ?? null,
      commitCoverageThrough: r.commit_coverage_through ?? null,
      coverage: parseJsonValue(r.coverage),
      provenance: parseJsonValue(r.provenance),
    };
  });
}

function parseJsonValue<T>(value: unknown): T | null {
  if (!value) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

// ---------------------------------------------------------------------------
// Mirror staleness (Task #771)
// ---------------------------------------------------------------------------

export interface MirrorStaleInput {
  periodEnd: string;
  commitCount: number;
  commitDataFrom?: string | null;
  commitCoverageThrough?: string | null;
}

/**
 * Whether a digest's commit/deploy data was captured while the GitLab mirror
 * was behind the digest's period end (so real commits may be missing).
 * Digests that record commitCoverageThrough are judged exactly; legacy
 * digests without the metadata are flagged only when they show 0 commits
 * (regeneration is idempotent, so a false positive is harmless).
 * Only meaningful when GitLab is configured — callers gate on that.
 */
export function isMirrorStaleDigest(d: MirrorStaleInput): boolean {
  if (d.commitDataFrom === "local-git") return false;
  if (d.commitCoverageThrough) {
    return new Date(d.commitCoverageThrough).getTime() < new Date(d.periodEnd).getTime();
  }
  return d.commitCount === 0;
}

/**
 * Whether regenerating a stale digest can now safely replace it: the mirror's
 * newest commit must cover the digest period end. A merely newer tip may still
 * leave the report incomplete and is therefore pending mirror catch-up.
 */
export function regenerationWouldHelp(d: MirrorStaleInput, mirrorLatestIso: string | null): boolean {
  if (!mirrorLatestIso) return false;
  const latest = new Date(mirrorLatestIso).getTime();
  const periodEnd = new Date(d.periodEnd).getTime();
  // Generation now rejects incomplete mirror evidence, so an arbitrary tip
  // advance cannot repair a digest. Queue it only once the mirror can cover
  // the whole period; otherwise it belongs in pendingMirrorCatchup.
  return Number.isFinite(latest) && Number.isFinite(periodEnd) && latest >= periodEnd;
}

export interface MirrorStatus {
  configured: boolean;
  latestCommitDate: string | null;
}

export async function getMirrorStatus(opts?: { fresh?: boolean }): Promise<MirrorStatus> {
  if (!isGitlabConfigured()) return { configured: false, latestCommitDate: null };
  // Never report an old SWR/snapshot value as the current mirror state. This
  // status drives repair eligibility and health assertions, so it must be a
  // live observation (or fail for the caller to surface as unavailable).
  const latestCommitDate = await getGitlabLatestCommitDate({ fresh: true });
  return { configured: true, latestCommitDate };
}

function staleInputOf(d: {
  periodEnd: string;
  headline?: { commitCount?: number } | null;
  commitDataFrom?: string | null;
  commitCoverageThrough?: string | null;
}): MirrorStaleInput {
  return {
    periodEnd: d.periodEnd,
    commitCount: d.headline?.commitCount ?? 0,
    commitDataFrom: d.commitDataFrom,
    commitCoverageThrough: d.commitCoverageThrough,
  };
}

export interface RegenerateStaleResult {
  mirrorLatestCommitDate: string | null;
  /** How many digests were stale AND regenerable when this batch started. */
  staleFound: number;
  /** Fully repaired: regenerated with commit coverage reaching period end. */
  repaired: number;
  /** Regenerated with fresher data, but the mirror still ends before the period end — remains flagged. */
  partial: number;
  failed: number;
  /**
   * Digests that are STILL stale and still regenerable after this batch,
   * re-classified from the post-batch database state (not inferred by
   * subtraction). Callers keep calling until 0.
   */
  remaining: number;
  /**
   * Digests still flagged stale that regeneration cannot currently improve —
   * the mirror has not caught up through the period end yet. They stay flagged
   * until the mirror can provide complete period evidence; no continuation
   * call can safely write a partial replacement.
   */
  pendingMirrorCatchup: number;
  results: { id: string; periodLabel: string; action: "repaired" | "partial" | "failed"; commitCount?: number }[];
}

/**
 * Regenerate digests that were generated while the GitLab mirror was behind,
 * now that the mirror covers their full period. Processes at most `batchSize` digests
 * per call (keeps each HTTP request bounded). A digest only counts as
 * repaired when its regenerated commit coverage reaches the period end;
 * `remaining` is re-classified from the post-batch DB state so callers can
 * keep calling until it reaches 0, and `pendingMirrorCatchup` reports
 * still-flagged digests that must wait for the mirror to advance further.
 */
export async function regenerateStaleDigests(
  opts: {
    batchSize?: number;
    useAi?: boolean;
    fresh?: boolean;
    /** Test seam: replaces generateDigest for deterministic coverage scenarios. */
    generate?: (period: DigestPeriod) => Promise<DigestRecord>;
  } = {},
): Promise<RegenerateStaleResult> {
  const batchSize = Math.max(1, opts.batchSize ?? 25);
  const mirror = await getMirrorStatus({ fresh: opts.fresh !== false });
  if (!mirror.configured) throw new Error("GitLab mirror is not configured");
  const generate =
    opts.generate ??
    ((period: DigestPeriod) =>
      generateDigest(period, { generatedBy: "manual", useAi: opts.useAi !== false, freshGitlab: true }));
  const all = await listDigests();
  const candidates = all.filter(
    (d) =>
      isCompletedDigestPeriod({ start: new Date(d.periodStart), end: new Date(d.periodEnd) }) &&
      isMirrorStaleDigest(staleInputOf(d)) &&
      regenerationWouldHelp(staleInputOf(d), mirror.latestCommitDate),
  );
  const batch = candidates.slice(0, batchSize);
  const results: RegenerateStaleResult["results"] = [];
  for (const d of batch) {
    try {
      const period: DigestPeriod =
        d.periodType === "monthly"
          ? (() => {
              const p = etParts(new Date(new Date(d.periodStart).getTime() + 12 * 3600_000));
              return monthlyPeriod(p.y, p.m);
            })()
          : weeklyPeriodContaining(new Date(new Date(d.periodStart).getTime() + 12 * 3600_000));
      // Regeneration must not rewrite the historical operations snapshot with
      // whatever happens to be in those tables today. The default generator
      // uses this path; an injected test generator remains a pure seam.
      const regenerated = opts.generate
        ? await generate(period)
        : await generateDigest(period, {
            generatedBy: "manual",
            useAi: opts.useAi !== false,
            freshGitlab: true,
            preserveOperationalInputs: true,
          });
      const stillStale = isMirrorStaleDigest({
        periodEnd: regenerated.periodEnd,
        commitCount: regenerated.headline?.commitCount ?? 0,
        commitDataFrom: regenerated.sourceData?.commitDataFrom ?? null,
        commitCoverageThrough: regenerated.sourceData?.commitCoverageThrough ?? null,
      });
      results.push({
        id: regenerated.id,
        periodLabel: regenerated.periodLabel,
        action: stillStale ? "partial" : "repaired",
        commitCount: regenerated.headline?.commitCount,
      });
    } catch (err: any) {
      console.error(`[platform-digest] regenerate-stale failed for ${d.periodLabel}: ${err?.message || err}`);
      results.push({ id: d.id, periodLabel: d.periodLabel, action: "failed" });
    }
  }
  // Re-classify from the post-batch DB state — never inferred by subtraction.
  const after = await listDigests();
  const stillStaleAfter = after.filter(
    (d) =>
      isCompletedDigestPeriod({ start: new Date(d.periodStart), end: new Date(d.periodEnd) }) &&
      isMirrorStaleDigest(staleInputOf(d)),
  );
  const remaining = stillStaleAfter.filter((d) =>
    regenerationWouldHelp(staleInputOf(d), mirror.latestCommitDate),
  ).length;
  return {
    mirrorLatestCommitDate: mirror.latestCommitDate,
    staleFound: candidates.length,
    repaired: results.filter((r) => r.action === "repaired").length,
    partial: results.filter((r) => r.action === "partial").length,
    failed: results.filter((r) => r.action === "failed").length,
    remaining,
    pendingMirrorCatchup: stillStaleAfter.length - remaining,
    results,
  };
}

export async function digestExists(periodType: DigestPeriodType, periodStartIso: string): Promise<string | null> {
  const res = await sessionPool.query(
    `SELECT id FROM platform_change_digests WHERE period_type = $1 AND period_start = $2`,
    [periodType, periodStartIso],
  );
  return res.rows[0]?.id || null;
}

/**
 * Atomically claim a period for scheduled generation. Inserts a placeholder
 * row with status 'generating' guarded by the (period_type, period_start)
 * unique constraint — across concurrent instances exactly one caller wins.
 * The winner must follow up with generateDigest (which upserts over the
 * claim) or releaseClaim on failure so a later tick can retry.
 */
export async function claimPeriod(period: DigestPeriod): Promise<boolean> {
  assertCompletedDigestPeriod(period);
  // A claim left behind by a crashed instance (never completed, never
  // released) becomes retryable after 30 minutes.
  await sessionPool.query(
    `DELETE FROM platform_change_digests
      WHERE period_type = $1 AND period_start = $2 AND status = 'generating'
        AND generated_at < $3`,
    [period.periodType, period.start.toISOString(), new Date(Date.now() - 30 * 60_000).toISOString()],
  );
  const res = await sessionPool.query(
    `INSERT INTO platform_change_digests
       (period_type, period_start, period_end, period_label, status, headline, source_data, generated_by, generated_at)
     VALUES ($1, $2, $3, $4, 'generating', '{}', '{}', 'scheduler', $5)
     ON CONFLICT (period_type, period_start) DO NOTHING
     RETURNING id`,
    [period.periodType, period.start.toISOString(), period.end.toISOString(), period.label, new Date().toISOString()],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Release a failed scheduler claim so a later tick can retry generation. */
export async function releaseClaim(period: DigestPeriod): Promise<void> {
  await sessionPool.query(
    `DELETE FROM platform_change_digests
      WHERE period_type = $1 AND period_start = $2 AND status = 'generating'`,
    [period.periodType, period.start.toISOString()],
  );
}

export interface GenerateOptions {
  generatedBy?: "scheduler" | "manual" | "backfill";
  useAi?: boolean; // default true; backfill sets false for speed
  /** Bypass the GitLab SWR cache so regeneration after a mirror repair sees fresh data. */
  freshGitlab?: boolean;
  /**
   * A repair refreshes source-control evidence only. Its MOP, retrospective,
   * and alert inputs remain the historical values captured in the prior
   * completed report, rather than being re-queried from mutable live tables.
   */
  preserveOperationalInputs?: boolean;
}

/**
 * Generate (or regenerate) the digest for a period. Idempotent — upserts on
 * (period_type, period_start), so regenerating replaces rather than duplicates.
 */
export async function generateDigest(period: DigestPeriod, opts: GenerateOptions = {}): Promise<DigestRecord> {
  assertCompletedDigestPeriod(period);
  const generatedBy = opts.generatedBy || "manual";
  const useAi = opts.useAi !== false;
  const prior = opts.preserveOperationalInputs
    ? await getDigestForPeriod(period.periodType, period.start.toISOString())
    : null;
  const data = await collectPeriodData(period, {
    // Saved reports are evidence records, not a view cache: always make a
    // fresh period-bounded GitLab request before writing one.
    fresh: true,
    preservedOperationalInputs: prior ? preservedOperationalInputsOf(prior.sourceData) : undefined,
  });
  if (isGitlabConfigured() && (!data.coverage?.commits.complete || !data.coverage.deployments.complete)) {
    throw new Error(
      `GitLab mirror does not yet cover the completed period ending ${period.end.toISOString()}; existing digest was left unchanged`,
    );
  }
  const headline: DigestHeadline = {
    deployCount: data.deployments.length,
    commitCount: data.commits.length,
    mopCount: data.mops.length,
    retroCount: data.retrospectives.length,
    alertOccurrences: data.alerts.occurrenceCount,
  };
  let narrative: string | null = null;
  let aiGenerated = false;
  if (useAi) {
    narrative = await aiNarrative(period, data);
    aiGenerated = narrative !== null;
  }
  if (!narrative) narrative = structuredNarrative(period, data);

  const res = await sessionPool.query(
    `INSERT INTO platform_change_digests
       (period_type, period_start, period_end, period_label, status, headline, source_data,
        narrative, ai_generated, generated_by, generated_at)
     VALUES ($1, $2, $3, $4, 'complete', $5, $6, $7, $8, $9, $10)
     ON CONFLICT (period_type, period_start) DO UPDATE SET
       period_end = EXCLUDED.period_end,
       period_label = EXCLUDED.period_label,
       status = EXCLUDED.status,
       headline = EXCLUDED.headline,
       source_data = EXCLUDED.source_data,
       narrative = EXCLUDED.narrative,
       ai_generated = EXCLUDED.ai_generated,
       generated_by = EXCLUDED.generated_by,
       generated_at = EXCLUDED.generated_at
     RETURNING *`,
    [
      period.periodType,
      period.start.toISOString(),
      period.end.toISOString(),
      period.label,
      JSON.stringify(headline),
      JSON.stringify(data),
      narrative,
      aiGenerated,
      generatedBy,
      new Date().toISOString(),
    ],
  );
  return rowToDigest(res.rows[0]);
}

// ---------------------------------------------------------------------------
// Backfill
// ---------------------------------------------------------------------------

export interface BackfillResult {
  year: number;
  generated: number;
  skipped: number;
  failed: number;
  periods: { periodType: DigestPeriodType; label: string; action: "generated" | "skipped" | "failed" }[];
}

/**
 * Generate every missing weekly and monthly digest for the given year whose
 * period has fully ended. Existing digests are left untouched.
 */
export async function backfillYear(year: number, opts: { useAi?: boolean } = {}): Promise<BackfillResult> {
  const now = new Date();
  const result: BackfillResult = { year, generated: 0, skipped: 0, failed: 0, periods: [] };
  const periods: DigestPeriod[] = [];

  // Weekly: every Monday whose week starts in `year`
  let cursor = weeklyPeriodContaining(etMidnightUtc(year, 1, 4)); // week containing Jan 4 always overlaps year start
  // walk back so first period's start-year <= year
  while (etParts(new Date(cursor.start.getTime() + 12 * 3600_000)).y < year) {
    cursor = weeklyPeriodContaining(new Date(cursor.end.getTime() + 12 * 3600_000));
  }
  while (true) {
    const startEt = etParts(new Date(cursor.start.getTime() + 12 * 3600_000));
    if (startEt.y > year) break;
    if (cursor.end.getTime() <= now.getTime() && startEt.y === year) periods.push(cursor);
    cursor = weeklyPeriodContaining(new Date(cursor.end.getTime() + 12 * 3600_000));
    if (cursor.start.getTime() > now.getTime()) break;
  }
  // Monthly: every month of `year` that fully ended
  for (let m = 1; m <= 12; m++) {
    const p = monthlyPeriod(year, m);
    if (p.end.getTime() <= now.getTime()) periods.push(p);
  }

  for (const period of periods) {
    try {
      const existing = await digestExists(period.periodType, period.start.toISOString());
      if (existing) {
        result.skipped++;
        result.periods.push({ periodType: period.periodType, label: period.label, action: "skipped" });
        continue;
      }
      await generateDigest(period, { generatedBy: "backfill", useAi: opts.useAi === true });
      result.generated++;
      result.periods.push({ periodType: period.periodType, label: period.label, action: "generated" });
    } catch (err: any) {
      console.error(`[platform-digest] backfill failed for ${period.label}: ${err?.message || err}`);
      result.failed++;
      result.periods.push({ periodType: period.periodType, label: period.label, action: "failed" });
    }
  }
  return result;
}
