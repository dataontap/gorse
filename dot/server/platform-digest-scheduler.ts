// Task #764 — Platform Change Digest scheduler.
//
// Fires weekly at Monday 6am America/New_York (for the prior Mon–Sun week)
// and monthly once the previous ET month has ended. Duplicate-run protection
// across restarts comes from the DB itself: a digest is only generated and
// announced when no row exists yet for that exact period, and the upsert key
// (period_type, period_start) makes concurrent instances converge on one row.

import {
  previousWeeklyPeriod,
  previousMonthlyPeriod,
  claimPeriod,
  releaseClaim,
  generateDigest,
  isCompletedDigestPeriod,
  type DigestPeriod,
} from "./platform-digest";
import { getGitlabLatestCommitDate, isGitlabConfigured } from "./gitlab-activity";
import { notifyOperational } from "./notification-targeting";
import { sessionPool } from "@shared/db";

const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60_000;
const DIGEST_PAGE = "/admin/standups";
const MIRROR_STALE_AFTER_MS = Math.max(
  1,
  Number.parseInt(process.env.GITLAB_MIRROR_STALE_DAYS || "3", 10) || 3,
) * 24 * 60 * 60 * 1000;
const MIRROR_ALERT_CATEGORY = "gitlab_mirror_stale";
/**
 * A tip timestamp is a useful stale-data signal, not a synchronization proof:
 * a quiet main branch and a stalled mirror have the same observable tip age.
 * Consumers must not present the absence of this alert as certainty that the
 * mirror is healthy.
 */
export const MIRROR_TIP_RECENCY_LIMITATION =
  "A recent GitLab main-branch tip only indicates no stale-tip signal; it cannot prove mirror synchronization when the branch is quiet.";

let digestInterval: ReturnType<typeof setInterval> | null = null;
let digestTimeout: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;

type MirrorHealthDependencies = {
  getLatestCommitDate: () => Promise<string | null>;
  notify: typeof notifyOperational;
  wasAlertedForTip: (latestCommitDate: string) => Promise<boolean>;
};

async function notifyMirrorTipWithLock(
  latestCommitDate: string,
  payload: Parameters<typeof notifyOperational>[0],
): Promise<number> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [MIRROR_ALERT_CATEGORY]);
    const existing = await client.query(
      `SELECT 1 FROM notifications
        WHERE category = $1 AND metadata->>'latestCommitDate' = $2 LIMIT 1`,
      [MIRROR_ALERT_CATEGORY, latestCommitDate],
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      return 0;
    }
    const delivered = await notifyOperational(payload);
    await client.query("COMMIT");
    return delivered;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function evaluateMirrorSyncHealth(
  now = new Date(),
  deps?: Partial<MirrorHealthDependencies>,
): Promise<"healthy" | "stale" | "unavailable" | "deduplicated"> {
  if (!deps && !isGitlabConfigured()) return "unavailable";
  let latestCommitDate: string | null;
  try {
    // Health assertions must observe the remote tip now, not an endpoint SWR
    // value or persisted snapshot from a prior server process.
    latestCommitDate = await (deps?.getLatestCommitDate ?? (() => getGitlabLatestCommitDate({ fresh: true })))();
  } catch (err: any) {
    console.error(`[platform-digest] mirror health evidence unavailable: ${err?.message || err}`);
    return "unavailable";
  }
  if (!latestCommitDate) return "unavailable";
  const latestMs = Date.parse(latestCommitDate);
  if (!Number.isFinite(latestMs)) return "unavailable";
  const lagMs = now.getTime() - latestMs;
  // "healthy" is retained for the existing scheduler contract, but means
  // "no stale-tip signal" only. It is not evidence that an idle mirror is
  // synchronized; only a mirror-side sync observation can establish that.
  if (lagMs <= MIRROR_STALE_AFTER_MS) return "healthy";

  const lagDays = Math.floor(lagMs / (24 * 60 * 60 * 1000));
  const payload = {
    category: MIRROR_ALERT_CATEGORY,
    title: "GitLab mirror may be stale",
    message:
      `The GitLab mirror's newest commit is ${lagDays} days old ` +
      `(${new Date(latestMs).toISOString()}). This can mean the mirror is behind or that main is quiet; ` +
      `check mirror-side sync evidence before relying on platform activity digests.`,
    icon: "GitBranch",
    metadata: {
      latestCommitDate: new Date(latestMs).toISOString(),
      lagDays,
      staleAfterDays: MIRROR_STALE_AFTER_MS / (24 * 60 * 60 * 1000),
      limitation: MIRROR_TIP_RECENCY_LIMITATION,
      redirectUrl: DIGEST_PAGE,
    },
    isRead: false,
  };

  if (deps?.wasAlertedForTip && await deps.wasAlertedForTip(payload.metadata.latestCommitDate)) {
    return "deduplicated";
  }
  const delivered = deps?.notify
    ? await deps.notify(payload)
    : await notifyMirrorTipWithLock(payload.metadata.latestCommitDate, payload);
  return delivered > 0 ? "stale" : "deduplicated";
}

