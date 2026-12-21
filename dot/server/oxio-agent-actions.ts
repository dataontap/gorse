// Task #361 — End-user-support agent actions wired to the real Dot BrandVNO API.
//
// This module is the SINGLE SOURCE OF TRUTH for every "End User Support" agent
// action. Both entry points call into here:
//   * the admin user-profile screen (HTTP routes in server/routes.ts), and
//   * the Home AI Assistant chat (role-gated tools in server/ai-tools/registry.ts).
//
// Every action:
//   1. calls the real Dot API where one exists,
//   2. persists any resulting line/user state, and
//   3. records an `agent_action_events` row (status succeeded|failed + metadata)
//      via the same path the /api/agent-actions/track endpoint uses.
//
// Honest gaps: there is NO Dot email channel (messages = SMS only) and no Dot
// payment-method API — those are handled elsewhere and are not in this module.

import type { Request } from "express";
import crypto from "node:crypto";
import { carrierLockPool, db } from "@shared/db";
import { eq } from "drizzle-orm";
import {
  users as usersTable,
  oxioLines as oxioLinesTable,
  agentActionEvents,
  type AgentActionEvent,
  type User,
} from "@shared/schema";
import { AGENT_ACTION_BY_ID } from "@shared/agent-actions";
import {
  carrierPostFailureDisposition,
  carrierPostStatusIsDefinitiveRejection,
} from "./carrier-submission-safety";
import {
  OxioError,
  getLine,
  changeLineStatus,
  simSwapLine,
  changeLineNumber,
  portInNumber,
  getPortingRequests,
  updateEndUser,
  sendSmsMessage,
  extractLineDetails,
  generateLpaQrDataUrl,
  deriveFirstLastName,
  getOxioConfig,
  type OxioLineResponse,
  type OxioLineStatus,
} from "./oxio-client";

export interface ActionActor {
  userId: string | null;
  req?: Request;
}

export interface ActionResult {
  success: boolean;
  status: "succeeded" | "failed";
  message: string;
  data?: Record<string, unknown>;
}

type PortSubmissionFence = {
  fenceId: string;
  phoneReference: string;
  attemptReference: string | null;
  baselineRequests: PortRequestSnapshot[];
  baselineKnown: boolean;
};

type PortRequestSnapshot = {
  requestId: string | null;
  phoneReference: string;
  status: string;
  type: string;
};

export function portSubmissionReference(phoneNumber: string): string {
  return crypto
    .createHash("sha256")
    .update(phoneNumber.replace(/\D/g, ""))
    .digest("hex");
}

export function portAttemptReference(
  phoneNumber: string,
  attemptReference?: string,
): string {
  return crypto
    .createHash("sha256")
    .update(
      `${portSubmissionReference(phoneNumber)}:${attemptReference || "default-attempt"}`,
    )
    .digest("hex");
}

export function snapshotPortRequests(requests: any[]): PortRequestSnapshot[] {
  return requests.map((request) => ({
    requestId: request.portingRequestId
      ? String(request.portingRequestId)
      : null,
    phoneReference: request.phoneNumber
      ? portSubmissionReference(String(request.phoneNumber))
      : "",
    status: String(request.status || "").toUpperCase(),
    type: String(request.type || ""),
  }));
}

export function portRequestOutsideBaseline(
  requests: any[],
  phoneReference: string,
  baselineRequests: PortRequestSnapshot[],
  baselineKnown: boolean,
): any | null {
  if (!baselineKnown) return null;
  const baselineIds = new Set(
    baselineRequests
      .filter((request) => request.requestId)
      .map((request) => request.requestId!),
  );
  const anonymousCounts = new Map<string, number>();
  for (const request of baselineRequests.filter(
    (candidate) => !candidate.requestId,
  )) {
    const key = JSON.stringify({
      phoneReference: request.phoneReference,
      type: request.type,
    });
    anonymousCounts.set(key, (anonymousCounts.get(key) || 0) + 1);
  }
  const outsideBaseline: any[] = [];
  const anonymousCurrent = new Map<string, any[]>();
  for (const request of requests) {
    const snapshot = snapshotPortRequests([request])[0];
    if (snapshot.phoneReference !== phoneReference) continue;
    if (snapshot.requestId) {
      if (!baselineIds.has(snapshot.requestId)) outsideBaseline.push(request);
      continue;
    }
    const key = JSON.stringify({
      phoneReference: snapshot.phoneReference,
      type: snapshot.type,
    });
    const group = anonymousCurrent.get(key) || [];
    group.push(request);
    anonymousCurrent.set(key, group);
  }
  for (const [key, currentGroup] of anonymousCurrent) {
    if (currentGroup.length <= (anonymousCounts.get(key) || 0)) continue;
    const conservativeMatch = selectHighestConfidencePortMatch(currentGroup);
    if (conservativeMatch) outsideBaseline.push(conservativeMatch);
  }
  return selectHighestConfidencePortMatch(outsideBaseline);
}

export function portSubmissionOutcome(
  status: string | null | undefined,
): "pending" | "succeeded" | "failed" {
  const normalized = String(status || "").toUpperCase();
  if (/(FAIL|REJECT|CANCEL|DENIED|ERROR)/.test(normalized)) return "failed";
  if (/(COMPLETE|COMPLETED|SUCCESS|SUCCEEDED|PORTED)/.test(normalized)) {
    return "succeeded";
  }
  return "pending";
}

export function portSubmissionFenceCanClear(
  carrierOutcome: "pending" | "succeeded" | "failed",
): boolean {
  return carrierOutcome === "succeeded";
}

export function portPostErrorIsDefinitive(status: number | undefined): boolean {
  return carrierPostStatusIsDefinitiveRejection(status);
}

export function portPreflightFailureDisposition(
  hasExistingFence: boolean,
): "uncertain" | "not_submitted_retryable" {
  return hasExistingFence ? "uncertain" : "not_submitted_retryable";
}

export function portPostFailureDisposition(
  status: number | undefined,
): "definitive_rejection" | "uncertain" {
  return carrierPostFailureDisposition(status);
}

export function terminalPortFenceCanRetry(params: {
  carrierOutcome: "pending" | "succeeded" | "failed";
  allowTerminalRetry: boolean;
  existingAttemptReference: string | null;
  requestedAttemptReference: string;
}): boolean {
  return (
    params.carrierOutcome === "failed" &&
    params.allowTerminalRetry &&
    params.existingAttemptReference !== params.requestedAttemptReference
  );
}

export function portSubmissionLockKey(
  lineId: string,
  environment: string,
): string {
  return `oxio-port-submit:${environment}:${lineId}`;
}

