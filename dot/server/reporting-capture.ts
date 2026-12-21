/**
 * Task #811 reporting-fact writers.  This is deliberately a narrow projection:
 * identifiers, carrier payloads, free text and payment credentials never leave
 * the canonical record lookup.
 */
import crypto from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@shared/db";
import { brands, oxioLines, plans, userSubscriptions, users } from "@shared/schema";
import { appendReportingFact } from "./brandiq-report-service";

type Scope = { organizationId: string; brandId: string; planCode: string | null; planNameSnapshot: string | null };
const digest = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const validDate = (value: Date | null | undefined) => value instanceof Date && Number.isFinite(value.getTime()) ? value : null;

export function reportingProvenanceForEmail(email: string | null | undefined): "demo" | "live" {
  return typeof email === "string" && email.toLowerCase().endsWith("@wnoc-demo.example") ? "demo" : "live";
}

async function reportingProvenanceForUser(userId: string): Promise<"demo" | "live"> {
  const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return reportingProvenanceForEmail(row?.email);
}

export function isReportableImeiMetadata(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return true;
  const value = metadata as Record<string, unknown>;
  return !Object.prototype.hasOwnProperty.call(value, "userAgent")
    && value.identitySource !== "browser_fingerprint";
}

async function scopeForPlan(planId: string): Promise<Scope | null> {
  const [row] = await db.select({
    organizationId: brands.organizationId, brandId: brands.id, planCode: plans.planIdentifier, planNameSnapshot: plans.name,
  }).from(plans).innerJoin(brands, eq(plans.brandId, brands.id)).where(eq(plans.id, planId)).limit(1);
  return row?.organizationId ? {
    organizationId: row.organizationId,
    brandId: row.brandId,
    planCode: row.planCode,
    planNameSnapshot: row.planNameSnapshot,
  } : null;
}

async function scopeForBrand(brandId: string | null): Promise<Scope | null> {
  if (!brandId) return null;
  const [row] = await db.select({ organizationId: brands.organizationId, brandId: brands.id })
    .from(brands).where(eq(brands.id, brandId)).limit(1);
  return row?.organizationId
    ? { organizationId: row.organizationId, brandId: row.brandId, planCode: null, planNameSnapshot: null }
    : null;
}

async function scopeForPortTarget(subscriptionId: number | null, targetBrandId: string | null): Promise<Scope | null> {
  if (!subscriptionId || !targetBrandId) return null;
  const [row] = await db.select({
    organizationId: brands.organizationId, brandId: brands.id, planCode: plans.planIdentifier, planNameSnapshot: plans.name,
  }).from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .innerJoin(brands, eq(plans.brandId, brands.id))
    .where(and(eq(userSubscriptions.id, subscriptionId), eq(brands.id, targetBrandId)))
    .limit(1);
  return row?.organizationId
    ? {
        organizationId: row.organizationId,
        brandId: row.brandId,
        planCode: row.planCode,
        planNameSnapshot: row.planNameSnapshot,
      }
    : null;
}

async function fact(scope: Scope | null, input: Omit<Parameters<typeof appendReportingFact>[0], "organizationId" | "brandId" | "sourceEntityDigest">, entity: string) {
  if (!scope) return false; // A provider-only/legacy record has no defensible internal brand scope.
  await appendReportingFact({ ...input, organizationId: scope.organizationId, brandId: scope.brandId, sourceEntityDigest: digest(entity) });
  return true;
}

export async function captureSubscriptionCreated(sub: { id: number; userId: string; planId: string; createdAt: Date | null }) {
  const occurredAt = validDate(sub.createdAt);
  if (!occurredAt) return false;
  const provenance = await reportingProvenanceForUser(sub.userId);
  return fact(await scopeForPlan(sub.planId), {
    eventType: "subscription_created", occurredAt, sourceSystem: "user_subscriptions", sourceEventId: String(sub.id),
    provenance, action: "created",
  }, `subscription:${sub.id}`);
}

