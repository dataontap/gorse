// Task #659 — single source of truth for Dot line activation ("new number").
//
// Extracted verbatim from the POST /api/admin/oxio-lines handler so that three
// entry points share the exact same guards and behavior:
//   * POST /api/admin/oxio-lines            (admin UI, unchanged behavior)
//   * POST /api/admin/users/:userId/oxio/activate-line (staff on behalf)
//   * POST /api/v1/me/oxio/activate-line    (subscriber self-service)
//
// Guards enforced here (identical for every caller):
//   - target user must have an oxioEndUserId
//   - a non-archived line tagged with the CURRENT Dot environment blocks
//     creation (409) unless force=true (admin-only)
//   - environment gating fails closed (stale-env stored ids are rebound first)
//
// Every activation records the performing actor (self or staff) in both the
// user activity log and the line.activate agent_action_event, with the
// subscriber as target.

import type { Request } from "express";
import crypto from "crypto";
import QRCode from "qrcode";
import { db, sessionPool } from "@shared/db";
import { getDatabaseUrl } from "@shared/database-url";
import { and, eq, isNull } from "drizzle-orm";
import {
  carrierPostFailureDisposition,
  carrierPostStatusIsDefinitiveRejection,
} from "./carrier-submission-safety";

export interface ProvisionActor {
  actorUserId: string | null;
  req?: Request;
}

export type ProvisionResult =
  | { ok: true; status: 201; body: Record<string, unknown> }
  | { ok: false; status: number; body: Record<string, unknown> };

function fail(status: number, body: Record<string, unknown>): ProvisionResult {
  return { ok: false, status, body };
}

type LineSubmissionFence = {
  fenceId: string;
  baselineLineIds: string[];
  baselineKnown: boolean;
  forceRequested: boolean;
};

export function recoveredLineOutsideBaseline(
  baselineLineIds: string[],
  observedLineIds: string[],
): string | null {
  return (
    observedLineIds.find((lineId) => !baselineLineIds.includes(lineId)) ?? null
  );
}

export function canRetryCreateAfterEndUserRebind(
  reason: string,
  upstreamStatus: number,
): boolean {
  return (
    reason === "end_user" &&
    carrierPostStatusIsDefinitiveRejection(upstreamStatus)
  );
}

export function emptyCreateLineResponseIsUncertain(line: unknown): boolean {
  return !line;
}

async function readLineSubmissionFence(
  userId: string,
  environment: string,
): Promise<LineSubmissionFence | null> {
  const result = await sessionPool.query(
    `SELECT fence_id::text AS fence_id,
            baseline_line_ids,
            baseline_known,
            force_requested
       FROM oxio_line_submission_fences
      WHERE target_user_id=$1 AND oxio_environment=$2
      LIMIT 1`,
    [userId, environment],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    fenceId: row.fence_id,
    baselineLineIds: Array.isArray(row.baseline_line_ids)
      ? row.baseline_line_ids.map(String)
      : [],
    baselineKnown: row.baseline_known === true,
    forceRequested: row.force_requested === true,
  };
}

async function claimLineSubmissionFence(params: {
  userId: string;
  environment: string;
  countryCode: string;
  preferredAreaCode?: string;
  baselineLineIds: string[];
  forceRequested: boolean;
}): Promise<string | null> {
  const result = await sessionPool.query(
    `INSERT INTO oxio_line_submission_fences
      (target_user_id,oxio_environment,country_code,preferred_area_code,
       baseline_line_ids,baseline_known,force_requested,updated_at)
     VALUES($1,$2,$3,$4,$5::jsonb,true,$6,now())
     ON CONFLICT (target_user_id,oxio_environment) DO NOTHING
     RETURNING fence_id::text AS fence_id`,
    [
      params.userId,
      params.environment,
      params.countryCode,
      params.preferredAreaCode ?? null,
      JSON.stringify(params.baselineLineIds),
      params.forceRequested,
    ],
  );
  return result.rows[0]?.fence_id ?? null;
}

