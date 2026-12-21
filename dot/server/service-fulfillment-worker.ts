/**
 * Durable dispatcher/recovery loop for Task #836. It owns no subscriber,
 * catalog, or shadow BOSS writes: only service_fulfillment_* outcome rows are
 * advanced here. Every outbound carrier operation is retried by its durable
 * child key and adapter fence.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  oxioLines,
  userSubscriptions,
  type BossEnvironment,
} from "@shared/schema";
import {
  getFulfillmentBossExternalBrandId,
  getFulfillmentBossServiceOrder,
  submitFulfillmentBossServiceOrder,
} from "./boss-repository";
import { BossGatewayError } from "./boss-client";
import {
  FulfillmentError,
  applyFulfillmentOperationOutcome,
  buildBossFulfillmentRequest,
  recordFulfillmentBossExternalOrder,
  type FulfillmentState,
} from "./service-order-orchestrator";
import { bossOutcomeStatus } from "./boss-order-contract";
import { getOxioConfig } from "./oxio-client";
import {
  attachTopUpPlanToLine,
  countLiveUserPlans,
} from "./oxio-plan-attach";
import { topUpReservationRecoveryDecision } from "./topup";

type Claimed = { parent: any; operation: any } | null;
const terminal = new Set<FulfillmentState>([
  "confirmed", "partial", "failed", "cancelled", "remediation_required", "simulated",
]);

function fromBossState(state: string): FulfillmentState {
  return bossOutcomeStatus(state);
}

export function bossOutcome(order: {
  id: string;
  state: string;
  completionDate?: string;
  orderItem?: Array<any>;
  serviceOrderItem?: Array<any>;
}) {
  const items = order.orderItem ?? order.serviceOrderItem ?? [];
  return {
    confirmedSnapshot: {
      bossOrderId: order.id,
      state: order.state,
      completionDate: order.completionDate ?? null,
      items: items.map((item) => ({
        itemId: item.id ?? null,
        state: item.state ?? null,
        serviceId: item.service.id,
      })),
    },
    confirmedResources: {
      bossOrderId: order.id,
      bossOrderItems: items.map((item) => ({
        itemId: item.id ?? null,
        state: item.state ?? null,
        serviceId: item.service.id,
      })),
    },
  };
}

async function claimDispatch(
  fulfillmentOrderId: string,
  target: "boss" | "oxio",
): Promise<Claimed> {
  if (!isFulfillmentTargetRecoveryEnabled(target)) return null;
  return transactionDb.transaction(async (tx) => {
    const [parent] = await tx.select().from(serviceFulfillmentOrders)
      .where(eq(serviceFulfillmentOrders.id, fulfillmentOrderId)).for("update").limit(1);
    if (!parent || terminal.has(parent.status as FulfillmentState)) return null;
    const [operation] = await tx.select().from(serviceFulfillmentOperations).where(and(
      eq(serviceFulfillmentOperations.fulfillmentOrderId, fulfillmentOrderId),
      eq(serviceFulfillmentOperations.target, target),
    )).for("update").limit(1);
    if (!operation || terminal.has(operation.status as FulfillmentState) ||
      (target === "boss" && operation.externalOperationId)) return null;
    const dependencies = Array.isArray(operation.dependencyKeys) ? operation.dependencyKeys : [];
    if (dependencies.length) {
      const siblings = await tx.select({
        operationKey: serviceFulfillmentOperations.operationKey,
        status: serviceFulfillmentOperations.status,
      }).from(serviceFulfillmentOperations)
        .where(eq(serviceFulfillmentOperations.fulfillmentOrderId, fulfillmentOrderId));
      if (!dependencies.every((key) =>
        siblings.some((candidate) => candidate.operationKey === key && candidate.status === "confirmed"))) {
        return null;
      }
    }
    await tx.update(serviceFulfillmentOperations).set({
      status: "in_progress",
      submittedAt: operation.submittedAt ?? new Date(),
      updatedAt: new Date(),
    }).where(eq(serviceFulfillmentOperations.id, operation.id));
    return {
      parent,
      operation: { ...operation, status: "in_progress", submittedAt: operation.submittedAt ?? new Date() },
    };
  });
}

async function recordBlocked(claimed: Exclude<Claimed, null>, error: unknown) {
  const fulfillmentError = error instanceof FulfillmentError
    ? error
    : new FulfillmentError(error instanceof Error ? error.message : "Fulfillment preflight failed", 409, "FULFILLMENT_PREFLIGHT_BLOCKED");
  await applyFulfillmentOperationOutcome({
    fulfillmentOrderId: claimed.parent.id,
    operationKey: claimed.operation.operationKey,
    status: "remediation_required",
    failureCode: fulfillmentError.code,
    failureMessage: fulfillmentError.message,
  });
}

/**
 * Claims and submits one BOSS child. An in-progress, no-external-id child is
 * safely resubmitted after a process crash because its transaction id and
 * idempotency key are durable.
 */
