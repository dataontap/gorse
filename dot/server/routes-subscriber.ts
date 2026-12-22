import { subscriberUsageHandler } from './subscriber-usage-handler';
import { portalRolloutReady } from './portal-rollout';
import { Router } from "express";
import { getEffectiveRole, requireAuth } from "./middleware/auth";
import * as storage from "./storage";
import {
  insertUserSubscriptionSchema,
  insertUserProfileSchema,
  insertUserAddressSchema,
  insertUserPreferencesSchema,
  insertPaymentMethodSchema,
  insertSupportTicketSchema,
  insertTicketCommentSchema,
  insertCsatResponseSchema,
  insertNpsResponseSchema,
} from "@shared/schema";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { broadbandRouter } from "./routes-broadband";
import { notifyUser } from "./notification-targeting";
import { attachPlanForUserLines, getUserLinePlanStatus } from "./oxio-plan-attach";
import { testerNetworkBetaRouter } from "./tester-network-beta";
import { testerServiceVerificationRouter } from "./tester-service-verification";
import { buildSubscriberNetworkServices } from "./subscriber-network-services";
import { getUserPlanBalances } from "./oxio-plan-balances";
import { selfPlanBalancesHandler } from "./plan-balances-handlers";
import { autoReloadRouter } from "./auto-reload-routes";
import { communicationsRouter } from "./routes-communications";
import { planCommunicationsSchema, defaultCommunicationsPolicy } from "@shared/communications-policy";
import { communicationsScopes, readCommunications, saveCommunications } from "./communications-policy-service";
import { customizationSubmissionKind } from "@shared/subscriber-customization";

import { resolvePortal, eligiblePlans, eligiblePlan, allowedTemplates } from './portal-policy';
export const subscriberRouter = Router();

subscriberRouter.use(requireAuth);
subscriberRouter.use("/me/communications", communicationsRouter);
subscriberRouter.use("/me/auto-reload", autoReloadRouter);

subscriberRouter.get("/me/plan-balances", selfPlanBalancesHandler(getUserPlanBalances));

// Task #230: Home Internet (Broadband) routes mounted under /me/broadband/*.
subscriberRouter.use("/me/broadband", broadbandRouter);

// Task #793: isolated, fail-closed Tester-only BOSS staging read/action surface.
// Mounting a separate router preserves every existing User network response.
subscriberRouter.use("/me/network/beta", testerNetworkBetaRouter);
subscriberRouter.use("/me/service-tests", testerServiceVerificationRouter);

function getUserId(req: any): string {
  return (req.user as any)?.id;
}

// ======================================
// Referral QR code (Task #671)
// ======================================
// Returns the caller's opaque referral code, the public referral URL, and a
// QR data-URL rendered locally (qrcode dep — same pattern as the LPA QR).
// Path is listed in SENSITIVE_LOG_PATH_RE so the payload stays out of logs.
subscriberRouter.get("/me/referral", async (req, res) => {
  try {
    const userId = getUserId(req);
    const { getOrCreateReferralCode } = await import("./referral");
    const code = await getOrCreateReferralCode(userId);
    if (!code) return res.status(404).json({ error: "User not found" });
    const base =
      process.env.APP_URL ||
      process.env.PUBLIC_APP_URL ||
      (process.env.REPLIT_DOMAINS ? `https://${process.env.REPLIT_DOMAINS.split(",")[0]}` : "") ||
      `http://localhost:${process.env.PORT || 5000}`;
    const url = `${base.replace(/\/$/, "")}/r/${code}`;
    const QRCode = (await import("qrcode")).default;
    const qrDataUrl = await QRCode.toDataURL(url, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 256,
    });
    res.json({ code, url, qrDataUrl });
  } catch (error: any) {
    console.error("Referral code error:", error?.message);
    res.status(500).json({ error: "Failed to load referral code" });
  }
});

// Task #676: "Your referrals" summary — invites attributed to the caller
// (invited_by_user_id), pending/accepted counts plus the emails the referrer
// already typed. Covered by SENSITIVE_LOG_PATH_RE via the /me/referral prefix.
subscriberRouter.get("/me/referral/summary", async (req, res) => {
  try {
    const { getReferralSummary } = await import("./referral");
    res.json(await getReferralSummary(getUserId(req)));
  } catch (error: any) {
    console.error("Referral summary error:", error?.message);
    res.status(500).json({ error: "Failed to load referral summary" });
  }
});

// Task #751 — retract a pending referral invite. Only the owner may retract
// their own invite (enforced in retractReferralInvite). On success the summary
// query is stale — clients should invalidate /api/v1/me/referral/summary.
// Covered by SENSITIVE_LOG_PATH_RE via the /me/referral prefix.
subscriberRouter.delete("/me/referral/invites/:id", async (req, res) => {
  try {
    const { retractReferralInvite } = await import("./referral");
    const result = await retractReferralInvite(req.params.id, getUserId(req));
    if (!result.ok) {
      return res.status(403).json({ error: result.message });
    }
    res.json({ ok: true, message: result.message });
  } catch (error: any) {
    console.error("Referral retract error:", error?.message);
    res.status(500).json({ error: "Failed to retract invite" });
  }
});

export function getSubscriberActorRole(req: any): string {
  return getEffectiveRole(req) || "user";
}