async function generateAndAnnounce(period: DigestPeriod): Promise<void> {
  // The scheduler should never claim an in-progress reporting window, even if
  // this helper is called from a future schedule change or a test seam.
  if (!isCompletedDigestPeriod(period)) {
    throw new Error("Platform digests cover completed periods only");
  }
  // Atomic DB-level claim: across concurrent instances/restarts exactly one
  // caller wins the (period_type, period_start) unique-key insert; only the
  // winner generates and notifies. Failed generation releases the claim so a
  // later tick retries.
  if (!(await claimPeriod(period))) return;
  let digest;
  try {
    digest = await generateDigest(period, { generatedBy: "scheduler", useAi: true });
  } catch (err) {
    await releaseClaim(period).catch(() => {});
    throw err;
  }
  const kind = period.periodType === "weekly" ? "Weekly" : "Monthly";
  await notifyOperational({
    category: "platform_digest",
    title: `${kind} Platform Change Digest — ${period.label}`,
    message:
      `The ${kind.toLowerCase()} platform change digest for ${period.label} is ready: ` +
      `${digest.headline.deployCount} deployments, ${digest.headline.commitCount} commits, ` +
      `${digest.headline.mopCount} MOPs executed, ${digest.headline.retroCount} retrospectives, ` +
      `${digest.headline.alertOccurrences} alert occurrences.`,
    icon: "CalendarClock",
    metadata: { digestId: digest.id, periodType: period.periodType, redirectUrl: `${DIGEST_PAGE}?digest=${digest.id}` },
    isRead: false,
  });
  console.log(`[platform-digest] generated + announced ${period.periodType} digest for ${period.label}`);
}

export async function evaluateDigestSchedule(now = new Date()): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    await evaluateMirrorSyncHealth(now).catch((err: any) => {
      console.error(`[platform-digest] mirror health check failed: ${err?.message || err}`);
    });

    // Weekly: fire once now >= Monday 6:00 ET after the week ended (weekly.end
    // is Monday 00:00 ET; no DST transition occurs Monday morning, so +6h is
    // exactly 6am ET). Any later restart is a no-op because the row exists.
    const weekly = previousWeeklyPeriod(now);
    const weeklyFireAt = weekly.end.getTime() + 6 * 3600_000;
    if (now.getTime() >= weeklyFireAt) {
      await generateAndAnnounce(weekly);
    }

    // Monthly: once the previous ET month has fully ended (also gated to 6am
    // ET on the 1st so both digests land together on quiet mornings).
    const monthly = previousMonthlyPeriod(now);
    const monthlyFireAt = monthly.end.getTime() + 6 * 3600_000;
    if (now.getTime() >= monthlyFireAt) {
      await generateAndAnnounce(monthly);
    }
  } catch (err: any) {
    console.error(`[platform-digest] schedule evaluation failed: ${err?.message || err}`);
  } finally {
    inFlight = false;
  }
}

export function startPlatformDigestScheduler(): void {
  if (digestInterval) return;
  console.log("[platform-digest] Starting digest scheduler (check interval: 15min)");
  digestTimeout = setTimeout(() => {
    digestTimeout = null;
    void evaluateDigestSchedule();
  }, FIRST_RUN_DELAY_MS);
  digestInterval = setInterval(() => void evaluateDigestSchedule(), CHECK_INTERVAL_MS);
}

export function stopPlatformDigestScheduler(): void {
  if (digestTimeout) {
    clearTimeout(digestTimeout);
    digestTimeout = null;
  }
  if (digestInterval) {
    clearInterval(digestInterval);
    digestInterval = null;
  }
}