export async function dispatchFulfillmentOrder(fulfillmentOrderId: string): Promise<{
  dispatched: boolean;
  reason?: string;
}> {
  const claimed = await claimDispatch(fulfillmentOrderId, "boss");
  if (!claimed) {
    const oxioClaimed = await claimDispatch(fulfillmentOrderId, "oxio");
    if (!oxioClaimed) return { dispatched: false, reason: "not_dispatchable" };
    return dispatchOxioFulfillment(oxioClaimed);
  }
  try {
    const externalBossBrandId = await getFulfillmentBossExternalBrandId(
      claimed.parent.brandId,
      claimed.parent.environment as BossEnvironment,
    );
    const payload = buildBossFulfillmentRequest({
      fulfillmentId: claimed.parent.id,
      correlationId: claimed.parent.correlationId,
      brandId: claimed.parent.brandId,
      externalBossBrandId,
      intentSnapshot: claimed.parent.intentSnapshot,
      requestedResources: claimed.parent.requestedResources,
      operation: claimed.operation,
    });
    const submitted = await submitFulfillmentBossServiceOrder({
      brandId: claimed.parent.brandId,
      environment: claimed.parent.environment as BossEnvironment,
      correlationId: claimed.parent.correlationId,
      idempotencyKey: claimed.operation.idempotencyKey,
      payload,
    });
    if (submitted.disposition === "simulated") {
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "simulated",
        failureCode: "BOSS_SIMULATION",
        failureMessage: submitted.reason,
        confirmedSnapshot: { disposition: "simulated", reason: submitted.reason },
      });
      return { dispatched: false, reason: "simulated" };
    }
    const status = fromBossState(submitted.order.state);
    // The BOSS id is durable before an outcome is accepted. A callback that
    // races a timed-out POST therefore cannot attach itself by correlation
    // alone; recovery safely resubmits the same idempotency key instead.
    const recorded = await recordFulfillmentBossExternalOrder({
      fulfillmentOrderId: claimed.parent.id,
      externalOperationId: submitted.order.id,
    });
    if (!recorded.recorded) {
      return { dispatched: false, reason: recorded.reason };
    }
    await applyFulfillmentOperationOutcome({
      fulfillmentOrderId: claimed.parent.id,
      operationKey: claimed.operation.operationKey,
      status,
      externalOperationId: submitted.order.id,
      expectedExternalOperationId: submitted.order.id,
      ...bossOutcome(submitted.order),
    });
    return { dispatched: true };
  } catch (error) {
    if (error instanceof BossGatewayError && error.retryable) {
      // Unknown delivery is neither failure nor completion. Recovery will
      // submit the same operation key, correlation, and idempotency key.
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "in_progress",
      });
      return { dispatched: false, reason: "submission_unknown" };
    }
    await recordBlocked(claimed, error);
    return { dispatched: false, reason: "blocked" };
  }
}

/**
 * Dot is a child adapter, never a route/storage side effect. The operation
 * key and the line attach fence make retries safe; an uncertain carrier
 * response deliberately remains in progress and is recovered by the worker.
 */