// ======================================
// Catalog (public-facing plan listing)
// ======================================
subscriberRouter.get("/catalog/plans", async (req, res) => {
  try {
    if (!await portalRolloutReady()) {
    const limit = req.query.limit ? parseInt(req.query.limit as string) : undefined;
    const offset = req.query.offset ? parseInt(req.query.offset as string) : undefined;
    const country = req.query.country as string | undefined;
    let plans = await storage.getCatalogPlans({ limit, offset, country });
    // Task #731 — for subscriber-role users the only directly subscribable
    // wireless plan is GLOBAL PAYG; any other wireless catalog plan is hidden
    // here and surfaced as a template-driven FEATURED entry instead (see
    // /catalog/featured). A plan whose local id enters the verified Dot
    // allowlist (oxio-plan-attach) becomes subscribable automatically — no
    // UI change needed. Broadband plans keep their own separate surface.
    // Admin/staff catalog views (other roles) are unchanged.
    if (["user", "tester"].includes(getSubscriberActorRole(req))) {
      const { isVerifiedOxioPlanId } = await import("./oxio-plan-attach");
      plans = plans.filter(
        (p: any) =>
          p.serviceType === "broadband" ||
          p.planIdentifier === "PLAN-PAYG-GLOBAL-001" ||
          (p.name || "").toUpperCase() === "GLOBAL PAYG" ||
          isVerifiedOxioPlanId(p.id),
      );
    }
    return res.json(plans);
    }
    const {row}=await resolvePortal(req);
    if(!row?.launched)return res.json([]);
    const offset=Math.max(0,Number(req.query.offset)||0);
    const limit=Math.min(100,Math.max(1,Number(req.query.limit)||100));
    const plans=await storage.getCatalogPlans({limit:2147483647,country:typeof req.query.country==='string'?req.query.country:undefined});
    res.json((await eligiblePlans(row,plans)).slice(offset,offset+limit));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #731 — template-driven featured plans for the subscriber Browse
// section. Every GLOBAL service template maps to one featured entry; its
// planData may declare an OXIO-equivalent plan id (`oxioPlanId`), and the
// entry only becomes subscribable once that id is in the verified Dot
// allowlist AND a matching active catalog plan exists — future templates
// light up automatically with no browse-UI code changes.
subscriberRouter.get("/catalog/featured", async (req, res) => {
  try {
    const rollout=await portalRolloutReady();
    const row=rollout?(await resolvePortal(req)).row:null;
    if(rollout && !row?.launched)return res.json([]);
    const [{isVerifiedOxioPlanId}, activePlans]=await Promise.all([import('./oxio-plan-attach'),storage.getCatalogPlans({})]);
    const brandIds=rollout?[]:await storage.getSubscriberCatalogBrandIds(getUserId(req));
    const templates=rollout?await allowedTemplates(row):await storage.getGlobalTemplates({brandIds});
    const eligible=rollout?await eligiblePlans(row,activePlans):activePlans.filter(p=>p.brandId && brandIds.includes(p.brandId));
    const featured = (templates || []).map((tmpl: any) => {
      let pd: Record<string, any> = {};
      try {
        pd = typeof tmpl.planData === "string" ? JSON.parse(tmpl.planData) : tmpl.planData || {};
      } catch {
        pd = {};
      }
      const oxioPlanId = typeof pd.oxioPlanId === "string" && pd.oxioPlanId ? pd.oxioPlanId : null;
      const verified = isVerifiedOxioPlanId(oxioPlanId);
      const catalogPlan = oxioPlanId
        ? eligible.find((p) => p.id === oxioPlanId) || null
        : null;
      return {
        templateId: tmpl.id,
        templateUid: tmpl.templateUid,
        name: tmpl.name,
        description: tmpl.description,
        price: pd.price ?? null,
        currency: pd.currency ?? null,
        country: pd.country ?? null,
        generalDataAmount: pd.generalDataAmount ?? null,
        generalDataUnit: pd.generalDataUnit ?? null,
        voiceType: pd.voiceType ?? null,
        smsType: pd.smsType ?? null,
        recurrence: pd.recurrence ?? null,
        duration: pd.duration ?? null,
        oxioPlanId,
        oxioPlanVerified: verified,
        subscribable: verified && !!catalogPlan,
        catalogPlanId: catalogPlan?.id ?? null,
      };
    });
    res.json(featured);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/catalog/plans/:id", async (req, res) => {
  try {
    const plan = await eligiblePlan(req,req.params.id);
    if (!plan) return res.status(404).json({ message: "Plan not found" });
    res.json(plan);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Network 360 — programmable connectivity (Task #548)
// All routes operate ONLY on the authenticated caller (getUserId), and every
// action is validated server-side in server/network360-user.ts — the exact
// same functions the "me_network360" agent tools call. Responses are in
// SENSITIVE_LOG_PATH_RE (server/index.ts) so bodies never hit the request log.
// ======================================
subscriberRouter.get("/me/network360/summary", async (req, res) => {
  try {
    const { getMyConnectivityState, getMyUsageSummary, getMyAlerts } = await import("./network360-user");
    const userId = getUserId(req);
    const [state, usage, alerts] = await Promise.all([
      getMyConnectivityState(userId),
      getMyUsageSummary(userId),
      getMyAlerts(userId),
    ]);
    res.json({ state, usage, alerts });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/network360/carriers", async (req, res) => {
  try {
    const { getMyCarrierMatrix } = await import("./network360-user");
    res.json(await getMyCarrierMatrix(getUserId(req)));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/network360/observability", async (req, res) => {
  try {
    const { getMyObservability } = await import("./network360-user");
    res.json(await getMyObservability(getUserId(req)));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/network360/roaming", async (req, res) => {
  try {
    const body = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Provide { enabled: boolean }" });
    const { setMyRoaming } = await import("./network360-user");
    res.json(await setMyRoaming(getUserId(req), body.data.enabled));
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/network360/steering", async (req, res) => {
  try {
    const body = z
      .object({ country: z.string().min(1), carrier: z.string().min(1) })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Provide { country, carrier }" });
    const { setMySteeringPreference } = await import("./network360-user");
    res.json(await setMySteeringPreference(getUserId(req), body.data.country, body.data.carrier));
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/network360/trip-readiness", async (req, res) => {
  try {
    const body = z.object({ country: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Provide { country }" });
    const { checkTripReadiness } = await import("./network360-user");
    res.json(await checkTripReadiness(getUserId(req), body.data.country));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Contextual Connectivity Events (Task #761). These are user-declared
// windows/intents. All reads and writes derive the owner from the session.
const connectivityEventSchema = z.object({
  kind: z.enum(["scheduled_call", "data_priority", "network_preference", "call_handling"]),
  triggerType: z.enum(["time", "location", "both"]),
  scheduleMode: z.enum(["one_time", "recurring", "until_target"]),
  title: z.string().trim().min(1).max(200),
  status: z.enum(["draft", "scheduled"]).optional(),
  scheduleStart: z.coerce.date().nullable().optional(),
  scheduleEnd: z.coerce.date().nullable().optional(),
  recurrence: z.enum(["daily", "weekly", "monthly"]).nullable().optional(),
  locationLabel: z.string().trim().max(200).nullable().optional(),
  targetDefinition: z.record(z.any()).nullable().optional(),
  targetProgress: z.number().int().min(0).optional(),
  details: z.record(z.any()).nullable().optional(),
});

subscriberRouter.get("/me/connectivity-events", async (req, res) => {
  try {
    const { listConnectivityEvents } = await import("./connectivity-events");
    res.json(await listConnectivityEvents(getUserId(req)));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/connectivity-events", async (req, res) => {
  try {
    const body = connectivityEventSchema.parse(req.body);
    const { createConnectivityEvent } = await import("./connectivity-events");
    const event = await createConnectivityEvent(getUserId(req), { ...body, origin: "manual" });
    res.status(201).json(event);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Validation failed", details: error.errors });
    }
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.patch("/me/connectivity-events/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid event id" });
    const body = connectivityEventSchema.partial().parse(req.body);
    const { updateConnectivityEvent } = await import("./connectivity-events");
    const event = await updateConnectivityEvent(getUserId(req), id, body as any);
    if (!event) return res.status(404).json({ message: "Connectivity event not found" });
    res.json(event);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Validation failed", details: error.errors });
    }
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/connectivity-events/:id/cancel", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid event id" });
    const { cancelConnectivityEvent } = await import("./connectivity-events");
    const event = await cancelConnectivityEvent(getUserId(req), id);
    if (!event) return res.status(404).json({ message: "Connectivity event not found" });
    res.json(event);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/connectivity-events/:id/progress", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const progress = Number(req.body?.progress);
    if (!Number.isInteger(id) || !Number.isFinite(progress) || progress < 0) {
      return res.status(400).json({ message: "Provide a valid event id and non-negative progress." });
    }
    const { markConnectivityTargetProgress } = await import("./connectivity-events");
    const event = await markConnectivityTargetProgress(getUserId(req), id, progress);
    if (!event) return res.status(404).json({ message: "Until-target connectivity event not found" });
    res.json(event);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Subscriptions
// ======================================
subscriberRouter.get("/me/subscriptions", async (req, res) => {
  try {
    const subs = await storage.getUserSubscriptionsWithPlans(getUserId(req));
    res.json(subs);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #836: customer-safe fulfillment projection. It deliberately exposes
// revision identities and remediation, never raw carrier payloads/resources.
subscriberRouter.get("/me/fulfillment-orders", async (req, res) => {
  try {
    const subscriptionId = req.query.subscriptionId === undefined
      ? undefined
      : Number(req.query.subscriptionId);
    if (subscriptionId !== undefined && (!Number.isInteger(subscriptionId) || subscriptionId < 1)) {
      return res.status(400).json({ message: "subscriptionId must be a positive integer" });
    }
    const { getSubscriberFulfillmentStatus } = await import("./service-order-orchestrator");
    res.json(await getSubscriberFulfillmentStatus(getUserId(req), subscriptionId));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({ planId: z.string() });
    const { planId } = schema.parse(req.body);
    if(await portalRolloutReady() && !await eligiblePlan(req,planId)) return res.status(403).json({message:"Offer unavailable for this account"});

    // Task #659 — idempotent subscribe: never create a duplicate subscription.
    // Task #731 — the logic (dup-guard, unique-index race handling, event +
    // order + notification) is extracted verbatim into createOrGetSubscription
    // so the PAYG activation offer orchestration reuses the exact same path.
    // NOTE: no line is required to subscribe — plans and line activation are
    // deliberately independent.
    const { createOrGetSubscription, SubscriptionCreateError } = await import("./subscription-create");
    try {
      const result = await createOrGetSubscription(userId, planId, getSubscriberActorRole(req));
      return res.status(result.created ? 201 : 200).json(result.subscription);
    } catch (err: any) {
      if (err instanceof SubscriptionCreateError) {
        return res.status(err.statusCode).json({ message: err.message });
      }
      throw err;
    }
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Task #731 — flagship "new number + GLOBAL PAYG" activation offer
// ======================================
// Eligibility for the promoted offer shown on every role's landing surface.
// The has-line check is the canonical oxio_lines lookup (current env,
// non-archived) — errors propagate as 500 so clients FAIL CLOSED (the offer
// only renders on a positive eligible:true).
// Clerk retail members receive their first eSIM only from the paid order worker.
subscriberRouter.use(["/me/payg-offer", "/me/oxio/activate-line"], async (req,res,next)=>{
  if (!(req as any).clerkAuth || getSubscriberActorRole(req)!=='user') return next();
  try {
    const {sessionPool}=await import('@shared/db');
    const issued=await sessionPool.query(`SELECT 1 FROM dot_esim_orders WHERE user_id=$1 AND state='issued'`,[getUserId(req)]);
    if(issued.rowCount)return next();
    if(req.method==='GET')return res.json({eligible:false,plan:null});
    return res.status(402).json({message:'Complete your CA$1 eSIM checkout first.',checkout:'/checkout'});
  } catch {return res.sendStatus(503)}
});
subscriberRouter.get("/me/payg-offer", async (req, res) => {
  try {
    const { getGlobalPaygOfferState } = await import("./payg-offer");
    const state=await getGlobalPaygOfferState(getUserId(req));
    if(!state.plan || await portalRolloutReady() && !await eligiblePlan(req,state.plan.id)) return res.json({eligible:false,plan:null});
    res.json(state);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// One guided flow: ensure Dot end user, create-or-get the GLOBAL PAYG
// subscription (never duplicates an existing one), provision the new line via
// the shared provisioner, activate with 30-day validity, attach plan to line.
// Response carries LPA/QR material — path is in SENSITIVE_LOG_PATH_RE.
subscriberRouter.post("/me/payg-offer/accept", async (req, res) => {
  try {
    const schema = z.object({
      countryCode: z.string().trim().min(2).max(4).optional(),
      preferredAreaCode: z.string().trim().regex(/^\d{3}$/, "Must be exactly 3 digits.").optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.errors[0]?.message || "Invalid input" });
    }
    const {getGlobalPaygPlan}=await import("./topup");
    const plan=await getGlobalPaygPlan();
    if(!plan||await portalRolloutReady() && !await eligiblePlan(req,plan.id))return res.status(403).json({message:"Offer unavailable for this account"});
    const { acceptGlobalPaygOffer } = await import("./payg-offer");
    const result = await acceptGlobalPaygOffer({
      userId: getUserId(req),
      role: getSubscriberActorRole(req),
      preferredAreaCode: parsed.data.preferredAreaCode,
      countryCode: parsed.data.countryCode,
      req,
    });
    res.status(result.status).json(result.body);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #713 — Global PAYG data top-up (+1GB). Deliberately creates ANOTHER
// same-plan subscription (metadata.topUp) and stacks one more user-plan on
// the caller's line. Eligibility (active PAYG sub + unambiguous line) is
// enforced in performGlobalPaygTopUp.
subscriberRouter.get("/me/subscriptions/topup-options", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const { getGlobalPaygTopUpOptions } = await import("./topup");
    res.json(await getGlobalPaygTopUpOptions(getUserId(req)));
  } catch {
    res.status(500).json({ message: "Could not load top-up availability. Please try again." });
  }
});

subscriberRouter.post("/me/subscriptions/topup", async (req, res) => {
  try {
    const userId = getUserId(req);
    const { performGlobalPaygTopUp, TopUpError } = await import("./topup");
    try {
      const result = await performGlobalPaygTopUp(
        userId,
        { userId, role: getSubscriberActorRole(req) },
        "self_service",
      );
      res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof TopUpError) {
        return res.status(err.statusCode).json({ message: err.message });
      }
      throw err;
    }
  } catch (error: any) {
    console.error("[topup] submission failed", { code: error?.code ?? "internal" });
    res.status(500).json({ message: "Your top-up could not be completed. Please try again; any pending carrier request will be checked before another top-up is submitted." });
  }
});

subscriberRouter.get("/me/subscriptions/:id", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    res.json(sub);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/activate", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const userId = getUserId(req);
    // Activation of a newly purchased subscription belongs to the fulfillment
    // boundary.  Never let this convenience endpoint turn an acknowledged
    // local order into active service.
    if (sub.status !== "active") {
      const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
      const fulfillment = await getConfirmedSubscriptionFulfillment(userId, sub.id);
      if (!fulfillment) {
        return res.status(202).json({
          subscription: sub,
          status: "pending",
          message: "Your subscription is pending carrier fulfillment. It will activate automatically when fulfillment is confirmed.",
          fulfillmentStatus: "pending",
        });
      }
      return res.status(202).json({
        subscription: sub,
        status: "pending",
        message: "Carrier fulfillment is confirmed; subscription activation is still being reconciled.",
        fulfillmentStatus: fulfillment.status,
      });
    }
    // The fulfillment worker is the authoritative activator.  This route is
    // intentionally idempotent for an already-active subscription. Do not
    // invent a fulfillment confirmation for legacy active rows.
    const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
    const fulfillment = await getConfirmedSubscriptionFulfillment(userId, sub.id);
    res.json({
      subscription: sub,
      status: "active",
      fulfillmentStatus: fulfillment?.status ?? "legacy_active",
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/suspend", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const bodySchema = z.object({ reason: z.string().optional() });
    const { reason } = bodySchema.parse(req.body);
    const userId = getUserId(req);
    const result = await storage.transitionSubscriptionState(
      sub.id, "suspended", { userId, role: getSubscriberActorRole(req) }, "suspended",
      reason ? { reason } : undefined
    );
    await notifyUser(sub.userId, {
      category: "account_subscription",
      title: "Subscription suspended",
      message: reason ? `Your subscription was suspended: ${reason}` : "Your subscription was suspended.",
      icon: "Smartphone",
      metadata: { subscriptionId: sub.id, redirectUrl: "/me/plans" },
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/resume", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const userId = getUserId(req);
    const result = await storage.transitionSubscriptionState(
      sub.id, "active", { userId, role: getSubscriberActorRole(req) }, "resumed"
    );
    await notifyUser(sub.userId, {
      category: "account_subscription",
      title: "Subscription resumed",
      message: "Your subscription has been resumed and is active again.",
      icon: "Smartphone",
      metadata: { subscriptionId: sub.id, redirectUrl: "/me/plans" },
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/cancel", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const bodySchema = z.object({ reason: z.string().optional() });
    const { reason } = bodySchema.parse(req.body);
    const userId = getUserId(req);
    const result = await storage.transitionSubscriptionState(
      sub.id, "cancelled", { userId, role: getSubscriberActorRole(req) }, "cancelled",
      reason ? { reason } : undefined
    );
    await notifyUser(sub.userId, {
      category: "account_subscription",
      title: "Subscription cancelled",
      message: reason ? `Your subscription was cancelled: ${reason}` : "Your subscription was cancelled.",
      icon: "Smartphone",
      metadata: { subscriptionId: sub.id, redirectUrl: "/me/plans" },
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/change-plan", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const schema = z.object({ newPlanId: z.string() });
    const { newPlanId } = schema.parse(req.body);
    if(await portalRolloutReady() && !await eligiblePlan(req,newPlanId))return res.status(403).json({message:"Offer unavailable for this account"});
    const userId = getUserId(req);
    const result = await storage.changeSubscriptionPlan(
      sub.id, newPlanId, {
        userId,
        role: getSubscriberActorRole(req),
        environment: storage.getRuntimeCatalogEnvironment(),
      }
    );
    await notifyUser(sub.userId, {
      category: "account_subscription",
      title: "Plan change requested",
      message: "Your plan change is being fulfilled. Your current plan remains active until fulfillment is confirmed.",
      icon: "Smartphone",
      metadata: { subscriptionId: sub.id, requestedPlanId: newPlanId, redirectUrl: "/me/plans" },
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Plan customization (Task #400)
// Subscribers open their current plan in the wizard (mostly read-only) and may
// only change roaming + advanced call routing. Saving creates a new PENDING
// version of the plan (parentPlanId set, version+1, owned by the subscriber)
// WITHOUT touching their live line. Price/taxation and all other fields are
// copied from the parent — the server is the source of truth and ignores any
// client-sent overrides outside the whitelist.
// ======================================
subscriberRouter.post("/me/plans/customize", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      parentPlanId: z.string().min(1),
      subscriptionId: z.number().int().positive().optional(),
      lineId: z.string().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(0).optional(),
      communicationsRouting: planCommunicationsSchema.optional(),
      versionNotes: z.string().optional(),
      // Roaming
      enableRoaming: z.boolean().optional(),
      roamingType: z.string().nullable().optional(),
      roamingCoverage: z.string().nullable().optional(),
      roamingCountries: z.array(z.string()).optional(),
      selectedRoamingCountries: z.array(z.string()).optional(),
      roamingNetworks: z.array(z.string()).optional(),
      roamingHotspot: z.boolean().optional(),
      roamingFup: z.number().int().nullable().optional(),
      sendWelcomeSms: z.boolean().optional(),
      welcomeSmsMessage: z.string().nullable().optional(),
      rlhEnabled: z.boolean().optional(),
      rlhWebhookUrl: z.string().nullable().optional(),
      rlhTrackTalkUsage: z.boolean().optional(),
      rlhTrackTextUsage: z.boolean().optional(),
      rlhTrackDataUsage: z.boolean().optional(),
      rlhUsageTimeframe: z.string().nullable().optional(),
      rlhPricePerTimeframe: z.union([z.string(), z.number()]).nullable().optional(),
      paygCopyTalk: z.boolean().optional(),
      paygCopyText: z.boolean().optional(),
      paygCopyData: z.boolean().optional(),
      paygTalkRate: z.union([z.string(), z.number()]).nullable().optional(),
      paygTextRate: z.union([z.string(), z.number()]).nullable().optional(),
      paygDataRate: z.union([z.string(), z.number()]).nullable().optional(),
      // Advanced call routing
      enableAdvancedCallRouting: z.boolean().optional(),
      advancedCallRoutingEndpoint: z.string().nullable().optional(),
      // Hunt group
      enableHuntGroup: z.boolean().optional(),
      huntGroupDestinations: z
        .array(
          z.object({
            order: z.number().int().optional(),
            destination: z.string().max(200),
            type: z.enum(["phone", "sip"]),
            ringTimeout: z.number().int().min(5).max(120),
          }),
        )
        .max(10)
        .optional(),
      huntGroupFallbackToAgent: z.boolean().optional(),
      // AI voice agent + voice selection
      enableAiVoiceAgent: z.boolean().optional(),
      aiVoiceAgentTrigger: z.enum(["unanswered", "all_calls", "manual"]).optional(),
      aiVoiceAgentGreeting: z.string().max(1000).nullable().optional(),
      aiVoiceAgentLanguage: z.string().max(20).nullable().optional(),
      aiVoiceAgentTone: z.enum(["professional", "friendly", "casual", "formal"]).optional(),
      aiVoiceAgentInstructions: z.string().max(4000).nullable().optional(),
      aiVoiceAgentVoice: z
        .enum(["alloy", "echo", "fable", "onyx", "nova", "shimmer", "my_voice"])
        .optional(),
    });
    const body = schema.parse(req.body);
    const submissionKind = customizationSubmissionKind(body);
    if(submissionKind === "combined")return res.status(409).json({message:"Roaming plan changes and personal communications requests must be submitted separately. Nothing was saved. Revert one set of edits, submit the other, then reopen to submit the remaining change."});
    if(submissionKind === "legacy_routing")return res.status(409).json({message:"Legacy catalog routing controls are read-only for subscribers. Nothing was saved. Use Communications Routing & Intelligence for a scoped, reviewable personal policy."});
    // Communications-only requests use the existing review envelope, but never
    // swallow other changes or put personal destinations in the shared catalog.
    if (submissionKind === "communications") {
      if (!body.subscriptionId || !body.lineId || body.expectedRevision === undefined) {
        return res.status(409).json({ message: "Routing edits require exact subscriptionId, lineId and expectedRevision. Open Communications settings." });
      }
      const scopes = await communicationsScopes(userId);
      const scope = scopes.find(s => s.subscriptionId === body.subscriptionId && s.lineId === body.lineId && s.planId === body.parentPlanId);
      if (!scope) return res.status(403).json({ message: "Routing scope does not match your current plan and line" });
      const current = await readCommunications(userId, body.subscriptionId, body.lineId);
      const policy = body.communicationsRouting?.defaults ?? current.requested;
      const saved = await saveCommunications(userId, {
        subscriptionId: body.subscriptionId, lineId: body.lineId, expectedRevision: body.expectedRevision,
        policy, submit: true,
      });
      return res.status(201).json(saved);
    }

    // Verify the requester is actually subscribed to the parent plan.
    const subs = await storage.getUserSubscriptions(userId);
    if (!subs.some((s) => s.planId === body.parentPlanId)) {
      return res.status(403).json({ message: "You are not subscribed to this plan" });
    }

    // Build the override set. Zod already strips unknown keys (so price/tax can
    // never sneak in), and storage applies a second whitelist pass.
    const { parentPlanId, versionNotes, selectedRoamingCountries, ...overrides } =
      body as Record<string, any>;

    // Mirror the form-only `selectedRoamingCountries` into the real column.
    if (body.roamingCoverage === "specificCountries" && selectedRoamingCountries) {
      overrides.roamingCountries = selectedRoamingCountries;
    }
    // Decimal columns are stored as strings in Drizzle.
    for (const k of ["rlhPricePerTimeframe", "paygTalkRate", "paygTextRate", "paygDataRate"]) {
      if (overrides[k] !== undefined && overrides[k] !== null) overrides[k] = String(overrides[k]);
    }

    const plan = await storage.createPendingPlanVersionForSubscriber(
      body.parentPlanId,
      userId,
      overrides,
      body.versionNotes,
    );
    res.status(201).json(plan);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Validation failed", details: error.errors });
    }
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Snapshots
// ======================================
subscriberRouter.get("/me/subscriptions/:id/snapshots", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const snapshots = await storage.getSubscriptionSnapshots(sub.id);
    res.json(snapshots);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #433 — change-history list for the subscriber Network page. Reuses the
// existing snapshot store, but lazily seeds a non-destructive baseline snapshot
// of the current configuration when none exists yet, so the user always has at
// least one comparable version. Idempotent: only seeds when the list is empty.
subscriberRouter.get("/me/subscriptions/:id/network-snapshots", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    let snapshots = await storage.getSubscriptionSnapshots(sub.id);
    if (snapshots.length === 0) {
      const userId = getUserId(req);
      await storage.createSubscriptionSnapshot({
        subscriptionId: sub.id,
        userId,
        name: "Initial configuration",
        description: null,
        snapshotData: sub,
        createdBy: userId,
      });
      snapshots = await storage.getSubscriptionSnapshots(sub.id);
    }
    res.json(snapshots);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/snapshots", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const schema = z.object({
      name: z.string().min(1),
      description: z.string().optional(),
    });
    const { name, description } = schema.parse(req.body);
    const userId = getUserId(req);

    const snapshot = await storage.createSubscriptionSnapshot({
      subscriptionId: sub.id,
      userId,
      name,
      description: description || null,
      snapshotData: sub,
      createdBy: userId,
    });
    res.status(201).json(snapshot);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/subscriptions/:id/snapshots/:snapshotId/restore", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const snapshot = await storage.getSubscriptionSnapshot(parseInt(req.params.snapshotId));
    if (!snapshot || snapshot.subscriptionId !== sub.id) {
      return res.status(404).json({ message: "Snapshot not found" });
    }
    const userId = getUserId(req);
    const result = await storage.restoreSubscriptionSnapshot(
      snapshot.id, { userId, role: getSubscriberActorRole(req) }
    );
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Network services (Task #433 — read-only)
// ------------------------------------------------------------------
// Returns a plain-language, provisioned/not-provisioned summary of the
// services attached to the caller's active subscription, derived from the
// plan configuration and (when present) its service profile. Intentionally
// omits CPNI / line identifiers (msisdn / iccid / imsi) so the payload is
// non-sensitive and safe for the subscriber portal.
// ======================================
subscriberRouter.get("/me/network/services", async (req, res) => {
  try {
    const userId = getUserId(req);
    const subs = await storage.getUserSubscriptionsWithPlans(userId);

    // Prefer an active subscription, otherwise fall back to the first one.
    const primary =
      subs.find((s) => s.status === "active") || subs[0] || null;

    if (!primary) {
      return res.json({ hasSubscription: false, subscription: null, services: [] });
    }

    const plan = primary.planId ? await storage.getPlan(primary.planId) : undefined;
    const profile = plan?.serviceProfileId
      ? await storage.getServiceProfile(plan.serviceProfileId)
      : undefined;

    // Overall line / SIM provisioning state, derived from the user's Dot sync
    // status. Non-sensitive: no msisdn / iccid / imsi is included.
    const user = await storage.getUser(userId);
    const syncRaw = String(user?.oxioSyncStatus ?? "pending").toLowerCase();
    const lineStatus =
      syncRaw === "synced" || syncRaw === "completed" || syncRaw === "active"
        ? "provisioned"
        : syncRaw === "failed" || syncRaw === "error"
          ? "failed"
          : "pending";

    const connectivity: string[] = Array.isArray(profile?.connectivity)
      ? (profile!.connectivity as string[])
      : [];
    const services = [
      ...buildSubscriberNetworkServices(plan, connectivity),
      {
        key: "advancedRouting",
        provisioned: false,
        requested: !!plan?.enableAdvancedCallRouting,
        reason: "Provider routing contract is unverified; saved configuration is not network enforcement",
        configurable: true,
      },
    ];

    res.json({
      hasSubscription: true,
      subscription: {
        id: primary.id,
        status: primary.status,
        planName: primary.planName ?? null,
      },
      provisioning: {
        serviceStatus: primary.status,
        lineStatus,
      },
      services,
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Advanced Routing (Task #537)
// ======================================

// Full Advanced Routing config for the dedicated subscriber section: current
// plan values for ACR, hunt group, AI voice agent, and voice selection.
subscriberRouter.get("/me/advanced-routing", async (req, res) => {
  try {
    const userId = getUserId(req);
    const subs = await storage.getUserSubscriptionsWithPlans(userId);
    const scopeId = Number(req.query.subscriptionId);
    const lineId = typeof req.query.lineId === "string" ? req.query.lineId : "";
    const exact = (await communicationsScopes(userId)).find(s => s.subscriptionId === scopeId && s.lineId === lineId);
    if (!exact) {
      return res.json({ hasSubscription: subs.length > 0, planId: null, config: null, voices: [],
        notice: "Select an exact subscription and line in Communications settings. No first-subscription default is used." });
    }
    const primary = subs.find(s => s.id === exact.subscriptionId) || null;
    if (!primary || !primary.planId) {
      return res.json({ hasSubscription: false, planId: null, config: null, voices: [] });
    }
    const plan = await storage.getPlan(primary.planId);
    if (!plan) {
      return res.json({ hasSubscription: false, planId: null, config: null, voices: [] });
    }
    const { VOICE_PRESETS } = await import("./ai-media");
    const [voiceClone, prefs] = await Promise.all([
      getUserVoiceClone(userId),
      storage.getUserPreferencesData(userId),
    ]);
    const callHandlingRules = (prefs?.customPreferences as any)?.acrCallHandlingRules || {};
    const settings = await readCommunications(userId, exact.subscriptionId, exact.lineId);
    const { communicationsScopeKey } = await import("./communications-policy-service");
    const legacy = (prefs?.customPreferences as any)?.communications?.[communicationsScopeKey(exact)]?.legacy ?? {};
    const voices: { id: string; label: string; description: string }[] = [...VOICE_PRESETS];
    if (voiceClone?.status === "ready") {
      voices.unshift({
        id: "my_voice",
        label: voiceClone.name || "My Voice",
        description: "Your cloned voice",
      });
    }
    res.json({
      hasSubscription: true,
      planId: plan.id,
      planName: plan.name,
      subscriptionStatus: primary.status,
      subscriptionId: exact.subscriptionId, lineId: exact.lineId, expectedRevision: settings.revision,
      config: {
        enableAdvancedCallRouting: !!plan.enableAdvancedCallRouting,
        advancedCallRoutingEndpoint: plan.advancedCallRoutingEndpoint ?? null,
        enableHuntGroup: !!plan.enableHuntGroup,
        huntGroupDestinations: Array.isArray(plan.huntGroupDestinations)
          ? plan.huntGroupDestinations
          : [],
        huntGroupFallbackToAgent: plan.huntGroupFallbackToAgent !== false,
        enableAiVoiceAgent: !!plan.enableAiVoiceAgent,
        aiVoiceAgentTrigger: plan.aiVoiceAgentTrigger ?? "unanswered",
        aiVoiceAgentGreeting: plan.aiVoiceAgentGreeting ?? null,
        aiVoiceAgentLanguage: plan.aiVoiceAgentLanguage ?? "en-US",
        aiVoiceAgentTone: plan.aiVoiceAgentTone ?? "professional",
        aiVoiceAgentInstructions: plan.aiVoiceAgentInstructions ?? null,
        aiVoiceAgentVoice: plan.aiVoiceAgentVoice ?? "alloy",
        ...legacy,
        // User-level windows/rules are persisted alongside other personal
        // communication preferences and shown here, in the existing ACR
        // surface, rather than as a separate call-routing mechanism.
        callHandlingRules,
      },
      voices,
      voiceClone: voiceClone
        ? { name: voiceClone.name, status: voiceClone.status, createdAt: voiceClone.createdAt }
        : null,
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Scheduled outbound calls: list / create / cancel. Persist-and-display only —
// no real telephony execution (calls are simulated / status-tracked).
subscriberRouter.get("/me/advanced-routing/scheduled-calls", async (req, res) => {
  try {
    const calls = await storage.getScheduledOutboundCalls(getUserId(req));
    res.json(calls);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/advanced-routing/scheduled-calls", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      recipient: z.string().min(3).max(200),
      scheduledAt: z.coerce.date(),
      purpose: z.string().max(2000).nullable().optional(),
      recurrence: z.enum(["none", "daily", "weekly", "monthly"]).default("none"),
    });
    const body = schema.parse(req.body);
    if (body.scheduledAt.getTime() < Date.now() - 60_000) {
      return res.status(400).json({ message: "Scheduled time must be in the future" });
    }
    const created = await storage.createScheduledOutboundCall({
      userId,
      recipient: body.recipient,
      scheduledAt: body.scheduledAt,
      purpose: body.purpose ?? null,
      recurrence: body.recurrence,
      status: "scheduled",
    });
    res.status(201).json(created);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Validation failed", details: error.errors });
    }
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/advanced-routing/scheduled-calls/:id/cancel", async (req, res) => {
  try {
    const userId = getUserId(req);
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "Invalid id" });
    const updated = await storage.cancelScheduledOutboundCall(userId, id);
    if (!updated) return res.status(404).json({ message: "Scheduled call not found" });
    res.json(updated);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ---- Voice cloning (Task #652) ----
// The clone is USER-scoped (stored in userPreferences.customPreferences) so it
// never leaks through shared plan rows or plan-version copies.

type UserVoiceClone = { id: string; name: string; status: string; createdAt: string };

async function getUserVoiceClone(userId: string): Promise<UserVoiceClone | null> {
  const prefs = await storage.getUserPreferencesData(userId);
  const clone = (prefs?.customPreferences as any)?.voiceClone;
  return clone?.id ? (clone as UserVoiceClone) : null;
}

async function setUserVoiceClone(userId: string, clone: UserVoiceClone | null): Promise<void> {
  const { transactionDb } = await import("@shared/db");
  const { sql } = await import("drizzle-orm");
  await transactionDb.execute(sql`
    INSERT INTO user_preferences (user_id,custom_preferences)
    VALUES (${userId},${JSON.stringify(clone ? { voiceClone: clone } : {})}::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET custom_preferences =
      (COALESCE(user_preferences.custom_preferences,'{}'::jsonb) - 'voiceClone') ||
      EXCLUDED.custom_preferences,updated_at=now()
  `);
}

const voiceCloneUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});

const voiceCloneLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many voice clone requests — try again later." },
});

const ALLOWED_AUDIO_RE = /^audio\/(webm|ogg|mpeg|mp3|mp4|wav|x-wav|wave|aac|m4a|x-m4a|flac)/i;

// Cheap magic-byte sniff so a renamed non-audio blob can't be shipped to
// ElevenLabs. Covers the formats browsers/MediaRecorder actually produce:
// MP3 (ID3 / MPEG sync), WAV (RIFF), OGG (OggS), WebM/Matroska (EBML),
// MP4/M4A (ftyp), FLAC, AAC ADTS.
function looksLikeAudio(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  if (buf.slice(0, 3).toString("ascii") === "ID3") return true; // MP3 w/ ID3
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true; // MPEG/AAC sync
  if (buf.slice(0, 4).toString("ascii") === "RIFF") return true; // WAV
  if (buf.slice(0, 4).toString("ascii") === "OggS") return true; // OGG
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true; // WebM
  if (buf.slice(4, 8).toString("ascii") === "ftyp") return true; // MP4/M4A
  if (buf.slice(0, 4).toString("ascii") === "fLaC") return true; // FLAC
  return false;
}

subscriberRouter.post(
  "/me/advanced-routing/voice-clone",
  voiceCloneLimiter,
  voiceCloneUpload.single("audio"),
  async (req, res) => {
    try {
      const userId = getUserId(req);
      const file = req.file;
      if (!file?.buffer?.length) {
        return res.status(400).json({ message: "An audio sample is required" });
      }
      if (!ALLOWED_AUDIO_RE.test(file.mimetype || "") && !/^video\/(webm|mp4)/i.test(file.mimetype || "")) {
        return res.status(400).json({ message: `Unsupported audio format: ${file.mimetype}` });
      }
      // ~60s of compressed speech is comfortably above this; rejects accidental
      // sub-second uploads without needing server-side audio decoding.
      if (file.buffer.length < 100_000) {
        return res.status(400).json({
          message: "The recording is too short — please record at least one minute of audio.",
        });
      }
      if (!looksLikeAudio(file.buffer)) {
        return res.status(400).json({ message: "The uploaded file does not appear to be audio." });
      }
      const name = (String(req.body?.name || "").trim() || "My Voice").slice(0, 60);
      const consent = String(req.body?.consent || "") === "true";
      if (!consent) {
        return res.status(400).json({
          message: "You must confirm this is your own voice and consent to cloning it.",
        });
      }

      // Entitlement: voice cloning is part of Advanced Routing — it requires
      // an active subscription, same as the rest of this section.
      const subs = await storage.getUserSubscriptionsWithPlans(userId);
      if (!subs.some((s) => s.status === "active")) {
        return res.status(403).json({ message: "Voice cloning requires an active subscription" });
      }

      const existing = await getUserVoiceClone(userId);
      const { createVoiceClone, deleteVoice } = await import("./elevenlabs");

      const ext = (file.mimetype || "").includes("wav")
        ? "wav"
        : (file.mimetype || "").includes("ogg")
          ? "ogg"
          : (file.mimetype || "").includes("webm")
            ? "webm"
            : "mp3";
      // Create-then-swap: the new clone is created and persisted FIRST; the
      // old ElevenLabs voice is only removed after the new state is committed,
      // so a failed creation never leaves a "ready" record pointing at a
      // deleted voice. If persistence fails, compensate by deleting the voice
      // we just created so it doesn't orphan.
      const created = await createVoiceClone(
        name,
        [{ buffer: file.buffer, mimeType: file.mimetype, filename: `sample.${ext}` }],
        `Subscriber voice clone (user ${userId})`,
      );

      const clone: UserVoiceClone = {
        id: created.voiceId,
        name,
        status: created.requiresVerification ? "pending_verification" : "ready",
        createdAt: new Date().toISOString(),
      };
      try {
        await setUserVoiceClone(userId, clone);
      } catch (persistErr) {
        await deleteVoice(created.voiceId).catch(() => {});
        throw persistErr;
      }
      if (existing?.id && existing.id !== created.voiceId) {
        await deleteVoice(existing.id).catch((e) =>
          console.warn(`[voice-clone] failed to delete replaced voice ${existing.id}:`, e?.message),
        );
      }
      res.status(201).json({ name: clone.name, status: clone.status, createdAt: clone.createdAt });
    } catch (error: any) {
      res.status(502).json({ message: error?.message || "Voice clone creation failed" });
    }
  },
);

subscriberRouter.delete("/me/advanced-routing/voice-clone", async (req, res) => {
  try {
    const userId = getUserId(req);
    const existing = await getUserVoiceClone(userId);
    if (!existing) return res.status(404).json({ message: "No cloned voice found" });
    const { deleteVoice } = await import("./elevenlabs");
    await deleteVoice(existing.id).catch(() => {});
    await setUserVoiceClone(userId, null);
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Voice preview: synthesize the greeting with the selected preset voice using
// the existing AI audio stack. Returns raw WAV bytes.
const voicePreviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many preview requests — try again in a minute." },
});

subscriberRouter.post("/me/advanced-routing/voice-preview", voicePreviewLimiter, async (req, res) => {
  try {
    const schema = z.object({
      text: z.string().min(1).max(600),
      voice: z
        .enum(["alloy", "echo", "fable", "onyx", "nova", "shimmer", "my_voice"])
        .default("alloy"),
      language: z.string().max(20).optional(),
    });
    const body = schema.parse(req.body);
    if (body.voice === "my_voice") {
      const clone = await getUserVoiceClone(getUserId(req));
      if (!clone?.id) {
        return res.status(404).json({ message: "You don't have a cloned voice yet" });
      }
      if (clone.status !== "ready") {
        return res.status(409).json({ message: "Your cloned voice is not ready yet" });
      }
      const { synthesizeWithClonedVoice } = await import("./elevenlabs");
      const mp3 = await synthesizeWithClonedVoice(clone.id, body.text);
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "no-store");
      return res.send(mp3);
    }
    const { synthesizeVoicePreview } = await import("./ai-media");
    const buffer = await synthesizeVoicePreview(body.text, body.voice, body.language);
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "no-store");
    res.send(buffer);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Validation failed", details: error.errors });
    }
    res.status(502).json({ message: error?.message || "Voice preview failed" });
  }
});

// ======================================
// Usage
// ======================================
subscriberRouter.get("/me/usage/:subscriptionId",subscriberUsageHandler(false));
subscriberRouter.get("/me/usage/:subscriptionId/remaining",subscriberUsageHandler(true));

// ======================================
// Billing (invoices, payments, reminders)
// ======================================
subscriberRouter.get("/me/invoices", async (req, res) => {
  try {
    const type = req.query.type as string | undefined;
    const invoiceList = await storage.getUserInvoices(getUserId(req), type);
    res.json(invoiceList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/payments", async (req, res) => {
  try {
    const paymentsList = await storage.getUserPayments(getUserId(req));
    res.json(paymentsList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/invoice-reminders", async (req, res) => {
  try {
    const reminder = await storage.getInvoiceReminders(getUserId(req));
    res.json(reminder || { daysBeforeDue: 3, channel: "email", enabled: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.put("/me/invoice-reminders", async (req, res) => {
  try {
    const schema = z.object({
      daysBeforeDue: z.number().int().min(1).max(30).optional(),
      channel: z.enum(["email", "sms", "push"]).optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.parse(req.body);
    const userId = getUserId(req);
    const reminder = await storage.upsertInvoiceReminders({
      userId,
      daysBeforeDue: parsed.daysBeforeDue ?? 3,
      channel: parsed.channel ?? "email",
      enabled: parsed.enabled ?? true,
    });
    res.json(reminder);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Profile
// ======================================
subscriberRouter.get("/me/profile", async (req, res) => {
  try {
    const profile = await storage.getUserProfile(getUserId(req));
    res.json(profile || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.put("/me/profile", async (req, res) => {
  try {
    const data = insertUserProfileSchema.parse({ ...req.body, userId: getUserId(req) });
    const profile = await storage.upsertUserProfile(data);
    await notifyUser(getUserId(req), {
      category: "account_profile",
      title: "Profile updated",
      message: "Your profile information was updated.",
      icon: "User",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(profile);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Preferences
// ======================================
subscriberRouter.get("/me/preferences", async (req, res) => {
  try {
    const prefs = await storage.getUserPreferencesData(getUserId(req));
    res.json(prefs || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.put("/me/preferences", async (req, res) => {
  try {
    const data = insertUserPreferencesSchema.parse({ ...req.body, userId: getUserId(req) });
    if (data.customPreferences && typeof data.customPreferences === "object") {
      const custom = { ...(data.customPreferences as Record<string, unknown>) };
      for (const key of ["communications", "voiceClone", "acrCallHandlingRules"]) delete custom[key];
      const current = await storage.getUserPreferencesData(getUserId(req));
      const currentCustom = current?.customPreferences as Record<string, unknown> | undefined;
      // These server-owned profile keys can only change through their scoped
      // handlers. An arbitrary preferences JSON write cannot forge ownership.
      for (const key of ["voiceClone", "acrCallHandlingRules"]) if (currentCustom?.[key] !== undefined) custom[key] = currentCustom[key];
      data.customPreferences = custom;
    }
    const prefs = await storage.upsertUserPreferences(data);
    await notifyUser(getUserId(req), {
      category: "account_profile",
      title: "Preferences updated",
      message: "Your account preferences were updated.",
      icon: "Settings",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(prefs);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Addresses
// ======================================
subscriberRouter.get("/me/addresses", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(getUserId(req));
    res.json(addresses);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/addresses", async (req, res) => {
  try {
    const data = insertUserAddressSchema.parse({ ...req.body, userId: getUserId(req) });
    const address = await storage.createUserAddress(data);
    await notifyUser(getUserId(req), {
      category: "account_profile",
      title: "Address added",
      message: "A new address was added to your account.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.status(201).json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.put("/me/addresses/:addressId", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(getUserId(req));
    const addressId = parseInt(req.params.addressId);
    if (!addresses.find(a => a.id === addressId)) {
      return res.status(404).json({ message: "Address not found" });
    }
    const updateSchema = insertUserAddressSchema.partial().omit({ userId: true });
    const validated = updateSchema.parse(req.body);
    const address = await storage.updateUserAddress(addressId, { ...validated, userId: getUserId(req) });
    await notifyUser(getUserId(req), {
      category: "account_profile",
      title: "Address updated",
      message: "An address on your account was updated.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.delete("/me/addresses/:addressId", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(getUserId(req));
    const addressId = parseInt(req.params.addressId);
    if (!addresses.find(a => a.id === addressId)) {
      return res.status(404).json({ message: "Address not found" });
    }
    await storage.deleteUserAddress(addressId);
    await notifyUser(getUserId(req), {
      category: "account_profile",
      title: "Address removed",
      message: "An address was removed from your account.",
      icon: "MapPin",
      metadata: { redirectUrl: "/me/settings" },
    });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Group
// ======================================
subscriberRouter.get("/me/group", async (req, res) => {
  try {
    const group = await storage.getUserGroup(getUserId(req));
    res.json(group || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/group/members", async (req, res) => {
  try {
    const group = await storage.getUserGroup(getUserId(req));
    if (!group) return res.json([]);
    const members = await storage.getGroupMembers(group.id);
    res.json(members);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Payment Methods (self-serve)
// ======================================
subscriberRouter.get("/me/payment-methods", async (req, res) => {
  try {
    const methods = await storage.getUserPaymentMethods(getUserId(req));
    res.json(methods);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/payment-methods", async (req, res) => {
  try {
    const data = insertPaymentMethodSchema.parse({ ...req.body, userId: getUserId(req) });
    const method = await storage.createPaymentMethod(data);
    await notifyUser(getUserId(req), {
      category: "account_payment",
      title: "Payment method added",
      message: "A new payment method was added to your account.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.status(201).json(method);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.put("/me/payment-methods/:methodId", async (req, res) => {
  try {
    const updateSchema = insertPaymentMethodSchema.partial().omit({ userId: true });
    const validated = updateSchema.parse(req.body);
    const method = await storage.updatePaymentMethod(
      parseInt(req.params.methodId),
      getUserId(req),
      validated
    );
    if (!method) return res.status(404).json({ message: "Payment method not found" });
    await notifyUser(getUserId(req), {
      category: "account_payment",
      title: "Payment method updated",
      message: "A payment method on your account was updated.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.json(method);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.delete("/me/payment-methods/:methodId", async (req, res) => {
  try {
    const deleted = await storage.deletePaymentMethod(parseInt(req.params.methodId), getUserId(req));
    if (!deleted) return res.status(404).json({ message: "Payment method not found" });
    await notifyUser(getUserId(req), {
      category: "account_payment",
      title: "Payment method removed",
      message: "A payment method was removed from your account.",
      icon: "CreditCard",
      metadata: { redirectUrl: "/me/billing" },
    });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Policy Controls (Task #546 — self-serve)
// ======================================
subscriberRouter.get("/me/policies", async (req, res) => {
  try {
    const userId = getUserId(req);
    const { getEffectivePolicy, getPolicyCapabilities } = await import("./user-policies");
    const [policy, capabilities] = await Promise.all([
      getEffectivePolicy(userId),
      getPolicyCapabilities(userId),
    ]);
    res.json({ policy, capabilities });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.put("/me/policies", async (req, res) => {
  try {
    const userId = getUserId(req);
    const { updateUserPolicySchema } = await import("@shared/schema");
    const requested = updateUserPolicySchema.parse(req.body);
    const { updateUserPolicy, getPolicyCapabilities } = await import("./user-policies");
    const result = await updateUserPolicy(userId, requested);
    if (result.changes.length > 0) {
      const { logUserActivity } = await import("./middleware/activity-logger");
      await logUserActivity(
        userId,
        "policy_update",
        "settings",
        `Updated policy controls: ${result.changes.map((c) => c.field).join(", ")}`,
        req as any,
        "user_policy",
        userId,
        { changes: result.changes, clamped: result.clamped, actor: "self" },
      );
    }
    const capabilities = await getPolicyCapabilities(userId);
    res.json({ policy: result.policy, capabilities, clamped: result.clamped });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Support Tickets (self-serve)
// ======================================
subscriberRouter.get("/me/tickets", async (req, res) => {
  try {
    const tickets = await storage.getUserSupportTickets(getUserId(req));
    res.json(tickets);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/tickets", async (req, res) => {
  try {
    const userId = getUserId(req);
    const bodySchema = z.object({
      subject: z.string().min(1, "Subject is required"),
      description: z.string().min(1, "Description is required"),
      category: z
        .enum(["general", "billing", "technical", "account", "network", "device", "activation"])
        .optional(),
      priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    });
    const parsed = bodySchema.parse(req.body);
    const data = insertSupportTicketSchema.parse({
      userId,
      subject: parsed.subject,
      description: parsed.description,
      category: parsed.category ?? "general",
      priority: parsed.priority ?? "medium",
      status: "open",
    });
    const ticket = await storage.createSupportTicket(data);
    await notifyUser(userId, {
      category: "account_support",
      title: "Support ticket created",
      message: `Your ticket "${ticket.subject}" was created. We'll be in touch soon.`,
      icon: "LifeBuoy",
      metadata: { ticketId: ticket.id, redirectUrl: `/me/support` },
    });
    const { wsManager } = await import("./websocket");
    // Task #546 — support-level aware routing. Users who chose the
    // "assisted" support level are auto-routed to an agent immediately;
    // digital-first ("self_serve") users keep their ticket in the queue so
    // self-service deflection (help center / AI) gets the first shot.
    const { getSupportLevel } = await import("./user-policies");
    const supportLevel = await getSupportLevel(userId);
    await storage.updateSupportTicket(ticket.id, {
      tags: [...(ticket.tags ?? []), `support-level:${supportLevel}`],
    });
    // Skill-based auto-routing: if a suitable agent is available, claim
    // the ticket immediately and record an audit event. Otherwise it stays
    // unassigned for the queue.
    const agentId =
      supportLevel === "assisted" ? await storage.selectAgentForTicket(ticket.category) : null;
    if (agentId) {
      const updated = await storage.updateSupportTicket(ticket.id, {
        assignedTo: agentId,
        status: "in_progress",
      });
      await storage.createTicketEvent({
        ticketId: ticket.id,
        actorId: null,
        eventType: "auto_routed",
        fromValue: null,
        toValue: agentId,
        note: "auto-route on create",
        payload: null,
      });
      wsManager.broadcastToTopic("agent:queue", {
        type: "queue_event",
        data: { ticketId: ticket.id, kind: "auto_routed", assignedTo: agentId, ts: Date.now() },
      });
      res.status(201).json(updated);
      return;
    }
    await storage.createTicketEvent({
      ticketId: ticket.id,
      actorId: userId,
      eventType: "created",
      fromValue: null,
      toValue: null,
      note: null,
      payload: null,
    });
    wsManager.broadcastToTopic("agent:queue", {
      type: "queue_event",
      data: { ticketId: ticket.id, kind: "created", ts: Date.now() },
    });
    res.status(201).json(ticket);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.post("/me/tickets/:ticketId/csat", async (req, res) => {
  try {
    const userId = getUserId(req);
    const ticketId = parseInt(req.params.ticketId);
    const ticket = await storage.getSupportTicket(ticketId);
    if (!ticket || ticket.userId !== userId) {
      return res.status(404).json({ message: "Ticket not found" });
    }
    if (ticket.status !== "resolved" && ticket.status !== "closed") {
      return res.status(400).json({ message: "CSAT can only be submitted on resolved or closed tickets" });
    }
    const { z } = await import("zod");
    const body = z
      .object({ rating: z.number().int().min(1).max(5), comment: z.string().max(2000).optional() })
      .parse(req.body);
    const { db } = await import("@shared/db");
    const { supportTickets } = await import("@shared/schema");
    const { eq } = await import("drizzle-orm");
    await db
      .update(supportTickets)
      .set({
        csatRating: body.rating,
        csatComment: body.comment ?? null,
        csatSubmittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(supportTickets.id, ticketId));
    await storage.createTicketEvent({
      ticketId,
      actorId: userId,
      eventType: "customer_reply",
      fromValue: null,
      toValue: String(body.rating),
      note: `CSAT ${body.rating}/5${body.comment ? `: ${body.comment.slice(0, 200)}` : ""}`,
      payload: null,
    });
    const { wsManager } = await import("./websocket");
    wsManager.broadcastToTopic(`ticket:${ticketId}`, {
      type: "ticket_event",
      data: { ticketId, kind: "csat", rating: body.rating, ts: Date.now() },
    });
    res.json({ ok: true, rating: body.rating });
  } catch (e: any) {
    res.status(400).json({ message: e.message });
  }
});

subscriberRouter.post("/me/tickets/:ticketId/reopen", async (req, res) => {
  try {
    const userId = getUserId(req);
    const ticketId = parseInt(req.params.ticketId);
    const ticket = await storage.getSupportTicket(ticketId);
    if (!ticket || ticket.userId !== userId) {
      return res.status(404).json({ message: "Ticket not found" });
    }
    if (ticket.status !== "resolved" && ticket.status !== "closed") {
      return res.status(400).json({ message: "Ticket is not resolved or closed" });
    }
    const { TICKET_REOPEN_WINDOW_DAYS } = await import("@shared/schema");
    const { sessionPool } = await import("@shared/db");
    // neon-http coerces some `timestamp without time zone` columns into invalid
    // Date objects; fetch the resolution time as epoch seconds via raw SQL so
    // the reopen-window math stays correct.
    const tsRow = await sessionPool.query(
      `SELECT EXTRACT(EPOCH FROM COALESCE(closed_at, resolved_at)) AS ref_epoch
         FROM support_tickets WHERE id = $1`,
      [ticketId],
    );
    const refEpoch = tsRow.rows[0]?.ref_epoch ? Number(tsRow.rows[0].ref_epoch) : null;
    if (!refEpoch) {
      return res.status(400).json({ message: "Ticket has no resolution timestamp to compute reopen window" });
    }
    const ageDays = (Date.now() / 1000 - refEpoch) / 86400;
    if (ageDays > TICKET_REOPEN_WINDOW_DAYS) {
      return res.status(400).json({
        message: `Ticket can no longer be reopened (resolved ${Math.floor(ageDays)} days ago, window is ${TICKET_REOPEN_WINDOW_DAYS} days). Please open a new ticket.`,
      });
    }
    const updated = await storage.updateSupportTicket(ticketId, { status: "in_progress" });
    await sessionPool.query(
      `UPDATE support_tickets
          SET reopened_at = NOW(),
              resolved_at = NULL,
              closed_at = NULL,
              updated_at = NOW()
        WHERE id = $1`,
      [ticketId],
    );
    await storage.createTicketEvent({
      ticketId,
      actorId: userId,
      eventType: "reopened",
      fromValue: ticket.status,
      toValue: "in_progress",
      note: "reopened by customer",
    });
    await storage.createTicketComment({
      ticketId,
      authorId: userId,
      content: "Customer reopened this ticket.",
      isInternal: false,
    });
    const { wsManager } = await import("./websocket");
    wsManager.broadcastToTopic(`ticket:${ticketId}`, {
      type: "ticket_event",
      data: { ticketId, kind: "reopened", ts: Date.now() },
    });
    wsManager.broadcastToTopic("agent:queue", {
      type: "queue_event",
      data: { ticketId, kind: "reopened", ts: Date.now() },
    });
    await notifyUser(ticket.userId, {
      category: "account_support",
      title: "Support ticket reopened",
      message: `Your ticket "${ticket.subject}" was reopened.`,
      icon: "LifeBuoy",
      metadata: { ticketId, redirectUrl: `/me/support` },
    });
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

subscriberRouter.get("/me/tickets/:ticketId", async (req, res) => {
  try {
    const ticket = await storage.getSupportTicket(parseInt(req.params.ticketId));
    if (!ticket || ticket.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Ticket not found" });
    }
    const allComments = await storage.getTicketComments(ticket.id);
    // Hide internal staff-only notes from the subscriber.
    const comments = allComments.filter((c) => !c.isInternal);
    const authorIds = Array.from(new Set(comments.map((c) => c.authorId).filter(Boolean) as string[]));
    const authorMap = new Map<string, { id: string; firstName: string | null; lastName: string | null; role: string | null }>();
    for (const aid of authorIds) {
      const u = await storage.getUser(aid);
      if (u) authorMap.set(aid, { id: u.id, firstName: u.firstName, lastName: u.lastName, role: u.role ?? null });
    }
    const commentsWithAuthor = comments.map((c) => ({ ...c, author: authorMap.get(c.authorId) ?? null }));
    const assignedAgent = ticket.assignedTo ? await storage.getUser(ticket.assignedTo) : null;
    res.json({
      ticket,
      comments: commentsWithAuthor,
      assignedAgent: assignedAgent
        ? {
            id: assignedAgent.id,
            firstName: assignedAgent.firstName,
            lastName: assignedAgent.lastName,
            email: assignedAgent.email,
            role: assignedAgent.role ?? null,
          }
        : null,
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/tickets/:ticketId/comments", async (req, res) => {
  try {
    const userId = getUserId(req);
    const ticket = await storage.getSupportTicket(parseInt(req.params.ticketId));
    if (!ticket || ticket.userId !== userId) {
      return res.status(404).json({ message: "Ticket not found" });
    }
    const bodySchema = z.object({ content: z.string().min(1, "Comment cannot be empty") });
    const { content } = bodySchema.parse(req.body);
    const data = insertTicketCommentSchema.parse({
      ticketId: ticket.id,
      authorId: userId,
      content,
      isInternal: false,
    });
    const comment = await storage.createTicketComment(data);
    await storage.createTicketEvent({
      ticketId: ticket.id,
      actorId: userId,
      eventType: "customer_reply",
      fromValue: null,
      toValue: null,
      note: content.slice(0, 200),
      payload: null,
    });
    const { wsManager } = await import("./websocket");
    wsManager.broadcastToTopic(`ticket:${ticket.id}`, {
      type: "ticket_event",
      data: { ticketId: ticket.id, kind: "customer_reply", commentId: comment.id, ts: Date.now() },
    });
    wsManager.broadcastToTopic("agent:queue", {
      type: "queue_event",
      data: { ticketId: ticket.id, kind: "customer_reply", ts: Date.now() },
    });
    res.status(201).json(comment);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Customer Feedback — CSAT & NPS (Task #215)
//
// Customers can submit a CSAT rating after a support interaction (1–5 stars +
// optional comment) and an NPS rating periodically (0–10 + optional comment).
// Per-user throttling: at most one CSAT per hour and one NPS per 90 days.
// When a ticketId is supplied the server also requires the ticket to be in
// a wrapped-up status (resolved/closed) and to belong to the caller. brandId
// is resolved server-side from the user's most recent active subscription so
// the Business KPIs dashboard can scope by brand. IP-based rate limiting
// layers on top.
// ======================================
const CSAT_THROTTLE_MS = 60 * 60 * 1000; // 1 hour between CSAT submissions
const NPS_THROTTLE_MS = 90 * 24 * 60 * 60 * 1000; // 90 days between NPS

const feedbackIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 20, // per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many feedback submissions, please try again later." },
});

subscriberRouter.get("/me/feedback/eligibility", async (req, res) => {
  try {
    const userId = getUserId(req);
    const [lastCsat, lastNps, lineActivatedAt] = await Promise.all([
      storage.getLastCsatResponseAt(userId),
      storage.getLastNpsResponseAt(userId),
      // Task #673: eSIM activation is the highest-signal NPS moment. Expose
      // the newest active line's creation time so the client can surface the
      // prompt right after activation (overriding a local snooze once), while
      // the 90-day throttle below still gates actual eligibility.
      storage.getLatestActiveOxioLineCreatedAt(userId),
    ]);
    const now = Date.now();
    const csatEligible = !lastCsat || now - new Date(lastCsat).getTime() >= CSAT_THROTTLE_MS;
    const npsEligible = !lastNps || now - new Date(lastNps).getTime() >= NPS_THROTTLE_MS;
    // Only report an activation trigger when it is both recent (14 days) and
    // newer than the user's last NPS response — never re-trigger for an old
    // line or when the user already responded after activating.
    const ACTIVATION_TRIGGER_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
    let activationTrigger: string | null = null;
    if (lineActivatedAt) {
      const activatedMs = new Date(lineActivatedAt).getTime();
      if (
        Number.isFinite(activatedMs) &&
        now - activatedMs <= ACTIVATION_TRIGGER_WINDOW_MS &&
        (!lastNps || activatedMs > new Date(lastNps).getTime())
      ) {
        activationTrigger = new Date(activatedMs).toISOString();
      }
    }
    res.json({
      csat: { eligible: csatEligible, lastSubmittedAt: lastCsat },
      nps: { eligible: npsEligible, lastSubmittedAt: lastNps, activationTrigger },
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/feedback/csat", feedbackIpLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const bodySchema = z.object({
      score: z.number().int().min(1).max(5),
      comment: z.string().max(2000).optional().nullable(),
      ticketId: z.number().int().positive().optional().nullable(),
    });
    const parsed = bodySchema.parse(req.body);

    // If a ticketId is supplied, ensure it belongs to this user and that the
    // interaction has actually wrapped up — otherwise a customer (or a direct
    // API caller bypassing the UI) could rate someone else's ticket or rate
    // an open ticket before any work was done.
    if (parsed.ticketId) {
      const ticket = await storage.getSupportTicket(parsed.ticketId);
      if (!ticket || ticket.userId !== userId) {
        return res.status(404).json({ message: "Ticket not found" });
      }
      if (!["resolved", "closed"].includes(ticket.status)) {
        return res
          .status(400)
          .json({ message: "Feedback can only be submitted after the ticket is resolved." });
      }
    }

    // Per-user throttle: 1 hour between CSAT submissions.
    const last = await storage.getLastCsatResponseAt(userId);
    if (last && Date.now() - new Date(last).getTime() < CSAT_THROTTLE_MS) {
      return res
        .status(429)
        .json({ message: "Thanks — you've already submitted feedback recently." });
    }

    const brandId = await storage.resolveUserBrandId(userId);
    const data = insertCsatResponseSchema.parse({
      score: parsed.score,
      comment: parsed.comment ?? null,
      respondentId: userId,
      brandId,
    });
    const row = await storage.createCsatResponse(data);
    res.status(201).json(row);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid CSAT payload", details: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.post("/me/feedback/nps", feedbackIpLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const bodySchema = z.object({
      score: z.number().int().min(0).max(10),
      comment: z.string().max(2000).optional().nullable(),
    });
    const parsed = bodySchema.parse(req.body);

    const last = await storage.getLastNpsResponseAt(userId);
    if (last && Date.now() - new Date(last).getTime() < NPS_THROTTLE_MS) {
      return res
        .status(429)
        .json({ message: "Thanks — you've already submitted an NPS response recently." });
    }

    const brandId = await storage.resolveUserBrandId(userId);
    const data = insertNpsResponseSchema.parse({
      score: parsed.score,
      comment: parsed.comment ?? null,
      respondentId: userId,
      brandId,
    });
    const row = await storage.createNpsResponse(data);
    res.status(201).json(row);
  } catch (error: any) {
    if (error?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid NPS payload", details: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// eSIM request + activation (Task #91)
// ======================================
// The user drives the flow: they first Request an eSIM, then view details / QR,
// then Activate. Until real-time Dot line creation works, the details are sourced
// silently from a configured reference line (see server/oxio-reference-line.ts) and
// presented as the user's own line.

// Request an eSIM. Persists the requested state on the user record so the eSIM
// details/QR only render after the user has asked for one (and survive reloads).
subscriberRouter.post("/me/esim/request", async (req, res) => {
  try {
    const userId = getUserId(req);
    const { db } = await import("@shared/db");
    const { users, curpRecords, curpLines } = await import("@shared/schema");
    const { eq, and } = await import("drizzle-orm");
    const { isValidCurp, normalizeCurp, CURP_FORMAT_MESSAGE } = await import("@shared/curp");
    const user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) });
    if (!user) return res.status(404).json({ message: "User not found" });

    // Task #413: when the line's home country is Mexico, a valid CURP is
    // REQUIRED before activation can proceed. Other home countries are
    // unaffected. When a subscriptionId is provided it deterministically
    // resolves the plan's home country. Task #668: subscriptionId is now
    // OPTIONAL — a line-holding user with zero subscriptions may request an
    // eSIM; the Mexico check then scans ALL of the caller's non-cancelled
    // subscriptions' plans (zero subscriptions ⇒ no Mexico plan ⇒ no CURP),
    // so the gate is never silently skipped.
    const hasSubscriptionId =
      req.body?.subscriptionId !== undefined && req.body?.subscriptionId !== null && req.body?.subscriptionId !== "";
    const subscriptionId = hasSubscriptionId ? parseInt(req.body.subscriptionId, 10) : null;
    const rawCurp = req.body?.curp;
    const curp = rawCurp ? normalizeCurp(rawCurp) : "";

    if (hasSubscriptionId && !Number.isInteger(subscriptionId)) {
      return res.status(400).json({ message: "subscriptionId must be a number when provided." });
    }
    let sub: Awaited<ReturnType<typeof storage.getUserSubscription>> | null = null;
    let plan: Awaited<ReturnType<typeof storage.getPlan>> | null = null;
    let isMexico = false;
    if (subscriptionId !== null) {
      sub = await storage.getUserSubscription(subscriptionId);
      if (!sub || sub.userId !== userId) {
        return res.status(404).json({ message: "Subscription not found" });
      }
      plan = await storage.getPlan(sub.planId);
      const countries: string[] = Array.isArray(plan?.country) ? plan.country : [];
      isMexico = countries.includes("Mexico");
    } else {
      const subs = await storage.getUserSubscriptions(userId);
      for (const s of subs) {
        if (s.status === "cancelled") continue;
        const p = await storage.getPlan(s.planId);
        if (Array.isArray(p?.country) && p.country.includes("Mexico")) {
          isMexico = true;
          sub = s;
          plan = p;
          break;
        }
      }
    }

    if (isMexico) {
      if (!curp) {
        return res
          .status(400)
          .json({ message: "A valid CURP is required to activate a Mexico line.", requiresCurp: true });
      }
      if (!isValidCurp(curp)) {
        return res.status(400).json({ message: CURP_FORMAT_MESSAGE, requiresCurp: true });
      }

      // Persist the CURP against the user + create/attach a CURP record and a
      // line so it shows up in the self-service lookup and admin views.
      await db.update(users).set({ curp, updatedAt: new Date() }).where(eq(users.id, userId));

      let record = await db.query.curpRecords.findFirst({
        where: eq(curpRecords.curp, curp),
      });
      if (!record) {
        await db.insert(curpRecords).values({
          curp,
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
          fullName:
            [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email || null,
          userId,
        });
        // neon-http empty RETURNING gotcha — re-fetch by unique key.
        record = await db.query.curpRecords.findFirst({
          where: eq(curpRecords.curp, curp),
        });
      } else if (!record.userId) {
        await db
          .update(curpRecords)
          .set({ userId, updatedAt: new Date() })
          .where(eq(curpRecords.id, record.id));
      }

      if (record) {
        // Dedupe per subscription so one CURP can hold multiple distinct lines
        // (one per subscription) rather than collapsing to a single row.
        // Task #668: when the request is line-scoped, dedupe/attach against the
        // Mexico subscription resolved by the scan above.
        const effectiveSubId = subscriptionId ?? sub?.id ?? null;
        const existingLine = effectiveSubId !== null
          ? await db.query.curpLines.findFirst({
              where: and(
                eq(curpLines.curpRecordId, record.id),
                eq(curpLines.subscriptionId, effectiveSubId),
              ),
            })
          : await db.query.curpLines.findFirst({
              where: eq(curpLines.curpRecordId, record.id),
            });
        if (!existingLine) {
          // Task #655: env-gate the user-field fallback so a CURP record never
          // captures archived/stale-environment credentials.
          const { getEnvSafeUserLineFields: getSafeLineForCurp } = await import("./oxio-line-fields");
          const curpSafeLine = await getSafeLineForCurp(user);
          await db.insert(curpLines).values({
            curpRecordId: record.id,
            phoneNumber: sub?.msisdn || curpSafeLine.phoneNumber || null,
            iccid: sub?.iccid || curpSafeLine.iccid || null,
            lineStatus: "active",
            planName: plan?.name ?? null,
            country: "Mexico",
            subscriptionId: effectiveSubId,
            userId,
          });
        }
      }
    }

    if (!user.esimRequestedAt) {
      await db
        .update(users)
        .set({ esimRequestedAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, userId));
      await notifyUser(userId, {
        category: "account_line",
        title: "eSIM requested",
        message: "Your eSIM request was received. We'll prepare your activation details shortly.",
        icon: "Smartphone",
        metadata: { redirectUrl: "/me/plans" },
      });
    }
    res.json({ requested: true, requestedAt: user.esimRequestedAt ?? new Date().toISOString() });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #668: shared builder for the eSIM activation payload. `sub` is optional
// — a user can hold a line with zero subscriptions, in which case the payload
// is line-scoped (no plan-based CURP requirement, user-derived demo fallbacks).
async function buildEsimActivationPayload(
  userId: string,
  sub: Awaited<ReturnType<typeof storage.getUserSubscription>> | null,
  opts: { forceRefresh?: boolean } = {},
) {
  const { db } = await import("@shared/db");
  let user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) });

  // Task #738: re-fetch the line's details live from Dot before serving
  // anything, so a post-swap stale mirror can never keep showing an old
  // QR/LPA. Bounded + throttled; all fault-containment and env guards run
  // inside the shared refresh path. On failure/timeout the mirror is still
  // served but the payload says the details may be outdated.
  let liveSync: "refreshed" | "skipped" | "failed" | "timeout" = "skipped";
  if (user?.oxioEndUserId && user.esimRequestedAt) {
    const { refreshUserLinesBounded } = await import("./oxio-line-refresh");
    liveSync = await refreshUserLinesBounded(userId, { force: !!opts.forceRefresh });
    if (liveSync === "refreshed") {
      // Mirror fields on users may have just been healed — re-read them.
      user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) }) ?? user;
    }
  }

  // Task #413: surface the line's home country so the client knows whether a
  // CURP is required to activate. requiresCurp is true only for Mexico lines.
  // Task #668 (line-scoped): with no subscription there is no plan, so the
  // home country is resolved from any non-cancelled subscription's plan; with
  // zero subscriptions there is no Mexico plan and no CURP requirement.
  let countries: string[] = [];
  if (sub) {
    const plan = await storage.getPlan(sub.planId);
    countries = Array.isArray(plan?.country) ? plan.country : [];
  } else {
    const subs = await storage.getUserSubscriptions(userId);
    for (const s of subs) {
      if (s.status === "cancelled") continue;
      const p = await storage.getPlan(s.planId);
      if (Array.isArray(p?.country)) countries.push(...p.country);
    }
  }
  const requiresCurp = countries.includes("Mexico");
  const homeCountry = requiresCurp ? "Mexico" : countries[0] ?? null;
  const curpOnFile = !!user?.curp;

  // Until the user requests an eSIM, the client shows a "Request eSIM" step
  // instead of the activation details.
  if (!user?.esimRequestedAt) {
    return { subscriptionId: sub?.id ?? null, requested: false, homeCountry, requiresCurp, curpOnFile };
  }

    const { resolveReferenceLine, parseLpa, isReferenceLineAllowed } = await import("./oxio-reference-line");
    const { generateLpaQrDataUrl } = await import("./oxio-client");
    // resolveReferenceLine already returns null in production (Task #639), but
    // we also gate the synthetic fallback below on the same guard so a
    // production subscriber can never receive fabricated eSIM values.
    const demoFallbackAllowed = isReferenceLineAllowed();
    const ref = await resolveReferenceLine();

    // Prefer the configured reference line's real fields; fall back to the
    // user's own provisioned line, then (outside production only) to a
    // deterministic synthetic value so the demo never shows an empty dialog.
    // Task #655: the user-field fallback is environment-gated — archived or
    // other-environment line credentials never surface here.
    const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
    const safeLine = await getEnvSafeUserLineFields(user);
    // Task #728: the user's line is flagged with a SIM credential fault (e.g.
    // post-swap Dot kept the old, already-consumed activation code). Never
    // serve a QR/LPA — it would install a dead profile — and never mask the
    // fault with the demo reference line or synthetic fallback.
    if (safeLine.simCredentialFault) {
      return {
        subscriptionId: sub?.id ?? null,
        requested: true,
        pending: false,
        simCredentialFault: true,
        iccid: safeLine.iccid,
        msisdn: safeLine.phoneNumber,
        activationCode: null,
        smdpAddress: null,
        matchingId: null,
        universalLink: null,
        qrCodeDataUrl: null,
        status: safeLine.status || sub?.status || null,
        homeCountry,
        requiresCurp,
        curpOnFile,
        liveSync,
      };
    }
    // Deterministic demo suffix: sub id when present, else digits of the user id.
    const demoSeed = sub ? sub.id.toString() : (userId.replace(/\D/g, "") || "0").slice(0, 18);
    const realIccid = ref?.iccid || safeLine.iccid || sub?.iccid || null;
    const iccid = realIccid || (demoFallbackAllowed ? `89${demoSeed.padStart(18, "0")}` : null);
    const msisdn = ref?.phoneNumber || safeLine.phoneNumber || sub?.msisdn || null;
    const activationRaw =
      ref?.activationUrl || ref?.activationCode || safeLine.activationUrl || safeLine.activationCode || null;

    let activationCode: string | null = null;
    let smdpAddress: string | null = null;
    let matchingId: string | null = null;
    const parsed = parseLpa(activationRaw);
    if (activationRaw && parsed) {
      activationCode = activationRaw.startsWith("LPA:") ? activationRaw : `LPA:${activationRaw}`;
      smdpAddress = parsed.smdpAddress;
      matchingId = parsed.matchingId;
    } else if (demoFallbackAllowed) {
      smdpAddress = "demo.dot.invalid";
      matchingId = `${(sub ? sub.id.toString(36) : "LINE").toUpperCase()}-${userId.slice(0, 6).toUpperCase()}`;
      activationCode = `LPA:1$${smdpAddress}$${matchingId}`;
    }

    // Production with no real activation data yet: report the request as
    // received-but-pending instead of fabricating eSIM details.
    if (!activationCode) {
      return {
        subscriptionId: sub?.id ?? null,
        requested: true,
        pending: true,
        iccid,
        msisdn,
        activationCode: null,
        smdpAddress: null,
        matchingId: null,
        universalLink: null,
        qrCodeDataUrl: null,
        status: safeLine.status || sub?.status || null,
        homeCountry,
        requiresCurp,
        curpOnFile,
        liveSync,
      };
    }

    const qrCodeDataUrl = await generateLpaQrDataUrl(activationCode);
    const universalLink = `https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=${encodeURIComponent(activationCode)}`;

    return {
      subscriptionId: sub?.id ?? null,
      requested: true,
      iccid,
      msisdn,
      activationCode,
      smdpAddress,
      matchingId,
      universalLink,
      qrCodeDataUrl,
      status: ref?.status || safeLine.status || sub?.status || null,
      homeCountry,
      requiresCurp,
      curpOnFile,
      // Task #738: "refreshed" when these details were just re-verified
      // against Dot; "failed"/"timeout" means they come from the local
      // mirror and may be outdated (client shows a warning); "skipped" means
      // a recent refresh already succeeded or the line isn't OXIO-backed.
      liveSync,
    };
}

subscriberRouter.get("/me/subscriptions/:id/esim-activation", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== getUserId(req)) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    res.json(await buildEsimActivationPayload(getUserId(req), sub, { forceRefresh: req.query.refresh === "1" }));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #668 — line-scoped eSIM activation. A user can hold a provisioned line
// with ZERO subscriptions (plans and lines are deliberately independent), so
// the eSIM QR reveal must not require a subscription id. Same payload builder
// as the subscription-scoped route, with sub = null. Response carries LPA/QR
// material — covered by SENSITIVE_LOG_PATH_RE via the me/line prefix.
// Task #698: OXIO-reported plan status for the caller's OWN line(s) — shows
// the live carrier user-plan next to the local subscription so subscribers
// can see the plan really is active on the network. Read-only.
subscriberRouter.get("/me/line/plan-status", async (req, res) => {
  try {
    res.json({ lines: await getUserLinePlanStatus(getUserId(req)) });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

subscriberRouter.get("/me/line/esim-activation", async (req, res) => {
  try {
    res.json(await buildEsimActivationPayload(getUserId(req), null, { forceRefresh: req.query.refresh === "1" }));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Self-serve Dot support actions (Task #364)
//
// A safe subset of the End-User-Support Dot actions exposed to subscribers for
// themselves. Every handler resolves the target user from the session (never a
// URL param) so an action can only ever touch the caller's own line. All logic
// is delegated to the single source of truth in ./oxio-agent-actions — we do
// NOT duplicate any Dot calls here.
// ======================================

// Resend the caller's OWN eSIM — re-fetches the LPA activation + QR from Dot
// and records the same `esim.resend` agent_action_event (actor = target = self).
subscriberRouter.post("/me/oxio/resend-esim", async (req, res) => {
  try {
    const userId = getUserId(req);
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.resendEsim(user, { userId, req });
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Submit a port-in for the caller's OWN line — bring an existing number over
// from another carrier. Delegates to the single source of truth `portIn()` and
// records the same `port.submit` agent_action_event (actor = target = self).
subscriberRouter.post("/me/oxio/port-in", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      phoneNumber: z
        .string()
        .trim()
        .min(7, "Enter the phone number you want to bring over.")
        .max(20, "That phone number looks too long."),
      pin: z
        .string()
        .trim()
        .min(1, "Enter the transfer PIN from your current carrier.")
        .max(40, "That PIN looks too long."),
      accountNumber: z
        .string()
        .trim()
        .max(60, "That account number looks too long.")
        .optional(),
      idempotencyKey: z.string().trim().min(8).max(128).optional(),
      retryFailedPort: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.errors[0]?.message || "Invalid input" });
    }
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.portIn(
      user,
      {
        phoneNumber: parsed.data.phoneNumber,
        pin: parsed.data.pin,
        accountNumber: parsed.data.accountNumber || undefined,
        attemptReference: parsed.data.idempotencyKey,
        allowTerminalRetry:
          parsed.data.retryFailedPort === true &&
          Boolean(parsed.data.idempotencyKey),
      },
      { userId, req },
    );
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// View the caller's OWN live port-in status (read-only).
subscriberRouter.get("/me/oxio/port-in-status", async (req, res) => {
  try {
    const userId = getUserId(req);
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.getPortInStatus(user);
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Swap the caller's OWN SIM — change the physical/eSIM card on the line.
// Delegates to `simSwap()` in the single source of truth.
subscriberRouter.post("/me/oxio/sim-swap", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      // Task #668: optional — a line-holding user with zero subscriptions may
      // swap their SIM; the action layer resolves the line from the user.
      subscriptionId: z.number().int().positive().optional(),
      newSimType: z.enum(["PHYSICAL", "EMBEDDED"]),
      newIccid: z.string().trim().optional(),
      imei: z.string().trim().optional(),
    }).refine((d) => d.newSimType !== "PHYSICAL" || !!d.newIccid?.trim(), {
      message: "A new ICCID is required for a physical SIM swap.",
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.errors[0]?.message || "Invalid input" });
    }
    if (parsed.data.subscriptionId !== undefined) {
      const sub = await storage.getUserSubscription(parsed.data.subscriptionId);
      if (!sub || sub.userId !== userId) {
        return res.status(404).json({ message: "Subscription not found" });
      }
    }
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.simSwap(
      user,
      {
        subscriptionId: parsed.data.subscriptionId ?? null,
        newSimType: parsed.data.newSimType,
        newIccid: parsed.data.newIccid,
        imei: parsed.data.imei,
      },
      { userId, req },
    );
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Change the caller's OWN phone number — assign a new OXIO-issued number.
// Delegates to `numberChange()` in the single source of truth.
subscriberRouter.post("/me/oxio/number-change", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      // Task #668: optional — a line-holding user with zero subscriptions may
      // change their number; the action layer resolves the line from the user.
      subscriptionId: z.number().int().positive().optional(),
      phoneNumber: z.string().trim().optional(),
      preferredAreaCode: z.string().trim().regex(/^\d{3}$/, "Must be exactly 3 digits.").optional(),
    }).refine((d) => d.phoneNumber || d.preferredAreaCode, {
      message: "Provide either a full phone number or a 3-digit area code.",
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.errors[0]?.message || "Invalid input" });
    }
    if (parsed.data.subscriptionId !== undefined) {
      const sub = await storage.getUserSubscription(parsed.data.subscriptionId);
      if (!sub || sub.userId !== userId) {
        return res.status(404).json({ message: "Subscription not found" });
      }
    }
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.numberChange(
      user,
      {
        subscriptionId: parsed.data.subscriptionId ?? null,
        phoneNumber: parsed.data.phoneNumber,
        preferredAreaCode: parsed.data.preferredAreaCode,
      },
      { userId, req },
    );
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #659 — self-service "Get a new number" line activation. Reuses the
// exact same provisioner (and guards) as the admin Line Management route:
// requires oxioEndUserId, blocks when a non-archived current-environment line
// exists (409), environment gating fails closed. preferredAreaCode is
// optional — omitted means Dot assigns a random number. Response carries
// LPA/QR material, so the route is in SENSITIVE_LOG_PATH_RE (server/index.ts).
subscriberRouter.post("/me/oxio/activate-line", async (req, res) => {
  try {
    const userId = getUserId(req);
    const schema = z.object({
      countryCode: z.string().trim().min(2).max(4).optional(),
      preferredAreaCode: z.string().trim().regex(/^\d{3}$/, "Must be exactly 3 digits.").optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.errors[0]?.message || "Invalid input" });
    }
    const { provisionOxioLine } = await import("./oxio-line-provisioning");
    const result = await provisionOxioLine({
      userId,
      countryCode: (parsed.data.countryCode || "US").toUpperCase(),
      preferredAreaCode: parsed.data.preferredAreaCode,
      // Subscribers can never force an additional line.
      force: false,
      actor: { actorUserId: userId, req },
    });
    return res.status(result.status).json(result.body);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// Task #659 — nearest-area-code suggestions for the self-service activation
// card. Browser coords preferred, IP fallback — same logic as the admin route.
subscriberRouter.get("/me/oxio/area-codes/nearest", async (req, res) => {
  try {
    const { suggestNearestAreaCodes } = await import("./oxio-line-provisioning");
    res.json(await suggestNearestAreaCodes(req));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// View the caller's OWN eSIM & number history (read-only).
subscriberRouter.get("/me/oxio/history", async (req, res) => {
  try {
    const userId = getUserId(req);
    const limit = req.query.limit ? parseInt(req.query.limit as string) : undefined;
    const mod = await import("./oxio-agent-actions");
    const user = await mod.resolveTargetUser(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    const result = await mod.getOwnActionHistory(user, { limit });
    if (result.success) return res.json(result);
    return res.status(400).json({ ...result, message: result.message });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});
