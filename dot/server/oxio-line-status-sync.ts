/**
 * Task #693: keep `oxio_lines.status` in sync with the Dot API.
 *
 * Line status is written once at creation (e.g. INITIATING) and Dot never
 * pushes updates, so lines that finished activating upstream stayed stuck
 * showing INITIATING. This module re-reads each non-archived,
 * current-environment line via GET /v3/lines/{lineId} and updates the stored
 * status (plus the owner's denormalized `users.oxio_line_status` when it
 * points at the same line).
 *
 * Scope guards:
 *  - archived rows are never touched (stale-env credentials, Task #655)
 *  - only rows tagged with the CURRENT Dot environment are sent to the API
 *    (a staging lineId must never be queried against production and
 *    vice-versa)
 *  - demo/system-account lines are excluded via nonDemoUserCondition()
 *
 * Failures are logged per line and never throw out of the sync loop.
 */
import { db } from "@shared/db";
import { oxioLines, users } from "@shared/schema";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { extractLineDetails, getLine, getOxioConfig, OxioError } from "./oxio-client";
import { repairUserMirrorFromCanonical } from "./oxio-line-refresh";
import { reconcileLinePlan } from "./oxio-plan-attach";
import { nonDemoUserCondition } from "./oxio-provisioning";

export interface LineStatusSyncResult {
  checked: number;
  updated: number;
  unchanged: number;
  failed: number;
  /** Plans pushed to Dot by the reconcile step (Task #698). */
  plansAttached: number;
}

let syncRunning = false;

/**
 * One sync pass. Safe to call repeatedly; concurrent calls are coalesced
 * (the second caller returns immediately with zero counts).
 */