export function isServiceSubscriptionCancellation(metadata: unknown, fromState?: string | null) {
  const wasLiveService =
    typeof fromState === "string"
    && ["active", "suspended", "grace_period"].includes(fromState.toLowerCase());
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return wasLiveService;
  const value = metadata as Record<string, unknown>;
  const isPurchaseReservation =
    value.topUp === true || value.topUp === "true" || value.reservationToken != null;
  return !isPurchaseReservation && wasLiveService;
}

export function shouldBackfillServiceCancellation(input: {
  status: string;
  metadata: unknown;
  hasQualifyingCancellationInt: number | string;
}) {
  return input.status.toLowerCase() === "cancelled"
    && Number(input.hasQualifyingCancellationInt) === 1
    && isServiceSubscriptionCancellation(input.metadata, "active");
}

export async function captureSubscriptionTransition(sub: { id: number; userId: string; planId: string; status: string; activatedAt: Date | null; cancelledAt: Date | null; metadata?: unknown }, event: { id: number; eventType: string; fromState: string | null; toState: string | null; createdAt: Date | null }) {
  const occurredAt = validDate(event.createdAt);
  if (!occurredAt) return false;
  const scope = await scopeForPlan(sub.planId);
  const provenance = await reportingProvenanceForUser(sub.userId);
  await fact(scope, {
    eventType: "subscription_state_transition", occurredAt, sourceSystem: "subscription_events", sourceEventId: String(event.id),
    provenance, action: event.eventType.slice(0, 80), category: event.toState?.slice(0, 80) ?? null,
    outcome: event.toState?.slice(0, 80) ?? null,
  }, `subscription-event:${event.id}`);
  if (event.toState === "cancelled" && isServiceSubscriptionCancellation(sub.metadata, event.fromState)) {
    await fact(scope, {
      eventType: "disconnection", occurredAt: validDate(sub.cancelledAt) ?? occurredAt, sourceSystem: "user_subscriptions",
      sourceEventId: `${sub.id}:cancelled`, provenance, disconnectionType: "cancellation",
      reasonCode: event.eventType.slice(0, 80),
    }, `subscription-cancel:${event.id}`);
  }
  return true;
}

function purchaseType(orderType: string): "plan" | "top_up" | "renewal" | "add_on" | "other" | null {
  if (/topup/i.test(orderType)) return "top_up";
  if (/renew/i.test(orderType)) return "renewal";
  if (/add.?on|feature/i.test(orderType)) return "add_on";
  if (/subscription_created|plan_purchase|plan_order/i.test(orderType)) return "plan";
  if (/^(esim|physical)$/i.test(orderType)) return "other";
  return null;
}
export function completedOrderPurchaseAction(paymentMode?: string) {
  return paymentMode === "test" ? "simulated_test_purchase" : null;
}
export async function captureCompletedOrder(order: { id: number; planId: string | null; orderType: string; completedAt: Date | null; createdAt: Date | null; paymentMode?: string }, provenance: "live" | "backfill" = "live") {
  if (!order.planId) return false;
  const occurredAt = validDate(order.completedAt);
  if (!occurredAt) return false;
  const scope = await scopeForPlan(order.planId);
  const type = purchaseType(order.orderType);
  if (!type) return false;
  await fact(scope, {
    eventType: "purchase", occurredAt, sourceSystem: "orders", sourceEventId: String(order.id), provenance,
    action: completedOrderPurchaseAction(order.paymentMode),
    purchaseType: type, planCode: scope?.planCode ?? null, planNameSnapshot: scope?.planNameSnapshot ?? null,
  }, `order:${order.id}`);
  if (type === "renewal") await fact(scope, {
    eventType: "renewal", occurredAt, sourceSystem: "orders", sourceEventId: String(order.id), provenance,
    outcome: "succeeded", planCode: scope?.planCode ?? null, planNameSnapshot: scope?.planNameSnapshot ?? null,
  }, `renewal:${order.id}`);
  return true;
}

