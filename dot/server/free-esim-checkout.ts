// Task #780 — internal, $0 eSIM checkout state machine.
//
// This module deliberately has no imports from Stripe, oxio-client, or the
// carrier provisioner. Pilot progression is simulated one durable state at a
// time. A future canonical adapter must be explicitly selected and guarded by
// INTERNAL_FREE_ESIM_ENABLE_CANONICAL_PROVISIONING=1 before it may be added.
import crypto from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@shared/db";
import {
  freeEsimCheckoutOperations,
  freeEsimCheckouts,
  type FreeEsimCheckout,
  type FreeEsimCheckoutStatus,
} from "@shared/schema";
import * as storage from "./storage";
import { isVerifiedOxioPlanId } from "./oxio-plan-attach";

export class FreeEsimCheckoutError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message);
  }
}

const TRANSITIONS: Record<string, { from: FreeEsimCheckoutStatus; to: FreeEsimCheckoutStatus }> = {
  quote: { from: "draft", to: "quoted" },
  submit_identity: { from: "quoted", to: "awaiting_identity" },
  verify_current_identity: { from: "awaiting_identity", to: "awaiting_confirmation" },
  confirm: { from: "awaiting_confirmation", to: "confirmed" },
};

const SIMULATED_PROGRESS: Partial<Record<FreeEsimCheckoutStatus, FreeEsimCheckoutStatus>> = {
  confirmed: "subscription_creating",
  subscription_creating: "line_provisioning",
  line_provisioning: "esim_ready",
  esim_ready: "completed",
};
const CHECKOUT_SESSION_TTL_MS = 30 * 60 * 1000;

export type FreeEsimCheckoutAction = keyof typeof TRANSITIONS;

export function validateFreeEsimCheckoutTransition(
  status: FreeEsimCheckoutStatus,
  operation: FreeEsimCheckoutAction,
): FreeEsimCheckoutStatus {
  const transition = TRANSITIONS[operation];
  if (status === transition.to) return status;
  if (status !== transition.from) {
    throw new FreeEsimCheckoutError(
      409,
      `Cannot ${operation} a checkout in ${status} state`,
      "invalid_transition",
    );
  }
  return transition.to;
}

export function resolveSimulatedFreeEsimProgress(status: FreeEsimCheckoutStatus): FreeEsimCheckoutStatus {
  const next = SIMULATED_PROGRESS[status];
  if (!next) {
    throw new FreeEsimCheckoutError(409, `Cannot progress a checkout in ${status} state`, "invalid_transition");
  }
  return next;
}

function assertNotExpired(row: FreeEsimCheckout): FreeEsimCheckout {
  const terminal = ["completed", "failed", "cancelled"].includes(row.status);
  if (!terminal && Date.now() - new Date(row.createdAt).getTime() >= CHECKOUT_SESSION_TTL_MS) {
    throw new FreeEsimCheckoutError(410, "Free eSIM checkout session expired", "session_expired");
  }
  return row;
}