async function dispatchOxioFulfillment(
  claimed: Exclude<Claimed, null>,
): Promise<{ dispatched: boolean; reason?: string }> {
  try {
    const request = claimed.operation.requestSnapshot as Record<string, unknown>;
    const lineId = typeof request.lineId === "string" ? request.lineId : "";
    const planId = typeof request.planId === "string" ? request.planId : "";
    if (!lineId || !planId || !claimed.parent.subscriptionId) {
      throw new FulfillmentError(
        "Dot plan-change child is missing its immutable line or plan request",
        409,
        "OXIO_COMMAND_INVALID",
      );
    }
    // A top-up is deliberately a separate subscription row.  The line keeps
    // its original subscription as its primary link, so matching the child
    // subscription here would reject every valid top-up after a restart.
    const [line] = await transactionDb.select().from(oxioLines)
      .where(and(
        eq(oxioLines.lineId, lineId),
        eq(oxioLines.userId, claimed.parent.userId),
      )).limit(1);
    if (!line) {
      throw new FulfillmentError(
        "Dot plan-change child line no longer belongs to the requesting user",
        409,
        "OXIO_LINE_NOT_FOUND",
      );
    }
    const isTopUp = request.operation === "attach_topup_plan";
    let topUpMetadata: Record<string, unknown> | null = null;
    if (isTopUp && claimed.parent.subscriptionId) {
      const [subscription] = await transactionDb.select({
        metadata: userSubscriptions.metadata,
      }).from(userSubscriptions).where(
        eq(userSubscriptions.id, claimed.parent.subscriptionId),
      ).limit(1);
      topUpMetadata = subscription?.metadata && typeof subscription.metadata === "object"
        ? subscription.metadata as Record<string, unknown>
        : null;
    }

    // If the non-idempotent top-up POST was already confirmed, or its
    // persisted baseline proves that it landed, settle the child without
    // submitting a second chargeable POST.  An unchanged/unknown count stays
    // in progress until the next carrier read, never remediation_required.
    if (isTopUp && topUpMetadata) {
      const recordedOutcome = topUpMetadata.attachOutcome;
      const baseline = typeof topUpMetadata.attachBaseline === "number"
        ? topUpMetadata.attachBaseline
        : null;
      if (recordedOutcome === "attached" || recordedOutcome === "skipped") {
        await applyFulfillmentOperationOutcome({
          fulfillmentOrderId: claimed.parent.id,
          operationKey: claimed.operation.operationKey,
          status: recordedOutcome === "skipped" ? "simulated" : "confirmed",
          confirmedSnapshot: { outcome: recordedOutcome, lineId, planId },
          confirmedResources: { oxioLineId: lineId },
        });
        return { dispatched: true };
      }
      // A persisted baseline fences the non-idempotent POST even when the
      // process crashed before it could write attachOutcome.  Never submit a
      // second POST from that reservation until the live count reconciles.
      if (recordedOutcome === "unknown" || baseline != null) {
        let liveCount: number | null = null;
        if (baseline != null) {
          try {
            liveCount = await countLiveUserPlans(lineId, planId);
          } catch {
            liveCount = null;
          }
        }
        const recovery = topUpReservationRecoveryDecision({
          recordedOutcome,
          baselineCount: baseline,
          liveCount,
        });
        if (recovery.state === "resume") {
          await transactionDb.execute(sql`
            UPDATE user_subscriptions
               SET metadata = COALESCE(metadata, '{}'::jsonb)
                 || jsonb_build_object('attachOutcome', ${recovery.outcome}::text)
             WHERE id = ${claimed.parent.subscriptionId}
          `);
          await applyFulfillmentOperationOutcome({
            fulfillmentOrderId: claimed.parent.id,
            operationKey: claimed.operation.operationKey,
            status: recovery.outcome === "skipped" ? "simulated" : "confirmed",
            confirmedSnapshot: { outcome: recovery.outcome, lineId, planId, recovered: true },
            confirmedResources: { oxioLineId: lineId },
          });
          return { dispatched: true, reason: "reconciled" };
        }
        await applyFulfillmentOperationOutcome({
          fulfillmentOrderId: claimed.parent.id,
          operationKey: claimed.operation.operationKey,
          status: "in_progress",
          confirmedSnapshot: { outcome: "unknown", lineId, planId, baseline, liveCount },
        });
        return { dispatched: false, reason: "submission_unknown" };
      }
    }

    const result = isTopUp
      ? await attachTopUpPlanToLine(
        { id: line.id, lineId: line.lineId },
        planId,
        {
          ownerUserId: claimed.parent.userId,
          onBeforeAttach: claimed.parent.subscriptionId && topUpMetadata
            ? async (baselineCount) => {
              await transactionDb.execute(sql`
                UPDATE user_subscriptions
                   SET metadata = COALESCE(metadata, '{}'::jsonb)
                     || jsonb_build_object('attachBaseline', ${baselineCount}::int)
                 WHERE id = ${claimed.parent.subscriptionId}
              `);
            }
            : undefined,
          onAttachConfirmed: claimed.parent.subscriptionId && topUpMetadata
            ? async () => {
              await transactionDb.execute(sql`
                UPDATE user_subscriptions
                   SET metadata = COALESCE(metadata, '{}'::jsonb)
                     || jsonb_build_object('attachOutcome', 'attached')
                 WHERE id = ${claimed.parent.subscriptionId}
              `);
            }
            : undefined,
        },
      )
      : await (async () => {
        const { attachPlanToLineRow } = await import("./oxio-plan-attach");
        return attachPlanToLineRow(
          { id: line.id, lineId: line.lineId, storedPlanId: line.planId, subscriptionId: line.subscriptionId },
          planId,
          claimed.parent.subscriptionId,
          { ownerUserId: claimed.parent.userId },
        );
      })();
    if (result.outcome === "attached" || result.outcome === "already_attached") {
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "confirmed",
        confirmedSnapshot: { outcome: result.outcome, detail: result.detail, lineId, planId },
      });
      return { dispatched: true };
    }
    if (result.outcome === "pending" || result.outcome === "unknown") {
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "in_progress",
      });
      return { dispatched: false, reason: "submission_unknown" };
    }
    if (result.outcome === "skipped") {
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "simulated",
        confirmedSnapshot: { outcome: "skipped", detail: result.detail, lineId, planId },
      });
      return { dispatched: false, reason: "skipped" };
    }
    // A retryable/uncertain adapter result is not a terminal carrier
    // rejection. Keep the durable child in the recovery queue.
    if (result.submissionDisposition !== "definitive_rejection") {
      await applyFulfillmentOperationOutcome({
        fulfillmentOrderId: claimed.parent.id,
        operationKey: claimed.operation.operationKey,
        status: "in_progress",
        confirmedSnapshot: { outcome: result.outcome, detail: result.detail, lineId, planId },
      });
      return { dispatched: false, reason: "retryable" };
    }
    throw new FulfillmentError(result.detail, 409, "OXIO_PLAN_CHANGE_FAILED");
  } catch (error) {
    await recordBlocked(claimed, error);
    return { dispatched: false, reason: "blocked" };
  }
}

