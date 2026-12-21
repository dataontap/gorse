/**
 * Task #713 — Global PAYG data top-up.
 *
 * A top-up = one more Global PAYG allotment (+1GB) for a subscriber who
 * already holds an active line and an active Global PAYG subscription.
 * Each top-up is its own subscription row (metadata.topUp = true) with its
 * own order and independent 30-day validity, and — where the plan has a
 * verified Dot mapping — a DELIBERATE additional user-plan stacked on the
 * line via attachTopUpPlanToLine. The line keeps its original subscription
 * as the primary link; top-ups never overwrite it.
 *
 * Used by both the subscriber self-service route and the admin
 * act-on-behalf route; eligibility is enforced here, not in the UI.
 */
import { db, transactionDb } from "@shared/db";
import { plans, payments, type UserSubscription } from "@shared/schema";
import { eq, or, sql } from "drizzle-orm";
import * as storage from "./storage";
import {
  attachTopUpPlanToLine,
  resolveTopUpTargetLine,
  readTopUpRecoverySnapshot,
  withTopUpRecoveryLock,
  getTopUpAttachMode,
  type PlanAttachResult,
} from "./oxio-plan-attach";
import { randomUUID } from "node:crypto";
import { notifyUser } from "./notification-targeting";
import { getOxioConfig } from "./oxio-client";
import { TOPUP_ORDER_PROVENANCE, withOrderPaymentProvenance } from "./order-payment-provenance";
import { topUpPriceSnapshot } from "./topup-submission";

export type TopUpSource = "self_service" | "admin" | "auto_reload";
export interface TopUpOptions {
  /** Stable caller intent, never reused to authorize a replacement purchase. */
  intentId?: string;
  /** Exact canonical line/base binding; absence preserves manual selection. */
  target?: { lineId: string; baseSubscriptionId: number };
  /** Reconcile only this durable intent. Never reserves, replaces or POSTs. */
  recoveryOnly?: boolean;
  /** Local retirement of a proven pre-submit automatic intent, under both locks. */
  retireUnsubmitted?: boolean;
  /** Runs inside the carrier line lock before approval and the durable POST fence. */
  beforeSubmit?: (context: {
    subscriptionId: number; lineId: string; planId: string; amount: string; currency: string;
  }) => Promise<void>;
}

export class TopUpError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
    /** True when a reservation is preserved and awaits carrier reconciliation. */
    public pendingReconcile = false,
    /** Set only with durable proof that this intent never submitted a POST. */
    public definitelyNotSubmitted = false,
  ) {
    super(message);
  }
}

/** Existing Dot manual sales are not BOSS/catalog publication decisions. */
export function assertManualTopUpCarrierReady(planId: string): void {
  const mode = getTopUpAttachMode(planId);
  if (!mode.live) {
    throw new TopUpError("Manual top-ups are temporarily unavailable because the carrier connection or verified plan mapping is unavailable.", 409);
  }
}

/** The Global PAYG catalog plan (the only top-up-able plan for now). */
export async function getGlobalPaygPlan() {
  const [plan] = await db
    .select()
    .from(plans)
    .where(
      or(
        eq(plans.planIdentifier, "PLAN-PAYG-GLOBAL-001"),
        sql`UPPER(COALESCE(${plans.name}, '')) = 'GLOBAL PAYG'`,
      ),
    )
    .orderBy(sql`(${plans.planIdentifier} = 'PLAN-PAYG-GLOBAL-001') DESC`)
    .limit(1);
  return plan ?? null;
}

/**
 * Top-ups are chargeable and NOT naturally idempotent (each one is a new
 * row by design), so the whole purchase flow is serialized per user with an
 * in-process mutex and a cross-instance purchase guard. Only incoming
 * automatic purchases have a completed-sale cooldown. Distinct human requests
 * deliberately buy distinct allotments; exact intents and unknown outcomes
 * remain fenced for every source.
 */
const TOPUP_DEDUPE_MS = 5_000;
const userTopUpChains = new Map<string, Promise<unknown>>();

function withUserTopUpLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = userTopUpChains.get(userId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  userTopUpChains.set(userId, tail);
  void tail.then(() => {
    // Free the slot once this chain has fully drained.
    if (userTopUpChains.get(userId) === tail) userTopUpChains.delete(userId);
  });
  return next;
}

const ACTIVE_LINE_STATUSES = new Set(["ACTIVATED", "ACTIVE"]);

type TopUpPlanSummary = { id: string; name: string | null; price: string | null; currency: string | null };
type TopUpBaseSubscription = Pick<UserSubscription, "id" | "planId" | "status" | "metadata">;
type TopUpAvailabilityReaders = {
  getPlan: () => Promise<TopUpPlanSummary | null>;
  getSubscriptions: (userId: string) => Promise<readonly TopUpBaseSubscription[]>;
  resolveLine: typeof resolveTopUpTargetLine;
  assertReady: (planId: string) => Promise<void>;
};

export async function resolveTopUpEligibility(
  userId: string,
  planId: string,
  readers: Pick<TopUpAvailabilityReaders, "getSubscriptions" | "resolveLine">,
  target?: TopUpOptions["target"],
) {
  const subs = await readers.getSubscriptions(userId);
  const baseSub = subs.find((s) =>
    s.planId === planId && s.status === "active" &&
    (!target || s.id === target.baseSubscriptionId) &&
    (s.metadata as Record<string, unknown> | null)?.topUp !== true,
  );
  if (!baseSub) {
    throw new TopUpError("Top-ups require an active Global PAYG subscription — subscribe to the plan first", 409);
  }
  const line = await readers.resolveLine(userId, baseSub.id, target ? { ...target, planId } : undefined);
  if (!line) {
    throw new TopUpError("Top-ups require an active line — no unambiguous current-environment line found for this user", 409);
  }
  if (!ACTIVE_LINE_STATUSES.has((line.status || "").toUpperCase())) {
    throw new TopUpError(`Top-ups require an ACTIVE line — this line is ${line.status || "in an unknown state"}`, 409);
  }
  return { baseSub, line };
}

/** Read-only owned-plan availability, independent of the public new-sales listing. */
export async function getGlobalPaygTopUpOptions(
  userId: string,
  readers: TopUpAvailabilityReaders = {
    getPlan: getGlobalPaygPlan,
    getSubscriptions: storage.getUserSubscriptions,
    resolveLine: resolveTopUpTargetLine,
    assertReady: async (planId) => {
      assertManualTopUpCarrierReady(planId);
      await assertOrderUniqIndex();
    },
  },
): Promise<{ eligible: boolean; reason: string | null; plan: TopUpPlanSummary | null }> {
  if (!userId) throw new TopUpError("Authentication required", 401);
  const canonical = await readers.getPlan();
  if (!canonical) return { eligible: false, reason: "Global PAYG plan not found in the catalog", plan: null };
  // The canonical row may include carrier/configuration metadata. Never send
  // it through this small subscriber-facing commercial projection.
  const plan = { id: canonical.id, name: canonical.name, price: canonical.price, currency: canonical.currency };
  try {
    await resolveTopUpEligibility(userId, plan.id, readers);
    try {
      topUpPriceSnapshot(plan.price, plan.currency);
    } catch {
      throw new TopUpError("Top-up price and currency must be configured before mock approval", 409);
    }
    await readers.assertReady(plan.id);
    return { eligible: true, reason: null, plan };
  } catch (error) {
    if (error instanceof TopUpError) return { eligible: false, reason: error.message, plan };
    throw error;
  }
}

export interface TopUpResult {
  subscription: Awaited<ReturnType<typeof storage.createUserSubscription>>;
  oxioPlan: PlanAttachResult;
  purchasedUserPlanIds?: string[];
  plan: { id: string; name: string | null; price: string | null; currency: string | null };
}

/**
 * Completed pre-intent purchases are history, not new catalogue assignments.
 * Never apply this exception to a reservation or to an existing ledger.
 */
