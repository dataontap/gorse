// Task #731 — flagship "new number + GLOBAL PAYG" activation offer.
//
// Any signed-in user (any role) with NO current-environment, non-archived
// Dot line is presented a promoted offer: activate a new line with a new
// number and get the GLOBAL PAYG subscription. This module provides:
//
//   * getGlobalPaygOfferState(userId) — server-confirmed eligibility. The
//     line check is the CANONICAL oxio_lines lookup (non-archived rows tagged
//     with the current Dot environment — the exact same guard
//     provisionOxioLine enforces), never the denormalized user mirror fields.
//     Any lookup error propagates (the route 500s) so clients fail closed.
//
//   * acceptGlobalPaygOffer(...) — one guided orchestration that reuses the
//     EXISTING building blocks (no parallel activation path):
//       1. ensure the Dot end user exists (provisionUser — creates/rebinds)
//       2. idempotently create-or-get the GLOBAL PAYG subscription
//          (createOrGetSubscription — same code path as POST /me/subscriptions,
//          so an existing PAYG subscription is NEVER duplicated)
//       3. provision the line via provisionOxioLine (single-line 409 guard,
//          env scoping, actor attribution all intact)
//       4. wait for the fulfillment worker to confirm the durable order, then
//          attachPlanForUserLines pushes the plan to Dot through the
//          verified-plan allowlist. The worker, never this offer route, owns
//          the active transition.
//
// Responses carry LPA/QR material, so BOTH routes that expose this module
// are listed in SENSITIVE_LOG_PATH_RE (server/index.ts).
import type { Request } from "express";
import { db } from "@shared/db";
import * as storage from "./storage";

export interface PaygOfferState {
  /** true only when the canonical line lookup POSITIVELY confirms no line. */
  eligible: boolean;
  hasLine: boolean;
  hasPaygSubscription: boolean;
  paygSubscriptionStatus: string | null;
  plan: { id: string; name: string | null; price: string | null; currency: string | null } | null;
  prerequisites: {
    oxioConfigured: boolean;
    hasEndUserId: boolean;
    /** GLOBAL PAYG has a verified Dot plan mapping in the CURRENT env. */
    paygPlanVerified: boolean;
    /** An existing non-cancelled PAYG subscription is in a state that can be
     *  (re)activated — false only for dead-end states like `terminated`. */
    subscriptionReusable: boolean;
  };
}

/**
 * Subscription states the offer can carry through fulfillment. `active` itself
 * is trivially fine; anything else (`terminated`) is a dead end — the offer
 * must refuse BEFORE provisioning a line, or the user would end up with a
 * line and a permanently dead subscription. (`cancelled` never reaches this
 * code: createOrGetSubscription ignores cancelled rows and creates a fresh
 * subscription instead.)
 */
const REUSABLE_SUB_STATES = new Set([
  "created",
  "pending_activation",
  "active",
  "suspended",
  "grace_period",
  "expired",
]);

/** Canonical no-line check: non-archived oxio_lines row tagged with the
 *  CURRENT Dot environment (same predicate as provisionOxioLine's 409 guard). */
export async function userHasCurrentEnvLine(userId: string): Promise<boolean> {
  return !!(await getCurrentEnvLine(userId));
}

export async function getCurrentEnvLine(userId: string) {
  const { getOxioConfig } = await import("./oxio-client");
  const cfg = getOxioConfig();
  return db.query.oxioLines.findFirst({
    where: (t, { eq: e, and: a, isNull: n }) =>
      a(e(t.userId, userId), n(t.archivedAt), e(t.oxioEnvironment, cfg.environment)),
  });
}