async function readPortSubmissionFence(
  lineId: string,
  environment: string,
  client: any,
): Promise<PortSubmissionFence | null> {
  const result = await client.query(
    `SELECT fence_id::text AS fence_id,phone_reference,attempt_reference,
            baseline_requests,baseline_known
       FROM oxio_port_submission_fences
      WHERE line_id=$1 AND oxio_environment=$2
      LIMIT 1`,
    [lineId, environment],
  );
  const row = result.rows[0];
  return row
    ? {
        fenceId: row.fence_id,
        phoneReference: row.phone_reference,
        attemptReference: row.attempt_reference ?? null,
        baselineRequests: Array.isArray(row.baseline_requests)
          ? row.baseline_requests
          : [],
        baselineKnown: row.baseline_known === true,
      }
    : null;
}

async function claimPortSubmissionFence(params: {
  lineId: string;
  environment: string;
  phoneReference: string;
  attemptReference: string;
  baselineRequests: PortRequestSnapshot[];
  submissionOwner?: string | null;
}, client: any): Promise<string | null> {
  const result = await client.query(
    `INSERT INTO oxio_port_submission_fences
      (line_id,oxio_environment,phone_reference,attempt_reference,
       baseline_requests,baseline_known,submission_owner,updated_at)
     VALUES($1,$2,$3,$4,$5::jsonb,true,$6,now())
     ON CONFLICT (line_id,oxio_environment) DO NOTHING
     RETURNING fence_id::text AS fence_id`,
    [
      params.lineId,
      params.environment,
      params.phoneReference,
      params.attemptReference,
      JSON.stringify(params.baselineRequests),
      params.submissionOwner ?? null,
    ],
  );
  return result.rows[0]?.fence_id ?? null;
}

