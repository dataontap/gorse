import { storage } from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import { sessionPool } from "@shared/db";
import { getBackfillState, getOxioCounts } from "./oxio-provisioning";
import { getOxioConfig } from "./oxio-client";

const FAILURE_RATE_PCT_THRESHOLD = 20;
const FAILURE_COUNT_MIN = 5;
const BACKFILL_FAILED_THRESHOLD = 10;
const EVAL_INTERVAL_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 30_000;
const ADMIN_LINK = "/admin/developers?tab=oxio";

let oxioAlertInterval: ReturnType<typeof setInterval> | null = null;
let oxioAlertTimeout: ReturnType<typeof setTimeout> | null = null;
let oxioAlertInFlight = false;
const notifiedKeys = new Set<string>();

async function alreadyNotifiedToday(fingerprint: string): Promise<boolean> {
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const result = await sessionPool.query(
      `SELECT COUNT(*)::int AS cnt FROM notifications
       WHERE category = 'oxio_sync_alert'
         AND metadata->>'fingerprint' = $1
         AND created_at >= $2`,
      [fingerprint, startOfDay.toISOString()],
    );
    return (result.rows[0]?.cnt || 0) > 0;
  } catch {
    return false;
  }
}

interface OxioAlertCandidate {
  fingerprint: string;
  severity: "critical" | "warning";
  title: string;
  message: string;
  metadata: Record<string, unknown>;
}

async function buildCandidates(): Promise<OxioAlertCandidate[]> {
  const cfg = getOxioConfig();
  const candidates: OxioAlertCandidate[] = [];
  const today = new Date().toISOString().split("T")[0];

  if (!cfg.configured) {
    candidates.push({
      fingerprint: `oxio-not-configured-${today}`,
      severity: "critical",
      title: "[Dot] Credentials not configured",
      message:
        "Dot API credentials are missing (OXIO_KEY / OXIO_AUTH_TOKEN). New user provisioning will fail until they are set.",
      metadata: { reason: "not_configured", redirectUrl: ADMIN_LINK },
    });
    return candidates;
  }

  const counts = await getOxioCounts();
  const denom = counts.linked + counts.failed + counts.pending;
  const failureRate = denom > 0 ? (counts.failed / denom) * 100 : 0;
  if (counts.failed >= FAILURE_COUNT_MIN && failureRate >= FAILURE_RATE_PCT_THRESHOLD) {
    candidates.push({
      fingerprint: `oxio-failure-rate-${today}`,
      severity: failureRate >= 50 ? "critical" : "warning",
      title: `[Dot] High sync failure rate: ${failureRate.toFixed(1)}%`,
      message:
        `${counts.failed} of ${denom} users are in a failed Dot sync state ` +
        `(${counts.linked} linked, ${counts.pending} pending). Investigate the Dot Integration tab.`,
      metadata: {
        reason: "failure_rate",
        counts,
        failureRatePct: Number(failureRate.toFixed(2)),
        redirectUrl: ADMIN_LINK,
      },
    });
  }

  const backfill = getBackfillState();
  const backfillFingerprintTs = backfill.startedAt
    ? new Date(backfill.startedAt).toISOString()
    : today;
  if (backfill.failed >= BACKFILL_FAILED_THRESHOLD) {
    candidates.push({
      fingerprint: `oxio-backfill-failures-${backfillFingerprintTs}`,
      severity: backfill.failed >= 50 ? "critical" : "warning",
      title: `[Dot] Backfill failures: ${backfill.failed} users`,
      message:
        `The current Dot backfill has ${backfill.failed} failed users out of ${backfill.processed} processed ` +
        `(${backfill.linked} linked).` +
        (backfill.lastError ? ` Last error: ${backfill.lastError}` : ""),
      metadata: {
        reason: "backfill_failures",
        backfill,
        redirectUrl: ADMIN_LINK,
      },
    });
  }

  return candidates;
}

export async function evaluateAndNotifyOxioAlerts(): Promise<{ notified: number; skipped: number }> {
  if (oxioAlertInFlight) return { notified: 0, skipped: 0 };
  oxioAlertInFlight = true;
  let notified = 0;
  let skipped = 0;

  try {
    const candidates = await buildCandidates();
    if (candidates.length === 0) return { notified: 0, skipped: 0 };

    const adminUsers = await getOperationalRecipients();
    if (adminUsers.length === 0) {
      console.log("[OxioAlertNotify] No admin users found for notifications");
      return { notified: 0, skipped: candidates.length };
    }

    for (const candidate of candidates) {
      if (notifiedKeys.has(candidate.fingerprint)) {
        skipped++;
        continue;
      }
      if (await alreadyNotifiedToday(candidate.fingerprint)) {
        notifiedKeys.add(candidate.fingerprint);
        skipped++;
        continue;
      }

      for (const admin of adminUsers) {
        try {
          await storage.createNotification({
            userId: admin.id,
            category: "oxio_sync_alert",
            title: candidate.title,
            message: candidate.message,
            icon: candidate.severity === "critical" ? "AlertTriangle" : "AlertCircle",
            metadata: {
              ...candidate.metadata,
              fingerprint: candidate.fingerprint,
              severity: candidate.severity,
            },
            isRead: false,
          });
          notified++;
        } catch (err: any) {
          console.error(
            `[OxioAlertNotify] Failed to create notification for user ${admin.id}:`,
            err.message,
          );
        }
      }

      notifiedKeys.add(candidate.fingerprint);
    }

    if (notifiedKeys.size > 200) {
      const entries = Array.from(notifiedKeys);
      entries.slice(0, entries.length - 100).forEach((k) => notifiedKeys.delete(k));
    }
  } catch (err: any) {
    console.error("[OxioAlertNotify] Evaluation error:", err.message);
  } finally {
    oxioAlertInFlight = false;
  }

  return { notified, skipped };
}

export function startOxioAlertNotificationService() {
  if (oxioAlertInterval) return;
  console.log("[OxioAlertNotify] Starting Dot sync alert service (interval: 5min)");

  oxioAlertTimeout = setTimeout(async () => {
    oxioAlertTimeout = null;
    try {
      const result = await evaluateAndNotifyOxioAlerts();
      if (result.notified > 0) {
        console.log(`[OxioAlertNotify] Initial run: ${result.notified} notifications sent`);
      }
    } catch (err: any) {
      console.error("[OxioAlertNotify] Initial run error:", err.message);
    }
  }, FIRST_RUN_DELAY_MS);

  oxioAlertInterval = setInterval(async () => {
    try {
      await evaluateAndNotifyOxioAlerts();
    } catch (err: any) {
      console.error("[OxioAlertNotify] Interval error:", err.message);
    }
  }, EVAL_INTERVAL_MS);
}

export function stopOxioAlertNotificationService() {
  if (oxioAlertTimeout) {
    clearTimeout(oxioAlertTimeout);
    oxioAlertTimeout = null;
  }
  if (oxioAlertInterval) {
    clearInterval(oxioAlertInterval);
    oxioAlertInterval = null;
  }
  console.log("[OxioAlertNotify] Dot sync alert service stopped");
}