export async function getGlobalPaygOfferState(userId: string): Promise<PaygOfferState> {
  const { getOxioConfig } = await import("./oxio-client");
  const { getGlobalPaygPlan } = await import("./topup");
  const cfg = getOxioConfig();

  const user = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, userId) });
  if (!user) throw new Error("User not found");

  const { isVerifiedOxioPlanId } = await import("./oxio-plan-attach");
  const [hasLine, paygPlan, subs] = await Promise.all([
    userHasCurrentEnvLine(userId),
    getGlobalPaygPlan(),
    storage.getUserSubscriptions(userId),
  ]);
  const paygSub = paygPlan
    ? subs.find((s) => s.planId === paygPlan.id && s.status !== "cancelled")
    : undefined;
  // The plan must be an ACTIVE catalog plan — an inactive PAYG plan would be
  // rejected later by createOrGetSubscription's catalog lookup, so a promo
  // that advertised it could never be accepted (fail closed instead).
  const paygPlanActive = !!paygPlan && paygPlan.status === "active";
  const paygPlanVerified = !!paygPlan && isVerifiedOxioPlanId(paygPlan.id);
  const subscriptionReusable = !paygSub || REUSABLE_SUB_STATES.has(paygSub.status);

  return {
    // Fail closed on EVERY prerequisite: the offer is only advertised when
    // accepting it can actually deliver carrier service — Dot configured,
    // the PAYG plan verified for THIS environment (otherwise the plan attach
    // would be silently skipped), and any existing subscription reusable.
    eligible:
      !hasLine && paygPlanActive && cfg.configured && paygPlanVerified && subscriptionReusable,
    hasLine,
    hasPaygSubscription: !!paygSub,
    paygSubscriptionStatus: paygSub?.status ?? null,
    plan: paygPlan
      ? { id: paygPlan.id, name: paygPlan.name, price: paygPlan.price, currency: paygPlan.currency }
      : null,
    prerequisites: {
      oxioConfigured: cfg.configured,
      hasEndUserId: !!user.oxioEndUserId,
      paygPlanVerified,
      subscriptionReusable,
    },
  };
}

export interface AcceptOfferOutcome {
  status: number;
  body: Record<string, unknown>;
}