async function clearOwnedPortSubmissionFence(
  lineId: string,
  environment: string,
  fenceId: string,
  client: any,
): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM oxio_port_submission_fences
      WHERE line_id=$1
        AND oxio_environment=$2
        AND fence_id=$3::uuid
      RETURNING line_id`,
    [lineId, environment, fenceId],
  );
  return result.rowCount === 1;
}

function selectHighestConfidencePortMatch(requests: any[]): any | null {
  return (
    requests.find(
      (request) => portSubmissionOutcome(request.status) === "succeeded",
    ) ??
    requests.find(
      (request) => portSubmissionOutcome(request.status) === "pending",
    ) ??
    requests.find(
      (request) => portSubmissionOutcome(request.status) === "failed",
    ) ??
    null
  );
}

export function findPortByReference(
  requests: any[],
  phoneReference: string,
): any | null {
  return selectHighestConfidencePortMatch(
    requests.filter(
      (request) =>
        request.phoneNumber &&
        portSubmissionReference(String(request.phoneNumber)) === phoneReference,
    ),
  );
}

async function reconcilePortSubmissionFence(
  lineId: string,
  environment: string,
  requests: any[],
): Promise<{
  state: "none" | "unresolved" | "pending" | "succeeded" | "failed";
  request: any | null;
}> {
  let lockClient: any = null;
  const lockKey = portSubmissionLockKey(lineId, environment);
  let lockHeld = false;
  try {
    try {
      lockClient = await carrierLockPool.connect();
    } catch {
      return { state: "unresolved", request: null };
    }
    const lock = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) {
      return { state: "unresolved", request: null };
    }
    lockHeld = true;
    const fence = await readPortSubmissionFence(
      lineId,
      environment,
      lockClient,
    );
    if (!fence) return { state: "none", request: null };
    const matched = portRequestOutsideBaseline(
      requests,
      fence.phoneReference,
      fence.baselineRequests,
      fence.baselineKnown,
    );
    if (!matched) return { state: "unresolved", request: null };
    const state = portSubmissionOutcome(String(matched.status || ""));
    if (portSubmissionFenceCanClear(state)) {
      await clearOwnedPortSubmissionFence(
        lineId,
        environment,
        fence.fenceId,
        lockClient,
      );
    }
    return { state, request: matched };
  } catch {
    return { state: "unresolved", request: null };
  } finally {
    if (lockHeld) {
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey])
        .catch(() => undefined);
    }
    lockClient?.release();
  }
}

// Resolve a target subscriber by id OR email. The chat tools pass an email;
// the profile routes pass the user id from the URL.
export async function resolveTargetUser(idOrEmail: string): Promise<User | null> {
  const raw = (idOrEmail || "").trim();
  if (!raw) return null;
  if (raw.includes("@")) {
    const byEmail = await db.query.users.findFirst({
      where: (u, { eq: e }) => e(u.email, raw.toLowerCase()),
    });
    if (byEmail) return byEmail as User;
    // Fall back to a case-insensitive match if the stored email isn't lowercased.
    const all = await db.query.users.findMany();
    return (all.find((u) => (u.email || "").toLowerCase() === raw.toLowerCase()) as User) || null;
  }
  const byId = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, raw) });
  return (byId as User) || null;
}

// Record one agent-action event. Mirrors the insert in /api/agent-actions/track
// so KPIs are identical regardless of which entry point fired the action.
async function recordEvent(
  actionId: string,
  status: "succeeded" | "failed",
  actor: ActionActor,
  targetUserId: string | null,
  brandId: string | null,
  metadata: Record<string, unknown>,
): Promise<AgentActionEvent | null> {
  const occurredAt = new Date();
  let event: AgentActionEvent | null = null;
  try {
    const def = AGENT_ACTION_BY_ID[actionId];
    const [inserted] = await db.insert(agentActionEvents).values({
      actionId,
      category: def?.category || "end_user_support",
      actorUserId: actor.userId ?? null,
      targetUserId: targetUserId ?? null,
      brandId: brandId ?? null,
      status,
      metadata,
      createdAt: occurredAt,
    }).returning();
    if (inserted) event = { ...inserted, createdAt: inserted.createdAt ?? occurredAt };
  } catch (err) {
    console.error(`[agent-action] failed to record event ${actionId}/${status}:`, err);
  }

  // Role-aware notifications (Task #404): a successful line/eSIM/profile action
  // is an account change, so notify the affected SUBSCRIBER (targetUserId) —
  // never the acting agent/admin. This module is the single source of truth for
  // both the admin and the self-serve paths, so notifying here covers both.
  if (status === "succeeded" && targetUserId) {
    const note = ACCOUNT_ACTION_NOTIFICATIONS[actionId];
    if (note) {
      try {
        const { notifyUser } = await import("./notification-targeting");
        await notifyUser(targetUserId, {
          category: "account_line",
          title: note.title,
          message: note.message,
          icon: note.icon,
          metadata: { actionId, redirectUrl: "/me/plans" },
        });
      } catch (err) {
        console.error(`[agent-action] failed to notify user for ${actionId}:`, err);
      }
    }
  }
  return event;
}

// Friendly, plain-language account notifications for successful support actions.
// `notify.sms` is intentionally excluded — it is itself an outbound SMS, not an
// account change worth a separate bell notification.
const ACCOUNT_ACTION_NOTIFICATIONS: Record<string, { title: string; message: string; icon: string }> = {
  "esim.resend": {
    title: "eSIM details re-sent",
    message: "We've re-sent your eSIM activation details. Open your plan to scan the new QR code.",
    icon: "Smartphone",
  },
  "service.suspend": {
    title: "Service suspended",
    message: "Your line has been suspended. Contact support if this wasn't expected.",
    icon: "Smartphone",
  },
  "service.deactivate": {
    title: "Service deactivated",
    message: "Your line has been deactivated.",
    icon: "Smartphone",
  },
  "line.reactivate": {
    title: "Service reactivated",
    message: "Your line is active again.",
    icon: "Smartphone",
  },
  "line.activate": {
    title: "Line activated",
    message: "Your line has been activated.",
    icon: "Smartphone",
  },
  "sim.swap": {
    title: "SIM swapped",
    message: "Your line was moved to a new SIM.",
    icon: "Smartphone",
  },
  "number.change": {
    title: "Phone number changed",
    message: "Your phone number has been updated.",
    icon: "Smartphone",
  },
  "port.submit": {
    title: "Number transfer started",
    message: "We've started bringing your number over from your previous carrier.",
    icon: "Smartphone",
  },
  "subscriber.update": {
    title: "Account details updated",
    message: "Your account details were updated.",
    icon: "User",
  },
};

// Normalize an Dot failure into a short, human-readable reason.
function oxioFailMessage(err: unknown, fallback: string): string {
  if (err instanceof OxioError) {
    const upstream = err.message || "";
    if (err.status === 0) return `Could not reach Dot: ${upstream}`;
    if (err.status === 401 || err.status === 403)
      return "Dot rejected our credentials — check OXIO_KEY / OXIO_AUTH_TOKEN match this environment.";
    return `Dot rejected the request (${err.status}): ${upstream}`;
  }
  return err instanceof Error ? err.message : fallback;
}

// Persist the latest line state (from an Dot line response) onto both the
// oxio_lines row and the denormalized user fields, so the profile/home views
// reflect the change immediately.
async function persistLineState(user: User, line: OxioLineResponse, opts?: { country?: string; simType?: "eSIM" | "pSIM" }): Promise<void> {
  const details = extractLineDetails(line);
  const existing = await db.query.oxioLines.findFirst({
    where: (t, { eq: e }) => e(t.lineId, line.lineId),
  });
  // Task #728: fault containment is part of the SAME canonical UPDATE that
  // writes the credentials — a concurrent reader can never observe a stale
  // post-swap code without its sim_fault_reason. Notification (flagSimFault's
  // atomic sim_fault_at claim) runs after and cannot undo containment.
  const { faultSetForWrite, flagSimFault } = await import("./oxio-sim-fault");
  const faultSet = existing ? faultSetForWrite(existing, details) : {};
  const values = {
    phoneNumber: details.phoneNumber,
    iccid: details.iccid,
    activationUrl: details.activationUrl,
    activationCode: details.activationCode,
    qrCodeUrl: details.qrCodeUrl,
    status: line.status || null,
    planId: line.planId || null,
    rawPayload: line as unknown as Record<string, unknown>,
    updatedAt: new Date(),
    ...(opts?.simType ? { lastSimType: opts.simType } : {}),
    ...faultSet,
  };
  if (existing) {
    await db.update(oxioLinesTable).set(values).where(eq(oxioLinesTable.id, existing.id));
    if (typeof (faultSet as { simFaultReason?: unknown }).simFaultReason === "string") {
      // Containment already persisted above; this only claims the once-only
      // operator notification. Non-fatal by design.
      try {
        await flagSimFault(line.lineId, (faultSet as { simFaultReason: string }).simFaultReason, {
          userId: user.id,
          email: user.email,
        });
      } catch (err) {
        console.error(`[oxio-sim-fault] notify claim failed for line ${line.lineId}:`, err);
      }
    }
  }
  // Only mirror onto the user profile when this is the user's primary line.
  if (!user.oxioLineId || user.oxioLineId === line.lineId) {
    await db
      .update(usersTable)
      .set({
        oxioLineId: line.lineId,
        oxioPhoneNumber: details.phoneNumber,
        oxioIccid: details.iccid,
        oxioActivationUrl: details.activationUrl,
        oxioActivationCode: details.activationCode,
        oxioQrCodeUrl: details.qrCodeUrl,
        oxioLineStatus: line.status || null,
        ...(opts?.country ? { oxioLineCountry: opts.country } : {}),
        oxioLineUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(usersTable.id, user.id));
  }
}

// Just update the persisted line status (used after PUT /v2/lines/status, which
// returns the bulk lines list rather than a single canonical line object).
async function persistLineStatus(user: User, lineId: string, status: string): Promise<void> {
  await db
    .update(oxioLinesTable)
    .set({ status, updatedAt: new Date() })
    .where(eq(oxioLinesTable.lineId, lineId));
  if (!user.oxioLineId || user.oxioLineId === lineId) {
    await db
      .update(usersTable)
      .set({ oxioLineStatus: status, oxioLineUpdatedAt: new Date(), updatedAt: new Date() })
      .where(eq(usersTable.id, user.id));
  }
}

// Resolve the target line id for a user. Prefers the denormalized user.oxioLineId,
// falls back to the most recent oxio_lines row. When subscriptionId is provided and
// allowFallback is false, the resolver fails closed (returns null) if no line is
// linked to that subscription — never silently operates on the user's primary line.
async function resolveLineId(
  user: User,
  subscriptionId?: number | null,
  opts?: { allowFallback?: boolean },
): Promise<{ lineId: string | null; iccid: string | null }> {
  // If a subscription ID is provided, resolve the line linked to that subscription
  if (subscriptionId) {
    // Archived or other-environment rows are history — never operate on them.
    // Legacy NULL-env rows do not qualify either: live Dot operations must
    // only target lines explicitly tagged with the current environment.
    const { getOxioConfig: getCfgForResolve } = await import("./oxio-client");
    const resolveEnv = getCfgForResolve().environment;
    const subLine = await db.query.oxioLines.findFirst({
      where: (t, { eq: e, and: a, isNull: n }) =>
        a(
          e(t.userId, user.id),
          e(t.subscriptionId, subscriptionId),
          n(t.archivedAt),
          e(t.oxioEnvironment, resolveEnv),
        ),
      orderBy: (t, { desc }) => [desc(t.createdAt)],
    });
    if (subLine) return { lineId: subLine.lineId, iccid: subLine.iccid ?? null };
    // Fail closed: do not touch the user's primary line when a subscription was
    // explicitly targeted but the subscription has no linked line.
    if (opts?.allowFallback === false) {
      return { lineId: null, iccid: null };
    }
  }
  // Fallback to the user's primary line — env-gated (Task #655) so an
  // archived/stale-environment line is never operated on.
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const safeLine = await getEnvSafeUserLineFields(user);
  if (safeLine.lineId) return { lineId: safeLine.lineId, iccid: safeLine.iccid };
  // Legacy NULL-env rows do not qualify for live operations either.
  const { getOxioConfig } = await import("./oxio-client");
  const currentEnv = getOxioConfig().environment;
  const row = await db.query.oxioLines.findFirst({
    where: (t, { eq: e, and: a, isNull: n }) =>
      a(e(t.userId, user.id), n(t.archivedAt), e(t.oxioEnvironment, currentEnv)),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
  return { lineId: row?.lineId ?? null, iccid: row?.iccid ?? null };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

// Resend eSIM download — re-fetch the line's eSIM activation (LPA) and
// regenerate the QR/download. actionId: esim.resend
export async function resendEsim(user: User, actor: ActionActor): Promise<ActionResult> {
  const actionId = "esim.resend";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const { lineId } = await resolveLineId(user);
  if (!lineId) {
    const message = "This subscriber has no provisioned Dot line, so there is no eSIM to resend.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_line" });
    return { success: false, status: "failed", message };
  }
  try {
    // Task #728: never hand out credentials on a line flagged with a dead
    // activation code — fail closed BEFORE fetching/persisting/QR-ing, so a
    // resend can neither leak the dead code nor overwrite the fault evidence.
    const { db: sharedDb } = await import("@shared/db");
    const { oxioLines: linesTable } = await import("@shared/schema");
    const { sql: rawSql, eq: eqOp } = await import("drizzle-orm");
    const [faultRow] = await sharedDb
      .select({ faultReason: rawSql<string | null>`${linesTable.simFaultReason}` })
      .from(linesTable)
      .where(eqOp(linesTable.lineId, lineId))
      .limit(1);
    if (faultRow?.faultReason) {
      const message =
        `This line is flagged with a dead activation code — resending would deliver an eSIM that can never connect. ${faultRow.faultReason}`;
      await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, reason: "sim_credential_fault" });
      return { success: false, status: "failed", message, data: { lineId, simCredentialFault: true } };
    }
    const line = await getLine(lineId);
    await persistLineState(user, line);
    const details = extractLineDetails(line);
    const qrCodeDataUrl = await generateLpaQrDataUrl(details.activationUrl || details.activationCode || null);
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, { lineId, iccid: details.iccid });
    return {
      success: true,
      status: "succeeded",
      message: `Re-fetched the eSIM activation for line ${lineId}. The activation code and QR are ready to re-share.`,
      data: {
        lineId,
        phoneNumber: details.phoneNumber,
        iccid: details.iccid,
        activationCode: details.activationCode,
        activationUrl: details.activationUrl,
        qrCodeDataUrl,
      },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to resend the eSIM.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, error: message });
    return { success: false, status: "failed", message };
  }
}

const STATUS_ACTION: Record<string, { oxio: OxioLineStatus; verb: string }> = {
  "service.suspend": { oxio: "PAUSED", verb: "Suspended" },
  "service.deactivate": { oxio: "DEACTIVATED", verb: "Deactivated" },
  "line.reactivate": { oxio: "ACTIVATED", verb: "Reactivated" },
};

// Change a line's lifecycle status. actionId one of:
//   service.suspend (PAUSED), service.deactivate (DEACTIVATED), line.reactivate (ACTIVATED)
export async function changeServiceStatus(
  user: User,
  actionId: "service.suspend" | "service.deactivate" | "line.reactivate",
  actor: ActionActor,
): Promise<ActionResult> {
  const mapping = STATUS_ACTION[actionId];
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const { lineId } = await resolveLineId(user);
  if (!lineId) {
    const message = "This subscriber has no provisioned Dot line to update.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_line" });
    return { success: false, status: "failed", message };
  }
  try {
    await changeLineStatus(lineId, mapping.oxio);
    await persistLineStatus(user, lineId, mapping.oxio);
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, { lineId, status: mapping.oxio });
    return {
      success: true,
      status: "succeeded",
      message: `${mapping.verb} the line. Dot now reports status ${mapping.oxio}.`,
      data: { lineId, status: mapping.oxio },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to change the line status.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, status: mapping.oxio, error: message });
    return { success: false, status: "failed", message };
  }
}

// SIM swap. actionId: sim.swap
export async function simSwap(
  user: User,
  params: { newSimType: "PHYSICAL" | "EMBEDDED"; newIccid?: string; imei?: string; subscriptionId?: number | null },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "sim.swap";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const { lineId, iccid } = await resolveLineId(user, params.subscriptionId, { allowFallback: params.subscriptionId ? false : true });
  if (!lineId) {
    const message = "This subscriber has no provisioned Dot line, so there is no SIM to swap.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_line" });
    return { success: false, status: "failed", message };
  }
  if (!iccid) {
    const message = "We don't have the current ICCID for this line. Sync the line from Dot first, then retry.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, reason: "no_current_iccid" });
    return { success: false, status: "failed", message };
  }
  if (params.newSimType === "PHYSICAL" && !params.newIccid) {
    const message = "A new ICCID is required when swapping to a physical SIM.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, reason: "missing_new_iccid" });
    return { success: false, status: "failed", message };
  }
  // Task #728: snapshot the PRE-swap credentials so we can detect the
  // known-bad Dot behavior where the ICCID changes but the (single-use,
  // profile-bound) activation code does not — a dead QR that never connects.
  const prevRow = await db.query.oxioLines.findFirst({
    where: (t, { eq: e }) => e(t.lineId, lineId),
    columns: { iccid: true, activationCode: true, activationUrl: true },
  });
  const prevCreds = {
    iccid: prevRow?.iccid ?? iccid,
    activationCode: prevRow?.activationCode ?? null,
    activationUrl: prevRow?.activationUrl ?? null,
  };
  try {
    const line = await simSwapLine(lineId, {
      currentIccid: iccid,
      newSimType: params.newSimType,
      newIccid: params.newIccid,
      imei: params.imei,
    });
    const swapDetails = extractLineDetails(line);
    // Re-read the line so we persist the authoritative post-swap details.
    let fresh = line;
    try {
      fresh = await getLine(lineId);
    } catch {
      /* keep swap response if re-read fails */
    }
    // Task #728: the swap RESPONSE is the only artifact that may carry the
    // new profile's activation code. If the follow-up GET pairs the new ICCID
    // with the stale pre-swap code but the swap response carries usable
    // (non-stale) credentials, persist the swap response instead of blindly
    // overwriting it with the GET.
    const { isStaleActivationCode, isFreshCredential } = await import("./oxio-sim-fault");
    const freshDetails = extractLineDetails(fresh);
    let persisted = fresh;
    if (
      fresh !== line &&
      isStaleActivationCode(prevCreds, freshDetails) &&
      // The swap response counts as usable when it carries a genuinely NEW
      // credential (activation code OR LPA URL — either can be the source).
      isFreshCredential(prevCreds, swapDetails)
    ) {
      console.warn(
        `[oxio-sim-fault] line ${lineId}: follow-up GET returned the stale pre-swap activation code; persisting the swap response's credentials instead`,
      );
      persisted = line;
    }
    // persistLineState detects the fault against the pre-write DB snapshot and
    // persists containment (sim_fault_reason) IN the same canonical UPDATE that
    // writes the credentials; it also clears atomically on a PROVEN-new
    // credential and claims the once-only operator notification.
    await persistLineState(user, persisted, {
      simType: params.newSimType === "EMBEDDED" ? "eSIM" : "pSIM",
    });
    const details = extractLineDetails(persisted);
    const stale = isStaleActivationCode(prevCreds, details);
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
      lineId,
      simType: params.newSimType,
      newSimType: params.newSimType,
      newIccid: params.newIccid ?? null,
      // Task #728: keep the raw swap response — it is the only artifact that
      // could prove Dot returned (or failed to return) the new profile's
      // activation code. This route is in the sensitive-log filter, and
      // agent_action_events is staff-only.
      swapResponse: line as unknown as Record<string, unknown>,
      staleActivationCode: stale,
    });
    return {
      success: true,
      status: "succeeded",
      message: stale
        ? `Swapped the SIM on line ${lineId}, but Dot kept the OLD activation code for the new ICCID — the eSIM download is blocked and operators have been notified to escalate to OXIO.`
        : `Swapped the SIM on line ${lineId} to a ${params.newSimType} SIM.`,
      data: { lineId, iccid: details.iccid, newSimType: params.newSimType, staleActivationCode: stale },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to swap the SIM.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, error: message });
    return { success: false, status: "failed", message };
  }
}