async function pollFulfillmentOrder(parent: any, operation: any): Promise<void> {
  if (!operation.externalOperationId) {
    await dispatchFulfillmentOrder(parent.id);
    return;
  }
  try {
    const external = await getFulfillmentBossServiceOrder({
      brandId: parent.brandId,
      environment: parent.environment as BossEnvironment,
      externalOperationId: operation.externalOperationId,
      correlationId: parent.correlationId,
    });
    await applyFulfillmentOperationOutcome({
      fulfillmentOrderId: parent.id,
      operationKey: operation.operationKey,
      status: fromBossState(external.state),
      externalOperationId: external.id,
      expectedExternalOperationId: operation.externalOperationId,
      ...bossOutcome(external),
    });
  } catch (error) {
    if (error instanceof BossGatewayError && error.retryable) return;
    await recordBlocked({ parent, operation }, error);
  }
}

/** Restart-safe bounded sweep for independently gated fulfillment targets. */
export async function runServiceFulfillmentRecoveryPass(limit = 25): Promise<number> {
  const enabledTargets = (["boss", "oxio"] as const).filter((target) =>
    isFulfillmentTargetRecoveryEnabled(target),
  );
  if (!enabledTargets.length) return 0;
  const candidates = await transactionDb.select().from(serviceFulfillmentOperations).where(and(
    inArray(serviceFulfillmentOperations.target, enabledTargets),
    inArray(serviceFulfillmentOperations.status, ["acknowledged", "in_progress"]),
  )).orderBy(sql`${serviceFulfillmentOperations.updatedAt} ASC`).limit(Math.min(Math.max(limit, 1), 100));
  if (!candidates.length) return 0;
  const parents = await transactionDb.select().from(serviceFulfillmentOrders)
    .where(inArray(serviceFulfillmentOrders.id, candidates.map((candidate) => candidate.fulfillmentOrderId)));
  const parentById = new Map(parents.map((parent) => [parent.id, parent]));
  for (const operation of candidates) {
    const parent = parentById.get(operation.fulfillmentOrderId);
    if (parent && !terminal.has(parent.status as FulfillmentState)) {
      await pollFulfillmentOrder(parent, operation);
    }
  }
  return candidates.length;
}

/**
 * The generic durable worker is intentionally independent from the BOSS
 * reconciliation timer.  BOSS remains opt-in, while Dot recovery can run
 * when BOSS scheduling is disabled.
 */
export function isFulfillmentTargetRecoveryEnabled(
  target: "boss" | "oxio",
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (target === "boss") return env.BOSS_RECONCILIATION_SCHEDULER === "enabled";
  // Keep the injectable form useful for scheduler tests without making a
  // caller's synthetic environment mutate the process-wide Dot config.
  if (env !== process.env) {
    return Boolean(env.OXIO_KEY?.trim() && env.OXIO_AUTH_TOKEN?.trim());
  }
  return getOxioConfig().configured;
}

let fulfillmentWorkerTimer: NodeJS.Timeout | null = null;

export function startServiceFulfillmentWorker(
  intervalMs = Number(process.env.SERVICE_FULFILLMENT_INTERVAL_MS) || 60_000,
): boolean {
  if (fulfillmentWorkerTimer) return false;
  const bounded = Math.max(10_000, Math.min(intervalMs, 15 * 60_000));
  void runServiceFulfillmentRecoveryPass().catch((error) =>
    console.error("[service-fulfillment-recovery] startup pass failed:", error instanceof Error ? error.message : "failed"),
  );
  fulfillmentWorkerTimer = setInterval(() => {
    void runServiceFulfillmentRecoveryPass().catch((error) =>
      console.error("[service-fulfillment-recovery] pass failed:", error instanceof Error ? error.message : "failed"),
    );
  }, bounded);
  fulfillmentWorkerTimer.unref();
  return true;
}

export function stopServiceFulfillmentWorker(): void {
  if (fulfillmentWorkerTimer) clearInterval(fulfillmentWorkerTimer);
  fulfillmentWorkerTimer = null;
}