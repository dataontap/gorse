/**
 * Task #698: push activated plans to Dot so BrandVNO shows them on the line.
 *
 * Local subscription activation used to only update our database — Dot was
 * never told about the plan, so the BrandVNO console showed active lines with
 * no plan. This module creates a *user-plan* on the line via the real Dot API
 * (POST /v3/lines/{lineId}/user-plans with `{ plan: { planId } }`) and records
 * the result locally. (Note: `PUT /v3/lines/{id} { planId }` does NOT work for
 * ACTIVATED lines — it returns 400/36650; planId there is pre-activation only.)
 *
 * Scope guards (mirror oxio-line-status-sync):
 *  - archived line rows are never touched
 *  - only rows tagged with the CURRENT Dot environment are sent to the API
 *    (legacy NULL-env rows count as staging and are only used in staging)
 *  - Dot rejects user-plan creation while a line is not yet activated
 *    (400/36650 "line is in the wrong state"); that outcome is reported as
 *    `pending` — the periodic reconcile pass retries once the line activates.
 *  - before creating a user-plan we check the line's existing live user-plans,
 *    so re-runs never stack duplicate plans on a line.
 *
 * Failures are explicit: callers receive a structured result and the
 * subscriber activation endpoint surfaces it in the response instead of
 * silently activating locally only.
 */
import { db, sessionPool } from "@shared/db";
import { executeTopUpSubmission } from "./topup-submission";
import { getDatabaseUrl } from "@shared/database-url";
import { oxioLines, userSubscriptions } from "@shared/schema";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import {
  attachPlanToLine,
  getLineUserPlans,
  getOxioConfig,
  isLineWrongStateError,
  OxioError,
  type OxioUserPlan,
} from "./oxio-client";
import {
  carrierPostStatusIsDefinitiveRejection,
  type CarrierSubmissionDisposition,
} from "./carrier-submission-safety";

/**
 * Local plan IDs that are VERIFIED to exist as real Dot plan IDs in both the
 * staging and production BrandVNO environments. Only these are ever sent to
 * Dot — attaching an unverified local UUID would either 400 or, worse, bind
 * the line to an unrelated carrier plan. Extend this set as more catalog
 * plans get real Dot equivalents (future plan-mapping work).
 */
const VERIFIED_OXIO_PLAN_IDS: Record<string, Set<string>> = {
  // GLOBAL PAYG exists only in the production BrandVNO environment — the
  // staging catalog does not have it (user-plan creation there 404s with
  // code 18483 "Plan not found").
  production: new Set(["07e0b1a8-9958-4417-9571-b7d1c1bfa2c8"]), // GLOBAL PAYG (Task #688/#698)
  staging: new Set<string>(),
};

export function isVerifiedOxioPlanId(planId: string | null | undefined): planId is string {
  if (!planId) return false;
  const cfg = getOxioConfig();
  return VERIFIED_OXIO_PLAN_IDS[cfg.environment]?.has(planId) ?? false;
}

export type PlanAttachOutcome = "attached" | "already_attached" | "pending" | "failed" | "skipped" | "unknown";

export interface PlanAttachResult {
  outcome: PlanAttachOutcome;
  /** Positively identified allocations from this purchase, never a later cue. */
  userPlanIds?: string[];
  lineId?: string;
  planId?: string;
  detail: string;
  submissionDisposition?: CarrierSubmissionDisposition;
}

/** Current-environment, non-archived line rows for a user. */
async function currentEnvLinesForUser(userId: string) {
  const cfg = getOxioConfig();
  return db
    .select({
      id: oxioLines.id,
      lineId: oxioLines.lineId,
      status: oxioLines.status,
      planId: oxioLines.planId,
      subscriptionId: oxioLines.subscriptionId,
      lastError: oxioLines.lastError,
      userId: oxioLines.userId,
    })
    .from(oxioLines)
    .where(
      and(
        eq(oxioLines.userId, userId),
        isNull(oxioLines.archivedAt),
        cfg.environment === "staging"
          ? or(eq(oxioLines.oxioEnvironment, "staging"), isNull(oxioLines.oxioEnvironment))
          : eq(oxioLines.oxioEnvironment, cfg.environment),
      ),
    );
}

export interface LinePlanStatus {
  rowId: string;
  lineId: string;
  lineStatus: string | null;
  subscriptionId: number | null;
  storedPlanId: string | null;
  lastError: string | null;
  /** Live (active/pending) user-plans Dot reports on the line right now. */
  userPlans: Array<{ planId: string | null; planName: string | null; status: string | null }>;
  /** null when the live lookup failed (error message in lookupError). */
  lookupError: string | null;
}

/**
 * OXIO-reported plan status for every current-environment line a user owns.
 * Read-only: one GET per line, no attach attempts. Plan names resolve from
 * Dot's own display name first, then the local catalog (the verified plan
 * ids ARE local catalog ids).
 */
export async function getUserLinePlanStatus(userId: string): Promise<LinePlanStatus[]> {
  const cfg = getOxioConfig();
  if (!cfg.configured) return [];
  const rows = await currentEnvLinesForUser(userId);
  const { plans } = await import("@shared/schema");
  const out: LinePlanStatus[] = [];
  for (const row of rows) {
    let userPlans: LinePlanStatus["userPlans"] = [];
    let lookupError: string | null = null;
    try {
      const live: OxioUserPlan[] = await getLineUserPlans(row.lineId, { liveOnly: true });
      userPlans = await Promise.all(
        live.map(async (up) => {
          let planName = (up.planDisplayName as string) || null;
          if (!planName && up.planId) {
            const [local] = await db
              .select({ name: plans.name })
              .from(plans)
              .where(eq(plans.id, up.planId));
            planName = local?.name ?? null;
          }
          return { planId: up.planId ?? null, planName, status: up.status ?? null };
        }),
      );
    } catch (err) {
      lookupError =
        err instanceof OxioError ? `Dot ${err.status}: ${err.message}` : (err as Error).message;
    }
    out.push({
      rowId: row.id,
      lineId: row.lineId,
      lineStatus: row.status,
      subscriptionId: row.subscriptionId,
      storedPlanId: row.planId,
      lastError: row.lastError,
      userPlans,
      lookupError,
    });
  }
  return out;
}