export async function syncOxioLineStatuses(): Promise<LineStatusSyncResult> {
  const result: LineStatusSyncResult = { checked: 0, updated: 0, unchanged: 0, failed: 0, plansAttached: 0 };
  if (syncRunning) return result;
  syncRunning = true;
  try {
    const cfg = getOxioConfig();
    if (!cfg.configured) {
      console.log("[oxio-line-sync] Skipping — Dot credentials not configured");
      return result;
    }

    // Non-archived, current-environment lines belonging to real (non-demo)
    // users. Legacy NULL-environment rows predate the environment tag and were
    // all minted against staging, so (matching the PAYG backfill convention)
    // they are included ONLY when the current environment is staging — a
    // NULL-env lineId is never sent to the production API.
    const rows = await db
      .select({
        id: oxioLines.id,
        lineId: oxioLines.lineId,
        status: oxioLines.status,
        phoneNumber: oxioLines.phoneNumber,
        iccid: oxioLines.iccid,
        activationUrl: oxioLines.activationUrl,
        activationCode: oxioLines.activationCode,
        qrCodeUrl: oxioLines.qrCodeUrl,
        planId: oxioLines.planId,
        // Snapshot for the optimistic-concurrency write predicate below
        // (::text because neon-http parses timestamps as null).
        updatedAtText: sql<string | null>`${oxioLines.updatedAt}::text`,
        subscriptionId: oxioLines.subscriptionId,
        userId: oxioLines.userId,
        userLineId: users.oxioLineId,
      })
      .from(oxioLines)
      .innerJoin(users, eq(oxioLines.userId, users.id))
      .where(
        and(
          isNull(oxioLines.archivedAt),
          cfg.environment === "staging"
            ? or(eq(oxioLines.oxioEnvironment, "staging"), isNull(oxioLines.oxioEnvironment))
            : eq(oxioLines.oxioEnvironment, cfg.environment),
          nonDemoUserCondition(),
        ),
      );

    for (const row of rows) {
      result.checked++;
      try {
        // Heal a stale/blank user mirror from the canonical row FIRST — even
        // when the upstream fetch below fails or reports nothing new, User
        // Management/CRM must agree with oxio_lines. No-op when they already
        // match (difference-gated, pointer + archive guarded at write time).
        if (row.userLineId && row.userLineId === row.lineId) {
          const repaired = await repairUserMirrorFromCanonical(row.userId, row.id);
          if (repaired) {
            result.updated++;
            console.log(`[oxio-line-sync] line ${row.lineId}: repaired stale user mirror from canonical row`);
          }
        }
        const line = await getLine(row.lineId);
        const freshStatus = (line.status || "").trim();
        // Task #717: refresh the FULL line detail set, not just the status —
        // Dot can assign the phone number (and finalize eSIM details) after
        // the line was first persisted, and nothing pushes updates to us.
        const details = extractLineDetails(line);
        // Change set: value = new string, or null for an AUTHORITATIVE clear.
        // A clear is only authoritative when Dot actually returned the
        // containing structure (phoneNumbers array / sim object) and it holds
        // no value — an absent structure on a partial payload never wipes
        // stored eSIM credentials. Revoked values MUST be cleared, though:
        // retaining a phone number or activation code Dot no longer reports
        // would keep serving obsolete credentials in CRM.
        const phoneAuthoritative = Array.isArray(line.phoneNumbers);
        const simAuthoritative = !!line.sim;
        // QR is a TOP-LEVEL field on the Dot payload (not under sim), so a
        // clear is only authoritative when the payload actually carries the
        // key — a response that merely includes `sim` must not wipe it.
        const qrAuthoritative = Object.prototype.hasOwnProperty.call(line, "qrCodeUrl");
        const fieldChanges: Record<string, string | null> = {};
        if (freshStatus && freshStatus !== (row.status || "")) fieldChanges.status = freshStatus;
        const diff = (key: string, fresh: string | null, stored: string | null, authoritative: boolean) => {
          if (fresh && fresh !== (stored || "")) fieldChanges[key] = fresh;
          else if (!fresh && stored && authoritative) fieldChanges[key] = null;
        };
        diff("phoneNumber", details.phoneNumber, row.phoneNumber, phoneAuthoritative);
        diff("iccid", details.iccid, row.iccid, simAuthoritative);
        diff("activationUrl", details.activationUrl, row.activationUrl, simAuthoritative);
        diff("activationCode", details.activationCode, row.activationCode, simAuthoritative);
        diff("qrCodeUrl", details.qrCodeUrl, row.qrCodeUrl, qrAuthoritative);
        if (Object.keys(fieldChanges).length > 0) {
          // neon-http coerces parameterized nulls; use sql`NULL` for clears.
          const forSet = (v: string | null | undefined) => (v === null ? sql`NULL` : v);
          // Task #728: fault containment rides IN the same canonical UPDATE —
          // a concurrent reader sees either the old valid row or the new row
          // already carrying sim_fault_reason, never stale creds unflagged.
          const { faultSetForWrite, flagSimFault } = await import("./oxio-sim-fault");
          const faultSet = faultSetForWrite(row, details);
          const lineWrite = await db
            .update(oxioLines)
            .set({
              ...faultSet,
              ...(("status" in fieldChanges) ? { status: fieldChanges.status } : {}),
              ...(("phoneNumber" in fieldChanges) ? { phoneNumber: forSet(fieldChanges.phoneNumber) as any } : {}),
              ...(("iccid" in fieldChanges) ? { iccid: forSet(fieldChanges.iccid) as any } : {}),
              ...(("activationUrl" in fieldChanges) ? { activationUrl: forSet(fieldChanges.activationUrl) as any } : {}),
              ...(("activationCode" in fieldChanges) ? { activationCode: forSet(fieldChanges.activationCode) as any } : {}),
              ...(("qrCodeUrl" in fieldChanges) ? { qrCodeUrl: forSet(fieldChanges.qrCodeUrl) as any } : {}),
              updatedAt: sql`CURRENT_TIMESTAMP`,
            })
            // Optimistic-concurrency guard: only apply if the row is still
            // exactly the version this pass read. A concurrent full refresh
            // (manual button / background) bumps updated_at, so a slower
            // periodic response can never overwrite newer canonical data.
            .where(
              and(
                eq(oxioLines.id, row.id),
                sql`${oxioLines.updatedAt} IS NOT DISTINCT FROM ${row.updatedAtText}::timestamp`,
              ),
            )
            .returning({ id: oxioLines.id });
          // If the guarded write matched no row, a concurrent full refresh
          // updated it first — its data is newer; skip the mirror too so
          // users.* never diverges from the fresher oxio_lines row. (An
          // empty RETURNING is treated as "not applied": the safe direction.)
          const canonicalApplied = lineWrite.length > 0;
          // Task #728: detect the known-bad transition where Dot changed the
          // ICCID but kept the OLD (single-use, already-consumed) activation
          // code — the served QR would install a dead profile. Flag the line
          // (fails the credential gate) and notify operators; clear a prior
          // fault when a genuinely new code arrived.
          // Containment was persisted atomically above; this only claims the
          // once-only operator notification (sim_fault_at claim). Clearing on
          // a PROVEN-new credential also happened in-write (faultSetForWrite).
          if (canonicalApplied && typeof faultSet.simFaultReason === "string") {
            try {
              await flagSimFault(row.lineId, faultSet.simFaultReason, { userId: row.userId });
            } catch (faultErr) {
              console.warn(`[oxio-line-sync] sim-fault notify claim failed for line ${row.lineId}:`, faultErr);
            }
          }
          // Keep the owner's denormalized active-line fields in step when the
          // profile points at this same line ("Last sync" included). The
          // WHERE re-checks users.oxio_line_id AT WRITE TIME so a concurrent
          // full refresh that repointed the user at a different line can
          // never receive this (older) line's fields — the guard is in the
          // UPDATE predicate, not the earlier query snapshot.
          if (canonicalApplied) {
            // Propagate the freshly-written canonical values to the user
            // mirror (same atomic copy-from-canonical repair; if a concurrent
            // writer replaced the row in between, the mirror copies THAT).
            if (row.userLineId && row.userLineId === row.lineId) {
              await repairUserMirrorFromCanonical(row.userId, row.id);
            }
            result.updated++;
            console.log(
              `[oxio-line-sync] line ${row.lineId}: updated ${Object.keys(fieldChanges).join(", ")}` +
                (fieldChanges.status ? ` (status ${row.status || "(none)"} -> ${fieldChanges.status})` : ""),
            );
          } else {
            result.unchanged++;
          }
        } else {
          result.unchanged++;
        }
        // Task #698: ensure the owner's active plan is attached on Dot once
        // the line is ACTIVE. Self-heals lines activated before plan
        // attachment existed; no-op when Dot already reports the plan.
        const planOutcome = await reconcileLinePlan({
          id: row.id,
          lineId: row.lineId,
          userId: row.userId,
          status: freshStatus || row.status,
          storedPlanId: row.planId,
          subscriptionId: row.subscriptionId,
          oxioReportedPlanId: line.planId || null,
        });
        if (planOutcome.outcome === "attached") result.plansAttached++;
        else if (planOutcome.outcome === "failed") result.failed++;
      } catch (err) {
        result.failed++;
        const msg =
          err instanceof OxioError
            ? `Dot ${err.status || ""}: ${err.message}`.trim()
            : (err as Error).message;
        console.warn(`[oxio-line-sync] line ${row.lineId}: refresh failed — ${msg}`);
      }
      // Gentle pacing between upstream calls.
      await new Promise((r) => setTimeout(r, 250));
    }

    if (result.updated > 0 || result.failed > 0) {
      console.log(
        `[oxio-line-sync] Pass complete: checked=${result.checked} updated=${result.updated} unchanged=${result.unchanged} failed=${result.failed}`,
      );
    }
    return result;
  } catch (err) {
    console.error("[oxio-line-sync] Sync pass failed:", err);
    return result;
  } finally {
    syncRunning = false;
  }
}