export async function acceptGlobalPaygOffer(params: {
  userId: string;
  role: string;
  preferredAreaCode?: string;
  countryCode?: string;
  req?: Request;
}): Promise<AcceptOfferOutcome> {
  const { userId, role, req } = params;
  const { getGlobalPaygPlan } = await import("./topup");

  const paygPlan = await getGlobalPaygPlan();
  if (!paygPlan || paygPlan.status !== "active") {
    return {
      status: 503,
      body: { message: "The GLOBAL PAYG plan is not available right now.", reason: "plan_unavailable" },
    };
  }

  const user = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, userId) });
  if (!user) return { status: 404, body: { message: "User not found" } };

  // Reusable-state gate BEFORE any provisioning: an existing PAYG
  // subscription in a dead-end state (terminated) can never be brought back
  // to active — refusing here prevents handing the user a new line bound to
  // a subscription that will never provide service.
  const existingSubs = await storage.getUserSubscriptions(userId);
  const existingPayg = existingSubs.find(
    (s) => s.planId === paygPlan.id && s.status !== "cancelled",
  );
  if (existingPayg && !REUSABLE_SUB_STATES.has(existingPayg.status)) {
    return {
      status: 409,
      body: {
        message: `Your existing GLOBAL PAYG subscription is ${existingPayg.status} and cannot be reactivated. Please contact support.`,
        reason: "subscription_not_reusable",
        subscriptionStatus: existingPayg.status,
      },
    };
  }

  // A previous request may have successfully submitted the line while its
  // subscription fulfillment was still pending.  Permit that exact
  // subscription to resume; every other existing line remains a hard stop.
  const existingLine = await getCurrentEnvLine(userId);
  if (existingLine && (!existingPayg || existingLine.subscriptionId !== existingPayg.id)) {
    return {
      status: 409,
      body: { message: "You already have an active line.", reason: "already_has_line" },
    };
  }

  // Environment gate: never provision when the carrier plan attach would be
  // silently skipped — the PAYG plan must have a VERIFIED Dot mapping in the
  // current environment and Dot credentials must be configured. Mirrors the
  // eligibility check, so an accept that bypasses the UI still fails closed.
  const { getOxioConfig } = await import("./oxio-client");
  const { isVerifiedOxioPlanId } = await import("./oxio-plan-attach");
  const cfg = getOxioConfig();
  if (!cfg.configured || !isVerifiedOxioPlanId(paygPlan.id)) {
    return {
      status: 503,
      body: {
        message:
          "This offer is not available in the current environment: the GLOBAL PAYG plan is not verified on the carrier network here.",
        reason: "offer_not_available",
        oxioConfigured: cfg.configured,
        paygPlanVerified: isVerifiedOxioPlanId(paygPlan.id),
      },
    };
  }

  // 1) Ensure the Dot end user exists (creates or rebinds by email). Missing
  //    prerequisites surface as an explicit error, never a broken flow.
  if (!user.oxioEndUserId) {
    const { provisionUser } = await import("./oxio-provisioning");
    const prov = await provisionUser(userId);
    if (prov.status !== "linked") {
      return {
        status: 502,
        body: {
          message: `Your carrier account could not be set up: ${prov.error || "unknown error"}`,
          reason: "end_user_provisioning_failed",
        },
      };
    }
  }

  // 2) GLOBAL PAYG subscription — idempotent create-or-get (existing PAYG
  //    holders are routed into activation without a duplicate subscription).
  const { createOrGetSubscription, SubscriptionCreateError } = await import("./subscription-create");
  let subResult;
  try {
    subResult = await createOrGetSubscription(userId, paygPlan.id, role, "payg_offer");
  } catch (err) {
    if (err instanceof SubscriptionCreateError) {
      return { status: err.statusCode, body: { message: err.message } };
    }
    throw err;
  }
  let subscription = subResult.subscription;

  // 3) Provision the line through the single shared provisioner (single-line
  //    guard, env scoping, sensitive handling, actor attribution intact).
  const { provisionOxioLine } = await import("./oxio-line-provisioning");
  const lineResult = existingLine
    ? {
        ok: true as const,
        status: 200 as const,
        body: {
          lineId: existingLine.lineId,
          status: existingLine.status,
          alreadyProvisioned: true,
        },
      }
    : await provisionOxioLine({
        userId,
        countryCode: (params.countryCode || "US").toUpperCase(),
        preferredAreaCode: params.preferredAreaCode,
        force: false,
        subscriptionId: subscription.id,
        actor: { actorUserId: userId, req },
      });
  if (!lineResult.ok) {
    // The subscription (if any) stays — retrying the offer is idempotent and
    // will pick it back up without creating a duplicate.
    return {
      status: lineResult.status,
      body: {
        ...lineResult.body,
        subscriptionId: subscription.id,
        subscriptionCreated: subResult.created,
      },
    };
  }

  // The fulfillment worker is the sole authority allowed to move a purchased
  // subscription to active.  A line submission alone is not confirmation of
  // the plan order, so report pending until the durable parent is confirmed.
  const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
  const fulfillment = await getConfirmedSubscriptionFulfillment(userId, subscription.id);
  if (!fulfillment || subscription.status !== "active") {
    return {
      status: 202,
      body: {
        subscription,
        subscriptionCreated: subResult.created,
        subscriptionActivated: false,
        fulfillmentStatus: fulfillment?.status ?? "pending",
        pending: true,
        message: "Your line request was received. Your subscription will become active after carrier fulfillment is confirmed.",
        line: lineResult.body,
      },
    };
  }

  const { attachPlanForUserLines } = await import("./oxio-plan-attach");
  const oxioPlan = await attachPlanForUserLines(userId, paygPlan.id, {
    subscriptionId: subscription.id,
  });

  if (oxioPlan.outcome !== "attached" && oxioPlan.outcome !== "already_attached") {
    return {
      status: 202,
      body: {
        subscription,
        subscriptionCreated: subResult.created,
        subscriptionActivated: false,
        fulfillmentStatus: fulfillment.status,
        pending: true,
        message: oxioPlan.detail || "Your subscription is active, but the carrier plan is still being applied.",
        oxioPlan,
        line: lineResult.body,
      },
    };
  }

  return {
    status: 200,
    body: {
      subscription,
      subscriptionCreated: subResult.created,
      subscriptionActivated: false,
      fulfillmentStatus: fulfillment.status,
      oxioPlan,
      line: lineResult.body,
    },
  };
}