export async function isSettledLegacyTopUp(
  subscriptionId: number,
  userId: string,
  planId: string,
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT 1 FROM user_subscriptions s
     WHERE s.id=${subscriptionId} AND s.user_id=${userId} AND s.plan_id=${planId}
       AND s.status='active' AND s.metadata->>'topUp'='true'
       AND s.metadata->>'attachOutcome'='attached'
       AND s.metadata->>'source' IN ('self_service','admin')
       AND NOT (s.metadata ? 'fulfillmentPath')
       AND NOT (s.metadata ? 'topUpIntentId')
       AND NOT (s.metadata ? 'paymentMode')
       AND EXISTS (
         SELECT 1 FROM orders o WHERE o.subscription_id=s.id
           AND o.user_id=s.user_id AND o.plan_id=s.plan_id
           AND o.order_type='topup_activated' AND o.status='completed'
       )
       AND NOT EXISTS (
         SELECT 1 FROM catalog_assignments a
          WHERE a.subscription_id=s.id OR a.service_instance_key='subscription:'||s.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM service_fulfillment_orders f
          WHERE f.subscription_id=s.id
             OR (f.user_id=s.user_id AND f.idempotency_key='topup:'||s.id)
       )
  `);
  return (result.rows ?? []).length === 1;
}

/**
 * Create and activate a Global PAYG top-up for `userId`.
 * `actor` is who initiated it (the subscriber themself or an admin).
 */
export async function performGlobalPaygTopUp(
  userId: string,
  actor: { userId: string; role: string },
  source: TopUpSource,
  options: TopUpOptions = {},
): Promise<TopUpResult> {
  if (options.intentId !== undefined &&
      (typeof options.intentId !== "string" || !options.intentId.trim() || options.intentId.length > 200)) {
    throw new TopUpError("Invalid top-up intent identity");
  }
  if (options.target !== undefined &&
      (!options.target || typeof options.target.lineId !== "string" || !options.target.lineId.trim() ||
       !Number.isSafeInteger(options.target.baseSubscriptionId) || options.target.baseSubscriptionId <= 0)) {
    throw new TopUpError("Invalid canonical top-up target");
  }
  if (options.recoveryOnly && (!options.intentId || !options.target)) {
    throw new TopUpError("Recovery requires an exact durable intent and canonical target");
  }
  if (options.retireUnsubmitted && (!options.recoveryOnly || source !== "auto_reload")) {
    throw new TopUpError("Retirement requires exact automatic recovery-only mode");
  }
  if (source === "auto_reload" && (!options.intentId || (!options.recoveryOnly && !options.beforeSubmit))) {
    throw new TopUpError("Automatic top-ups require a durable intent and final eligibility check");
  }
  if (source === "auto_reload") actor = { userId, role: "automation" };
  // Serialize the entire purchase per user. Distinct human requests may each
  // purchase after the prior request finishes; automatic requests also dedupe.
  return withUserTopUpLock(userId, () => doPerformGlobalPaygTopUp(userId, actor, source, options));
}

/**
 * Atomically claim the cross-instance purchase guard for user+plan.
 * The guard row persists after completion so the automatic-only cooldown is
 * database-enforced. Human requests bypass that cooldown, never an in-flight
 * holder. Returns the claim token on success, null when admission is refused.
 */
/**
 * How long a HELD guard must be stale before another instance may take it
 * over. A live request finishes in seconds (HTTP timeouts bound every
 * carrier call); only a crashed holder ever ages past this horizon, so
 * takeover can never race a still-executing owner.
 */
const GUARD_TAKEOVER_MS = 10 * 60 * 1000;
async function claimPurchaseGuard(userId: string, planId: string, source: TopUpSource): Promise<string | null> {
  const token = randomUUID();
  const res = await db.execute(sql`
    INSERT INTO topup_purchase_guards (user_id, plan_id, claimed_at, claim_token, held)
    VALUES (${userId}, ${planId}, NOW(), ${token}, TRUE)
    ON CONFLICT (user_id, plan_id) DO UPDATE
      SET claimed_at = NOW(), claim_token = EXCLUDED.claim_token, held = TRUE
      WHERE (topup_purchase_guards.held IS NOT TRUE
             AND (${source !== "auto_reload"}::boolean
                  OR topup_purchase_guards.claimed_at < NOW() - make_interval(secs => ${TOPUP_DEDUPE_MS / 1000})))
         OR topup_purchase_guards.claimed_at < NOW() - make_interval(secs => ${GUARD_TAKEOVER_MS / 1000})
    RETURNING claim_token
  `);
  if ((res.rows ?? []).length > 0) return token;
  // neon-http RETURNING can be empty on success — confirm by token.
  const check = await db.execute(sql`
    SELECT 1 FROM topup_purchase_guards
     WHERE user_id = ${userId} AND plan_id = ${planId} AND claim_token = ${token}
  `);
  return (check.rows ?? []).length > 0 ? token : null;
}

export function topUpReservationRecoveryDecision(params: {
  recordedOutcome?: unknown;
  baselineCount: number | null;
  liveCount: number | null;
  /** The new user-plan id Dot returned from the original POST is live now. */
  capturedIdLive?: boolean;
}):
  | { state: "resume"; outcome: "attached" | "skipped" }
  | { state: "pending" }
  | { state: "void_no_post" } {
  if (
    params.recordedOutcome === "attached" ||
    params.recordedOutcome === "skipped"
  ) {
    return {
      state: "resume",
      outcome: params.recordedOutcome,
    };
  }
  if (params.recordedOutcome === "definitive_rejection") {
    return { state: "void_no_post" };
  }
  // Dot replaces (rather than stacks) a live same-plan user-plan, so the
  // count may not rise; the POST's own returned identity being live is proof.
  if (params.capturedIdLive) {
    return { state: "resume", outcome: "attached" };
  }
  if (params.baselineCount == null) {
    return params.recordedOutcome === "unknown"
      ? { state: "pending" }
      : { state: "void_no_post" };
  }
  if (
    params.liveCount != null &&
    params.liveCount > params.baselineCount
  ) {
    return { state: "resume", outcome: "attached" };
  }
  return { state: "pending" };
}

/**
 * Release guard ownership. `soldOrPending=true` keeps the automatic cooldown
 * running from now (any sale completed, or an unknown outcome awaits
 * reconciliation); false clears it so the user can retry immediately
 * (nothing was sold).
 */
async function releasePurchaseGuard(
  userId: string,
  planId: string,
  token: string,
  soldOrPending: boolean,
): Promise<void> {
  await db.execute(sql`
    UPDATE topup_purchase_guards
       SET held = FALSE,
           claimed_at = CASE WHEN ${soldOrPending} THEN NOW() ELSE to_timestamp(0) END
     WHERE user_id = ${userId} AND plan_id = ${planId} AND claim_token = ${token}
  `);
}

type TopUpFulfillmentAcknowledgement = {
  fulfillment: { id: string } | null;
  replayed: boolean;
};

/**
 * The reservation, its canonical assignment, and its fulfillment
 * acknowledgement are one durable intent.  In particular, do not leave a
 * reservation committed without the child operation that records what happens
 * to its carrier attach.
 */
async function reserveTopUpWithFulfillment(
  userId: string,
  planId: string,
  baseSubId: number,
  lineId: string,
  source: string,
  token: string,
  snapshot: { amount: string; currency: string },
  intentId: string,
  actor: { userId: string; role: string },
): Promise<{ subscriptionId: number; acknowledgement: TopUpFulfillmentAcknowledgement }> {
  return transactionDb.transaction(async (tx) => {
    const automaticFence = source === "auto_reload" && intentId.startsWith("live-test:") ? await tx.execute(sql`
      SELECT 1 FROM auto_reload_live_attempts a JOIN auto_reload_live_items i ON i.id=a.item_id
      WHERE a.intent_id=${intentId} AND a.state='helper_started' AND i.user_id=${userId}
        AND i.carrier_line_id=${lineId} AND i.snapshot->>'planId'=${planId}
        AND i.snapshot->>'baseSubscriptionId'=${String(baseSubId)}
        AND a.amount=${snapshot.amount} AND a.currency=${snapshot.currency}
    `) : null;
    const nativeManual = source === "self_service" || source === "admin" || !!automaticFence?.rows.length;
    if (nativeManual) assertManualTopUpCarrierReady(planId);
    const reserved = await reserveTopUpRow(
      userId, planId, baseSubId, lineId, source, token, snapshot, intentId, actor, tx,
    );
    let subscriptionId = Number(
      (reserved.rows?.[0] as { id?: number } | undefined)?.id ?? NaN,
    );
    if (!Number.isFinite(subscriptionId)) {
      // neon can omit RETURNING fields.  This lookup is deliberately scoped to
      // this reservation intent; never let an invalid id reach canonical writes.
      const byToken = await tx.execute(sql`
        SELECT id FROM user_subscriptions
         WHERE user_id = ${userId} AND plan_id = ${planId}
           AND (metadata->>'reservationToken') = ${token}
         LIMIT 1
      `);
      subscriptionId = Number(
        (byToken.rows?.[0] as { id?: number } | undefined)?.id ?? NaN,
      );
    }
    if (!Number.isFinite(subscriptionId)) {
      throw new TopUpError(
        "A top-up could not be reserved safely — please try again",
        409,
      );
    }

    // The reservation itself is the existing Dot durable intent. Do not invent
    // catalogue approvals or revisions merely to create a BOSS ledger entry.
    if (nativeManual) {
      await tx.execute(sql`
        UPDATE user_subscriptions
        SET metadata = metadata || '{"fulfillmentPath":"oxio_native_manual"}'::jsonb
        WHERE id=${subscriptionId} AND user_id=${userId} AND plan_id=${planId}
          AND metadata->>'reservationToken'=${token}
      `);
      return { subscriptionId, acknowledgement: { fulfillment: null, replayed: false } };
    }

    const { assignCanonicalSubscription } = await import("./canonical-catalog");
    const assignment = await assignCanonicalSubscription(subscriptionId, {
      database: tx,
    });
    const { acknowledgeSubscriptionFulfillment } = await import("./service-order-orchestrator");
    const acknowledgement = await acknowledgeSubscriptionFulfillment({
      userId,
      subscriptionId,
      catalogAssignmentId: assignment?.id ?? null,
      planId,
      idempotencyKey: `topup:${subscriptionId}`,
      orderKind: "topup",
      includeCatalogOperations: false,
      requestedResources: { oxioLineId: lineId },
      additionalOperations: [{
        key: "oxio",
        target: "oxio",
        contractVersion: "existing-oxio-adapter",
        request: { lineId, planId, operation: "attach_topup_plan" },
      }],
    }, { database: tx });
    return { subscriptionId, acknowledgement };
  });
}

/**
 * Older reservations can predate the atomic reservation boundary.  Recreate
 * their assignment and acknowledgement together before recording their
 * deterministic recovery result.
 */
async function ensureTopUpFulfillment(
  userId: string,
  subscriptionId: number,
  planId: string,
  lineId: string,
  metadata: Record<string, unknown>,
): Promise<TopUpFulfillmentAcknowledgement> {
  if (!Number.isFinite(subscriptionId)) {
    throw new TopUpError("An interrupted top-up has an invalid reservation id", 500, true);
  }
  // Route recovery using the durable reservation, never today's caller/source.
  // Old catalogue-backed intents must retain their original ledger semantics.
  if (metadata.fulfillmentPath === "oxio_native_manual") {
    const autoFence = metadata.source === "auto_reload" ? await transactionDb.execute(sql`
      SELECT 1 FROM auto_reload_live_attempts a JOIN auto_reload_live_items i ON i.id=a.item_id
      WHERE a.intent_id=${String(metadata.topUpIntentId)} AND i.user_id=${userId}
        AND i.carrier_line_id=${lineId} AND i.snapshot->>'planId'=${planId}
    `) : null;
    if (metadata.topUp !== true || (!["self_service", "admin"].includes(String(metadata.source)) && !autoFence?.rows.length) ||
        metadata.lineId !== lineId) {
      throw new TopUpError("Interrupted top-up fulfillment identity is inconsistent", 409, true);
    }
    return { fulfillment: null, replayed: true };
  }
  return transactionDb.transaction(async (tx) => {
    const { assignCanonicalSubscription } = await import("./canonical-catalog");
    const assignment = await assignCanonicalSubscription(subscriptionId, {
      database: tx,
    });
    const { acknowledgeSubscriptionFulfillment } = await import("./service-order-orchestrator");
    return acknowledgeSubscriptionFulfillment({
      userId,
      subscriptionId,
      catalogAssignmentId: assignment?.id ?? null,
      planId,
      idempotencyKey: `topup:${subscriptionId}`,
      orderKind: "topup",
      includeCatalogOperations: false,
      requestedResources: { oxioLineId: lineId },
      additionalOperations: [{
        key: "oxio",
        target: "oxio",
        contractVersion: "existing-oxio-adapter",
        request: { lineId, planId, operation: "attach_topup_plan" },
      }],
    }, { database: tx });
  });
}

async function settleTopUpFulfillment(
  acknowledgement: TopUpFulfillmentAcknowledgement,
  localOrderId: number,
  outcome: "attached" | "skipped",
  lineId: string,
  detail: string | null,
): Promise<void> {
  if (!acknowledgement.fulfillment) return; // Native outcome/order already persisted on the reservation.
  const {
    applyFulfillmentOperationOutcome,
    linkFulfillmentLocalOrder,
  } = await import("./service-order-orchestrator");
  // Link before terminalizing the child.  A process interruption is repaired
  // from the durable attach marker below, rather than leaving a completed
  // carrier outcome permanently detached from its commercial order.
  await linkFulfillmentLocalOrder(acknowledgement.fulfillment.id, localOrderId);
  await applyFulfillmentOperationOutcome({
    fulfillmentOrderId: acknowledgement.fulfillment.id,
    operationKey: "oxio",
    status: outcome === "skipped" ? "simulated" : "confirmed",
    confirmedResources: { oxioLineId: lineId },
    confirmedSnapshot: { outcome, detail, lineId },
  });
}

async function recordTopUpFulfillmentFailure(
  acknowledgement: TopUpFulfillmentAcknowledgement,
  code: string,
  message: string | null | undefined,
): Promise<void> {
  if (!acknowledgement.fulfillment) return;
  const { applyFulfillmentOperationOutcome } = await import("./service-order-orchestrator");
  await applyFulfillmentOperationOutcome({
    fulfillmentOrderId: acknowledgement.fulfillment.id,
    operationKey: "oxio",
    status: "failed",
    failureCode: code,
    failureMessage: message ?? undefined,
  });
}

async function recordTopUpFulfillmentPending(
  acknowledgement: TopUpFulfillmentAcknowledgement,
  lineId: string,
  detail: string | null,
): Promise<void> {
  if (!acknowledgement.fulfillment) return;
  const { applyFulfillmentOperationOutcome } = await import("./service-order-orchestrator");
  await applyFulfillmentOperationOutcome({
    fulfillmentOrderId: acknowledgement.fulfillment.id,
    operationKey: "oxio",
    status: "in_progress",
    confirmedSnapshot: { outcome: "unknown", detail, lineId },
  });
}

/** The DB one-order-per-top-up constraint must exist before we sell. */
let orderUniqIndexVerified = false;
async function assertOrderUniqIndex(): Promise<void> {
  if (orderUniqIndexVerified) return;
  const res = await db.execute(sql`
    SELECT 1 FROM pg_indexes WHERE indexname = 'orders_topup_activated_uniq'
  `);
  if ((res.rows ?? []).length === 0) {
    throw new TopUpError(
      "Top-ups are temporarily unavailable — a required billing safeguard is missing. Try again shortly.",
      503,
    );
  }
  orderUniqIndexVerified = true;
}

async function doPerformGlobalPaygTopUp(
  userId: string,
  actor: { userId: string; role: string },
  source: TopUpSource,
  options: TopUpOptions,
): Promise<TopUpResult> {
  const plan = await getGlobalPaygPlan();
  if (!plan) throw new TopUpError("Global PAYG plan not found in the catalog", 404);
  // Fail before reserving/attaching when the catalog implies an unsupported
  // direct carrier command. The actual Dot operation is added separately.
  const { resolvePlanFulfillmentPlan } = await import("./service-order-orchestrator");
  if (!options.recoveryOnly) {
    if (source === "self_service" || source === "admin" ||
        (source === "auto_reload" && options.intentId?.startsWith("live-test:"))) assertManualTopUpCarrierReady(plan.id);
    else await resolvePlanFulfillmentPlan(plan.id);
  }

  // Cross-instance serialization: claim the DB guard before ANY recovery or
  // purchase work. Everything below (recovery resume, order repair, the new
  // sale) runs under this claim, so two instances can never process the
  // same reservation concurrently; only incoming automatic purchases also
  // observe the completed-sale cooldown.
  const guardToken = await claimPurchaseGuard(userId, plan.id, source);
  if (!guardToken) {
    throw new TopUpError(
      "A top-up for this account was just processed or is in progress — try again in a few seconds",
      409,
    );
  }
  try {
    const result = await doGuardedGlobalPaygTopUp(userId, actor, source, plan, options, guardToken);
    // Sale completed (or a prior one was resumed): release ownership but
    // keep the dedupe window running from now.
    await releasePurchaseGuard(userId, plan.id, guardToken, true).catch(() => {});
    return result;
  } catch (err) {
    // Unknown carrier outcomes keep the dedupe window (the reservation is
    // preserved and awaits reconciliation); every other thrown path sold
    // nothing (attach failures void the reservation first), so clear the
    // window and let the user retry immediately.
    const pendingReconcile = err instanceof TopUpError && err.pendingReconcile === true;
    await releasePurchaseGuard(userId, plan.id, guardToken, pendingReconcile).catch(() => {});
    throw err;
  }
}

async function doGuardedGlobalPaygTopUp(
  userId: string,
  actor: { userId: string; role: string },
  source: TopUpSource,
  plan: NonNullable<Awaited<ReturnType<typeof getGlobalPaygPlan>>>,
  options: TopUpOptions,
  guardToken: string,
): Promise<TopUpResult> {
  // Same owned-subscription and canonical-line checks as the read-only options.
  // Purchase-time checks remain authoritative even if options were cached.
  const { baseSub, line } = options.recoveryOnly
    ? await resolveTopUpRecoveryOwnership(userId, plan.id, options.target!)
    : await resolveTopUpEligibility(userId, plan.id, {
    getSubscriptions: storage.getUserSubscriptions,
    resolveLine: resolveTopUpTargetLine,
  }, options.target);

  // ── Durable-intent recovery (runs before ANY new purchase) ─────────────
  // (a) Active rows can have been interrupted after local activation, after
  // order creation, or after either fulfillment write.  Repair the order and
  // then settle any carrier outcome that was already durably recorded.  This
  // covers both the old orderless-row repair and a crash between activation,
  // fulfillment outcome recording, and local-order linking.
  const activatedTopUps = await db.execute(sql`
    SELECT s.id, s.metadata
      FROM user_subscriptions s
     WHERE s.user_id = ${userId} AND s.plan_id = ${plan.id}
       AND s.status = 'active' AND (s.metadata->>'topUp') = 'true'
     ORDER BY s.id ASC
  `);
  for (const raw of (activatedTopUps.rows ?? []) as Array<{
    id: number;
    metadata: Record<string, unknown> | null;
  }>) {
    if (options.intentId && raw.metadata?.topUpIntentId !== options.intentId) continue;
    if (!options.intentId && options.target &&
        (raw.metadata?.lineId !== options.target.lineId ||
         raw.metadata?.topUpOf !== options.target.baseSubscriptionId)) continue;
    assertTopUpRecoveryBinding(raw.metadata ?? {}, options);
    const subscriptionId = Number(raw.id);
    if (!Number.isFinite(subscriptionId)) {
      throw new TopUpError("An active top-up has an invalid subscription id", 500, true);
    }
    if (!options.intentId && !raw.metadata?.fulfillmentPath &&
        !raw.metadata?.topUpIntentId && !raw.metadata?.paymentMode &&
        await isSettledLegacyTopUp(subscriptionId, userId, plan.id)) continue;
    let activationOrder = await getTopUpActivationOrder(subscriptionId);
    if (!activationOrder) {
      console.warn(`[topup] repairing missing order for active top-up ${subscriptionId} (user ${userId})`);
      const orderNumber = await storage.generateOrderNumber();
      try {
        activationOrder = await storage.createOrder(withOrderPaymentProvenance({
          orderNumber,
          userId,
          subscriptionId,
          planId: plan.id,
          orderType: "topup_activated",
          status: "completed",
          source: typeof raw.metadata?.source === "string" ? raw.metadata.source : source,
          actorId: typeof raw.metadata?.actorId === "string" ? raw.metadata.actorId : actor.userId,
          actorRole: typeof raw.metadata?.actorRole === "string" ? raw.metadata.actorRole : actor.role,
          previousState: "created",
          newState: "active",
          metadata: {
            topUp: true, repaired: true,
            paymentAmount: raw.metadata?.paymentAmount,
            paymentCurrency: raw.metadata?.paymentCurrency,
            topUpIntentId: raw.metadata?.topUpIntentId,
          },
          completedAt: new Date(),
        }, { ...TOPUP_ORDER_PROVENANCE, source: String(raw.metadata?.source ?? source) }));
      } catch (err) {
        // orders_topup_activated_uniq: another instance repaired it first.
        if ((err as { code?: string })?.code !== "23505") throw err;
        activationOrder = await getTopUpActivationOrder(subscriptionId);
      }
    }
    const recordedOutcome = raw.metadata?.attachOutcome;
    const outcome = recordedOutcome === "attached" || recordedOutcome === "skipped"
      ? recordedOutcome
      : null;
    // Do not invent a carrier success for legacy rows without a durable
    // outcome marker. Their commercial repair is still safe; only proven
    // outcomes are terminalized in the fulfillment ledger.
    if (activationOrder && outcome) {
      const acknowledgement = await ensureTopUpFulfillment(
        userId,
        subscriptionId,
        plan.id,
        typeof raw.metadata?.lineId === "string" ? raw.metadata.lineId : line.lineId,
        raw.metadata ?? {},
      );
      await settleTopUpFulfillment(
        acknowledgement,
        activationOrder.id,
        outcome,
        typeof raw.metadata?.lineId === "string" ? raw.metadata.lineId : line.lineId,
        "recovered after interrupted top-up activation",
      );
    }
    if (options.intentId && raw.metadata?.topUpIntentId === options.intentId) {
      const subscription = await storage.getUserSubscription(subscriptionId);
      if (!subscription || !outcome) throw new TopUpError("This top-up intent requires reconciliation", 409, true);
      await finishRecoveredMockPayment(userId, subscriptionId, raw.metadata, actor, source);
      await notifyTopUpAdded(userId, subscriptionId, plan);
      const purchasedUserPlanIds = outcome === "attached"
        ? await promoteCapturedTopUpIds(subscriptionId, raw.metadata, String(raw.metadata.lineId), plan.id)
        : undefined;
      return {
        subscription,
        oxioPlan: { outcome, lineId: String(raw.metadata.lineId), planId: plan.id, userPlanIds: purchasedUserPlanIds, detail: "Replayed completed top-up; no new purchase" },
        purchasedUserPlanIds,
        plan: snapshotPlanSummary(plan, raw.metadata),
      };
    }
  }

  // (b) 'created' top-up rows are purchase reservations that never
  //     finished. Reconcile — never void-and-resell an unknown carrier
  //     outcome:
  //     - attachOutcome marker present → attach confirmed; resume.
  //     - no marker, baseline persisted → compare the live
  //       carrier count against the baseline: rose → the POST landed, mark
  //       attached and resume; otherwise remain unresolved.
  //     - no marker, live mode, NO baseline → the crash happened before the
  //       baseline write, which strictly precedes the POST → void safely.
  // Current carrier configuration and elapsed time cannot prove whether an
  // earlier POST was accepted, so neither is used to cancel a reservation.
  const stuckRes = await db.execute(sql`
    SELECT id, metadata FROM user_subscriptions
     WHERE user_id = ${userId} AND plan_id = ${plan.id}
       AND status = 'created' AND (metadata->>'topUp') = 'true'
     ORDER BY id ASC
  `);
  for (const raw of (stuckRes.rows ?? []) as Array<{ id: number; metadata: Record<string, unknown> | null }>) {
    const subscriptionId = Number(raw.id);
    if (!Number.isFinite(subscriptionId)) {
      throw new TopUpError("An interrupted top-up has an invalid subscription id", 500, true);
    }
    const meta = raw.metadata ?? {};
    if (options.intentId && meta.topUpIntentId !== options.intentId) {
      if (options.recoveryOnly) continue;
      throw new TopUpError("Another top-up intent is awaiting reconciliation; no replacement was submitted", 409, true);
    }
    assertTopUpRecoveryBinding(meta, options);
    if (typeof meta.carrierEnvironment === "string" &&
        meta.carrierEnvironment !== getOxioConfig().environment) {
      throw new TopUpError("Previous top-up belongs to a different carrier environment; its fence was preserved", 409, true);
    }
    let resolved: "attached" | "skipped" | null = null;
    let voidReason: string | null = null;
    const baseline =
      typeof meta.attachBaseline === "number" ? meta.attachBaseline : null;
    let liveCount: number | null = null;
    let liveSnapshot: Awaited<ReturnType<typeof readTopUpRecoverySnapshot>> | undefined;
    if (
      baseline != null &&
      typeof meta.lineId === "string" &&
      meta.lineId
    ) {
      try {
        liveSnapshot = await readTopUpRecoverySnapshot(meta.lineId, plan.id);
        liveCount = liveSnapshot.count;
      } catch {
        liveCount = null;
      }
    }
    const captured = meta._oxioPlanResponse as { lineId?: unknown; planId?: unknown; userPlanIds?: unknown } | undefined;
    const capturedId = captured?.lineId === meta.lineId && captured?.planId === plan.id &&
      Array.isArray(captured?.userPlanIds) && captured.userPlanIds.length === 1 &&
      typeof captured.userPlanIds[0] === "string" ? captured.userPlanIds[0] : null;
    const recovery = topUpReservationRecoveryDecision({
      recordedOutcome: meta.attachOutcome ??
        (meta._oxioPlanResponse || meta._oxioPlanAttached ? "unknown" : undefined),
      baselineCount: baseline,
      liveCount,
      capturedIdLive: !!capturedId && !!liveSnapshot?.userPlanIds.includes(capturedId),
    });
    if (recovery.state === "resume") {
      resolved = recovery.outcome;
      if (resolved === "attached") {
        console.warn(
          `[topup] reservation ${subscriptionId}: live count ${baseline}→${liveCount}${capturedId ? ` (returned user-plan live: ${liveSnapshot?.userPlanIds.includes(capturedId)})` : ""} — carrier attach DID land; resuming`,
        );
      }
    } else if (recovery.state === "pending") {
      throw new TopUpError(
        "A previous top-up for this account is still being confirmed with the carrier. No replacement purchase will be submitted.",
        409,
        true,
      );
    } else {
      if (options.recoveryOnly) {
        // A still-created row must not invite a fresh intent that it would
        // subsequently fence. Only successful retirement admits that retry.
        let notSubmitted = false;
        if (options.retireUnsubmitted && canRetireUnsubmittedTopUp(meta)) {
          await retireUnsubmittedTopUp(userId, subscriptionId, plan.id, options, guardToken);
          notSubmitted = true;
        }
        throw new TopUpError(
          notSubmitted ? "This automatic intent was not submitted; no replacement was purchased"
            : "This intent has no recoverable delivery; its reservation was preserved",
          409, !notSubmitted, notSubmitted,
        );
      }
      voidReason =
        "interrupted before carrier baseline was recorded (no POST was sent)";
    }

    if (resolved) {
      console.warn(`[topup] resuming interrupted top-up ${subscriptionId} for user ${userId} (attach ${resolved})`);
      await db.execute(sql`
        UPDATE user_subscriptions
           SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('attachOutcome', ${resolved}::text)
          WHERE id = ${subscriptionId}
      `);
      const acknowledgement = await ensureTopUpFulfillment(
        userId,
        subscriptionId,
        plan.id,
        typeof meta.lineId === "string" ? meta.lineId : line.lineId,
        meta,
      );
      await finishRecoveredMockPayment(userId, subscriptionId, meta, actor, source);
      const purchasedUserPlanIds = resolved === "attached"
        ? await promoteCapturedTopUpIds(subscriptionId, meta, String(meta.lineId), plan.id, liveSnapshot)
        : undefined;
      const { subscription: resumed, order } = await storage.transitionSubscriptionState(
        subscriptionId, "active", reservationActor(meta, actor), "topup_activated",
        {
          topUp: true, resumed: true, source: meta.source ?? source,
          paymentAmount: meta.paymentAmount, paymentCurrency: meta.paymentCurrency,
          topUpIntentId: meta.topUpIntentId,
        },
        { ...TOPUP_ORDER_PROVENANCE, source: String(meta.source ?? source) },
      );
      await settleTopUpFulfillment(
        acknowledgement,
        order.id,
        resolved,
        typeof meta.lineId === "string" ? meta.lineId : line.lineId,
        "recovered from interrupted top-up",
      );
      await notifyTopUpAdded(userId, subscriptionId, plan);
      return {
        subscription: resumed,
        oxioPlan: { outcome: resolved, lineId: String(meta.lineId ?? ""), planId: plan.id, userPlanIds: purchasedUserPlanIds, detail: "recovered from interrupted top-up" } as PlanAttachResult,
        purchasedUserPlanIds,
        plan: snapshotPlanSummary(plan, meta),
      };
    }

    console.warn(`[topup] voiding top-up reservation ${subscriptionId} for user ${userId}: ${voidReason}`);
    const acknowledgement = await ensureTopUpFulfillment(
      userId,
      subscriptionId,
      plan.id,
      typeof meta.lineId === "string" ? meta.lineId : line.lineId,
      meta,
    );
    await recordTopUpFulfillmentFailure(
      acknowledgement,
      "TOPUP_RESERVATION_VOIDED",
      voidReason,
    );
    await db.execute(sql`
      UPDATE user_subscriptions
         SET status = 'cancelled', cancelled_at = NOW(),
             metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('voidReason', ${voidReason}::text)
        WHERE id = ${subscriptionId} AND status = 'created'
    `);
  }

  // Hard stop BEFORE the new-reservation path (voids are fenced above). Read terminal
  // rows as well: absence of an active/created row alone proves nothing.
  if (options.recoveryOnly) {
    const existing = await db.execute(sql`
      SELECT metadata FROM user_subscriptions WHERE user_id=${userId}
        AND metadata->>'topUpIntentId'=${options.intentId!}
    `);
    const rows = existing.rows as Array<{ metadata: Record<string, unknown> | null }>;
    for (const row of rows) assertTopUpRecoveryBinding(row.metadata ?? {}, options);
    const noSubmission = rows.length === 0 ||
      rows.every((row) => row.metadata?.attachNotSubmitted === true);
    throw new TopUpError(
      noSubmission ? "No submitted purchase exists for this exact intent; recovery made no purchase"
        : "This exact intent has no recoverable active reservation; no replacement was submitted",
      409, !noSubmission, noSubmission,
    );
  }

  // ── Atomic purchase reservation (cross-instance safe) ───────────────────
  // Two layers, both database-enforced:
  //  1. The partial unique index user_subscriptions_topup_reservation_uniq
  //     allows at most ONE pending ('created') top-up reservation per
  //     user+plan — two instances inserting concurrently cannot both
  //     succeed regardless of statement snapshots (the loser gets 23505).
  //  2. For incoming automatic purchases only, NOT EXISTS also rejects a
  //     recent completed top-up. Distinct human requests may buy immediately.
  //     The client token guards against neon-http's
  //     occasionally-empty RETURNING.
  // The DB one-order guarantee must exist before any sale is admitted.
  await assertOrderUniqIndex();
  // Replays of cancelled/expired intents are terminal too. Never give an old
  // intent a new reservation after its original purchase left active state.
  if (options.intentId) {
    const existing = await db.execute(sql`
      SELECT id FROM user_subscriptions WHERE user_id=${userId}
        AND metadata->>'topUpIntentId'=${options.intentId} LIMIT 1
    `);
    if (existing.rows?.length) {
      throw new TopUpError("This top-up intent has already been processed; no replacement purchase was submitted", 409);
    }
  }
  const snapshot = topUpPriceSnapshot(plan.price, plan.currency);
  const token = randomUUID();
  let reservation: {
    subscriptionId: number;
    acknowledgement: TopUpFulfillmentAcknowledgement;
  };
  try {
    reservation = await reserveTopUpWithFulfillment(
      userId,
      plan.id,
      baseSub.id,
      line.lineId,
      source,
      token,
      snapshot,
      options.intentId ?? token,
      actor,
    );
  } catch (err) {
    if ((err as { code?: string })?.code === "23505" || /user_subscriptions_topup_reservation_uniq/.test(String((err as Error)?.message))) {
      throw new TopUpError(
        "Another top-up for this account is already in progress — try again in a few seconds",
        409,
      );
    }
    throw err;
  }
  const subId = reservation.subscriptionId;
  const fulfillmentAck = reservation.acknowledgement;

  const voidReservation = (reason: string) =>
    db.execute(sql`
      UPDATE user_subscriptions
         SET status = 'cancelled', cancelled_at = NOW(),
             metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('voidReason', ${reason}::text)
       WHERE id = ${subId} AND status = 'created'
    `);
  const markRejectedReservation = (reason: string, notSubmitted: boolean) =>
    db.execute(sql`
      UPDATE user_subscriptions
         SET metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('attachOutcome', 'definitive_rejection'::text,
                                   'attachNotSubmitted', ${notSubmitted}::boolean,
                                   'voidReason', ${reason}::text)
       WHERE id = ${subId} AND status = 'created'
    `);
  const rejectReservation = async (code: string, reason: string, notSubmitted = false) => {
    // The marker is written before the terminal child outcome.  If the
    // process stops between either step, recovery deterministically repeats
    // the same rejection instead of treating this reservation as a new sale.
    await markRejectedReservation(reason, notSubmitted);
    try {
      await recordTopUpFulfillmentFailure(fulfillmentAck, code, reason);
    } catch (err) {
      throw new TopUpError(
        "The carrier rejected a top-up, but its durable outcome is still being recorded. No replacement purchase will be submitted.",
        502,
        true,
      );
    }
    await voidReservation(reason);
  };

  // ── Carrier stacking (the only path allowed to stack) ──────────────────
  // The pre-POST live plan count is persisted on the reservation BEFORE the
  // non-idempotent carrier POST (inside the line lock). If we crash with an
  // unknown outcome, recovery compares the live count against this baseline
  // and either confirms success or remains pending — it never voids or
  // re-attaches blindly.
  let oxioPlan: PlanAttachResult;
  try {
    oxioPlan = await attachTopUpPlanToLine({ id: line.id, lineId: line.lineId }, plan.id, {
      ownerUserId: userId,
      beforeSubmit: async () => {
        // A stale guard holder waiting for the line lock cannot submit after
        // recovery has retired its reservation or taken over its purchase guard.
        const liveReservation = await db.execute(sql`
          SELECT 1 FROM user_subscriptions s JOIN topup_purchase_guards g
            ON g.user_id=s.user_id AND g.plan_id=s.plan_id
           WHERE s.id=${subId} AND s.status='created'
             AND s.metadata->>'topUpIntentId'=${options.intentId ?? token}
             AND g.claim_token=${guardToken} AND g.held=TRUE
        `);
        if (!liveReservation.rows?.length) {
          throw new TopUpError("Top-up reservation or purchase guard is no longer owned; no carrier request was sent", 409);
        }
        const currentSubscription = await storage.getUserSubscription(baseSub.id);
        const currentLine = await resolveTopUpTargetLine(userId, baseSub.id,
          options.target ? { ...options.target, planId: plan.id } : undefined);
        if (currentSubscription?.userId !== userId || currentSubscription.status !== "active" ||
            currentSubscription.planId !== plan.id ||
            (currentSubscription.metadata as Record<string, unknown> | null)?.topUp === true ||
            !currentLine || currentLine.id !== line.id || currentLine.lineId !== line.lineId ||
            !ACTIVE_LINE_STATUSES.has((currentLine.status || "").toUpperCase())) {
          throw new TopUpError("Top-up eligibility changed before submission; no carrier request was sent", 409);
        }
        await options.beforeSubmit?.({
          subscriptionId: subId, lineId: line.lineId, planId: plan.id, ...snapshot,
        });
      },
      approveMockPayment: () => approveTopUpMockPayment(userId, subId, snapshot, actor, source),
      onBeforeAttach: async (baselineCount) => {
        await db.execute(sql`
          UPDATE user_subscriptions
             SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('attachBaseline', ${baselineCount}::int)
           WHERE id = ${subId}
        `);
      },
      onAttachResponse: async (userPlanIds) => {
        await db.execute(sql`
          UPDATE user_subscriptions SET metadata = COALESCE(metadata, '{}'::jsonb)
            || jsonb_build_object('_oxioPlanResponse', ${JSON.stringify({
              lineId: line.lineId, planId: plan.id, userPlanIds,
            })}::jsonb)
          WHERE id=${subId} AND status='created' AND NOT (metadata ? '_oxioPlanResponse')
        `);
      },
      // Persist the durable "attached" marker the moment the attach is
      // count-confirmed — before any further fallible local work — so a
      // crash after this point resumes THIS reservation.
      onAttachConfirmed: async (_liveCount, userPlanIds) => {
        await db.execute(sql`
          UPDATE user_subscriptions
             SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('attachOutcome', 'attached'::text)
                 || CASE WHEN metadata->'_oxioPlanAttached' IS NULL
                      THEN jsonb_build_object('_oxioPlanAttached', ${JSON.stringify({
                        lineId: line.lineId, planId: plan.id, userPlanIds,
                      })}::jsonb)
                      ELSE '{}'::jsonb END
           WHERE id = ${subId}
        `);
      },
    });
  } catch (err) {
    // A thrown adapter error is not proof the non-idempotent POST did not
    // land. Preserve this reservation and its child operation for the same
    // baseline-based recovery path as an explicit unknown outcome.
    const detail = err instanceof Error ? err.message : "carrier attach threw";
    await db.execute(sql`
      UPDATE user_subscriptions
         SET metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('attachOutcome', 'unknown'::text,
                                   'unknownAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       WHERE id = ${subId} AND status = 'created'
    `).catch(() => {});
    await recordTopUpFulfillmentPending(fulfillmentAck, line.lineId, detail).catch(() => {});
    throw new TopUpError(
      "The carrier did not confirm the top-up. It will be reconciled automatically; no replacement purchase will be submitted.",
      502,
      true,
    );
  }
  // "unknown" = the non-idempotent POST may have reached the carrier but
  // could not be confirmed either way. NEVER void here — the reservation
  // stays 'created' with its persisted baseline, and the recovery scan on
  // the next attempt reconciles the live count against that baseline
  // (resume if it rose, void if it did not) before any new sale.
  if (oxioPlan.outcome === "unknown") {
    // Stamp the marker + timestamp so the reconcile grace period is
    // anchored, then surface a pendingReconcile error: the guard keeps its
    // dedupe window and the reservation is preserved for reconciliation.
    await db.execute(sql`
      UPDATE user_subscriptions
         SET metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('attachOutcome', 'unknown'::text, 'unknownAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       WHERE id = ${subId}
    `).catch((e) => console.error(`[topup] failed to stamp unknownAt on ${subId}: ${(e as Error).message}`));
    await recordTopUpFulfillmentPending(
      fulfillmentAck,
      line.lineId,
      oxioPlan.detail,
    ).catch((e) => console.error(`[topup] failed to record unknown fulfillment outcome for ${subId}: ${(e as Error).message}`));
    throw new TopUpError(
      "The carrier did not confirm the top-up — nothing extra will be charged. It will be reconciled automatically; try again in a few minutes.",
      502,
      true,
    );
  }
  if (oxioPlan.outcome === "failed") {
    const notSubmitted = oxioPlan.submissionDisposition === "not_submitted_retryable";
    await rejectReservation(
      "OXIO_TOPUP_ATTACH_FAILED",
      `carrier attach failed: ${oxioPlan.detail ?? ""}`.slice(0, 300),
      notSubmitted,
    );
    throw new TopUpError(
      `The top-up could not be applied to your line on the carrier network — nothing was charged. ${oxioPlan.detail ?? ""}`.trim(),
      502,
      false,
      notSubmitted,
    );
  }
  // No local-only success. Fixture simulation has its own isolated adapter
  // using executeTopUpSubmission and cannot mutate genuine subscriptions.
  if (oxioPlan.outcome === "skipped") {
    await rejectReservation(
      "OXIO_TOPUP_ATTACH_UNVERIFIED",
      `carrier attach skipped in production: ${oxioPlan.detail ?? ""}`.slice(0, 300),
      true,
    );
    throw new TopUpError(
      "Top-ups are unavailable right now — the carrier integration is not fully configured for this plan. Nothing was charged.",
      503,
      false,
      true,
    );
  }
  if (oxioPlan.outcome !== "attached") {
    await db.execute(sql`
      UPDATE user_subscriptions SET metadata = COALESCE(metadata, '{}'::jsonb)
        || jsonb_build_object('attachOutcome', 'unknown'::text) WHERE id=${subId}
    `);
    await recordTopUpFulfillmentPending(fulfillmentAck, line.lineId, "Carrier delivery is not positively confirmed");
    throw new TopUpError("Top-up delivery is not positively confirmed; no replacement will be submitted", 502, true);
  }

  // Durable marker BEFORE activation: if anything below fails, recovery
  // resumes this exact reservation instead of stacking another plan.
  await db.execute(sql`
    UPDATE user_subscriptions
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('attachOutcome', ${oxioPlan.outcome}::text)
     WHERE id = ${subId}
  `);
  // transitionSubscriptionState stamps the 30-day validity AND records the
  // subscription event + completed order itself — no extra order here.
  const { subscription: activated, order } = await storage.transitionSubscriptionState(
    subId,
    "active",
    actor,
    "topup_activated",
    {
      topUp: true, topUpOf: baseSub.id, source,
      paymentAmount: snapshot.amount, paymentCurrency: snapshot.currency,
      topUpIntentId: options.intentId ?? token,
    },
    { ...TOPUP_ORDER_PROVENANCE, source },
  );
  await settleTopUpFulfillment(
    fulfillmentAck,
    order.id,
    "attached",
    line.lineId,
    oxioPlan.detail ?? null,
  );

  await notifyTopUpAdded(userId, subId, plan);

  return { subscription: activated, oxioPlan, purchasedUserPlanIds: oxioPlan.userPlanIds, plan: { ...planSummary(plan), price: snapshot.amount, currency: snapshot.currency } };
}

async function resolveTopUpRecoveryOwnership(
  userId: string, planId: string, target: NonNullable<TopUpOptions["target"]>,
) {
  const baseSub = (await storage.getUserSubscriptions(userId)).find((sub) => sub.id === target.baseSubscriptionId);
  const line = await resolveTopUpTargetLine(userId, target.baseSubscriptionId, {
    ...target, planId, recoveryOnly: true,
  });
  // Status and current commercial eligibility cannot undo a landed purchase.
  // Still require the exact owned, unarchived, current-environment linkage.
  if (!baseSub || !line) throw new TopUpError("Recovery target ownership or frozen base linkage changed", 409, true);
  return { baseSub, line };
}

function canRetireUnsubmittedTopUp(metadata: Record<string, unknown>): boolean {
  return metadata.source === "auto_reload" && metadata.topUp === true &&
    !["attachBaseline", "attachOutcome", "_oxioPlanResponse", "_oxioPlanAttached", "unknownAt"]
      .some((key) => Object.prototype.hasOwnProperty.call(metadata, key));
}

async function retireUnsubmittedTopUp(
  userId: string, subscriptionId: number, planId: string, options: TopUpOptions, guardToken: string,
) {
  await withTopUpRecoveryLock(options.target!.lineId, async () => {
    // Recheck durable absence AFTER acquiring the carrier lock. A concurrent
    // writer may have persisted its baseline while recovery waited for it.
    const retired = await db.execute(sql`
      UPDATE user_subscriptions s SET status='cancelled', cancelled_at=NOW(),
        metadata=metadata || jsonb_build_object('attachNotSubmitted', TRUE, 'retiredUnsubmitted', TRUE,
          'voidReason', 'automatic recovery retired proven pre-submit intent')
       WHERE s.id=${subscriptionId} AND s.user_id=${userId} AND s.plan_id=${planId}
         AND s.status='created' AND s.metadata->>'source'='auto_reload'
         AND s.metadata->>'topUp'='true' AND s.metadata->>'topUpIntentId'=${options.intentId!}
         AND s.metadata->>'lineId'=${options.target!.lineId}
         AND s.metadata->>'topUpOf'=${String(options.target!.baseSubscriptionId)}
         AND s.metadata->>'carrierEnvironment'=${getOxioConfig().environment}
         AND NOT (s.metadata ?| ARRAY['attachBaseline','attachOutcome','_oxioPlanResponse','_oxioPlanAttached','unknownAt'])
         AND EXISTS (SELECT 1 FROM topup_purchase_guards g
           WHERE g.user_id=s.user_id AND g.plan_id=s.plan_id AND g.claim_token=${guardToken} AND g.held=TRUE)
       RETURNING s.id
    `);
    if (!retired.rows?.length) throw new TopUpError("Pre-submit retirement could not be proven; no replacement was submitted", 409, true);
    const acknowledgement = await ensureTopUpFulfillment(userId, subscriptionId, planId, options.target!.lineId, {});
    await recordTopUpFulfillmentFailure(acknowledgement, "TOPUP_NOT_SUBMITTED", "Recovered pre-submit interruption; no carrier POST");
  });
}

async function promoteCapturedTopUpIds(
  subscriptionId: number, metadata: Record<string, unknown>, lineId: string, planId: string,
  snapshot?: Awaited<ReturnType<typeof readTopUpRecoverySnapshot>>,
): Promise<string[] | undefined> {
  const confirmed = purchasedIdsFromMetadata(metadata);
  if (confirmed) return confirmed;
  const captured = metadata._oxioPlanResponse as {
    lineId?: unknown; planId?: unknown; userPlanIds?: unknown;
  } | undefined;
  if (captured?.lineId !== lineId || captured?.planId !== planId ||
      !Array.isArray(captured.userPlanIds) || captured.userPlanIds.length !== 1 ||
      typeof captured.userPlanIds[0] !== "string" || !captured.userPlanIds[0].trim()) return undefined;
  const live = snapshot ?? await readTopUpRecoverySnapshot(lineId, planId).catch(() => undefined);
  if (!live?.userPlanIds.includes(captured.userPlanIds[0])) return undefined;
  const userPlanIds = [captured.userPlanIds[0]];
  // Never replace confirmed identities. The original POST response remains
  // separate evidence; no recovery snapshot difference is ever interpreted.
  await db.execute(sql`
    UPDATE user_subscriptions SET metadata=jsonb_set(COALESCE(metadata, '{}'::jsonb),
      '{_oxioPlanAttached}', COALESCE(metadata->'_oxioPlanAttached', '{}'::jsonb)
        || ${JSON.stringify({ lineId, planId, userPlanIds })}::jsonb)
    WHERE id=${subscriptionId} AND metadata#>'{_oxioPlanAttached,userPlanIds}' IS NULL
  `);
  return userPlanIds;
}

/** Exact recovery never borrows another line/base/environment's reservation. */
export function assertTopUpRecoveryBinding(metadata: Record<string, unknown>, options: TopUpOptions): void {
  if (!options.target) return;
  if (metadata.lineId !== options.target.lineId || metadata.topUpOf !== options.target.baseSubscriptionId ||
      metadata.carrierEnvironment !== getOxioConfig().environment) {
    throw new TopUpError("Top-up intent canonical target or environment mismatch; its fence was preserved", 409, true);
  }
}

function purchasedIdsFromMetadata(metadata: Record<string, unknown>): string[] | undefined {
  const marker = metadata._oxioPlanAttached as { userPlanIds?: unknown } | undefined;
  const ids = marker?.userPlanIds;
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string" && id.trim())
    ? [...ids] : undefined;
}

async function finishRecoveredMockPayment(
  userId: string, subscriptionId: number, metadata: Record<string, unknown>,
  actor: { userId: string; role: string }, source: TopUpSource,
) {
  // Legacy manual rows may predate snapshots; never invent a historic price.
  if (metadata.paymentAmount == null && metadata.paymentCurrency == null) return;
  await approveTopUpMockPayment(userId, subscriptionId,
    topUpPriceSnapshot(metadata.paymentAmount, metadata.paymentCurrency),
    reservationActor(metadata, actor), (metadata.source as TopUpSource) ?? source);
}

/**
 * Insert the purchase reservation row. The partial unique index
 * user_subscriptions_topup_reservation_uniq (one pending 'created' top-up
 * per user+plan) makes this cross-instance safe — a concurrent duplicate
 * raises 23505. activated_at must start NULL (the column has DEFAULT
 * NOW()) so the activation transition stamps the 30-day validity window.
 */
function reserveTopUpRow(
  userId: string,
  planId: string,
  baseSubId: number,
  lineId: string,
  source: string,
  token: string,
  snapshot: { amount: string; currency: string },
  intentId: string,
  actor: { userId: string; role: string },
  database: any = db,
) {
  return database.execute(sql`
    INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, metadata)
    SELECT ${userId}, ${planId}, 'created', NULL::timestamp,
           jsonb_build_object('topUp', true, 'topUpOf', ${baseSubId}::int, 'lineId', ${lineId}::text,
                              'reservedAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                              'source', ${source}::text, 'reservationToken', ${token}::text,
                              'topUpIntentId', ${intentId}::text,
                              'paymentAmount', ${snapshot.amount}::text, 'paymentCurrency', ${snapshot.currency}::text,
                              'paymentMode', 'test', 'settlementStatus', 'simulated', 'paymentExecution', 'simulated',
                              'carrierEnvironment', ${getOxioConfig().environment}::text,
                              'actorId', ${actor.userId}::text, 'actorRole', ${actor.role}::text)
           || CASE WHEN ${source === "self_service" || source === "admin" ||
             (source === "auto_reload" && intentId.startsWith("live-test:"))}::boolean
                   THEN '{"fulfillmentPath":"oxio_native_manual"}'::jsonb ELSE '{}'::jsonb END
     WHERE NOT EXISTS (
       SELECT 1 FROM user_subscriptions
        WHERE user_id = ${userId} AND plan_id = ${planId}
          AND (metadata->>'topUp') = 'true'
          AND (status = 'created'
               OR (${source === "auto_reload"}::boolean
                   AND created_at > NOW() - make_interval(secs => ${TOPUP_DEDUPE_MS / 1000})
                   AND NOT (status='cancelled' AND COALESCE(metadata->>'retiredUnsubmitted','false')='true')))
     )
    RETURNING id
  `);
}

async function getTopUpActivationOrder(subscriptionId: number) {
  const result = await db.execute(sql`
    SELECT id
      FROM orders
     WHERE subscription_id = ${subscriptionId}
       AND order_type = 'topup_activated'
       AND status <> 'cancelled'
     ORDER BY id DESC
     LIMIT 1
  `);
  const id = Number((result.rows?.[0] as { id?: number } | undefined)?.id ?? NaN);
  return Number.isFinite(id) ? { id } : null;
}

function planSummary(plan: { id: string; name: string | null } & Record<string, unknown>) {
  return {
    id: plan.id,
    name: plan.name ?? null,
    price: (plan as any).price ?? null,
    currency: (plan as any).currency ?? null,
  };
}

async function notifyTopUpAdded(userId: string, subscriptionId: number, plan: { id: string; name: string | null }) {
  await notifyUser(userId, {
    category: "account_subscription",
    title: "Data top-up added",
    message: `Another ${plan.name || "Global PAYG"} data allotment was added to your line. Mock payment approved; no money was charged.`,
    icon: "Smartphone",
    metadata: { subscriptionId, planId: plan.id, topUp: true, ...TOPUP_ORDER_PROVENANCE.metadata, redirectUrl: "/me/plans" },
  });
}

function reservationActor(metadata: Record<string, unknown>, fallback: { userId: string; role: string }) {
  return {
    userId: typeof metadata.actorId === "string" ? metadata.actorId : fallback.userId,
    role: typeof metadata.actorRole === "string" ? metadata.actorRole : fallback.role,
  };
}

function snapshotPlanSummary(plan: Parameters<typeof planSummary>[0], metadata: Record<string, unknown>) {
  return {
    ...planSummary(plan),
    price: typeof metadata.paymentAmount === "string" ? metadata.paymentAmount : null,
    currency: typeof metadata.paymentCurrency === "string" ? metadata.paymentCurrency : null,
  };
}

/** Approval is idempotent and separate from carrier delivery. No provider is charged. */
async function approveTopUpMockPayment(
  userId: string,
  subscriptionId: number,
  snapshot: { amount: string; currency: string },
  actor: { userId: string; role: string },
  source: TopUpSource,
): Promise<void> {
  const reference = `topup:${subscriptionId}`;
  const read = async () => {
    const [payment] = await db.select().from(payments).where(eq(payments.simulationReference, reference)).limit(1);
    if (payment && (payment.userId !== userId || payment.subscriptionId !== subscriptionId ||
        payment.amount !== snapshot.amount || payment.currency !== snapshot.currency ||
        payment.paymentMode !== "test" || payment.settlementStatus !== "simulated")) {
      throw new TopUpError("Mock payment identity or snapshot mismatch", 409);
    }
    return payment;
  };
  if (await read()) return;
  try {
    await storage.createPayment({
      userId, subscriptionId, ...snapshot, status: "completed",
      paymentMode: "test", settlementStatus: "simulated",
      simulationReference: reference, transactionId: reference,
      paymentMethod: "mock", source, actorId: actor.userId, actorRole: actor.role,
      description: "Mock 1 GB top-up approval — no funds charged; carrier delivery is tracked separately",
      metadata: { ...TOPUP_ORDER_PROVENANCE.metadata, topUp: true, approval: "approved" },
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
  }
  if (!await read()) throw new TopUpError("Mock approval could not be durably verified", 503);
}