// Number change — assign a new OXIO-issued number to the line. actionId: number.change
// PROD-773: may be staging-limited; surface the real outcome.
export async function numberChange(
  user: User,
  params: { phoneNumber?: string; preferredAreaCode?: string; subscriptionId?: number | null },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "number.change";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const { lineId } = await resolveLineId(user, params.subscriptionId, { allowFallback: params.subscriptionId ? false : true });
  if (!lineId) {
    const message = "This subscriber has no provisioned Dot line to assign a new number to.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_line" });
    return { success: false, status: "failed", message };
  }
  if (!params.phoneNumber && !params.preferredAreaCode) {
    const message = "Provide either an exact phone number (+1XXXXXXXXXX) or a 3-digit preferred area code.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, reason: "missing_input" });
    return { success: false, status: "failed", message };
  }
  try {
    const line = await changeLineNumber(lineId, params);
    let fresh = line;
    try {
      fresh = await getLine(lineId);
    } catch {
      /* keep edit response if re-read fails */
    }
    await persistLineState(user, fresh);
    const details = extractLineDetails(fresh);
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
      lineId,
      requested: params.phoneNumber || `areaCode:${params.preferredAreaCode}`,
      newNumber: details.phoneNumber,
    });
    return {
      success: true,
      status: "succeeded",
      message: `Requested a new Dot number for line ${lineId}${details.phoneNumber ? ` — now ${details.phoneNumber}` : ""}.`,
      data: { lineId, phoneNumber: details.phoneNumber },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to change the number.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, error: message });
    return { success: false, status: "failed", message };
  }
}