function minorUnits(amount: string | number) {
  const value = String(amount);
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return `${whole}${fraction.padEnd(2, "0")}`;
}
function paymentChargeType(metadata: unknown): "plan" | "top_up" | "add_on" | "renewal" | "other" {
  if (!metadata || typeof metadata !== "object") return "plan";
  const value = String(
    (metadata as Record<string, unknown>).chargeType ??
    (metadata as Record<string, unknown>).purchaseType ??
    (metadata as Record<string, unknown>).orderType ??
    "",
  );
  if (/top.?up/i.test(value)) return "top_up";
  if (/add.?on|feature/i.test(value)) return "add_on";
  if (/renew/i.test(value)) return "renewal";
  if (/subscription|plan/i.test(value)) return "plan";
  return "other";
}

export async function captureCompletedPayment(payment: { id: number; subscriptionId: number | null; amount: string; currency: string; status: string; paidAt: Date | null; createdAt: Date | null; metadata?: unknown; paymentMode?: string; settlementStatus?: string }, provenance: "live" | "backfill" = "live") {
  if (!payment.subscriptionId) return false;
  const occurredAt = payment.status === "completed"
    ? validDate(payment.paidAt)
    : validDate(payment.createdAt);
  if (!occurredAt) return false;
  const [sub] = await db.select({ planId: userSubscriptions.planId }).from(userSubscriptions).where(eq(userSubscriptions.id, payment.subscriptionId)).limit(1);
  if (!sub) return false;
  const scope = await scopeForPlan(sub.planId);
  const chargeType = paymentChargeType(payment.metadata);
  let captured = false;
  if (chargeType === "renewal" && ["completed", "failed", "declined", "cancelled"].includes(payment.status)) {
    captured = await fact(scope, {
      eventType: "renewal", occurredAt, sourceSystem: "payments", sourceEventId: `${payment.id}:renewal`, provenance,
      outcome: payment.status === "completed" ? "succeeded" : "failed",
      reasonCode: payment.status === "completed" ? null : payment.status,
      planCode: scope?.planCode ?? null, planNameSnapshot: scope?.planNameSnapshot ?? null,
    }, `payment-renewal:${payment.id}`) || captured;
  }
  // Only genuinely settled live payments are revenue.
  if (payment.status !== "completed" || payment.paymentMode !== "live" || payment.settlementStatus !== "settled") return captured;
  const amountMinor = minorUnits(payment.amount);
  if (!amountMinor || !/^[A-Z]{3}$/.test(payment.currency)) return captured;
  return await fact(scope, {
    eventType: "revenue", occurredAt, sourceSystem: "payments", sourceEventId: String(payment.id), provenance,
    chargeType, amountMinor, currency: payment.currency, planCode: scope?.planCode ?? null, planNameSnapshot: scope?.planNameSnapshot ?? null,
  }, `payment-revenue:${payment.id}`) || captured;
}

/** Provider success is captured only when its persisted line links to a plan/brand. */
export async function captureLineEvent(lineId: string, eventType: "activation" | "sim_swap" | "disconnection", attrs: { simType?: string; disconnectionType?: string; reasonCode?: string; occurredAt?: Date; sourceEventId?: string; sourceSystem?: string } = {}) {
  const [row] = await db.select({
    subscriptionId: oxioLines.subscriptionId,
    planId: userSubscriptions.planId,
    status: oxioLines.status,
    activationObservedAtText: sql<string | null>`${oxioLines.activationObservedAt}::text`,
  })
    .from(oxioLines).leftJoin(userSubscriptions, eq(oxioLines.subscriptionId, userSubscriptions.id))
    .where(eq(oxioLines.lineId, lineId)).limit(1);
  if (!row?.planId) return false;
  const scope = await scopeForPlan(row.planId);
  const observedActivation = row.activationObservedAtText ? new Date(row.activationObservedAtText) : null;
  const occurredAt = validDate(attrs.occurredAt)
    ?? (eventType === "activation" ? validDate(observedActivation) : new Date());
  if (!occurredAt) return false;
  const sourceEventId = attrs.sourceEventId ?? `${lineId}:${eventType}`;
  return fact(scope, {
    eventType, occurredAt, sourceSystem: attrs.sourceSystem ?? "oxio_lines", sourceEventId,
    provenance: "live", activationType: eventType === "activation" ? "new_number" : null,
    simType: attrs.simType ?? null, disconnectionType: attrs.disconnectionType ?? null, reasonCode: attrs.reasonCode ?? null,
  }, `line:${sourceEventId}`);
}

