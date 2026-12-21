/**
 * Task #728: detection + persistence of known-bad SIM credentials.
 *
 * Real production incident (2026-08-14 eSIM swap): Dot's line API returned
 * the NEW ICCID under `line.sim` while `activationCode`/`activationUrl` kept
 * the OLD, already-consumed profile's LPA string. LPA activation codes are
 * one-per-profile and single-use, so the same code can never be valid for two
 * different ICCIDs — the served QR installed the dead old profile and the
 * phone never attached to the network.
 *
 * This module is the single source of truth for that fault:
 *  - `isStaleActivationCode` — transition check: ICCID changed but the
 *    activation code/LPA did not.
 *  - `flagSimFault` / `clearSimFault` — persist the fault on the oxio_lines
 *    row. Flagging is idempotent and notifies Owners/Admins exactly once per
 *    fault episode via the operational notification path.
 *
 * While flagged, `getEnvSafeUserLineFields` (and every surface built on it)
 * blanks the activation code/LPA/QR and reports `simCredentialFault: true`
 * instead of serving installable-but-dead credentials.
 */
import { db } from "@shared/db";
import { oxioLines } from "@shared/schema";
import { and, eq, sql } from "drizzle-orm";

export interface SimCredentialSnapshot {
  iccid: string | null | undefined;
  activationCode: string | null | undefined;
  activationUrl: string | null | undefined;
}

/** Normalize an LPA string for comparison: trim + strip the LPA: prefix. */
export function normalizeLpa(value: string | null | undefined): string | null {
  const v = (value || "").trim();
  if (!v) return null;
  return v.toUpperCase().startsWith("LPA:") ? v.slice(4) : v;
}

/**
 * True when the transition prev→next is the known-bad pattern: the ICCID
 * changed but the activation code (or LPA URL) did NOT. Both sides must
 * actually carry an ICCID and an activation credential — partial payloads
 * never trigger a fault.
 */
export function isStaleActivationCode(prev: SimCredentialSnapshot, next: SimCredentialSnapshot): boolean {
  const prevIccid = (prev.iccid || "").trim();
  const nextIccid = (next.iccid || "").trim();
  if (!prevIccid || !nextIccid || prevIccid === nextIccid) return false;
  const prevCode = normalizeLpa(prev.activationCode) || normalizeLpa(prev.activationUrl);
  const nextCode = normalizeLpa(next.activationCode) || normalizeLpa(next.activationUrl);
  if (!prevCode || !nextCode) return false;
  return prevCode === nextCode;
}

/**
 * True when `next` carries a PROVEN-fresh credential relative to `prev`: it
 * has an ICCID plus an activation code/LPA URL, AND there is a comparable
 * prior credential that it differs from. This is the only condition under
 * which an existing fault may be cleared. Merely having *some* code is not
 * proof (the stale pattern is exactly "same old code"), and an ABSENT prior
 * credential proves nothing either — if a refresh blanked the local copy,
 * Dot could re-serve the very same dead code and it would look "new".
 * Fail closed: no baseline → no clear.
 */
export function isFreshCredential(prev: SimCredentialSnapshot, next: SimCredentialSnapshot): boolean {
  const nextIccid = (next.iccid || "").trim();
  if (!nextIccid) return false;
  const nextCode = normalizeLpa(next.activationCode) || normalizeLpa(next.activationUrl);
  if (!nextCode) return false;
  const prevCode = normalizeLpa(prev.activationCode) || normalizeLpa(prev.activationUrl);
  return !!prevCode && prevCode !== nextCode;
}

/**
 * Fault fields to merge into the SAME canonical UPDATE that persists the new
 * credential values, so containment is atomic with the write: a concurrent
 * reader sees either the old (valid) row or the new row already carrying
 * `sim_fault_reason` — never stale credentials unflagged. Every credential
 * gate keys off the TEXT reason column, so setting it in-write is containment;
 * `sim_fault_at` stays NULL here and acts purely as the once-only
 * notification claim consumed by `flagSimFault` afterwards (notification
 * failure therefore cannot undo or delay containment).
 */
export function faultSetForWrite(
  prev: SimCredentialSnapshot,
  next: SimCredentialSnapshot,
): Record<string, unknown> {
  if (isStaleActivationCode(prev, next)) {
    return { simFaultReason: buildSimFaultReason((prev.iccid || "").trim(), (next.iccid || "").trim()) };
  }
  if (isFreshCredential(prev, next)) {
    // Atomic clear in the same write (sql`NULL` — neon-http param-null quirk).
    return { simFaultAt: sql`NULL`, simFaultReason: sql`NULL` };
  }
  return {};
}

export function buildSimFaultReason(prevIccid: string, nextIccid: string): string {
  return (
    `eSIM swap changed the ICCID (${prevIccid} → ${nextIccid}) but Dot still reports the OLD activation code. ` +
    `That code belongs to the previous, already-consumed eSIM profile, so a downloaded QR will never connect. ` +
    `Escalate to Dot support for the activation code matching ICCID ${nextIccid}, or perform another SIM swap.`
  );
}

/**
 * Flag the line as having known-bad SIM credentials. Idempotent: only the
 * transition unflagged→flagged notifies Owners/Admins (so repeated sync
 * passes never spam). Returns true when this call performed the flagging.
 */
export async function flagSimFault(
  lineId: string,
  reason: string,
  owner?: { userId?: string | null; email?: string | null },
): Promise<boolean> {
  // Atomic claim: only the caller whose guarded UPDATE actually flips the row
  // may notify. (Raw execute + RETURNING because drizzle's neon-http
  // `.returning()` can yield [] even on success — see project memory.)
  const claimed = await db.execute(
    sql`UPDATE ${oxioLines}
           SET sim_fault_at = CURRENT_TIMESTAMP, sim_fault_reason = ${reason}
         WHERE ${oxioLines.lineId} = ${lineId} AND sim_fault_at IS NULL
     RETURNING line_id`,
  );
  const rows = (claimed as unknown as { rows?: unknown[] }).rows ?? [];
  if (rows.length === 0) return false;
  console.warn(`[oxio-sim-fault] line ${lineId} flagged: ${reason}`);
  try {
    const { notifyOperational } = await import("./notification-targeting");
    await notifyOperational({
      category: "oxio_sim_fault",
      title: "eSIM swap produced a dead activation code",
      message:
        `Line ${lineId}${owner?.email ? ` (${owner.email})` : ""}: ${reason} ` +
        `The subscriber's eSIM download is blocked until the credentials are repaired.`,
      icon: "AlertTriangle",
      metadata: {
        lineId,
        ...(owner?.userId ? { userId: owner.userId, redirectUrl: `/admin/users/${owner.userId}` } : {}),
      },
    });
  } catch (err) {
    console.error(`[oxio-sim-fault] failed to notify operators about line ${lineId}:`, err);
  }
  return true;
}

/** Clear the fault (a genuinely new activation code arrived). */
export async function clearSimFault(lineId: string): Promise<void> {
  await db
    .update(oxioLines)
    .set({ simFaultAt: sql`NULL`, simFaultReason: sql`NULL` })
    .where(and(eq(oxioLines.lineId, lineId), sql`${oxioLines.simFaultAt} IS NOT NULL`));
}