// Port-in — transfer a number the subscriber owns at another carrier onto the
// line. actionId: port.submit. Porting is asynchronous; surface the real status.
export async function portIn(
  user: User,
  params: {
    phoneNumber: string;
    pin: string;
    accountNumber?: string;
    submissionOwner?: string;
    attemptReference?: string;
    allowTerminalRetry?: boolean;
  },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "port.submit";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const { lineId } = await resolveLineId(user);
  if (!lineId) {
    const message = "This subscriber has no provisioned Dot line to port a number onto.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_line" });
    return { success: false, status: "failed", message };
  }
  if (!params.phoneNumber || !params.pin) {
    const message = "Port-in needs both the phone number to bring over and the carrier PIN.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, reason: "missing_input" });
    return { success: false, status: "failed", message };
  }
  const environment = getOxioConfig().environment;
  const requestedReference = portSubmissionReference(params.phoneNumber);
  const requestedAttemptReference = portAttemptReference(
    params.phoneNumber,
    params.attemptReference,
  );
  const canRetryTerminalFailure =
    params.allowTerminalRetry === true && Boolean(params.attemptReference);
  const resultFromExisting = async (
    match: any,
    reconciledExisting: boolean,
  ): Promise<ActionResult> => {
    const portingStatus = String(match?.status || "PORTING_REQUESTED");
    const carrierOutcome = portSubmissionOutcome(portingStatus);
    const success = carrierOutcome !== "failed";
    const submissionDisposition =
      carrierOutcome === "failed"
        ? "terminal_failed"
        : carrierOutcome === "succeeded"
          ? "reconciled_succeeded"
          : "reconciled_pending";
    await recordEvent(actionId, success ? "succeeded" : "failed", actor, user.id, brandId, {
      lineId,
      phoneNumber: params.phoneNumber,
      portingStatus,
      reconciledExisting,
    });
    return {
      success,
      status: success ? "succeeded" : "failed",
      message: success
        ? `A matching port-in for ${params.phoneNumber} already exists on line ${lineId}. Current porting status: ${portingStatus}. No additional port was submitted.`
        : `The matching port attempt for ${params.phoneNumber} ended with carrier status ${portingStatus}. Correct the transfer details and start a new attempt.`,
      data: {
        lineId,
        phoneNumber: params.phoneNumber,
        portingStatus,
        reconciledExisting,
        submissionDisposition,
      },
    };
  };
  const unresolved = async (
    message: string,
    submissionDisposition:
      | "uncertain"
      | "not_submitted_retryable"
      | "definitive_rejection" = "uncertain",
  ): Promise<ActionResult> => {
    await recordEvent(actionId, "failed", actor, user.id, brandId, {
      lineId,
      phoneNumber: params.phoneNumber,
      reason: "port_submission_unresolved",
    });
    return {
      success: false,
      status: "failed",
      message,
      data: {
        lineId,
        reconcileRequired: submissionDisposition === "uncertain",
        submissionDisposition,
      },
    };
  };

  let lockClient: any = null;
  try {
    lockClient = await carrierLockPool.connect();
  } catch {
    return unresolved(
      "Port submission capacity is temporarily busy. No carrier request was submitted; re-enter the transfer credentials to retry.",
      "not_submitted_retryable",
    );
  }
  const lockKey = portSubmissionLockKey(lineId, environment);
  let lockHeld = false;
  try {
    const lock = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) {
      return unresolved(
        "Another port operation is already checking or submitting this line. No additional port was submitted.",
        "not_submitted_retryable",
      );
    }
    lockHeld = true;

    let existingFence: PortSubmissionFence | null = null;
    let liveRequests: any[] = [];
    try {
      existingFence = await readPortSubmissionFence(
        lineId,
        environment,
        lockClient,
      );
      const live = await getPortingRequests(lineId);
      liveRequests = live.portingRequests || [];
    } catch {
      return unresolved(
        existingFence
          ? "A prior port submission is unresolved and carrier status could not be read. No additional port was submitted."
          : "Carrier port status could not be checked, so no port was submitted.",
        portPreflightFailureDisposition(Boolean(existingFence)),
      );
    }

    if (existingFence) {
      const fencedMatch = portRequestOutsideBaseline(
        liveRequests,
        existingFence.phoneReference,
        existingFence.baselineRequests,
        existingFence.baselineKnown,
      );
      if (!fencedMatch) {
        return unresolved(
          "A prior port submission is not visible from the carrier yet. No additional port was submitted.",
        );
      }
      const fencedOutcome = portSubmissionOutcome(fencedMatch.status);
      if (portSubmissionFenceCanClear(fencedOutcome)) {
        await clearOwnedPortSubmissionFence(
          lineId,
          environment,
          existingFence.fenceId,
          lockClient,
        );
      }
      if (
        terminalPortFenceCanRetry({
          carrierOutcome: fencedOutcome,
          allowTerminalRetry: canRetryTerminalFailure,
          existingAttemptReference: existingFence.attemptReference,
          requestedAttemptReference,
        })
      ) {
        await clearOwnedPortSubmissionFence(
          lineId,
          environment,
          existingFence.fenceId,
          lockClient,
        );
        existingFence = null;
      } else if (existingFence.phoneReference === requestedReference) {
        return resultFromExisting(fencedMatch, true);
      } else {
        return unresolved(
          fencedOutcome === "failed"
            ? "A previous failed port attempt must be retried with a new attempt reference."
            : "A previous port submission was reconciled. Submit any different number as a new request after refreshing status.",
          fencedOutcome === "failed"
            ? "not_submitted_retryable"
            : "uncertain",
        );
      }
    }

    const requestedMatch = findPortByReference(
      liveRequests,
      requestedReference,
    );
    if (
      requestedMatch &&
      !(
        portSubmissionOutcome(requestedMatch.status) === "failed" &&
        canRetryTerminalFailure
      )
    ) {
      return resultFromExisting(requestedMatch, true);
    }
    const otherPending = liveRequests.find(
      (request) => portSubmissionOutcome(request.status) === "pending",
    );
    if (otherPending) {
      return unresolved(
        "Another port-in is already pending on this line. No additional port was submitted.",
      );
    }

    const baselineRequests = snapshotPortRequests(liveRequests);
    const fenceId = await claimPortSubmissionFence(
      {
        lineId,
        environment,
        phoneReference: requestedReference,
        attemptReference: requestedAttemptReference,
        baselineRequests,
        submissionOwner: params.submissionOwner ?? actor.userId,
      },
      lockClient,
    );
    if (!fenceId) {
      return unresolved(
        "Another port submission acquired the carrier fence. No additional port was submitted.",
      );
    }

    let submitted: any = null;
    try {
      submitted = await portInNumber({
        lineId,
        phoneNumber: params.phoneNumber,
        pin: params.pin,
        accountNumber: params.accountNumber,
      });
    } catch (err) {
      try {
        const recheck = await getPortingRequests(lineId);
        const recovered = portRequestOutsideBaseline(
          recheck.portingRequests || [],
          requestedReference,
          baselineRequests,
          true,
        );
        if (recovered) {
          if (
            portSubmissionFenceCanClear(
              portSubmissionOutcome(recovered.status),
            )
          ) {
            await clearOwnedPortSubmissionFence(
              lineId,
              environment,
              fenceId,
              lockClient,
            );
          }
          return resultFromExisting(recovered, true);
        }
      } catch {
        // Keep the durable fence when confirmation cannot be read.
      }
      const postFailureDisposition = portPostFailureDisposition(
        err instanceof OxioError ? err.status : undefined,
      );
      if (postFailureDisposition === "definitive_rejection") {
        await clearOwnedPortSubmissionFence(
          lineId,
          environment,
          fenceId,
          lockClient,
        );
        const message = oxioFailMessage(err, "The carrier rejected the port-in.");
        await recordEvent(actionId, "failed", actor, user.id, brandId, {
          lineId,
          phoneNumber: params.phoneNumber,
          error: message,
        });
        return {
          success: false,
          status: "failed",
          message,
          data: {
            lineId,
            reconcileRequired: false,
            submissionDisposition: postFailureDisposition,
          },
        };
      }
      return unresolved(
        "The port-in request has an uncertain carrier outcome. No additional port will be submitted until carrier status is reconciled.",
      );
    }

    let portingStatus: string | null =
      (submitted?.status as string | undefined) || null;
    let recoveredMatch: any = null;
    try {
      const recheck = await getPortingRequests(lineId);
      recoveredMatch = portRequestOutsideBaseline(
        recheck.portingRequests || [],
        requestedReference,
        baselineRequests,
        true,
      );
      if (recoveredMatch?.status) portingStatus = String(recoveredMatch.status);
    } catch {
      // A successful POST with a failed confirmation read stays fenced.
    }
    if (!submitted && !recoveredMatch) {
      return unresolved(
        "The carrier returned no port record for the submitted request. The outcome is uncertain and no additional port will be submitted.",
      );
    }
    const finalCarrierOutcome = portSubmissionOutcome(portingStatus);
    if (portSubmissionFenceCanClear(finalCarrierOutcome)) {
      await clearOwnedPortSubmissionFence(
        lineId,
        environment,
        fenceId,
        lockClient,
      );
    }
    if (finalCarrierOutcome === "failed") {
      const message = `The carrier rejected the port attempt with status ${portingStatus}. Correct the transfer details and start a new attempt.`;
      await recordEvent(actionId, "failed", actor, user.id, brandId, {
        lineId,
        phoneNumber: params.phoneNumber,
        portingStatus,
      });
      return {
        success: false,
        status: "failed",
        message,
        data: {
          lineId,
          phoneNumber: params.phoneNumber,
          portingStatus,
          reconcileRequired: false,
          submissionDisposition: "terminal_failed",
        },
      };
    }
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
      lineId,
      phoneNumber: params.phoneNumber,
      portingStatus,
    });
    return {
      success: true,
      status: "succeeded",
      message: `Submitted a port-in for ${params.phoneNumber} on line ${lineId}. Current porting status: ${portingStatus || "PORTING_REQUESTED"}. Porting is asynchronous and depends on the losing carrier.`,
      data: {
        lineId,
        phoneNumber: params.phoneNumber,
        portingStatus,
        submissionDisposition:
          finalCarrierOutcome === "succeeded"
            ? "submitted_succeeded"
            : "submitted_pending",
      },
    };
  } finally {
    if (lockHeld) {
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey])
        .catch(() => undefined);
    }
    lockClient?.release();
  }
}

