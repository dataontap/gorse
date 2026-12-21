import { Router } from "express";
import { requireStaff } from "./middleware/auth";
import { beginDecision, DecisionRationaleError } from "./middleware/decision-log";
import * as storage from "./storage";
import {
  insertUserProfileSchema,
  insertUserAddressSchema,
  insertUserPreferencesSchema,
} from "@shared/schema";
import { z } from "zod";

export const staffSubscriberRouter = Router();

staffSubscriberRouter.use(requireStaff);

function getActorId(req: any): string {
  return (req.user as any)?.id;
}

function getActorRole(req: any): string {
  return (req.user as any)?.role || "agent";
}

function actor(req: any) {
  return { userId: getActorId(req), role: getActorRole(req) };
}

// ======================================
// Subscriptions
// ======================================
staffSubscriberRouter.get("/:userId/subscriptions", async (req, res) => {
  try {
    const subs = await storage.getUserSubscriptionsWithPlans(req.params.userId);
    res.json(subs);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions", async (req, res) => {
  try {
    const { userId } = req.params;
    const schema = z.object({ planId: z.string() });
    const { planId } = schema.parse(req.body);
    // Staff-on-behalf must use the same idempotent order + fulfillment
    // acknowledgement boundary as self-service and PAYG.  In particular,
    // never manufacture a completed local order here.
    const { createOrGetSubscription, SubscriptionCreateError } = await import("./subscription-create");
    try {
      const result = await createOrGetSubscription(
        userId,
        planId,
        getActorRole(req),
        "staff",
        getActorId(req),
      );
      return res.status(result.created ? 201 : 200).json(result.subscription);
    } catch (error: any) {
      if (error instanceof SubscriptionCreateError) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      throw error;
    }
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.get("/:userId/subscriptions/:id", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    res.json(sub);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/activate", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    if (sub.status !== "active") {
      const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
      const fulfillment = await getConfirmedSubscriptionFulfillment(req.params.userId, sub.id);
      return res.status(202).json({
        subscription: sub,
        status: "pending",
        message: fulfillment
          ? "Carrier fulfillment is confirmed; subscription activation is still being reconciled."
          : "This subscription is pending carrier fulfillment. It will activate automatically when fulfillment is confirmed.",
        fulfillmentStatus: fulfillment?.status ?? "pending",
      });
    }
    const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
    const fulfillment = await getConfirmedSubscriptionFulfillment(req.params.userId, sub.id);
    res.json({
      subscription: sub,
      status: "active",
      fulfillmentStatus: fulfillment?.status ?? "legacy_active",
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/suspend", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const bodySchema = z.object({ reason: z.string().optional() });
    const { reason } = bodySchema.parse(req.body);
    const result = await storage.transitionSubscriptionState(
      sub.id, "suspended", actor(req), "suspended",
      reason ? { reason } : undefined
    );
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/resume", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const result = await storage.transitionSubscriptionState(
      sub.id, "active", actor(req), "resumed"
    );
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/cancel", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const bodySchema = z.object({ reason: z.string().optional() });
    const { reason } = bodySchema.parse(req.body);
    const result = await storage.transitionSubscriptionState(
      sub.id, "cancelled", actor(req), "cancelled",
      reason ? { reason } : undefined
    );
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/change-plan", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const schema = z.object({ newPlanId: z.string() });
    const { newPlanId } = schema.parse(req.body);
    const result = await storage.changeSubscriptionPlan(sub.id, newPlanId, {
      ...actor(req),
      environment: storage.getRuntimeCatalogEnvironment(),
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Policy Controls (Task #546 — staff on behalf of a subscriber)
// ======================================
staffSubscriberRouter.get("/:userId/policies", async (req, res) => {
  try {
    const { userId } = req.params;
    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });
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

staffSubscriberRouter.put("/:userId/policies", async (req, res) => {
  try {
    const { userId } = req.params;
    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    const { updateUserPolicySchema } = await import("@shared/schema");
    const requested = updateUserPolicySchema.parse(req.body);
    const { updateUserPolicy, getPolicyCapabilities } = await import("./user-policies");
    const result = await updateUserPolicy(userId, requested);
    if (result.changes.length > 0) {
      const { logUserActivity } = await import("./middleware/activity-logger");
      // Attributed to the STAFF actor; the target user is the entity.
      await logUserActivity(
        getActorId(req),
        "policy_update_staff",
        "settings",
        `Staff updated policy controls for ${userId}: ${result.changes.map((c) => c.field).join(", ")}`,
        req as any,
        "user_policy",
        userId,
        { changes: result.changes, clamped: result.clamped, actorRole: getActorRole(req), targetUserId: userId },
      );
    }
    const capabilities = await getPolicyCapabilities(userId);
    res.json({ policy: result.policy, capabilities, clamped: result.clamped });
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Snapshots
// ======================================
staffSubscriberRouter.get("/:userId/subscriptions/:id/snapshots", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const snapshots = await storage.getSubscriptionSnapshots(sub.id);
    res.json(snapshots);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/snapshots", async (req, res) => {
  try {
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const schema = z.object({
      name: z.string().min(1),
      description: z.string().optional(),
    });
    const { name, description } = schema.parse(req.body);

    const snapshot = await storage.createSubscriptionSnapshot({
      subscriptionId: sub.id,
      userId: req.params.userId,
      name,
      description: description || null,
      snapshotData: sub,
      createdBy: getActorId(req),
    });
    res.status(201).json(snapshot);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/subscriptions/:id/snapshots/:snapshotId/restore", async (req, res) => {
  try {
    let decisionCtx;
    try { decisionCtx = beginDecision(req); }
    catch (e: any) {
      if (e instanceof DecisionRationaleError) return res.status(422).json({ message: e.message, details: e.details });
      throw e;
    }
    const sub = await storage.getUserSubscription(parseInt(req.params.id));
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const snapshot = await storage.getSubscriptionSnapshot(parseInt(req.params.snapshotId));
    if (!snapshot || snapshot.subscriptionId !== sub.id) {
      return res.status(404).json({ message: "Snapshot not found" });
    }
    const result = await storage.restoreSubscriptionSnapshot(snapshot.id, actor(req));
    await decisionCtx.record({
      actionKind: "subscription.snapshot_restore",
      targetKind: "user_subscription",
      targetId: String(sub.id),
      targetLabel: `Subscription #${sub.id} for user ${req.params.userId}`,
      before: { subscription: sub },
      after: { restoredFromSnapshot: snapshot.id, result },
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Usage
// ======================================
staffSubscriberRouter.get("/:userId/usage/:subscriptionId", async (req, res) => {
  try {
    const subscriptionId = parseInt(req.params.subscriptionId);
    const sub = await storage.getUserSubscription(subscriptionId);
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const summary = await storage.getUsageSummary(req.params.userId, subscriptionId);
    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.get("/:userId/usage/:subscriptionId/remaining", async (req, res) => {
  try {
    const subscriptionId = parseInt(req.params.subscriptionId);
    const sub = await storage.getUserSubscription(subscriptionId);
    if (!sub || sub.userId !== req.params.userId) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    const remaining = await storage.getUsageRemaining(req.params.userId, subscriptionId);
    res.json(remaining);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Billing (invoices, payments, reminders)
// ======================================
staffSubscriberRouter.get("/:userId/invoices", async (req, res) => {
  try {
    const type = req.query.type as string | undefined;
    const invoiceList = await storage.getUserInvoices(req.params.userId, type);
    res.json(invoiceList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.get("/:userId/payments", async (req, res) => {
  try {
    const paymentsList = await storage.getUserPayments(req.params.userId);
    res.json(paymentsList);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.get("/:userId/invoice-reminders", async (req, res) => {
  try {
    const reminder = await storage.getInvoiceReminders(req.params.userId);
    res.json(reminder || { daysBeforeDue: 3, channel: "email", enabled: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.put("/:userId/invoice-reminders", async (req, res) => {
  try {
    const schema = z.object({
      daysBeforeDue: z.number().int().min(1).max(30).optional(),
      channel: z.enum(["email", "sms", "push"]).optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.parse(req.body);
    const reminder = await storage.upsertInvoiceReminders({
      userId: req.params.userId,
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
staffSubscriberRouter.get("/:userId/profile", async (req, res) => {
  try {
    const profile = await storage.getUserProfile(req.params.userId);
    res.json(profile || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.put("/:userId/profile", async (req, res) => {
  try {
    const data = insertUserProfileSchema.parse({ ...req.body, userId: req.params.userId });
    const profile = await storage.upsertUserProfile(data);
    res.json(profile);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Preferences
// ======================================
staffSubscriberRouter.get("/:userId/preferences", async (req, res) => {
  try {
    const prefs = await storage.getUserPreferencesData(req.params.userId);
    res.json(prefs || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.put("/:userId/preferences", async (req, res) => {
  try {
    const data = insertUserPreferencesSchema.parse({ ...req.body, userId: req.params.userId });
    const prefs = await storage.upsertUserPreferences(data);
    res.json(prefs);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

// ======================================
// Addresses
// ======================================
staffSubscriberRouter.get("/:userId/addresses", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(req.params.userId);
    res.json(addresses);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

staffSubscriberRouter.post("/:userId/addresses", async (req, res) => {
  try {
    const data = insertUserAddressSchema.parse({ ...req.body, userId: req.params.userId });
    const address = await storage.createUserAddress(data);
    res.status(201).json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.put("/:userId/addresses/:addressId", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(req.params.userId);
    const addressId = parseInt(req.params.addressId);
    if (!addresses.find(a => a.id === addressId)) {
      return res.status(404).json({ message: "Address not found for this user" });
    }
    const updateSchema = insertUserAddressSchema.partial().omit({ userId: true });
    const validated = updateSchema.parse(req.body);
    const address = await storage.updateUserAddress(addressId, { ...validated, userId: req.params.userId });
    res.json(address);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

staffSubscriberRouter.delete("/:userId/addresses/:addressId", async (req, res) => {
  try {
    const addresses = await storage.getUserAddresses(req.params.userId);
    const addressId = parseInt(req.params.addressId);
    if (!addresses.find(a => a.id === addressId)) {
      return res.status(404).json({ message: "Address not found for this user" });
    }
    await storage.deleteUserAddress(addressId);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

// ======================================
// Group
// ======================================
staffSubscriberRouter.get("/:userId/group", async (req, res) => {
  try {
    const group = await storage.getUserGroup(req.params.userId);
    res.json(group || null);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});
