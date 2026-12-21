// Task #731 — shared subscription-create logic, extracted verbatim from the
// POST /api/v1/me/subscriptions handler so the PAYG Global activation offer
// orchestration reuses the exact same idempotent create path (dup-guard,
// unique-index race handling, event + order + notification) instead of
// growing a parallel one.
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import * as storage from "./storage";
import { insertUserSubscriptionSchema } from "@shared/schema";
import { notifyUser } from "./notification-targeting";
import { syncServiceTemplateAssignmentForPlan } from "./boss-repository";
import { type OrderPaymentProvenance } from "./order-payment-provenance";
import { assignCanonicalSubscription } from "./canonical-catalog";
import {
  acknowledgeSubscriptionFulfillment,
  resolvePlanFulfillmentPlan,
} from "./service-order-orchestrator";

export class SubscriptionCreateError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export interface CreateOrGetResult {
  subscription: Awaited<ReturnType<typeof storage.createUserSubscription>>;
  created: boolean;
  plan: NonNullable<Awaited<ReturnType<typeof storage.getCatalogPlan>>>;
  /** True only when the durable fulfillment acknowledgement already existed. */
  fulfillmentReplayed: boolean;
}

/**
 * A subscription created by an order is not service-ready until every
 * required fulfillment operation has been confirmed.  Entry points may use
 * this projection to report pending rather than claiming that a local row is
 * active while the carrier order is still in flight.
 */
export async function getConfirmedSubscriptionFulfillment(
  userId: string,
  subscriptionId: number,
) {
  const { getSubscriberFulfillmentStatus } = await import("./service-order-orchestrator");
  const statuses = await getSubscriberFulfillmentStatus(userId, subscriptionId);
  return statuses.find((status) =>
    status.subscriptionId === subscriptionId &&
    status.orderKind === "base_plan" &&
    status.status === "confirmed",
  ) ?? null;
}

const SUBSCRIPTION_CREATE_INTENT_VERSION = 1;

/**
 * This is the business request identity, rather than a client retry token:
 * one non-cancelled subscription is permitted for this user/plan pair.  It is
 * persisted with the event, local order and fulfillment request so a retry is
 * auditable even when it arrives through another authenticated entry point.
 */
function subscriptionCreateIntent(userId: string, planId: string) {
  const value = {
    version: SUBSCRIPTION_CREATE_INTENT_VERSION,
    kind: "subscription_create",
    userId,
    planId,
  };
  return {
    ...value,
    hash: createHash("sha256").update(JSON.stringify(value)).digest("hex"),
  };
}

/**
 * Idempotently create (or return the existing) non-cancelled subscription for
 * `userId` on `planId`. Behavior is identical to the original route body:
 * an existing non-cancelled same-plan subscription is returned as-is
 * (created=false) and no second order/event/notification is emitted; the
 * partial unique index race resolves to the winner's row.
 */