// Add / update subscriber profile — edit the Dot end-user record. actionId: subscriber.update
export async function updateSubscriberProfile(
  user: User,
  params: {
    firstName?: string;
    lastName?: string;
    email?: string;
    contactPhoneNumber?: string;
    address1?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "subscriber.update";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  if (!user.oxioEndUserId) {
    const message = "This subscriber has no Dot end-user record yet. Provision one before editing the profile.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_end_user" });
    return { success: false, status: "failed", message };
  }
  const update: Parameters<typeof updateEndUser>[1] = {};
  if (params.firstName !== undefined) update.firstName = params.firstName;
  if (params.lastName !== undefined) update.lastName = params.lastName;
  if (params.email !== undefined) update.email = params.email;
  if (params.contactPhoneNumber) {
    const digits = params.contactPhoneNumber.replace(/[^\d+]/g, "");
    update.contactPhoneNumber = { countryCode: "1", phoneNumber: digits.startsWith("+") ? digits : `+${digits}` };
  }
  if (params.address1 || params.city || params.state || params.postalCode || params.country) {
    update.primaryAddress = {
      address1: params.address1,
      city: params.city,
      state: params.state,
      postalCode: params.postalCode,
      country: params.country,
    };
  }
  if (Object.keys(update).length === 0) {
    const message = "No profile fields were provided to update.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_fields" });
    return { success: false, status: "failed", message };
  }
  try {
    await updateEndUser(user.oxioEndUserId, update);
    // Mirror name/email onto our user record so the two stay consistent.
    const localUpdate: Record<string, unknown> = { updatedAt: new Date() };
    if (params.email) localUpdate.email = params.email.toLowerCase();
    if (params.firstName || params.lastName) {
      const { firstName, lastName } = deriveFirstLastName({
        firstName: params.firstName ?? user.firstName,
        lastName: params.lastName ?? user.lastName,
        name: user.name,
        email: params.email || user.email || "user@example.com",
      });
      localUpdate.firstName = firstName;
      localUpdate.lastName = lastName;
    }
    if (Object.keys(localUpdate).length > 1) {
      await db.update(usersTable).set(localUpdate).where(eq(usersTable.id, user.id));
    }
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
      endUserId: user.oxioEndUserId,
      fields: Object.keys(update),
    });
    return {
      success: true,
      status: "succeeded",
      message: `Updated the Dot subscriber profile (${Object.keys(update).join(", ")}).`,
      data: { endUserId: user.oxioEndUserId, fields: Object.keys(update) },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to update the subscriber profile.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { endUserId: user.oxioEndUserId, error: message });
    return { success: false, status: "failed", message };
  }
}