/**
 * Reconcile a previously submitted/uncertain user-plan using carrier reads
 * only. This function never calls the non-idempotent attach endpoint.
 */
export async function reconcileExistingPlanForUserLines(
  userId: string,
  planId: string,
  opts: { subscriptionId?: number } = {},
): Promise<PlanAttachResult> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return {
      outcome: "pending",
      planId,
      detail: "Dot credentials are not configured",
      submissionDisposition: "uncertain",
    };
  }
  if (!isVerifiedOxioPlanId(planId)) {
    return {
      outcome: "failed",
      planId,
      detail: "The plan is not verified for this Dot environment",
    };
  }
  const allRows = await currentEnvLinesForUser(userId);
  const rows = allRows.filter(
    (row) =>
      opts.subscriptionId == null ||
      row.subscriptionId == null ||
      row.subscriptionId === opts.subscriptionId,
  );
  if (rows.length === 0) {
    return {
      outcome: "pending",
      planId,
      detail: "No eligible current-environment Dot line is available for plan reconciliation",
    };
  }
  let result: PlanAttachResult | null = null;
  for (const row of rows) {
    let one: PlanAttachResult;
    try {
      const live = await getLineUserPlans(row.lineId, { liveOnly: true });
      const existing = live.find((userPlan) => userPlan.planId === planId);
      if (existing) {
        await persistLinePlan(row.id, planId, opts.subscriptionId);
        one = {
          outcome: "already_attached",
          lineId: row.lineId,
          planId,
          detail: `Dot reports the previously submitted user-plan as live (${existing.status || "live"})`,
        submissionDisposition: "confirmed",
        };
      } else if (live.length > 0) {
        one = {
          outcome: "failed",
          lineId: row.lineId,
          planId,
          detail: `Dot reports a different live user-plan; refusing to submit or stack plan ${planId}`,
        };
      } else {
        one = {
          outcome: "pending",
          lineId: row.lineId,
          planId,
          detail:
            "The previously submitted user-plan is not visible yet. No additional plan was submitted.",
          submissionDisposition: "uncertain",
        };
      }
    } catch (error) {
      one = {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail: `Could not read Dot user-plans: ${(error as Error).message}. No plan was submitted.`,
        submissionDisposition: "uncertain",
      };
    }
    if (!result || resultRank(one) > resultRank(result)) result = one;
  }
  return result!;
}

/**
 * Attach `planId` to every current-environment line the user owns.
 * Returns the most relevant single result (first non-skip outcome).
 */
export async function attachPlanForUserLines(
  userId: string,
  planId: string,
  opts: { subscriptionId?: number; staffActivationClaimKey?: string } = {},
): Promise<PlanAttachResult> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return {
      outcome: "skipped",
      planId,
      detail: "Dot credentials not configured",
      submissionDisposition: "not_submitted_retryable",
    };
  }
  if (!isVerifiedOxioPlanId(planId)) {
    return {
      outcome: "skipped",
      planId,
      detail:
        "This plan has no verified Dot plan mapping yet — nothing was sent to the carrier network",
    };
  }
  const allRows = await currentEnvLinesForUser(userId);
  // Only touch lines linked to THIS subscription, or unlinked lines (a
  // just-provisioned line is linked at attach time). Never overwrite a line
  // that is already bound to a different subscription.
  const rows = allRows.filter(
    (r) =>
      opts.subscriptionId == null ||
      r.subscriptionId == null ||
      r.subscriptionId === opts.subscriptionId,
  );
  if (rows.length === 0) {
    return {
      outcome: "skipped",
      planId,
      detail:
        allRows.length === 0
          ? "No current-environment Dot line on file for this user"
          : "User's lines are linked to other subscriptions — nothing attached",
      submissionDisposition: "not_submitted_retryable",
    };
  }
  let result: PlanAttachResult | null = null;
  for (const row of rows) {
    const one = await attachPlanToLineRow(
      { id: row.id, lineId: row.lineId, storedPlanId: row.planId, subscriptionId: row.subscriptionId },
      planId,
      opts.subscriptionId,
      {
        ownerUserId: userId,
        staffActivationClaimKey: opts.staffActivationClaimKey,
      },
    );
    // Prefer the strongest outcome for the summary: failed > pending > attached.
    if (!result || resultRank(one) > resultRank(result)) result = one;
  }
  return result!;
}

function rank(o: PlanAttachOutcome): number {
  switch (o) {
    case "failed": return 4;
    case "pending": return 3;
    case "attached": return 2;
    case "already_attached": return 1;
    default: return 0;
  }
}

function resultRank(result: PlanAttachResult): number {
  if (result.submissionDisposition === "uncertain") return 100;
  return rank(result.outcome);
}

/**
 * Per-OXIO-line in-process mutex. Dot's user-plan create API is NOT
 * idempotent (it stacks duplicate chargeable plans), so the check-then-create
 * sequence must never interleave for the same line. The activation route and
 * the 15-minute sync run in this same Node process, so a per-line promise
 * chain serializes them; the fresh live-user-plan read INSIDE the critical
 * section then catches anything created by another process/instance.
 */
const lineAttachLocks = new Map<string, Promise<unknown>>();