async function clearOwnedLineSubmissionFence(
  userId: string,
  environment: string,
  fenceId: string,
): Promise<boolean> {
  const result = await sessionPool.query(
    `DELETE FROM oxio_line_submission_fences
      WHERE target_user_id=$1
        AND oxio_environment=$2
        AND fence_id=$3::uuid
      RETURNING target_user_id`,
    [userId, environment, fenceId],
  );
  return result.rowCount === 1;
}

export async function clearLineSubmissionFenceIfRecovered(
  userId: string,
  environment: string,
  observedLineIds: string[],
): Promise<boolean> {
  if (observedLineIds.length === 0) return false;
  const result = await sessionPool.query(
    `DELETE FROM oxio_line_submission_fences AS f
      WHERE f.target_user_id=$1
        AND f.oxio_environment=$2
        AND f.baseline_known=true
        AND EXISTS (
          SELECT 1
            FROM jsonb_array_elements_text($3::jsonb) AS observed(line_id)
           WHERE NOT (f.baseline_line_ids ? observed.line_id)
        )
      RETURNING f.target_user_id`,
    [userId, environment, JSON.stringify(observedLineIds)],
  );
  return result.rowCount === 1;
}

/**
 * Per-user serialization for line provisioning (Task #731 review).
 *
 * The single-line guard below is a read-before-create: without a lock, two
 * concurrent requests (double-tap, parallel accepts of the promoted offer,
 * or two app instances) can BOTH pass the "no existing line" check and BOTH
 * issue the chargeable carrier createLine call — there is no per-user
 * uniqueness constraint on oxio_lines to stop the second insert. So the
 * whole check→create→insert sequence runs under:
 *   - an in-process per-user promise chain (same instance), plus
 *   - a durable Postgres session advisory lock (cross-instance), held on a
 *     dedicated node-postgres connection (the neon-http Drizzle client is
 *     stateless and cannot hold session locks).
 * Fail closed: if the cross-instance lock cannot be acquired, the
 * non-idempotent carrier call is NOT attempted (503, retryable).
 */
const PROVISION_LOCK_NAMESPACE = 731;
const userProvisionChains = new Map<string, Promise<unknown>>();
let provisionLockPool: import("pg").Pool | null | undefined;

async function getProvisionLockPool(): Promise<import("pg").Pool | null> {
  if (provisionLockPool !== undefined) return provisionLockPool;
  try {
    const { default: pg } = await import("pg");
    const url = getDatabaseUrl();
    provisionLockPool = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000 });
    provisionLockPool.on("error", (err) =>
      console.error("[oxio-line-provisioning] lock pool error:", err.message),
    );
  } catch (err) {
    console.warn(
      `[oxio-line-provisioning] advisory-lock pool unavailable (${(err as Error).message})`,
    );
    provisionLockPool = null;
  }
  return provisionLockPool;
}

async function withUserProvisionLock(
  userId: string,
  fn: () => Promise<ProvisionResult>,
): Promise<ProvisionResult> {
  const locked = async (): Promise<ProvisionResult> => {
    const pool = await getProvisionLockPool();
    if (!pool) {
      return fail(503, {
        error: "Line provisioning is temporarily unavailable (lock service unreachable). Please retry.",
        message: "Line provisioning is temporarily unavailable (lock service unreachable). Please retry.",
        reason: "provision_lock_unavailable",
      });
    }
    let client: import("pg").PoolClient;
    try {
      client = await pool.connect();
    } catch (err) {
      return fail(503, {
        error: `Line provisioning is temporarily unavailable (${(err as Error).message}). Please retry.`,
        message: "Line provisioning is temporarily unavailable. Please retry.",
        reason: "provision_lock_unavailable",
      });
    }
    try {
      await client.query("SELECT pg_advisory_lock($1, hashtext($2))", [PROVISION_LOCK_NAMESPACE, userId]);
      try {
        return await fn();
      } finally {
        await client
          .query("SELECT pg_advisory_unlock($1, hashtext($2))", [PROVISION_LOCK_NAMESPACE, userId])
          .catch(() => undefined);
      }
    } finally {
      client.release();
    }
  };
  const prev = userProvisionChains.get(userId) ?? Promise.resolve();
  const run = prev.then(locked, locked);
  const settled = run.then(() => undefined, () => undefined);
  userProvisionChains.set(userId, settled);
  try {
    return await run;
  } finally {
    if (userProvisionChains.get(userId) === settled) userProvisionChains.delete(userId);
  }
}