// Send SMS notification via OXIO. actionId: notify.sms
export async function sendSms(
  user: User,
  params: { body: string; category?: "SYSTEM" | "PROMOTIONAL" },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "notify.sms";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const body = (params.body || "").trim();
  if (!body || body.length > 500) {
    const message = "SMS body must be between 1 and 500 characters.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "invalid_body" });
    return { success: false, status: "failed", message };
  }
  const { lineId } = await resolveLineId(user);
  // Task #655: env-gated — never SMS an archived/stale-environment number.
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const phoneNumber = (await getEnvSafeUserLineFields(user)).phoneNumber;
  if (!lineId && !phoneNumber) {
    const message = "This subscriber has no active Dot line or number to receive an SMS.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "no_target" });
    return { success: false, status: "failed", message };
  }
  try {
    const result = await sendSmsMessage({
      lineId: lineId || undefined,
      phoneNumber: lineId ? undefined : phoneNumber || undefined,
      body,
      category: params.category || "SYSTEM",
    });
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
      lineId,
      messageId: (result?.messageId as string) || null,
      category: params.category || "SYSTEM",
    });
    return {
      success: true,
      status: "succeeded",
      message: `Sent the SMS to the subscriber${result?.messageId ? ` (message ${result.messageId})` : ""}.`,
      data: { lineId, messageId: result?.messageId ?? null },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to send the SMS.");
    await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, error: message });
    return { success: false, status: "failed", message };
  }
}

// Task #704 — resolve the user's ACTIVE line for greeting delivery. Unlike the
// generic resolveLineId fallback (which takes the newest current-env line of
// any status), this only returns a current-environment, non-archived line
// whose status is ACTIVATED/ACTIVE — matching the first-attach KPI predicate —
// so a greeting is never SMS'd at a pending/suspended/deactivated newer line.
export async function resolveActiveLineForGreeting(
  userId: string,
): Promise<{ lineId: string | null; phoneNumber: string | null }> {
  const { getOxioConfig } = await import("./oxio-client");
  const currentEnv = getOxioConfig().environment;
  const rows = await db.query.oxioLines.findMany({
    where: (t, { eq: e, and: a, isNull: n }) =>
      a(e(t.userId, userId), n(t.archivedAt), e(t.oxioEnvironment, currentEnv)),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
  const active = rows.find((r) => ["ACTIVATED", "ACTIVE"].includes((r.status || "").toUpperCase()));
  return { lineId: active?.lineId ?? null, phoneNumber: active?.phoneNumber ?? null };
}

// Task #704 — Send a first-day greeting to a newly attached subscriber.
// actionId: greeting.send. Prefers a real Dot SMS to the user's ACTIVE line
// (resolved via resolveActiveLineForGreeting above); when no active line
// exists (or the SMS send fails) it falls back to a personal in-app
// notification so the greeting is never silently dropped.
export async function sendGreeting(
  user: User,
  params: { body: string },
  actor: ActionActor,
): Promise<ActionResult> {
  const actionId = "greeting.send";
  const brandId = (user as { oxioBrandId?: string }).oxioBrandId ?? null;
  const body = (params.body || "").trim();
  if (!body || body.length > 500) {
    const message = "Greeting message must be between 1 and 500 characters.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { reason: "invalid_body" });
    return { success: false, status: "failed", message };
  }

  // Only an explicitly ACTIVE current-environment line qualifies for SMS
  // delivery; anything else (pending/suspended/deactivated/stale) → in-app.
  const { lineId, phoneNumber } = await resolveActiveLineForGreeting(user.id);

  const notifyInApp = async () => {
    const { notifyUser } = await import("./notification-targeting");
    await notifyUser(user.id, {
      category: "account_line",
      title: "Welcome to the network!",
      message: body,
      icon: "Smartphone",
      metadata: { actionId, redirectUrl: "/home" },
    });
  };

  if (lineId || phoneNumber) {
    try {
      const result = await sendSmsMessage({
        lineId: lineId || undefined,
        phoneNumber: lineId ? undefined : phoneNumber || undefined,
        body,
        category: "SYSTEM",
      });
      await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
        channel: "sms",
        lineId,
        messageId: (result?.messageId as string) || null,
      });
      return {
        success: true,
        status: "succeeded",
        message: `Greeting sent via SMS to the subscriber's line${result?.messageId ? ` (message ${result.messageId})` : ""}.`,
        data: { channel: "sms", lineId, messageId: result?.messageId ?? null },
      };
    } catch (err) {
      // Dot refused the SMS — deliver in-app instead so the greeting lands.
      const smsError = oxioFailMessage(err, "SMS send failed.");
      try {
        await notifyInApp();
        await recordEvent(actionId, "succeeded", actor, user.id, brandId, {
          channel: "in_app",
          lineId,
          smsError,
        });
        return {
          success: true,
          status: "succeeded",
          message: `Dot SMS failed (${smsError}) — delivered the greeting as an in-app notification instead.`,
          data: { channel: "in_app", lineId, smsError },
        };
      } catch (notifyErr) {
        const message = `SMS failed (${smsError}) and the in-app fallback also failed.`;
        await recordEvent(actionId, "failed", actor, user.id, brandId, { lineId, error: message });
        return { success: false, status: "failed", message };
      }
    }
  }

  // No active line — in-app notification fallback.
  try {
    await notifyInApp();
    await recordEvent(actionId, "succeeded", actor, user.id, brandId, { channel: "in_app", reason: "no_line" });
    return {
      success: true,
      status: "succeeded",
      message: "No active line — delivered the greeting as an in-app notification.",
      data: { channel: "in_app" },
    };
  } catch (err) {
    const message = "Failed to deliver the greeting notification.";
    await recordEvent(actionId, "failed", actor, user.id, brandId, { error: String((err as Error)?.message || err) });
    return { success: false, status: "failed", message };
  }
}