export async function createOrGetSubscription(
  userId: string,
  planId: string,
  actorRole: string,
  source: string = "self_service",
  actorUserId: string = userId,
  options: { orderProvenance?: OrderPaymentProvenance } = {},
): Promise<CreateOrGetResult> {
  // Replays are keyed to a durable subscription intent, not to the current
  // sellability of a plan. A later retirement must not turn an already
  // committed purchase into a retry failure.
  const plan = await storage.getPlan(planId);
  if (!plan) {
    throw new SubscriptionCreateError(
      404,
      "Plan does not exist",
    );
  }
  // activatedAt must be explicit null — the storage layer persists it as a
  // true SQL NULL (bypassing the neon-http null-timestamp coercion) so the
  // later "activate" transition stamps the real activation time.
  const data = insertUserSubscriptionSchema.parse({
    userId,
    planId,
    status: "created",
    activatedAt: null,
  });
  const intent = subscriptionCreateIntent(userId, planId);
  const writeBoundary = () => transactionDb.transaction(async (tx) => {
    // The partial unique index is still the final guard, while this
    // transaction-scoped lock makes ordinary retries deterministic and keeps
    // the event/order/assignment/acknowledgement in one commit.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`subscription-create:${userId}:${planId}`}::text, 0)
      )
    `);
    const existingSamePlan = (await storage.getUserSubscriptions(userId, { database: tx }))
      .find((subscription) => subscription.planId === planId && subscription.status !== "cancelled");
    if (existingSamePlan) {
      const localOrder = await storage.getSubscriptionCreatedOrder(existingSamePlan.id, { database: tx });
      const assignment = await assignCanonicalSubscription(existingSamePlan.id, {
        database: tx,
        ...(localOrder ? { originatingOrderId: localOrder.id } : {}),
      });
      const acknowledgement = await acknowledgeSubscriptionFulfillment({
        userId,
        subscriptionId: existingSamePlan.id,
        localOrderId: localOrder?.id,
        catalogAssignmentId: assignment?.id ?? null,
        planId,
        idempotencyKey: `subscription:${existingSamePlan.id}:base_plan`,
        requestedResources: {
          requestIntentHash: intent.hash,
          subscriptionCreate: intent,
        },
      }, { database: tx });
      return {
        subscription: existingSamePlan,
        created: false,
        fulfillmentReplayed: acknowledgement.replayed,
        fulfillmentId: acknowledgement.fulfillment.id,
      };
    }

    // Bindings alone are not enough: preflight the executable fulfillment
    // graph using the same snapshot that will receive the acknowledgement.
    // This only validates configured targets; no dispatcher is required for
    // a legacy OXIO-only subscription with no catalog operations.
    const orderablePlan = await storage.getOrderableCatalogPlan(
      planId,
      undefined,
      { database: tx },
    );
    if (!orderablePlan) {
      throw new SubscriptionCreateError(
        409,
        "Plan is not orderable in the canonical catalog",
      );
    }
    await resolvePlanFulfillmentPlan(planId, tx);
    const lifecycleMetadata = {
      ...(options.orderProvenance?.metadata ?? {}),
      planId,
      requestIntentHash: intent.hash,
      subscriptionCreateIntent: intent,
    };
    const created = await storage.createUserSubscriptionWithOrder(data, {
      database: tx,
      actorId: actorUserId,
      actorRole,
      source,
      orderType: "subscription_created",
      orderStatus: "acknowledged",
      orderMetadata: lifecycleMetadata,
      orderProvenance: options.orderProvenance,
    });
    const sub = created.subscription;
    const assignment = await assignCanonicalSubscription(sub.id, {
      database: tx,
      originatingOrderId: created.order.id,
    });
    const acknowledgement = await acknowledgeSubscriptionFulfillment({
      userId,
      subscriptionId: sub.id,
      localOrderId: created.order.id,
      catalogAssignmentId: assignment?.id ?? null,
      planId,
      idempotencyKey: `subscription:${sub.id}:base_plan`,
      requestedResources: {
        requestIntentHash: intent.hash,
        subscriptionCreate: intent,
      },
    }, { database: tx });
    return {
      subscription: sub,
      created: true,
      fulfillmentReplayed: false,
      fulfillmentId: acknowledgement.fulfillment.id,
    };
  });
  let result: Awaited<ReturnType<typeof writeBoundary>>;
  try {
    result = await writeBoundary();
  } catch (error: any) {
    // An older caller that did not take this advisory lock can still win the
    // partial unique index. Re-enter the complete boundary so that winner's
    // assignment and acknowledgement are repaired atomically rather than
    // returning a locally-created but unacknowledged subscription.
    if (
      error?.code !== "23505" &&
      !/user_subscriptions_active_plan_uniq/.test(error?.message || "")
    ) {
      throw error;
    }
    result = await writeBoundary();
  }

  // All durable state is now committed.  These are intentionally post-commit
  // effects and must not create a partially acknowledged local purchase.
  if (!result.fulfillmentReplayed) {
    void import("./service-fulfillment-worker")
      .then(({ dispatchFulfillmentOrder }) => dispatchFulfillmentOrder(result.fulfillmentId))
      .catch((error) => console.error("[fulfillment-dispatch] initial dispatch failed:", error instanceof Error ? error.message : "unknown"));
  }
  if (result.created) {
    await storage.captureSubscriptionCreatedAfterCommit(result.subscription);
    await notifyUser(userId, {
      category: "account_subscription",
      title: "Subscription created",
      message: `Your subscription to ${plan.name || "a plan"} was created.`,
      icon: "Smartphone",
      metadata: {
        subscriptionId: result.subscription.id,
        planId,
        redirectUrl: "/me/plans",
        requestIntentHash: intent.hash,
      },
    });
  }
  void syncSubscriptionTemplateAssignment(userId, planId);

  return {
    subscription: result.subscription,
    created: result.created,
    plan,
    fulfillmentReplayed: result.fulfillmentReplayed,
  };
}

async function syncSubscriptionTemplateAssignment(userId: string, planId: string): Promise<void> {
  try {
    await syncServiceTemplateAssignmentForPlan(userId, planId);
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(/secret|token|password/gi, "[REDACTED]") : "unknown";
    console.warn(`[boss] service-template assignment sync skipped: ${message.slice(0, 240)}`);
  }
}