/**
 * Cross-instance lock (Task #698 review): the in-process chain above cannot
 * stop TWO app instances (e.g. autoscaled production) from interleaving the
 * check-then-create for the same line. A Postgres session advisory lock held
 * on a dedicated pg connection covers that — the main Drizzle client uses
 * neon-http (stateless, one connection per query) which cannot hold session
 * locks, so we keep a tiny node-postgres pool just for locking. If the lock
 * connection cannot be established, we proceed with the in-process lock only
 * (single-instance dev) rather than blocking activations entirely.
 */
const ATTACH_LOCK_NAMESPACE = 698;
let lockPool: import("pg").Pool | null | undefined;

async function getLockPool(): Promise<import("pg").Pool | null> {
  if (lockPool !== undefined) return lockPool;
  try {
    const { default: pg } = await import("pg");
    const url = getDatabaseUrl();
    lockPool = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000 });
    lockPool.on("error", (err) => console.error("[oxio-plan-attach] lock pool error:", err.message));
  } catch (err) {
    console.warn(
      `[oxio-plan-attach] advisory-lock pool unavailable (${(err as Error).message}) — falling back to in-process lock only`,
    );
    lockPool = null;
  }
  return lockPool;
}

/** Thrown when the cross-instance lock cannot be acquired — the attach is
 * NOT attempted (fail closed); callers convert this into a `pending` outcome
 * so the 15-minute reconcile pass retries once the lock is available. */
export class AttachLockUnavailableError extends Error {}