export async function provisionOxioLine(params: {
  userId: string;
  countryCode: string;
  preferredAreaCode?: string;
  force?: boolean;
  brandId?: string;
  subscriptionId?: number | null;
  expectedEndUserId?: string;
  actor: ProvisionActor;
}): Promise<ProvisionResult> {
  // Serialized per user: the canonical existing-line predicate is re-checked
  // INSIDE the lock, immediately before the carrier call.
  return withUserProvisionLock(params.userId, () => doProvisionOxioLine(params));
}

async function doProvisionOxioLine(params: {
  userId: string;
  countryCode: string;
  preferredAreaCode?: string;
  force?: boolean;
  brandId?: string;
  subscriptionId?: number | null;
  expectedEndUserId?: string;
  actor: ProvisionActor;
}): Promise<ProvisionResult> {
  const { oxioLines, users: usersTable } = await import("@shared/schema");
  const {
    createLine,
    resolveOxioBrandId,
    OxioError,
    diagnoseCreateLineError,
    extractLineDetails,
    getOxioConfig,
    generateLpaQrDataUrl,
  } = await import("./oxio-client");
  const { storage } = await import("./storage");
  const actor = params.actor;
  const req = actor.req;

  const user = await db.query.users.findFirst({ where: (users, { eq: e }) => e(users.id, params.userId) });
  if (!user) return fail(404, { error: "User not found", message: "User not found" });
  if (params.expectedEndUserId && user.oxioEndUserId !== params.expectedEndUserId) return fail(409,{reason:"identity_changed"});
  if (!user.oxioEndUserId) {
    return fail(400, {
      error: "User does not have an Dot end user ID",
      message: "This user has no Dot end user ID. Provision one in User Management before creating a line.",
      reason: "no_end_user_id",
    });
  }
  // EMBEDDED eSIM: one Dot end user = one line. Block by default but allow
  // admins to override with force=true (e.g. replacing a faulty line).
  // Task #655: only non-archived lines explicitly tagged with the CURRENT
  // Dot environment block creation. Archived rows and legacy NULL-env rows
  // are history and must never 409-block activation against the current env.
  const cfg = getOxioConfig();
  const currentLineRows = async () => db
    .select()
    .from(oxioLines)
    .where(and(
      eq(oxioLines.userId, user.id),
      isNull(oxioLines.archivedAt),
      eq(oxioLines.oxioEnvironment, cfg.environment),
    ));
  const existingRows = await currentLineRows();
  const existing = existingRows[0];
  const inheritedFence = await readLineSubmissionFence(user.id, cfg.environment);
  const locallyRecoveredLineId = inheritedFence?.baselineKnown
    ? recoveredLineOutsideBaseline(
        inheritedFence.baselineLineIds,
        existingRows.map((row) => row.lineId),
      )
    : null;
  const locallyRecoveredLine = locallyRecoveredLineId
    ? existingRows.find((row) => row.lineId === locallyRecoveredLineId)
    : null;
  if (inheritedFence && locallyRecoveredLine) {
    await clearOwnedLineSubmissionFence(
      user.id,
      cfg.environment,
      inheritedFence.fenceId,
    );
    return fail(409, {
      error:
        "The previously submitted Dot line was recovered locally; no additional line was created.",
      message:
        "The previously submitted Dot line was recovered locally; no additional line was created.",
      reason: "already_has_line_reconciled",
      existingLineId: locallyRecoveredLine.lineId,
    });
  }
  if (existing && params.force !== true) {
    return fail(409, {
      error: "This user already has an eSIM line. Pass force=true to provision an additional line.",
      message: "This user already has an eSIM line. Pass force=true to provision an additional line.",
      reason: "already_has_line",
      existingLineId: existing.lineId,
    });
  }
  // Brand ID is validation metadata only — Dot infers the brand from the
  // Basic-Auth credentials and it is never sent in createLine. Production
  // still requires this independent expected value so identity evidence can
  // be checked before any line allocation.
  const resolved = await resolveOxioBrandId(params.brandId);
  const brandId = resolved.brandId;
  if (cfg.environment === "production" && !brandId) {
    return fail(503, {
      error: "A production Dot Brand ID is required before line activation.",
      message:
        "Configure verified production Brand ID metadata and verify the production credentials, then retry.",
      reason: "brand_id",
      stage: "identity-preflight",
    });
  }
  const preferredAreaCode = (params.preferredAreaCode || "").trim() || undefined;
  const tryCreate = (endUserId: string) =>
    createLine({ endUserId, countryCode: params.countryCode, preferredAreaCode });

  let line: Awaited<ReturnType<typeof createLine>> | undefined;
  let endUserIdToUse = user.oxioEndUserId;
  let recoveredEndUserId = false;
  // Missing, blank, malformed, and mismatched environment tags are all
  // untrusted. Never send such an endUserId to createLine; first resolve and
  // verify the subscriber by exact email under the active credentials.
  const lastSyncEnv = (user as { oxioLastSyncEnv?: string | null }).oxioLastSyncEnv || null;
  const { isOxioSyncEnvCurrent } = await import("./oxio-provisioning");
  if (params.expectedEndUserId && !isOxioSyncEnvCurrent(lastSyncEnv,cfg.baseUrl)) return fail(409,{reason:"environment_mismatch"});
  if (!params.expectedEndUserId && (!isOxioSyncEnvCurrent(lastSyncEnv, cfg.baseUrl) || cfg.environment === "production")) {
    console.log(
      `[oxio] stage=identity-preflight user=${user.id} stored environment is missing or stale; rebinding before createLine`,
    );
    try {
      const { rebindUserByEmail } = await import("./oxio-provisioning");
      const rebind = await rebindUserByEmail(user.id);
      if (rebind.status === "linked" && rebind.endUserId) {
        if (rebind.endUserId !== endUserIdToUse) recoveredEndUserId = true;
        endUserIdToUse = rebind.endUserId;
      } else {
        const msg = rebind.error ||
          "This subscriber's Dot identity could not be verified in the active environment. Run Identity Repair before creating a line.";
        return fail(409, {
          error: msg,
          message: msg,
          reason: rebind.reason === "brand_mismatch" ? "brand_id" : "environment_mismatch",
          oxioBaseUrl: cfg.baseUrl,
          stage: "identity-preflight",
        });
      }
    } catch (rebindErr) {
      const msg = "The subscriber identity preflight failed. Run Identity Repair before creating a line.";
      return fail(502, { error: msg, message: msg, reason: "environment_mismatch", oxioBaseUrl: cfg.baseUrl });
    }
  }

  const beforeRefreshRows = existingRows;
  let reconciledBeforeCreate = beforeRefreshRows;
  try {
    const { refreshOxioLinesForUser } = await import("./oxio-line-refresh");
    await refreshOxioLinesForUser(user.id);
    reconciledBeforeCreate = await currentLineRows();
    const activeFence = await readLineSubmissionFence(user.id, cfg.environment);
    if (activeFence) {
      const recoveredLineId = activeFence.baselineKnown
        ? recoveredLineOutsideBaseline(
            activeFence.baselineLineIds,
            reconciledBeforeCreate.map((row) => row.lineId),
          )
        : null;
      const recovered = recoveredLineId
        ? reconciledBeforeCreate.find((row) => row.lineId === recoveredLineId)
        : null;
      if (recovered) {
        await clearOwnedLineSubmissionFence(
          user.id,
          cfg.environment,
          activeFence.fenceId,
        );
        return fail(409, {
          error:
            "The previously submitted Dot line was recovered from the carrier; no additional line was created.",
          message:
            "The previously submitted Dot line was recovered from the carrier; no additional line was created.",
          reason: "already_has_line_reconciled",
          existingLineId: recovered.lineId,
        });
      }
      return fail(409, {
        error:
          "A previous Dot line submission has an unresolved outcome. No additional line was submitted.",
        message:
          "A previous Dot line submission has an unresolved outcome. Run Sync from Dot; do not retry line creation.",
        reason: "persistence_uncertain",
        stage: "line-submission-fence",
      });
    }
    if (!params.force && reconciledBeforeCreate.length > 0) {
      return fail(409, {
        error: "Dot already has a line for this subscriber. It was reconciled locally; no new line was created.",
        message: "Dot already has a line for this subscriber. It was reconciled locally; no new line was created.",
        reason: "already_has_line_reconciled",
        existingLineId: reconciledBeforeCreate[0].lineId,
      });
    }
  } catch (preflightErr) {
    const reference = preflightErr instanceof OxioError ? ` Reference ${preflightErr.correlationId}.` : "";
    const message = `Could not complete the required upstream line preflight.${reference} No line was created.`;
    return fail(502, { error: message, message, reason: "preflight_failed", stage: "line-list" });
  }

  const preCreateLineIds = new Set(
    reconciledBeforeCreate.map((row) => row.lineId),
  );
  const fenceId = await claimLineSubmissionFence({
    userId: user.id,
    environment: cfg.environment,
    countryCode: params.countryCode,
    preferredAreaCode,
    baselineLineIds: [...preCreateLineIds],
    forceRequested: params.force === true,
  });
  if (!fenceId) {
    return fail(409, {
      error:
        "Another Dot line submission owns the allocation fence. No additional line was submitted.",
      message:
        "Another Dot line submission is unresolved. Run Sync from Dot before taking further action.",
      reason: "persistence_uncertain",
      stage: "line-submission-fence",
    });
  }
  const recoverUncertainCreate = async () => {
    try {
      const { refreshOxioLinesForUser } = await import("./oxio-line-refresh");
      await refreshOxioLinesForUser(user.id);
      const after = await currentLineRows();
      const recoveredLineId = recoveredLineOutsideBaseline(
        [...preCreateLineIds],
        after.map((row) => row.lineId),
      );
      const recovered = recoveredLineId
        ? after.find((row) => row.lineId === recoveredLineId)
        : null;
      if (!recovered) return null;
      await clearOwnedLineSubmissionFence(
        user.id,
        cfg.environment,
        fenceId,
      );
      const qrCodeDataUrl = recovered.qrCodeUrl ||
        (recovered.activationCode ? await QRCode.toDataURL(recovered.activationCode, { width: 320, margin: 2 }) : null);
      return {
        ok: true as const,
        status: 201 as const,
        body: {
            ...recovered,
          qrCodeDataUrl,
          recoveredFromUncertainOutcome: true,
        },
      };
    } catch (reconcileErr) {
      console.warn(`[oxio] stage=post-create-reconcile user=${user.id} recovery failed`);
      return null;
    }
  };
  const emptyCreateResponse = () =>
    fail(502, {
      error:
        "Dot returned no line for the submitted allocation. The outcome is uncertain; do not retry and run Sync from Dot.",
      message:
        "Dot returned no line for the submitted allocation. The outcome is uncertain; do not retry and run Sync from Dot.",
      reason: "persistence_uncertain",
      stage: "empty-create-response",
      submissionDisposition: "uncertain",
    });
  let lastPostReturnedEmpty = false;
  try {
    line = await tryCreate(endUserIdToUse);
    lastPostReturnedEmpty = emptyCreateLineResponseIsUncertain(line);
  } catch (oxioErr) {
    if (oxioErr instanceof OxioError) {
      let diag = diagnoseCreateLineError(oxioErr, {
        brandId: brandId ?? undefined,
        brandIdSource: resolved.source,
        endUserId: endUserIdToUse,
        countryCode: params.countryCode,
        preferredAreaCode,
      });
      if (!carrierPostStatusIsDefinitiveRejection(diag.upstreamStatus)) {
        const recovered = await recoverUncertainCreate();
        if (recovered) return recovered;
      }
      // Auto-recovery: if Dot says it doesn't know this end user, try the
      // email lookup once and retry the create.
      if (
        !params.expectedEndUserId && canRetryCreateAfterEndUserRebind(
          diag.reason,
          diag.upstreamStatus,
        )
      ) {
        try {
          const { rebindUserByEmail } = await import("./oxio-provisioning");
          const rebind = await rebindUserByEmail(user.id);
          if (rebind.status === "linked" && rebind.endUserId && rebind.endUserId !== endUserIdToUse) {
            console.log(`[oxio] Recovered stale endUserId for user=${user.id}: ${endUserIdToUse} -> ${rebind.endUserId}; retrying createLine`);
            endUserIdToUse = rebind.endUserId;
            recoveredEndUserId = true;
            try {
              line = await tryCreate(endUserIdToUse);
              lastPostReturnedEmpty =
                emptyCreateLineResponseIsUncertain(line);
            } catch (retryErr) {
              // The retry may have reached Dot even though its response was
              // lost. Reconcile before returning so callers can never issue a
              // third blind create for an uncertain outcome.
              const retryUncertain =
                !(retryErr instanceof OxioError) ||
                !carrierPostStatusIsDefinitiveRejection(retryErr.status);
              if (retryUncertain) {
                const recovered = await recoverUncertainCreate();
                if (recovered) return recovered;
                return fail(502, {
                  error: "The retried Dot line request has an uncertain outcome. Do not retry; run Sync from Dot.",
                  message: "The retried Dot line request has an uncertain outcome. Do not retry; run Sync from Dot.",
                  reason: "persistence_uncertain",
                  stage: "post-rebind-create-reconcile",
                  submissionDisposition: "uncertain",
                });
              }
              if (retryErr instanceof OxioError) {
                diag = diagnoseCreateLineError(retryErr, {
                  brandId: brandId ?? undefined,
                  brandIdSource: resolved.source,
                  endUserId: endUserIdToUse,
                  countryCode: params.countryCode,
                  preferredAreaCode,
                });
              }
            }
          }
        } catch (rebindErr) {
          console.warn(`[oxio] Rebind attempt failed for user=${user.id}:`, rebindErr);
        }
      }
      if (!line) {
        if (lastPostReturnedEmpty) return emptyCreateResponse();
        const submissionDisposition = carrierPostFailureDisposition(
          diag.upstreamStatus,
        );
        if (submissionDisposition === "definitive_rejection") {
          await clearOwnedLineSubmissionFence(
            user.id,
            cfg.environment,
            fenceId,
          );
        }
        // Mark the user record as failed so the admin UI shows the bad state
        // and the rebind-stale backfill can pick them up.
        if (diag.reason === "end_user") {
          await db.update(usersTable)
            .set({ oxioSyncStatus: "failed", oxioLastError: diag.message.slice(0, 500), oxioLastSyncAt: new Date() })
            .where(eq(usersTable.id, user.id));
        }
        console.error(
          `[oxio] request=${diag.correlationId} stage=create-line user=${user.id} reason=${diag.reason} upstream=${diag.upstreamStatus}`,
        );
        try {
          const { recordLineActivate } = await import("./oxio-agent-actions");
          await recordLineActivate(
            "failed",
            { userId: actor.actorUserId, req },
            user.id,
            brandId,
            { reason: diag.reason, upstreamStatus: diag.upstreamStatus, error: diag.message.slice(0, 300) },
          );
        } catch {}
        return fail(diag.status, {
          error: diag.message,
          message: diag.message,
          reason: diag.reason,
          brandId,
          brandIdSource: resolved.source,
          oxioBaseUrl: cfg.baseUrl,
          upstreamStatus: diag.upstreamStatus,
          submissionDisposition,
          correlationId: diag.correlationId,
          stage: "create-line",
        });
      }
    } else {
      throw oxioErr;
    }
  }
  if (!line) {
    return emptyCreateResponse();
  }
  // Production brand proof is established by the verified end-user preflight.
  // Dot line payloads may legitimately omit optional brandId metadata; an
  // explicit conflicting value is the only line-response condition that blocks
  // local persistence.
  if (cfg.environment === "production") {
    const upstreamBrand = (line.brandId || "").trim();
    if (upstreamBrand && upstreamBrand !== brandId) {
      const message =
        "Dot returned a line for a different production brand. Do not retry; verify credentials and reconcile with Dot support.";
      return fail(409, {
        error: message,
        message,
        reason: "brand_id",
        stage: "post-create-brand-verification",
        correlationId: crypto.randomUUID(),
      });
    }
  }
  if (recoveredEndUserId) {
    console.log(`[oxio] createLine succeeded after endUserId recovery for user=${user.id} new=${endUserIdToUse}`);
  }
  const { phoneNumber, iccid, activationUrl, activationCode, qrCodeUrl } = extractLineDetails(line);
  let insertedRows: Array<typeof oxioLines.$inferSelect>;
  try {
    insertedRows = await db.insert(oxioLines).values({
    userId: user.id,
    // Omit subscriptionId entirely when absent — a parameterized null on the
    // neon-http driver can be coerced to "" (integer syntax error).
    ...(params.subscriptionId != null ? { subscriptionId: params.subscriptionId } : {}),
    // Use the (possibly rebound) endUserId the line was actually created with.
    oxioEndUserId: endUserIdToUse,
    lineId: line.lineId,
    // Prefer the brand Dot returns on the line (authoritative).
    brandId: line.brandId || brandId,
    countryCode: params.countryCode,
    phoneNumber,
    iccid,
    activationUrl,
    activationCode,
    qrCodeUrl,
    status: line.status || null,
    planId: line.planId || null,
    // Tag the line with the Dot environment it was created in.
    oxioEnvironment: cfg.environment,
    rawPayload: line as unknown as Record<string, unknown>,
    }).returning();
  } catch (persistErr) {
    const recovered = await recoverUncertainCreate();
    if (recovered) return recovered;
    return fail(500, {
      error: "Dot accepted the line request, but local reconciliation is not yet complete. Do not retry; run Sync from Dot.",
      message: "Dot accepted the line request, but local reconciliation is not yet complete. Do not retry; run Sync from Dot.",
      reason: "persistence_uncertain",
      stage: "local-persistence",
    });
  }
  // The neon-http driver can return an empty array from RETURNING when the
  // HTTP response omits `fields`; the row IS inserted, so re-fetch by lineId.
  let saved: typeof insertedRows[number] | undefined = insertedRows[0];
  if (!saved) {
    saved = await db.query.oxioLines.findFirst({
      where: (t, { eq: e }) => e(t.lineId, line!.lineId),
    });
  }
  if (!saved) {
    return fail(500, {
      error: "Dot line was created but could not be loaded from the database",
      message: "Dot line was created but could not be loaded from the database",
    });
  }
  await clearOwnedLineSubmissionFence(user.id, cfg.environment, fenceId);
  const userAgent = String(req?.headers?.["user-agent"] || "");
  await storage.createDeviceHistory({
    userId: user.id,
    imei: crypto.createHash("sha256").update(`${user.id}:${userAgent}`).digest("hex").slice(0, 20),
    make: /google|pixel/i.test(userAgent) ? "Google" : null,
    model: /pixel/i.test(userAgent) ? "Google Pixel 10" : null,
    osType: /android/i.test(userAgent) ? "Android" : /iphone|ipad|ipod|ios/i.test(userAgent) ? "iOS" : "other",
    deviceType: /ipad|tablet/i.test(userAgent) ? "tablet" : /mobile|iphone|android/i.test(userAgent) ? "phone" : "other",
    status: "active",
    lastSeenAt: new Date(),
    metadata: {
      source: "oxio_line_created",
      userAgent,
      countryCode: params.countryCode,
    },
  } as any).catch(() => null);
  // Denormalize active line info onto the user profile.
  await db.update(usersTable)
    .set({
      oxioLineId: line.lineId,
      oxioPhoneNumber: phoneNumber,
      oxioIccid: iccid,
      oxioActivationUrl: activationUrl,
      oxioActivationCode: activationCode,
      oxioQrCodeUrl: qrCodeUrl,
      oxioLineStatus: line.status || null,
      oxioLineCountry: params.countryCode,
      oxioLineUpdatedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(usersTable.id, user.id));
  // Activity log attributes the PERFORMING actor (self-service subscriber or
  // the staff member acting on the subscriber's behalf).
  const selfService = actor.actorUserId === user.id;
  await storage.createUserActivityLog({
    userId: actor.actorUserId || user.id,
    action: "create_oxio_line",
    actionCategory: "config",
    description: selfService
      ? `Activated own Dot line (self-service) for ${user.email}`
      : `Created Dot line for ${user.email}`,
    entityType: "oxio_line",
    entityId: saved.id,
    metadata: { userId: user.id, lineId: saved.lineId, selfService },
  });
  const qrCodeDataUrl = await generateLpaQrDataUrl(saved.activationUrl || saved.activationCode || null);
  try {
    const { recordLineActivate } = await import("./oxio-agent-actions");
    await recordLineActivate(
      "succeeded",
      { userId: actor.actorUserId, req },
      user.id,
      line.brandId || brandId,
      { lineId: line.lineId, countryCode: params.countryCode, selfService },
    );
  } catch {}
  // The persisted line-to-subscription relationship is the only acceptable
  // source of BrandIQ scope.  Unlinked provider lines are intentionally not
  // classified (rather than trusting an external Dot brand string).
  try {
    const { captureLineEvent } = await import("./reporting-capture");
    await captureLineEvent(saved.lineId, "activation");
  } catch (err) {
    console.error("[reporting] line activation capture failed:", err);
  }
  return { ok: true, status: 201, body: { ...saved, qrCodeDataUrl } };
}

// Shared nearest-area-code suggestion logic (browser coords with IP fallback),
// used by both the admin route and the subscriber self-service route.
export async function suggestNearestAreaCodes(req: Request): Promise<Record<string, unknown>> {
  const { findNearestAreaCodes } = await import("./data/us-area-codes");
  const { getGeolocation, getClientIp } = await import("./geolocation");
  const limit = Math.max(1, Math.min(10, Number(req.query.limit) || 3));
  const latRaw = req.query.lat;
  const lngRaw = req.query.lng;
  let lat: number | null = null;
  let lng: number | null = null;
  let source: "browser" | "ip" | "none" = "none";
  let originLabel: string | null = null;

  const parsedLat = latRaw != null ? parseFloat(String(latRaw)) : NaN;
  const parsedLng = lngRaw != null ? parseFloat(String(lngRaw)) : NaN;
  if (Number.isFinite(parsedLat) && Number.isFinite(parsedLng) && Math.abs(parsedLat) <= 90 && Math.abs(parsedLng) <= 180) {
    lat = parsedLat;
    lng = parsedLng;
    source = "browser";
  } else {
    const ip = getClientIp(req);
    const geo = await getGeolocation(ip);
    if (typeof geo.latitude === "number" && typeof geo.longitude === "number") {
      lat = geo.latitude;
      lng = geo.longitude;
      source = "ip";
      originLabel = [geo.city, geo.region].filter(Boolean).join(", ") || null;
    }
  }

  if (lat == null || lng == null) {
    return {
      suggestions: [],
      source: "none",
      message: "Could not determine your location. Type a 3-digit area code manually below.",
    };
  }

  const suggestions = findNearestAreaCodes(lat, lng, limit);
  return { suggestions, source, originLabel, lat, lng };
}