export async function captureDeviceRecord(record: { id: number; subscriptionId: number | null; deviceType: string | null; firstSeenAt: Date | null; updatedAt?: Date | null; metadata?: unknown }, eventType: "device_line_pair" | "imei_change", provenance: "live" | "backfill" = "live", occurredAt = eventType === "imei_change" ? validDate(record.updatedAt) : validDate(record.firstSeenAt), action?: "paired" | "changed" | "unpaired") {
  if (eventType === "imei_change" && !isReportableImeiMetadata(record.metadata)) return false;
  if (!record.subscriptionId || !occurredAt) return false;
  const [sub] = await db.select({ planId: userSubscriptions.planId }).from(userSubscriptions)
    .where(eq(userSubscriptions.id, record.subscriptionId)).limit(1);
  if (!sub) return false;
  return fact(await scopeForPlan(sub.planId), {
    eventType, occurredAt, sourceSystem: "device_history",
    // A pairing/change is a transition, not a device lifetime fact. The
    // persisted update timestamp makes repeat delivery idempotent without
    // putting an IMEI, line, or subscription identifier in reporting.
    sourceEventId: `${record.id}:${eventType}:${occurredAt.getTime()}`, provenance,
    deviceType: record.deviceType ?? "other", action: action ?? (eventType === "device_line_pair" ? "paired" : null),
  }, `device-history:${record.id}:${eventType}:${occurredAt.getTime()}`);
}

export async function captureFeedbackResponse(response: { id: string; brandId: string | null; score: number; createdAt: Date | null }, feedbackType: "csat" | "nps") {
  const occurredAt = validDate(response.createdAt);
  const validScore = Number.isInteger(response.score) &&
    (feedbackType === "csat" ? response.score >= 1 && response.score <= 5 : response.score >= 0 && response.score <= 10);
  if (!occurredAt || !validScore) return false;
  return fact(await scopeForBrand(response.brandId), {
    eventType: "customer_feedback", occurredAt, sourceSystem: `${feedbackType}_responses`,
    sourceEventId: response.id, provenance: "live", feedbackType, metricValue: String(response.score),
  }, `feedback:${feedbackType}:${response.id}`);
}

export async function capturePortRequest(request: { id: string; direction: string; status: string; targetSubscriptionId: number | null; targetBrandId: string | null; updatedAt: Date | null }) {
  if (!["completed", "error", "cancelled"].includes(request.status) ||
    !["inbound", "outbound"].includes(request.direction)) return false;
  const occurredAt = validDate(request.updatedAt);
  if (!occurredAt) return false;
  const scope = await scopeForPortTarget(request.targetSubscriptionId, request.targetBrandId);
  if (request.status === "completed") {
    return fact(scope, {
      eventType: request.direction === "inbound" ? "activation" : "disconnection", occurredAt,
      sourceSystem: "port_requests", sourceEventId: `${request.id}:completed`, provenance: "live",
      ...(request.direction === "inbound" ? { activationType: "port_in" } : { disconnectionType: "port_out" }),
    }, `port:${request.id}:completed`);
  }
  // errorReason is intentionally excluded: it is operator/provider free text.
  return fact(scope, {
    eventType: "port_request", occurredAt, sourceSystem: "port_requests",
    sourceEventId: `${request.id}:${request.status}`, provenance: "live",
    category: request.direction, outcome: request.status, reasonCode: request.status,
  }, `port:${request.id}:${request.status}`);
}

/**
 * Bounded, idempotent legacy recovery.  It uses only persisted occurrence
 * timestamps and classifications; unknown brand mappings and ambiguous provider
 * rows are intentionally skipped rather than guessed.
 */