// Task #726: the polling interval is configurable via
// OXIO_LINE_SYNC_INTERVAL_MINUTES. Dot's webhook API rejects our current
// API credentials (verified 2026-08-15: /v2/webhooks + /v2/webhook both 401
// while /v3/lines/{id} succeeds with the same Basic auth), so polling remains
// the sync mechanism — but at a gentler default of 60 minutes instead of the
// old hard-coded 15. Invalid or missing values fall back to the default;
// values below 5 minutes are clamped up to protect the upstream API.
const DEFAULT_SYNC_INTERVAL_MINUTES = 60;
const MIN_SYNC_INTERVAL_MINUTES = 5;
// Node timers overflow above 2^31-1 ms and silently degrade to a 1ms loop —
// an oversized value must never be allowed to hammer OXIO. 24h is a sane
// operational ceiling well below the ~35,791-minute overflow point.
const MAX_SYNC_INTERVAL_MINUTES = 24 * 60;

/** Resolve the configured polling interval in minutes (exported for checks). */
export function getSyncIntervalMinutes(): number {
  const raw = (process.env.OXIO_LINE_SYNC_INTERVAL_MINUTES || "").trim();
  if (!raw) return DEFAULT_SYNC_INTERVAL_MINUTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(
      `[oxio-line-sync] Ignoring invalid OXIO_LINE_SYNC_INTERVAL_MINUTES="${raw}" — using default ${DEFAULT_SYNC_INTERVAL_MINUTES}m`,
    );
    return DEFAULT_SYNC_INTERVAL_MINUTES;
  }
  if (parsed < MIN_SYNC_INTERVAL_MINUTES) {
    console.warn(
      `[oxio-line-sync] OXIO_LINE_SYNC_INTERVAL_MINUTES=${parsed} below minimum — clamping to ${MIN_SYNC_INTERVAL_MINUTES}m`,
    );
    return MIN_SYNC_INTERVAL_MINUTES;
  }
  if (parsed > MAX_SYNC_INTERVAL_MINUTES) {
    console.warn(
      `[oxio-line-sync] OXIO_LINE_SYNC_INTERVAL_MINUTES=${parsed} above maximum — clamping to ${MAX_SYNC_INTERVAL_MINUTES}m`,
    );
    return MAX_SYNC_INTERVAL_MINUTES;
  }
  return parsed;
}

const INITIAL_DELAY_MS = 20 * 1000; // let the server finish booting first

let syncInterval: NodeJS.Timeout | null = null;

/** Arm the periodic line-status refresh (initial pass ~20s after boot). */
export function scheduleOxioLineStatusSync(): void {
  if (syncInterval) clearInterval(syncInterval);
  const intervalMinutes = getSyncIntervalMinutes();
  const SYNC_INTERVAL_MS = intervalMinutes * 60 * 1000;
  console.log(`[oxio-line-sync] Scheduling line status sync (every ${intervalMinutes} minutes)`);
  setTimeout(() => {
    syncOxioLineStatuses().catch((err) =>
      console.error("[oxio-line-sync] Initial sync failed:", err),
    );
  }, INITIAL_DELAY_MS).unref?.();
  syncInterval = setInterval(() => {
    syncOxioLineStatuses().catch((err) =>
      console.error("[oxio-line-sync] Scheduled sync failed:", err),
    );
  }, SYNC_INTERVAL_MS);
  syncInterval.unref?.();
}

export function stopOxioLineStatusSync(): void {
  if (syncInterval) {
    clearInterval(syncInterval);
    syncInterval = null;
  }
}