function tokenHash(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function serializeFreeEsimCheckout(row: FreeEsimCheckout) {
  // Explicit allowlist: resumeTokenHash and idempotency keys can never escape
  // through API responses or a future model/tool adapter.
  return {
    id: row.id,
    apiVersion: row.apiVersion,
    status: row.status,
    planId: row.planId,
    countryCode: row.countryCode,
    preferredAreaCode: row.preferredAreaCode,
    quote: {
      subtotalCents: 0,
      taxCents: 0,
      totalCents: 0,
      currency: row.quoteCurrency,
      paymentRequired: false,
    },
    subscriptionId: row.subscriptionId,
    lineId: row.lineId,
    failure: row.failureCode
      ? { code: row.failureCode, message: row.failureMessage || "Checkout failed" }
      : null,
    confirmedAt: row.confirmedAt,
    completedAt: row.completedAt,
    cancelledAt: row.cancelledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: new Date(new Date(row.createdAt).getTime() + CHECKOUT_SESSION_TTL_MS),
  };
}

async function owned(userId: string, checkoutId: string): Promise<FreeEsimCheckout> {
  const row = await db.query.freeEsimCheckouts.findFirst({
    where: (t, { and: a, eq: e }) => a(e(t.id, checkoutId), e(t.userId, userId)),
  });
  if (!row) throw new FreeEsimCheckoutError(404, "Free eSIM checkout not found", "not_found");
  return assertNotExpired(row);
}

export const getFreeEsimCheckout = owned;

export async function getFreeEsimPilotPlan(planId: string) {
  const plan = await storage.getCatalogPlan(planId);
  const isGlobalPayg =
    plan?.planIdentifier === "PLAN-PAYG-GLOBAL-001" ||
    (plan?.name || "").toUpperCase() === "GLOBAL PAYG";
  if (
    !plan ||
    plan.serviceType === "broadband" ||
    (!isGlobalPayg && !isVerifiedOxioPlanId(plan.id))
  ) {
    throw new FreeEsimCheckoutError(
      404,
      "Plan is not available for the internal free eSIM pilot",
      "plan_not_available",
    );
  }
  return plan;
}

export async function listFreeEsimPilotPlans(countryCode?: string) {
  const plans = await storage.getCatalogPlans({
    country: countryCode?.toUpperCase(),
    limit: 100,
  });
  return plans.filter((plan) => {
    const isGlobalPayg =
      plan.planIdentifier === "PLAN-PAYG-GLOBAL-001" ||
      (plan.name || "").toUpperCase() === "GLOBAL PAYG";
    return (
      plan.serviceType !== "broadband" &&
      (isGlobalPayg || isVerifiedOxioPlanId(plan.id))
    );
  });
}

export async function createFreeEsimCheckout(input: {
  userId: string;
  idempotencyKey: string;
  planId?: string;
  countryCode?: string;
  preferredAreaCode?: string;
}) {
  if (input.planId) await getFreeEsimPilotPlan(input.planId);
  const prior = await db.query.freeEsimCheckouts.findFirst({
    where: (t, { and: a, eq: e }) =>
      a(e(t.userId, input.userId), e(t.createIdempotencyKey, input.idempotencyKey)),
  });
  if (prior) return { checkout: prior, created: false, resumeToken: null as string | null };

  const resumeToken = crypto.randomBytes(32).toString("base64url");
  try {
    const rows = await db.insert(freeEsimCheckouts).values({
      userId: input.userId,
      createIdempotencyKey: input.idempotencyKey,
      resumeTokenHash: tokenHash(resumeToken),
      planId: input.planId || null,
      countryCode: (input.countryCode || "US").toUpperCase(),
      preferredAreaCode: input.preferredAreaCode || null,
      // These are intentionally hard-coded, not copied from catalog pricing.
      quoteSubtotalCents: 0,
      quoteTaxCents: 0,
      quoteTotalCents: 0,
      quoteCurrency: "USD",
    }).returning();
    const checkout = rows[0] ?? await db.query.freeEsimCheckouts.findFirst({
      where: (t, { and: a, eq: e }) =>
        a(e(t.userId, input.userId), e(t.createIdempotencyKey, input.idempotencyKey)),
    });
    if (!checkout) throw new Error("Checkout insert could not be loaded");
    return { checkout, created: true, resumeToken };
  } catch (err: any) {
    if (err?.code === "23505") {
      const raced = await db.query.freeEsimCheckouts.findFirst({
        where: (t, { and: a, eq: e }) =>
          a(e(t.userId, input.userId), e(t.createIdempotencyKey, input.idempotencyKey)),
      });
      if (raced) return { checkout: raced, created: false, resumeToken: null as string | null };
    }
    throw err;
  }
}

export async function listFreeEsimCheckouts(userId: string) {
  return db.select().from(freeEsimCheckouts)
    .where(eq(freeEsimCheckouts.userId, userId))
    .orderBy(desc(freeEsimCheckouts.createdAt));
}

export async function resumeFreeEsimCheckout(userId: string, resumeToken: string) {
  const row = await db.query.freeEsimCheckouts.findFirst({
    where: (t, { and: a, eq: e }) =>
      a(e(t.userId, userId), e(t.resumeTokenHash, tokenHash(resumeToken))),
  });
  if (!row) throw new FreeEsimCheckoutError(404, "Resume session not found", "resume_not_found");
  return assertNotExpired(row);
}

async function priorOperation(userId: string, key: string, operation: string) {
  const prior = await db.query.freeEsimCheckoutOperations.findFirst({
    where: (t, { and: a, eq: e }) => a(e(t.userId, userId), e(t.idempotencyKey, key)),
  });
  if (prior && prior.operation !== operation) {
    throw new FreeEsimCheckoutError(
      409,
      "Idempotency-Key was already used for another operation",
      "idempotency_key_reused",
    );
  }
  return prior;
}

async function recordOperation(
  checkoutId: string,
  userId: string,
  key: string,
  operation: string,
  resultingStatus: string,
) {
  await db.insert(freeEsimCheckoutOperations).values({
    checkoutId, userId, idempotencyKey: key, operation, resultingStatus,
  }).onConflictDoNothing();
}

export async function transitionFreeEsimCheckout(
  userId: string,
  checkoutId: string,
  operation: keyof typeof TRANSITIONS,
  idempotencyKey: string,
) {
  const replay = await priorOperation(userId, idempotencyKey, operation);
  if (replay) return owned(userId, replay.checkoutId);
  const row = await owned(userId, checkoutId);
  const resultingStatus = validateFreeEsimCheckoutTransition(row.status as FreeEsimCheckoutStatus, operation);
  if (row.status === resultingStatus) {
    await recordOperation(row.id, userId, idempotencyKey, operation, row.status);
    return row;
  }
  const transition = TRANSITIONS[operation];
  const patch: Partial<FreeEsimCheckout> = { status: resultingStatus, updatedAt: new Date() };
  if (operation === "confirm") patch.confirmedAt = new Date();
  const rows = await db.update(freeEsimCheckouts).set(patch)
    .where(and(
      eq(freeEsimCheckouts.id, row.id),
      eq(freeEsimCheckouts.userId, userId),
      eq(freeEsimCheckouts.status, transition.from),
    )).returning();
  const updated = rows[0] ?? await owned(userId, row.id);
  await recordOperation(row.id, userId, idempotencyKey, operation, updated.status);
  return updated;
}

export async function progressFreeEsimCheckout(
  userId: string,
  checkoutId: string,
  idempotencyKey: string,
  mode: "simulate" | "canonical",
) {
  const operation = `progress:${mode}`;
  const replay = await priorOperation(userId, idempotencyKey, operation);
  if (replay) return owned(userId, replay.checkoutId);
  if (mode === "canonical") {
    if (process.env.INTERNAL_FREE_ESIM_ENABLE_CANONICAL_PROVISIONING !== "1") {
      throw new FreeEsimCheckoutError(
        403,
        "Canonical provisioning is disabled for this internal pilot",
        "canonical_provisioning_disabled",
      );
    }
    // Fail closed until a reviewed adapter to the existing canonical services
    // is installed. Never fall back to an external carrier call.
    throw new FreeEsimCheckoutError(
      501,
      "Canonical free-checkout adapter is not configured; use simulation",
      "canonical_adapter_unavailable",
    );
  }
  const row = await owned(userId, checkoutId);
  const next = resolveSimulatedFreeEsimProgress(row.status as FreeEsimCheckoutStatus);
  const patch: Partial<FreeEsimCheckout> = { status: next, updatedAt: new Date() };
  if (next === "completed") patch.completedAt = new Date();
  await db.update(freeEsimCheckouts).set(patch)
    .where(and(eq(freeEsimCheckouts.id, row.id), eq(freeEsimCheckouts.userId, userId), eq(freeEsimCheckouts.status, row.status)));
  await recordOperation(row.id, userId, idempotencyKey, operation, next);
  return owned(userId, row.id);
}

export async function cancelFreeEsimCheckout(userId: string, checkoutId: string, idempotencyKey: string) {
  const operation = "cancel";
  const replay = await priorOperation(userId, idempotencyKey, operation);
  if (replay) return owned(userId, replay.checkoutId);
  const row = await owned(userId, checkoutId);
  if (row.status === "completed" || row.status === "failed") {
    throw new FreeEsimCheckoutError(409, `Cannot cancel a checkout in ${row.status} state`, "invalid_transition");
  }
  if (row.status !== "cancelled") {
    await db.update(freeEsimCheckouts).set({
      status: "cancelled", cancelledAt: new Date(), updatedAt: new Date(),
    }).where(and(
      eq(freeEsimCheckouts.id, row.id),
      eq(freeEsimCheckouts.userId, userId),
      eq(freeEsimCheckouts.status, row.status),
    ));
    const current = await owned(userId, row.id);
    if (current.status !== "cancelled") {
      throw new FreeEsimCheckoutError(409, "Checkout changed while cancellation was requested", "concurrent_transition");
    }
  }
  await recordOperation(row.id, userId, idempotencyKey, operation, "cancelled");
  return owned(userId, row.id);
}

export async function failFreeEsimCheckout(
  userId: string,
  checkoutId: string,
  idempotencyKey: string,
  failureCode: string,
) {
  const operation = "simulate_failure";
  const replay = await priorOperation(userId, idempotencyKey, operation);
  if (replay) return owned(userId, replay.checkoutId);
  const row = await owned(userId, checkoutId);
  if (row.status === "completed" || row.status === "cancelled") {
    throw new FreeEsimCheckoutError(409, `Cannot fail a checkout in ${row.status} state`, "invalid_transition");
  }
  if (row.status !== "failed") {
    await db.update(freeEsimCheckouts).set({
      status: "failed",
      failureCode,
      failureMessage: "Internal pilot simulation stopped before provisioning",
      updatedAt: new Date(),
    }).where(and(
      eq(freeEsimCheckouts.id, row.id),
      eq(freeEsimCheckouts.userId, userId),
      eq(freeEsimCheckouts.status, row.status),
    ));
    const current = await owned(userId, row.id);
    if (current.status !== "failed") {
      throw new FreeEsimCheckoutError(409, "Checkout changed while failure was recorded", "concurrent_transition");
    }
  }
  await recordOperation(row.id, userId, idempotencyKey, operation, "failed");
  return owned(userId, row.id);
}

export async function retryFreeEsimCheckout(
  userId: string,
  checkoutId: string,
  idempotencyKey: string,
) {
  const operation = "retry_provisioning";
  const replay = await priorOperation(userId, idempotencyKey, operation);
  if (replay) return owned(userId, replay.checkoutId);
  const row = await owned(userId, checkoutId);
  if (row.status !== "failed") {
    throw new FreeEsimCheckoutError(
      409,
      `Cannot retry a checkout in ${row.status} state`,
      "invalid_transition",
    );
  }
  await db.update(freeEsimCheckouts).set({
    status: "confirmed",
    failureCode: null,
    failureMessage: null,
    updatedAt: new Date(),
  }).where(and(
    eq(freeEsimCheckouts.id, row.id),
    eq(freeEsimCheckouts.userId, userId),
    eq(freeEsimCheckouts.status, "failed"),
  ));
  await recordOperation(row.id, userId, idempotencyKey, operation, "confirmed");
  return owned(userId, row.id);
}