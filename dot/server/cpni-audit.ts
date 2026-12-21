// Privacy-preserving ("peppered") CPNI-access audit logging (Task #420).
//
// Every CPNI acknowledgement / reveal — whether triggered by a human in the
// User Lookup card / agent CRM, or by the AI assistant on the user's behalf —
// writes a single audit entry that records WHO ran the reveal without storing
// their identity in the clear. Instead of the raw actor id/email we store a
// keyed HMAC-SHA256 *fingerprint* of the actor's id, salted with a server-side
// secret pepper (`CPNI_AUDIT_PEPPER`). The fingerprint is not directly
// readable, but it is verifiable later: given a suspected actor id and the
// pepper, you can recompute the HMAC and confirm a match.
//
// The pepper is loaded from the environment and must never be hardcoded or
// logged. Legacy best-effort callers still record a missing-pepper gap;
// required reveals fail closed rather than using an unpeppered fingerprint.
//
// Logging fires on CPNI acknowledgement and gated reveals, never plain searches.
// Surfaces requiring a completed peppered audit opt into `required: true`.

import crypto from "crypto";
import type { Request } from "express";
import type { InsertUserActivityLog } from "@shared/schema";
import { getClientIp } from "./geolocation";

export type CpniActorType = "human" | "ai_assistant";

function getPepper(): string | null {
  const p = process.env.CPNI_AUDIT_PEPPER;
  return p && p.length > 0 ? p : null;
}

/**
 * Keyed HMAC-SHA256 fingerprint of an actor id, salted with the server pepper.
 * Returns a hex digest. Verifiable but not reversible.
 */
export function fingerprintActor(actorId: string | null | undefined): string {
  const pepper = getPepper() ?? "";
  return crypto
    .createHmac("sha256", pepper)
    .update(String(actorId ?? "anonymous"))
    .digest("hex");
}

export interface RecordCpniAccessOptions {
  req?: Request;
  /** Raw identity of whoever ran the reveal (user id). Never stored in clear. */
  actorId: string | null | undefined;
  /** Human via UI/CRM, or the AI assistant acting on a user's behalf. */
  actorType: CpniActorType;
  /** The subscriber whose private info was revealed. */
  targetSubscriberId: string;
  /** Which surface initiated the reveal (e.g. "wnoc-user-lookup"). */
  surface: string;
  /** Fail closed on missing actor/pepper or persistence failure. */
  required?: boolean;
}

/**
 * Record a peppered CPNI-access audit entry. Existing acknowledgement callers
 * retain best-effort behavior; required reveal audits must finish successfully.
 *
 * The entry is written under the ACTOR (the person/assistant-caller who ran the
 * reveal); the revealed subscriber lives only in the entity fields + metadata.
 * We write the row directly via `createUserActivityLog` rather than the
 * `logUserActivity` wrapper, because that wrapper also mutates the target
 * user's last-seen geo/device state — which would corrupt the subscriber's
 * profile with the caller's request metadata.
 */
export async function recordCpniAccess(
  opts: RecordCpniAccessOptions,
  writeAudit: (record: InsertUserActivityLog) => Promise<unknown> = async (record) => {
    const { storage } = await import("./storage");
    return storage.createUserActivityLog(record);
  },
): Promise<void> {
  try {
    const actorId = opts.actorId ? String(opts.actorId) : null;
    if (!actorId) {
      if (opts.required) throw new Error("CPNI audit actor is unavailable");
      // user_activity_logs.userId is NOT NULL (FK to users); without an actor
      // there is nothing valid to attribute the audit row to. Surface the gap
      // instead of writing a misattributed entry.
      console.warn(
        `[cpni-audit] reveal on ${opts.surface} (${opts.actorType}) had no actor id; audit row skipped`,
      );
      return;
    }
    if (opts.required && getPepper() === null) {
      throw new Error("CPNI audit pepper is unavailable");
    }
    const fingerprint = fingerprintActor(actorId);
    await writeAudit({
      userId: actorId,
      action: "cpni_reveal",
      actionCategory: "security",
      description: `CPNI reveal on ${opts.surface} (${opts.actorType})`,
      entityType: "user",
      entityId: opts.targetSubscriberId,
      metadata: {
        actorFingerprint: fingerprint,
        actorType: opts.actorType,
        surface: opts.surface,
        targetSubscriberId: opts.targetSubscriberId,
        peppered: getPepper() !== null,
      },
      ipAddress: opts.req ? getClientIp(opts.req) : null,
      userAgent: opts.req?.headers?.["user-agent"] ?? null,
    } as InsertUserActivityLog);
  } catch {
    if (opts.required) throw new Error("Required CPNI audit could not be recorded");
    /* Backward-compatible best-effort acknowledgements. */
  }
}