async function withDbAdvisoryLock<T>(lineId: string, fn: () => Promise<T>): Promise<T> {
  const pool = await getLockPool();
  if (!pool) {
    throw new AttachLockUnavailableError(
      "cross-instance attach lock unavailable (no lock pool); refusing to run the non-idempotent attach",
    );
  }
  let client: import("pg").PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    throw new AttachLockUnavailableError(
      `cross-instance attach lock unavailable (${(err as Error).message}); refusing to run the non-idempotent attach`,
    );
  }
  try {
    await client.query("SELECT pg_advisory_lock($1, hashtext($2))", [ATTACH_LOCK_NAMESPACE, lineId]);
    try {
      return await fn();
    } finally {
      await client
        .query("SELECT pg_advisory_unlock($1, hashtext($2))", [ATTACH_LOCK_NAMESPACE, lineId])
        .catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

async function withLineAttachLock<T>(lineId: string, fn: () => Promise<T>): Promise<T> {
  const locked = () => withDbAdvisoryLock(lineId, fn);
  const prev = lineAttachLocks.get(lineId) ?? Promise.resolve();
  const run = prev.then(locked, locked);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  lineAttachLocks.set(lineId, settled);
  try {
    return await run;
  } finally {
    if (lineAttachLocks.get(lineId) === settled) lineAttachLocks.delete(lineId);
  }
}

/** Recovery may hold the same lock for local-only retirement, never an attach. */
export const withTopUpRecoveryLock = withLineAttachLock;

/** Persist a confirmed live plan (and optional subscription linkage) locally. */
async function persistLinePlan(rowId: string, planId: string, subscriptionId?: number) {
  await db
    .update(oxioLines)
    .set({
      planId,
      ...(subscriptionId != null ? { subscriptionId } : {}),
      lastError: sql`NULL`,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(oxioLines.id, rowId));
}

const PLAN_SUBMISSION_FENCE_PREFIX = "plan attach submitting:";

export function planAttachFailureMarkerCanReplace(
  existingLastError: string | null | undefined,
): boolean {
  return !String(existingLastError || "").startsWith(
    PLAN_SUBMISSION_FENCE_PREFIX,
  );
}

export function topUpPostFailureOutcome(params: {
  status?: number | null;
  beforeCount: number;
  afterCount: number | null;
}): "confirmed" | "definitive_rejection" | "uncertain" {
  if (
    params.afterCount != null &&
    params.afterCount > params.beforeCount
  ) {
    return "confirmed";
  }
  return carrierPostStatusIsDefinitiveRejection(params.status)
    ? "definitive_rejection"
    : "uncertain";
}

export function topUpUnexpectedFailureOutcome(params: {
  postAttempted: boolean;
  definitivePostRejection: boolean;
}): "failed" | "unknown" {
  return params.postAttempted && !params.definitivePostRejection
    ? "unknown"
    : "failed";
}

export function countMatchingLivePlans(
  userPlans: unknown,
  planId: string,
): number {
  if (!Array.isArray(userPlans)) {
    throw new TypeError("Dot userPlans response is not an array");
  }
  return userPlans.filter(
    (userPlan) =>
      userPlan &&
      typeof userPlan === "object" &&
      (userPlan as { planId?: unknown }).planId === planId,
  ).length;
}

/** Only the original, locked POST/count-confirmation snapshots identify a purchase. */
export function confirmedTopUpUserPlanIds(
  before: OxioUserPlan[],
  after: OxioUserPlan[],
  response: OxioUserPlan | undefined,
  planId: string,
  lineId: string,
): string[] | undefined {
  const baseline = before.filter((up) => up.planId === planId);
  const confirmed = after.filter((up) => up.planId === planId);
  const validId = (up: OxioUserPlan) =>
    typeof up.userPlanId === "string" && up.userPlanId.trim().length > 0 &&
    (up.lineId == null || up.lineId === lineId);
  // Dot REPLACES a live same-plan user-plan instead of stacking it (the
  // previous one turns USERPLAN_TERMINATED), so the live count can stay flat.
  // The POST's own new identity appearing live is positive confirmation.
  if (response && validId(response) && response.planId === planId) {
    const id = response.userPlanId!;
    if (!baseline.some((up) => up.userPlanId === id) &&
        confirmed.some((up) => validId(up) && up.userPlanId === id)) return [id];
    return undefined;
  }
  // An invalid returned identity is not equivalent to an absent identity.
  if (response?.userPlanId != null) return undefined;
  if (confirmed.length <= baseline.length) return undefined;
  // Missing/duplicate baseline identities cannot establish an exact difference.
  if (!baseline.every(validId) || !confirmed.every(validId) ||
      new Set(baseline.map((up) => up.userPlanId)).size !== baseline.length ||
      new Set(confirmed.map((up) => up.userPlanId)).size !== confirmed.length ||
      confirmed.length !== baseline.length + 1) return undefined;
  const baselineIds = new Set(baseline.map((up) => up.userPlanId));
  const added = confirmed.filter((up) => !baselineIds.has(up.userPlanId));
  return added.length === 1 ? [added[0].userPlanId!] : undefined;
}

export function planSubmissionIsFenced(
  lineFence: string | null | undefined,
  staffFence: string | null | undefined,
  staffActivationClaimKey?: string,
): boolean {
  return Boolean(lineFence) ||
    Boolean(staffFence && staffFence !== staffActivationClaimKey);
}

export function canClearPlanSubmissionFence(
  error: unknown,
  errorWasDirectPostRejection: boolean,
): boolean {
  return (
    errorWasDirectPostRejection &&
    error instanceof OxioError &&
    carrierPostStatusIsDefinitiveRejection(error.status)
  );
}

export function planAttachFailureDisposition(params: {
  directPostStatus?: number | null;
  hasSubmissionMarker: boolean;
  hasInheritedFence: boolean;
}): CarrierSubmissionDisposition {
  if (!params.hasSubmissionMarker && !params.hasInheritedFence) {
    return "not_submitted_retryable";
  }
  if (
    params.hasSubmissionMarker &&
    carrierPostStatusIsDefinitiveRejection(params.directPostStatus)
  ) {
    return "definitive_rejection";
  }
  return "uncertain";
}

async function readPlanSubmissionFence(rowId: string): Promise<string | null> {
  const [fresh] = await db
    .select({ lastError: oxioLines.lastError })
    .from(oxioLines)
    .where(eq(oxioLines.id, rowId));
  const value = String(fresh?.lastError || "");
  return value.startsWith(PLAN_SUBMISSION_FENCE_PREFIX) ? value : null;
}

async function setPlanSubmissionFence(rowId: string, planId: string): Promise<string> {
  const marker = `${PLAN_SUBMISSION_FENCE_PREFIX}${planId}`;
  await db
    .update(oxioLines)
    .set({ lastError: marker, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(oxioLines.id, rowId));
  return marker;
}

async function clearPlanSubmissionFence(rowId: string, marker: string): Promise<void> {
  await db
    .update(oxioLines)
    .set({ lastError: sql`NULL`, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(and(eq(oxioLines.id, rowId), eq(oxioLines.lastError, marker)));
}

async function pendingStaffPlanFence(
  ownerUserId: string,
  planId: string,
): Promise<string | null> {
  const environment = getOxioConfig().environment;
  const result = await sessionPool.query(
    `SELECT idempotency_key
       FROM activation_idempotency
      WHERE target_user_id=$1
        AND request_plan_id=$2
        AND status='pending'
        AND carrier_stage IN ('plan_submitting','plan_attaching')
        AND (oxio_environment=$3 OR oxio_environment IS NULL)
      ORDER BY created_at ASC
      LIMIT 1`,
    [ownerUserId, planId, environment],
  );
  return result.rows[0]?.idempotency_key ?? null;
}

/**
 * Attach a plan to one stored line row (create a user-plan) and persist the
 * outcome. Serialized per line; checks the line's existing live user-plans
 * inside the lock so re-runs never stack duplicate plans, and verifies
 * ambiguous outcomes (empty response / network failure after POST) against
 * Dot before recording success or failure.
 */
export async function attachPlanToLineRow(
  row: { id: string; lineId: string; storedPlanId: string | null; subscriptionId?: number | null },
  planId: string,
  subscriptionId?: number,
  opts: { ownerUserId?: string; staffActivationClaimKey?: string } = {},
): Promise<PlanAttachResult> {
  try {
    return await withLineAttachLock(row.lineId, () =>
      doAttachPlanToLineRow(row, planId, subscriptionId, opts),
    );
  } catch (err) {
    if (err instanceof AttachLockUnavailableError) {
      // Fail closed: never run the non-idempotent create without the
      // cross-instance lock. The 15-minute reconcile pass retries.
      console.warn(`[oxio-plan-attach] line ${row.lineId}: ${err.message}`);
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail: err.message,
        submissionDisposition: "not_submitted_retryable",
      };
    }
    throw err;
  }
}

/**
 * Operator alerting for failed attaches: staff get ONE notification per line
 * per distinct failure — the 15-minute reconcile pass retries automatically,
 * so re-notifying every pass would spam the inbox. Dedupe is DURABLE: the
 * error marker is the line row's `lastError` column, claimed with a single
 * atomic conditional UPDATE, so it survives restarts and is shared across
 * app instances. Success paths clear `lastError`, which re-arms alerting for
 * any future failure.
 *
 * Returns true when this call claimed the marker (i.e. the error is new).
 */
async function recordAndMaybeNotifyAttachFailure(
  rowId: string,
  lineId: string,
  planId: string,
  detail: string,
  markerPrefix: "plan attach failed" | "plan drift",
  ownerUserId?: string,
): Promise<boolean> {
  const marker = `${markerPrefix}: ${detail}`.slice(0, 500);
  const claimed = await db
    .update(oxioLines)
    .set({ lastError: marker, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(
      and(
        eq(oxioLines.id, rowId),
        sql`(${oxioLines.lastError} IS NULL OR ${oxioLines.lastError} NOT LIKE ${`${PLAN_SUBMISSION_FENCE_PREFIX}%`})`,
        sql`${oxioLines.lastError} IS DISTINCT FROM ${marker}`,
      ),
    )
    .returning({ id: oxioLines.id });
  if (claimed.length === 0) return false; // same error already recorded+notified
  try {
    const { notifyOperational } = await import("./notification-targeting");
    await notifyOperational({
      category: "oxio_plan_attach",
      title: "Carrier plan attach failed",
      message: `Could not attach plan to Dot line ${lineId}: ${detail}. Retry from the user's admin profile (Dot panel) or wait for the next automatic reconcile.`,
      icon: "AlertTriangle",
      metadata: {
        lineId,
        planId,
        ...(ownerUserId ? { userId: ownerUserId, redirectUrl: `/admin/users/${ownerUserId}` } : {}),
      },
    });
  } catch (err) {
    console.error(`[oxio-plan-attach] failed to notify operators about line ${lineId}:`, err);
  }
  return true;
}

async function doAttachPlanToLineRow(
  row: { id: string; lineId: string; storedPlanId: string | null; subscriptionId?: number | null },
  planId: string,
  subscriptionId?: number,
  opts: { ownerUserId?: string; staffActivationClaimKey?: string } = {},
): Promise<PlanAttachResult> {
  let submissionMarker: string | null = null;
  let inheritedSubmissionFence: string | null = null;
  let directPostError: unknown = null;
  let fenceReadCompleted = false;
  const alreadyAttached = async (status: string | undefined): Promise<PlanAttachResult> => {
    // Persist plan AND subscription linkage even when the plan already
    // matches — an unlinked line with a live plan must still get bound to
    // the activating subscription, or it stays eligible for another one.
    const needsLink = subscriptionId != null && row.subscriptionId !== subscriptionId;
    if (row.storedPlanId !== planId || needsLink) {
      await persistLinePlan(row.id, planId, subscriptionId);
    }
    // A live plan on the line is a success — clear the stored error marker
    // so a NEW failure later re-alerts operators (persistLinePlan NULLs
    // lastError; make sure that happens even when nothing else changed).
    if (row.storedPlanId === planId && !needsLink) {
      await db
        .update(oxioLines)
        .set({ lastError: sql`NULL`, updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(and(eq(oxioLines.id, row.id), sql`${oxioLines.lastError} IS NOT NULL`));
    }
    return {
      outcome: "already_attached",
      lineId: row.lineId,
      planId,
      detail: `Dot already has a live user-plan for this plan (${status || "live"})`,
      submissionDisposition: "confirmed",
    };
  };

  try {
    inheritedSubmissionFence = await readPlanSubmissionFence(row.id);
    fenceReadCompleted = true;
    const live = await getLineUserPlans(row.lineId, { liveOnly: true });
    const existing = live.find((up) => up.planId === planId);
    if (existing) return alreadyAttached(existing.status);

    if (
      planSubmissionIsFenced(
        inheritedSubmissionFence,
        null,
        opts.staffActivationClaimKey,
      )
    ) {
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail:
          "A previous plan submission has an unresolved outcome. Carrier status was read, but no additional plan was submitted.",
        submissionDisposition: "uncertain",
      };
    }

    // ANY other live user-plan means the line is already provisioned — the
    // attach API is non-idempotent, so creating a second plan would stack a
    // chargeable duplicate. Treat as drift: no-op, surface to operators.
    if (live.length > 0) {
      const found = live
        .map((up) => `${up.planId || "unknown-plan"} (${up.status || "live"})`)
        .join(", ");
      const detail = `Line already has a different live user-plan — refusing to stack another. Expected ${planId}, Dot reports: ${found}`;
      console.warn(`[oxio-plan-attach] line ${row.lineId}: ${detail}`);
      await recordAndMaybeNotifyAttachFailure(
        row.id, row.lineId, planId, detail, "plan drift", opts.ownerUserId,
      );
      return { outcome: "skipped", lineId: row.lineId, planId, detail };
    }

    const staffFence = opts.ownerUserId
      ? await pendingStaffPlanFence(opts.ownerUserId, planId)
      : null;
    if (planSubmissionIsFenced(null, staffFence, opts.staffActivationClaimKey)) {
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail:
          "A staff activation owns the unresolved plan submission. No additional plan was submitted.",
        submissionDisposition: "uncertain",
      };
    }
    submissionMarker = await setPlanSubmissionFence(row.id, planId);

    let userPlan;
    try {
      userPlan = await attachPlanToLine(row.lineId, planId);
    } catch (postErr) {
      directPostError = postErr;
      if (isLineWrongStateError(postErr)) throw postErr;
      // Ambiguous failure: Dot may have accepted the create even though we
      // didn't get the response (timeout/reset). Re-read before recording.
      const recheck = await getLineUserPlans(row.lineId, { liveOnly: true }).catch(() => null);
      const found = recheck?.find((up) => up.planId === planId);
      if (found) {
        console.warn(
          `[oxio-plan-attach] line ${row.lineId}: POST failed but plan is live on re-read — treating as attached`,
        );
        return alreadyAttached(found.status);
      }
      throw postErr;
    }
    if (!userPlan.planId) {
      // Malformed/empty carrier response — confirm before claiming success.
      const recheck = await getLineUserPlans(row.lineId, { liveOnly: true });
      const found = recheck.find((up) => up.planId === planId);
      if (!found) {
        throw new Error("Dot returned success without a user-plan and re-read shows no live plan");
      }
      userPlan = found;
    }
    await persistLinePlan(row.id, planId, subscriptionId);
    console.log(
      `[oxio-plan-attach] line ${row.lineId}: user-plan created for plan ${planId} (${userPlan.status || "status unknown"})`,
    );
    return {
      outcome: "attached",
      lineId: row.lineId,
      planId,
      detail: `User-plan created on Dot (${userPlan.status || "pending activation"})`,
      submissionDisposition: "confirmed",
    };
  } catch (err) {
    if (!fenceReadCompleted) {
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail:
          "The plan submission fence could not be read. No carrier plan was submitted and no fence was changed.",
        submissionDisposition: "not_submitted_retryable",
      };
    }
    if (inheritedSubmissionFence && !submissionMarker) {
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail:
          "The prior plan submission remains unresolved because carrier status could not be read. No additional plan was submitted.",
        submissionDisposition: "uncertain",
      };
    }
    if (
      isLineWrongStateError(err) &&
      err === directPostError &&
      canClearPlanSubmissionFence(err, true)
    ) {
      if (submissionMarker) {
        await clearPlanSubmissionFence(row.id, submissionMarker);
      }
      const detail =
        "Dot rejected the plan because the line is not activated yet; it will be retried automatically once the line activates";
      console.warn(`[oxio-plan-attach] line ${row.lineId}: ${detail}`);
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail,
        submissionDisposition: "definitive_rejection",
      };
    }
    const msg =
      err instanceof OxioError
        ? `Dot ${err.status}: ${err.message}`
        : (err as Error).message;
    const submissionDisposition = planAttachFailureDisposition({
      directPostStatus:
        directPostError instanceof OxioError ? directPostError.status : null,
      hasSubmissionMarker: Boolean(submissionMarker),
      hasInheritedFence: Boolean(inheritedSubmissionFence),
    });
    const definitiveRejection =
      submissionDisposition === "definitive_rejection" &&
      canClearPlanSubmissionFence(err, err === directPostError);
    if (submissionMarker && !definitiveRejection) {
      console.warn(
        `[oxio-plan-attach] line ${row.lineId}: plan submission outcome is uncertain — ${msg}`,
      );
      return {
        outcome: "pending",
        lineId: row.lineId,
        planId,
        detail:
          "The prior Dot plan submission has an uncertain outcome. No additional plan was submitted.",
        submissionDisposition: "uncertain",
      };
    }
    if (submissionMarker) {
      await clearPlanSubmissionFence(row.id, submissionMarker);
    }
    console.error(`[oxio-plan-attach] line ${row.lineId}: attach failed — ${msg}`);
    await recordAndMaybeNotifyAttachFailure(
      row.id, row.lineId, planId, msg, "plan attach failed", opts.ownerUserId,
    );
    return {
      outcome: "failed",
      lineId: row.lineId,
      planId,
      detail: msg,
      submissionDisposition,
    };
  }
}

/**
 * Task #713 — deliberate top-up stacking.
 *
 * A data top-up = intentionally creating ONE MORE user-plan for the SAME
 * plan on a line that already has a live one. This is the only code path
 * allowed to stack; every other path (activation, reconcile) goes through
 * doAttachPlanToLineRow, which treats any live user-plan as "already
 * provisioned" and never creates a second one.
 *
 * Safety, given the attach API is non-idempotent and chargeable:
 *  - runs under the same in-process + cross-instance per-line locks
 *    (fail closed: no lock → no attach, outcome "pending" is NOT used here —
 *    the caller gets "failed" because there is no reconcile retry for
 *    top-ups; the subscriber can simply retry the action);
 *  - the live user-plan count for the plan is read INSIDE the lock before
 *    the POST, and ambiguous outcomes (network failure / empty response)
 *    are resolved by re-reading and comparing the count — a top-up is only
 *    reported attached when Dot shows one MORE live plan than before.
 *  - the line's primary subscription link is never overwritten: top-ups are
 *    recorded on their own subscription row, the line keeps pointing at the
 *    original subscription.
 */
/**
 * Whether a top-up attach for this plan would actually talk to the carrier
 * ("live") or be recorded locally only ("skipped"), without performing it.
 * Used by the purchase flow's crash recovery to decide how to reconcile an
 * interrupted reservation.
 */
export function getTopUpAttachMode(planId: string): { live: boolean; detail: string } {
  const cfg = getOxioConfig();
  if (!cfg.configured) return { live: false, detail: "Dot credentials not configured" };
  if (!isVerifiedOxioPlanId(planId)) {
    return { live: false, detail: "no verified Dot plan mapping in this environment" };
  }
  return { live: true, detail: "verified plan mapping present" };
}

/** Live user-plan count for one plan on a line (crash-recovery reconcile). */
export async function countLiveUserPlans(lineId: string, planId: string): Promise<number> {
  const live = await getLineUserPlans(lineId, { liveOnly: true });
  return countMatchingLivePlans(live, planId);
}

export async function readTopUpRecoverySnapshot(lineId: string, planId: string) {
  const live = await getLineUserPlans(lineId, { liveOnly: true });
  return {
    count: countMatchingLivePlans(live, planId),
    userPlanIds: live.filter((up) => up?.planId === planId &&
      (up.lineId == null || up.lineId === lineId) &&
      typeof up.userPlanId === "string" && up.userPlanId.trim()).map((up) => up.userPlanId!),
  };
}

export async function attachTopUpPlanToLine(
  row: { id: string; lineId: string },
  planId: string,
  opts: {
    ownerUserId?: string;
    beforeSubmit?: () => Promise<void>;
    approveMockPayment?: () => Promise<void>;
    /**
     * Called INSIDE the line lock with the pre-POST live plan count, before
     * the non-idempotent carrier POST. Callers persist this baseline
     * durably; if persisting fails (callback throws) the POST is never
     * sent, so an unknown post-crash outcome can always be reconciled by
     * comparing the live count against the stored baseline.
     */
    onBeforeAttach?: (baselineCount: number) => Promise<void>;
    /** Original validated POST identity only; not proof of delivery yet. */
    onAttachResponse?: (userPlanIds: string[]) => Promise<void>;
    /**
     * Called the moment the attach is COUNT-CONFIRMED, before any further
     * fallible local work, so the caller can persist its durable
     * "attached" marker as early as possible.
     */
    onAttachConfirmed?: (liveCount: number, userPlanIds?: string[]) => Promise<void>;
  } = {},
): Promise<PlanAttachResult> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return { outcome: "skipped", lineId: row.lineId, planId, detail: "Dot credentials not configured — top-up recorded locally only" };
  }
  if (!isVerifiedOxioPlanId(planId)) {
    return {
      outcome: "skipped",
      lineId: row.lineId,
      planId,
      detail:
        "This plan has no verified Dot plan mapping in this environment — top-up recorded locally only, nothing sent to the carrier network",
    };
  }
  let postAttempted = false;
  let definitivePostRejection = false;
  const unknown = (detail: string): PlanAttachResult => {
    console.error(
      `[oxio-plan-attach] line ${row.lineId}: top-up outcome UNKNOWN — ${detail}`,
    );
    return {
      outcome: "unknown",
      lineId: row.lineId,
      planId,
      detail,
      submissionDisposition: "uncertain",
    };
  };
  try {
    return await withLineAttachLock(row.lineId, async () => {
      const primarySubmissionFence = await readPlanSubmissionFence(row.id);
      if (primarySubmissionFence) {
        return {
          outcome: "failed",
          lineId: row.lineId,
          planId,
          detail:
            "A primary plan submission is still unresolved; no top-up was submitted.",
          submissionDisposition: "not_submitted_retryable",
        };
      }
      const before = await getLineUserPlans(row.lineId, { liveOnly: true });
      const beforeCount = countMatchingLivePlans(before, planId);
      let afterCount = beforeCount;
      let response: OxioUserPlan | undefined;
      let userPlanIds: string[] | undefined;
      const submitted = await executeTopUpSubmission({
        beforeSubmit: opts.beforeSubmit ?? (async () => {}),
        approveMockPayment: opts.approveMockPayment ?? (async () => {}),
        persistSubmissionFence: async () => { await opts.onBeforeAttach?.(beforeCount); },
        submit: async () => {
          postAttempted = true;
          response = await attachPlanToLine(row.lineId, planId);
          if (response.planId === planId && typeof response.userPlanId === "string" &&
              response.userPlanId.trim() && (response.lineId == null || response.lineId === row.lineId) &&
              !before.some((up) => up?.userPlanId === response!.userPlanId)) {
            // Preserve the original response before the fallible confirmation
            // GET. Recovery must validate THIS ID, never a later difference.
            await opts.onAttachResponse?.([response.userPlanId]);
          }
          return response;
        },
        definitiveRejection: (error) => {
          definitivePostRejection = error instanceof OxioError &&
            carrierPostStatusIsDefinitiveRejection(error.status);
          return definitivePostRejection;
        },
        confirm: async () => {
          const after = await getLineUserPlans(row.lineId, { liveOnly: true });
          afterCount = countMatchingLivePlans(after, planId);
          userPlanIds = confirmedTopUpUserPlanIds(before, after, response, planId, row.lineId);
          // Count rising (stacked) OR the POST's new user-plan live (replaced).
          return afterCount > beforeCount || (userPlanIds?.length ?? 0) > 0;
        },
        markConfirmed: async () => { await opts.onAttachConfirmed?.(afterCount, userPlanIds); },
      });
      if (submitted.outcome === "unknown") return unknown(submitted.detail);
      if (submitted.outcome === "rejected") {
        return {
          outcome: "failed", lineId: row.lineId, planId, detail: submitted.detail,
          submissionDisposition: submitted.submitted ? "definitive_rejection" : "not_submitted_retryable",
        };
      }
      // Clear any stale error marker; never touch the line's primary
      // subscription link — the top-up lives on its own subscription row.
      // Non-fatal: the attach already happened and is durably marked.
      try {
        await db
          .update(oxioLines)
          .set({ planId, updatedAt: sql`CURRENT_TIMESTAMP` })
          .where(eq(oxioLines.id, row.id));
      } catch (localErr) {
        console.warn(`[oxio-plan-attach] line ${row.lineId}: post-attach local line update failed (non-fatal): ${(localErr as Error).message}`);
      }
      console.log(
        `[oxio-plan-attach] line ${row.lineId}: TOP-UP user-plan created for plan ${planId} (live count ${beforeCount}→${afterCount})`,
      );
      return {
        outcome: "attached",
        lineId: row.lineId,
        planId,
        userPlanIds,
        detail: `Top-up user-plan created on Dot (line now has ${afterCount} live plan${afterCount === 1 ? "" : "s"} of this type)`,
        submissionDisposition: "confirmed",
      };
    });
  } catch (err) {
    if (err instanceof AttachLockUnavailableError) {
      console.warn(`[oxio-plan-attach] line ${row.lineId}: top-up — ${err.message}`);
      return {
        outcome: "failed",
        lineId: row.lineId,
        planId,
        detail: err.message,
        submissionDisposition: "not_submitted_retryable",
      };
    }
    if (
      topUpUnexpectedFailureOutcome({
        postAttempted,
        definitivePostRejection,
      }) === "unknown"
    ) {
      return unknown(
        `Unexpected failure after the carrier POST may have been submitted: ${(err as Error).message}`,
      );
    }
    if (isLineWrongStateError(err)) {
      return {
        outcome: "failed",
        lineId: row.lineId,
        planId,
        detail: "Dot rejected the top-up because the line is not activated",
        submissionDisposition: "definitive_rejection",
      };
    }
    const msg = err instanceof OxioError ? `Dot ${err.status}: ${err.message}` : (err as Error).message;
    console.error(`[oxio-plan-attach] line ${row.lineId}: top-up attach failed — ${msg}`);
    await recordAndMaybeNotifyAttachFailure(row.id, row.lineId, planId, msg, "plan attach failed", opts.ownerUserId);
    return {
      outcome: "failed",
      lineId: row.lineId,
      planId,
      detail: msg,
      submissionDisposition:
        err instanceof OxioError
          ? (
              carrierPostStatusIsDefinitiveRejection(err.status)
                ? "definitive_rejection"
                : "not_submitted_retryable"
            )
          : "not_submitted_retryable",
    };
  }
}

/**
 * Resolve the single line a Global PAYG top-up should land on: prefer the
 * line linked to `preferredSubscriptionId` (the user's original PAYG
 * subscription), else an unambiguous single line. Multiple candidate lines
 * with no clear link → null (callers refuse rather than guess).
 */
export async function resolveTopUpTargetLine(
  userId: string,
  preferredSubscriptionId?: number | null,
  target?: { lineId: string; baseSubscriptionId: number; planId: string; recoveryOnly?: boolean },
): Promise<{ id: string; lineId: string; status: string | null } | null> {
  const rows = await currentEnvLinesForUser(userId);
  if (target) {
    // No single-line fallback for explicit targets. The current-environment,
    // unarchived ownership predicate is enforced by currentEnvLinesForUser.
    const matches = rows.filter((row) =>
      row.lineId === target.lineId && row.subscriptionId === target.baseSubscriptionId &&
      // GET /lines can omit planId for post-activation user-plans. The linked
      // base subscription is authoritative; reject a conflicting cached plan.
      (target.recoveryOnly || row.planId == null || row.planId === target.planId),
    );
    return matches.length === 1 ? matches[0] : null;
  }
  if (rows.length === 0) return null;
  const linked =
    preferredSubscriptionId != null
      ? rows.find((r) => r.subscriptionId === preferredSubscriptionId)
      : undefined;
  if (linked) return { id: linked.id, lineId: linked.lineId, status: linked.status };
  if (rows.length === 1) return { id: rows[0].id, lineId: rows[0].lineId, status: rows[0].status };
  return null;
}

/**
 * Admin retry affordance: run the safeguarded reconcile over every
 * current-environment line a user owns. Lines with a live plan come back
 * `already_attached`/`skipped` — never duplicated.
 */
export async function reconcileUserLinePlans(userId: string): Promise<PlanAttachResult[]> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return [{ outcome: "skipped", detail: "Dot credentials not configured" }];
  }
  const rows = await currentEnvLinesForUser(userId);
  if (rows.length === 0) {
    return [{ outcome: "skipped", detail: "No current-environment Dot line on file for this user" }];
  }
  const results: PlanAttachResult[] = [];
  for (const row of rows) {
    results.push(
      await reconcileLinePlan({
        id: row.id,
        lineId: row.lineId,
        userId: row.userId,
        status: row.status,
        storedPlanId: row.planId,
        subscriptionId: row.subscriptionId,
        oxioReportedPlanId: null,
      }),
    );
  }
  return results;
}