// ---------------------------------------------------------------------------
// Read-only self-serve helpers
//
// These back the subscriber portal's safe self-serve subset (Task #364). They
// reuse the same Dot client + persistence helpers above so there is still a
// single source of truth; they never mutate Dot state and are scoped by the
// caller to the requesting user only.
// ---------------------------------------------------------------------------

// View the live port-in status for the subscriber's line. Read-only — no Dot
// mutation and no agent_action_events row (viewing is not a tracked action).
export async function getPortInStatus(user: User): Promise<ActionResult> {
  const { lineId } = await resolveLineId(user);
  if (!lineId) {
    return {
      success: true,
      status: "succeeded",
      message: "You don't have a provisioned line yet, so there are no port-in requests.",
      data: { lineId: null, portingRequests: [] },
    };
  }
  try {
    const requests = await getPortingRequests(lineId);
    const rawRequests = requests.portingRequests || [];
    const portSubmissionReconciliation =
      await reconcilePortSubmissionFence(
        lineId,
        getOxioConfig().environment,
        rawRequests,
      );
    const portingRequests = rawRequests.map((r) => ({
      portingRequestId: r.portingRequestId ?? null,
      status: r.status ?? null,
      phoneNumber: r.phoneNumber ?? null,
      type: r.type ?? null,
    }));
    const safePortSubmissionReconciliation = {
      state: portSubmissionReconciliation.state,
      request: portSubmissionReconciliation.request
        ? {
            portingRequestId:
              portSubmissionReconciliation.request.portingRequestId ?? null,
            status: portSubmissionReconciliation.request.status ?? null,
            phoneNumber:
              portSubmissionReconciliation.request.phoneNumber ?? null,
            type: portSubmissionReconciliation.request.type ?? null,
          }
        : null,
    };
    return {
      success: true,
      status: "succeeded",
      message: portingRequests.length
        ? `Found ${portingRequests.length} port-in request(s) for your line.`
        : "No port-in requests are in progress for your line.",
      data: {
        lineId,
        portingRequests,
        portSubmissionReconciliation: safePortSubmissionReconciliation,
      },
    };
  } catch (err) {
    const message = oxioFailMessage(err, "Failed to fetch your port-in status.");
    return { success: false, status: "failed", message };
  }
}

// View the subscriber's own eSIM & number history — the agent_action_events that
// targeted this user, limited to the end-user-support actions that affect their
// line (eSIM, number, port, SIM, service status). Read-only; returns a safe,
// user-facing projection (no internal error strings or actor identities).
export async function getOwnActionHistory(
  user: User,
  opts?: { limit?: number },
): Promise<ActionResult> {
  const limit = Math.min(Math.max(opts?.limit ?? 25, 1), 100);
  // Actions worth surfacing to the subscriber about their own line.
  const VISIBLE = new Set([
    "esim.resend",
    "number.change",
    "port.submit",
    "sim.swap",
    "line.activate",
    "line.reactivate",
    "service.suspend",
    "service.deactivate",
  ]);
  try {
    const rows = await db.query.agentActionEvents.findMany({
      where: (t, { eq: e }) => e(t.targetUserId, user.id),
      orderBy: (t, { desc }) => [desc(t.createdAt)],
      limit: 200,
    });
    const actionEvents = rows
      .filter((r) => VISIBLE.has(r.actionId))
      .map((r) => {
        const def = AGENT_ACTION_BY_ID[r.actionId];
        const meta = (r.metadata || {}) as Record<string, unknown>;
        return {
          actionId: r.actionId,
          label: def?.label || r.actionId,
          status: r.status,
          createdAt: r.createdAt,
          // Only safe, user-facing metadata fields — never error/actor details.
          phoneNumber: (meta.newNumber as string) || (meta.phoneNumber as string) || null,
          iccid: (meta.iccid as string) || null,
          portingStatus: (meta.portingStatus as string) || null,
        };
      });
    // Task #655: surface archived (stale-environment) line credentials so the
    // old number/ICCID stay queryable history after an environment switch.
    // archived_at read via ::text cast — neon-http parses timestamps as null.
    const { oxioLines } = await import("@shared/schema");
    const { eq: eqOp, sql: sqlOp, isNotNull: isNotNullOp, and: andOp, desc: descOp } = await import("drizzle-orm");
    const archivedRows = await db
      .select({
        phoneNumber: oxioLines.phoneNumber,
        iccid: oxioLines.iccid,
        archivedAtText: sqlOp<string | null>`${oxioLines.archivedAt}::text`,
      })
      .from(oxioLines)
      .where(andOp(eqOp(oxioLines.userId, user.id), isNotNullOp(oxioLines.archivedAt)))
      .orderBy(descOp(oxioLines.archivedAt))
      .limit(20);
    const archivedEvents = archivedRows.map((r) => ({
      actionId: "line.archived",
      label: "Previous line archived (environment change)",
      status: "succeeded",
      createdAt: (r.archivedAtText ? new Date(r.archivedAtText.replace(" ", "T") + "Z") : new Date()) as Date | null,
      // Archived credentials are masked in history: enough to recognize the
      // old line (last 4) without disclosing the full stale identifiers.
      phoneNumber: r.phoneNumber ? `•••${String(r.phoneNumber).slice(-4)}` : null,
      iccid: r.iccid ? `•••${String(r.iccid).slice(-4)}` : null,
      portingStatus: null as string | null,
    }));
    const events = [...actionEvents, ...archivedEvents]
      .sort((a, b) => new Date(b.createdAt as any).getTime() - new Date(a.createdAt as any).getTime())
      .slice(0, limit);
    return {
      success: true,
      status: "succeeded",
      message: `Loaded ${events.length} recent line activity event(s).`,
      data: { events },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load your line history.";
    return { success: false, status: "failed", message };
  }
}

// Record a line-activation event (success or failure). The activation itself is
// performed by the existing /api/admin/oxio-lines route; this just adds the KPI
// event so line.activate reflects real outcomes.
export async function recordLineActivate(
  outcome: "succeeded" | "failed",
  actor: ActionActor,
  targetUserId: string | null,
  brandId: string | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  await recordEvent("line.activate", outcome, actor, targetUserId, brandId, metadata);
}