export async function backfillReportingFacts(limit = 250) {
  const n = Math.max(1, Math.min(limit, 1000));
  // Every query selects only rows missing at least one provable fact. This
  // preserves a bounded startup batch while allowing later restarts to advance
  // through large datasets without a mutable cursor.
  const [subResult, orderResult, paymentResult, deviceResult] = await Promise.all([
    db.execute(sql`
       SELECT s.id, s.plan_id AS "planId", s.status, s.metadata,
             s.created_at::text AS "createdAtText",
              s.cancelled_at::text AS "cancelledAtText",
              (EXISTS (
                SELECT 1 FROM subscription_events e
                WHERE e.subscription_id = s.id
                  AND e.to_state = 'cancelled'
                  AND lower(COALESCE(e.from_state,'')) IN ('active', 'suspended', 'grace_period')
              ))::int AS "hasQualifyingCancellationInt"
       FROM user_subscriptions s
       JOIN users u ON u.id = s.user_id
       WHERE lower(u.email) NOT LIKE '%@wnoc-demo.example'
         AND (
       (s.created_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM reporting_facts f
          WHERE f.source_system = 'user_subscriptions'
            AND f.source_event_id = s.id::text
            AND f.event_type = 'subscription_created'
        )
      ) OR (
         s.status = 'cancelled' AND s.cancelled_at IS NOT NULL
         AND COALESCE(s.metadata->>'topUp', 'false') <> 'true'
         AND s.metadata->>'reservationToken' IS NULL
         AND EXISTS (
           SELECT 1 FROM subscription_events e
           WHERE e.subscription_id = s.id
             AND e.to_state = 'cancelled'
             AND lower(COALESCE(e.from_state,'')) IN ('active', 'suspended', 'grace_period')
         )
         AND NOT EXISTS (
          SELECT 1 FROM reporting_facts f
          WHERE f.source_system = 'user_subscriptions'
            AND f.source_event_id = s.id::text || ':cancelled'
            AND f.event_type = 'disconnection'
        )
      ))
      ORDER BY s.id
      LIMIT ${n}
    `),
    db.execute(sql`
       SELECT o.id, o.plan_id AS "planId", o.order_type AS "orderType",
              o.payment_mode AS "paymentMode",
             o.completed_at::text AS "completedAtText"
       FROM orders o
       JOIN users u ON u.id = o.user_id
      WHERE o.status = 'completed'
         AND lower(u.email) NOT LIKE '%@wnoc-demo.example'
        AND o.completed_at IS NOT NULL
        AND o.plan_id IS NOT NULL
        AND o.order_type ~* '(topup|renew|add.?on|feature|subscription_created|plan_purchase|plan_order|^(esim|physical)$)'
        AND (
          NOT EXISTS (
            SELECT 1 FROM reporting_facts f
            WHERE f.source_system = 'orders'
              AND f.source_event_id = o.id::text
              AND f.event_type = 'purchase'
          )
          OR (
            o.order_type ~* 'renew' AND NOT EXISTS (
              SELECT 1 FROM reporting_facts f
              WHERE f.source_system = 'orders'
                AND f.source_event_id = o.id::text
                AND f.event_type = 'renewal'
            )
          )
        )
      ORDER BY o.id
      LIMIT ${n}
    `),
    db.execute(sql`
      SELECT p.id, p.subscription_id AS "subscriptionId", p.amount, p.currency,
             p.status, p.metadata, p.payment_mode AS "paymentMode",
             p.settlement_status AS "settlementStatus", p.paid_at::text AS "paidAtText",
             p.created_at::text AS "createdAtText"
       FROM payments p
       JOIN users u ON u.id = p.user_id
      WHERE p.subscription_id IS NOT NULL
         AND p.payment_mode = 'live'
         AND p.settlement_status = 'settled'
         AND lower(u.email) NOT LIKE '%@wnoc-demo.example'
        AND (
          (
            p.status = 'completed' AND p.paid_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM reporting_facts f
              WHERE f.source_system = 'payments'
                AND f.source_event_id = p.id::text
                AND f.event_type = 'revenue'
            )
          )
          OR (
            concat_ws(' ', p.metadata->>'chargeType', p.metadata->>'purchaseType', p.metadata->>'orderType') ~* 'renew'
            AND p.status IN ('completed', 'failed', 'declined', 'cancelled')
            AND NOT EXISTS (
              SELECT 1 FROM reporting_facts f
              WHERE f.source_system = 'payments'
                AND f.source_event_id = p.id::text || ':renewal'
                AND f.event_type = 'renewal'
            )
          )
        )
      ORDER BY p.id
      LIMIT ${n}
    `),
    db.execute(sql`
      SELECT d.id, d.subscription_id AS "subscriptionId",
             d.device_type AS "deviceType", d.first_seen_at::text AS "firstSeenAtText"
       FROM device_history d
       JOIN users u ON u.id = d.user_id
      WHERE d.subscription_id IS NOT NULL
         AND lower(u.email) NOT LIKE '%@wnoc-demo.example'
        AND d.first_seen_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM reporting_facts f
          WHERE f.source_system = 'device_history'
            AND f.event_type = 'device_line_pair'
            AND f.source_event_id LIKE d.id::text || ':device_line_pair:%'
        )
      ORDER BY d.id
      LIMIT ${n}
    `),
  ]);
  const subs = subResult.rows as Array<{ id: number; planId: string; status: string; metadata: unknown; createdAtText: string | null; cancelledAtText: string | null; hasQualifyingCancellationInt: number | string }>;
  const completed = orderResult.rows as Array<{ id: number; planId: string; orderType: string; paymentMode: string; completedAtText: string }>;
  const paymentRows = paymentResult.rows as Array<{ id: number; subscriptionId: number; amount: string; currency: string; status: string; metadata: unknown; paymentMode: string; settlementStatus: string; paidAtText: string | null; createdAtText: string | null }>;
  const devices = deviceResult.rows as Array<{ id: number; subscriptionId: number; deviceType: string | null; firstSeenAtText: string }>;
  let attempted = 0;
  for (const sub of subs) {
    const createdAt = sub.createdAtText ? new Date(sub.createdAtText) : null;
    const cancelledAt = sub.cancelledAtText ? new Date(sub.cancelledAtText) : null;
    if (validDate(createdAt)) { attempted++; await fact(await scopeForPlan(sub.planId), { eventType: "subscription_created", occurredAt: createdAt!, sourceSystem: "user_subscriptions", sourceEventId: String(sub.id), provenance: "backfill", action: "created" }, `subscription:${sub.id}`); }
    if (validDate(cancelledAt) && shouldBackfillServiceCancellation(sub)) { attempted++; await fact(await scopeForPlan(sub.planId), { eventType: "disconnection", occurredAt: cancelledAt!, sourceSystem: "user_subscriptions", sourceEventId: `${sub.id}:cancelled`, provenance: "backfill", disconnectionType: "cancellation" }, `subscription-cancel:${sub.id}`); }
  }
  for (const order of completed) {
    attempted++;
    await captureCompletedOrder({ ...order, completedAt: new Date(order.completedAtText), createdAt: null }, "backfill");
  }
  for (const payment of paymentRows) {
    attempted++;
    await captureCompletedPayment({
      ...payment,
      paidAt: payment.paidAtText ? new Date(payment.paidAtText) : null,
      createdAt: payment.createdAtText ? new Date(payment.createdAtText) : null,
    }, "backfill");
  }
  for (const device of devices) {
    const firstSeenAt = new Date(device.firstSeenAtText);
    if (device.subscriptionId && validDate(firstSeenAt)) {
      attempted++;
      await captureDeviceRecord({ ...device, firstSeenAt }, "device_line_pair", "backfill");
    }
  }
  return { attempted, subscriptionsScanned: subs.length, ordersScanned: completed.length, paymentsScanned: paymentRows.length, devicesScanned: devices.length };
}