/**
 * Reconcile pass: for every current-environment ACTIVE line whose owner has an
 * active subscription, ensure Dot has that subscription's plan attached.
 * Used by the periodic line-status sync so existing lines (activated before
 * plan attachment existed) self-heal without manual intervention.
 *
 * `oxioReportedPlanId` is the planId Dot returned for the line just now (from
 * GET /v3/lines/{lineId}); when it already matches, nothing is sent.
 */
export async function reconcileLinePlan(row: {
  id: string;
  lineId: string;
  userId: string;
  status: string | null;
  storedPlanId: string | null;
  subscriptionId: number | null;
  oxioReportedPlanId: string | null;
}): Promise<PlanAttachResult> {
  // Dot reports activated lines as "ACTIVATED" (not "ACTIVE") — accept both.
  const status = (row.status || "").toUpperCase();
  if (status !== "ACTIVATED" && status !== "ACTIVE") {
    return { outcome: "skipped", lineId: row.lineId, detail: `Line not activated (${status || "unknown"})` };
  }
  // The plan that should be live on the line comes from the subscription the
  // line is LINKED to. Unlinked lines only reconcile when the owner has
  // exactly one active subscription (unambiguous); otherwise skip — never
  // guess between multiple subscriptions.
  const activeSubs = await db
    .select({ id: userSubscriptions.id, planId: userSubscriptions.planId })
    .from(userSubscriptions)
    .where(and(eq(userSubscriptions.userId, row.userId), eq(userSubscriptions.status, "active")));
  let sub: { id: number; planId: string | null } | undefined;
  if (row.subscriptionId != null) {
    sub = activeSubs.find((s) => s.id === row.subscriptionId);
    if (!sub) {
      return {
        outcome: "skipped",
        lineId: row.lineId,
        detail: "Linked subscription is not active",
      };
    }
  } else if (activeSubs.length === 1) {
    sub = activeSubs[0];
  } else {
    return {
      outcome: "skipped",
      lineId: row.lineId,
      detail:
        activeSubs.length === 0
          ? "No active subscription for owner"
          : "Line not linked to a subscription and owner has multiple active subscriptions",
    };
  }
  if (!sub.planId) {
    return { outcome: "skipped", lineId: row.lineId, detail: "Active subscription has no plan" };
  }
  if (!isVerifiedOxioPlanId(sub.planId)) {
    return {
      outcome: "skipped",
      lineId: row.lineId,
      planId: sub.planId,
      detail: "Plan has no verified Dot plan mapping — not sent to the carrier network",
    };
  }
  // Note: line.planId from GET /v3/lines is NOT authoritative for user-plans
  // (it stays empty on lines whose plan was added post-activation), so
  // attachPlanToLineRow checks the line's live user-plans itself before
  // creating one — a matching live user-plan yields `already_attached`.
  return attachPlanToLineRow(
    { id: row.id, lineId: row.lineId, storedPlanId: row.storedPlanId, subscriptionId: row.subscriptionId },
    sub.planId,
    sub.id,
    { ownerUserId: row.userId },
  );
}
