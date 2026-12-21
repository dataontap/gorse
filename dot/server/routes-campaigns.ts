import { Router } from "express";
import { requireAdmin } from "./middleware/auth";
import { beginDecision, DecisionRationaleError } from "./middleware/decision-log";
import { InsertCampaignTemplate, InsertCampaignDelivery } from "@shared/schema";
import { storage } from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import { generateCampaignFromDescription } from "./ai";
import { db } from "@shared/db";
import {
  campaigns,
  campaignAudiences,
  campaignAuditLog,
  users,
  plans,
  userSubscriptions,
  CAMPAIGN_TRANSITIONS,
  campaignStatusEnum,
  campaignScheduleTypeEnum,
  campaignRecurrenceEnum,
  audienceTypeEnum,
  type CampaignStatus,
  type Campaign,
  type CampaignAudience,
  type CampaignAuditLogEntry,
} from "@shared/schema";
import { eq, desc, sql, and, or, count, inArray } from "drizzle-orm";
import { z } from "zod";

export const campaignsRouter = Router();
campaignsRouter.use(requireAdmin);

const VALID_TYPES = ["marketing", "informational", "regulatory_compliance", "operations"] as const;
const VALID_STATUSES = ["draft", "scheduled", "active", "paused", "completed", "archived"] as const;
const VALID_CHANNELS = ["sms", "rcs", "email", "push", "in_app", "webhook", "content"] as const;

const campaignTypeEnum = ["push_notification", "email", "sms", "in_app", "plan_upgrade"] as const;

const campaignBaseSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().optional().nullable(),
  type: z.enum(VALID_TYPES),
  status: z.enum(VALID_STATUSES).default("draft"),
  channel: z.enum(VALID_CHANNELS).default("sms"),
  content: z.string().optional().nullable(),
  targetAudience: z.string().optional().nullable(),
  metadata: z.record(z.unknown()).optional().nullable(),
  channelConfig: z.record(z.unknown()).optional().nullable(),
  templateId: z.string().optional().nullable(),
  validFrom: z.string().optional().nullable(),
  validTo: z.string().optional().nullable(),
  scheduleType: z.enum(campaignScheduleTypeEnum).optional(),
  recurrence: z.enum(campaignRecurrenceEnum).optional(),
  cronExpression: z.string().optional(),
  scheduledAt: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  createdBy: z.string().optional(),
});

const campaignCreateSchema = campaignBaseSchema.refine((data) => {
  if (data.startDate && data.endDate) {
    return new Date(data.startDate) <= new Date(data.endDate);
  }
  return true;
}, { message: "Start date must be before or equal to end date" }).refine((data) => {
  if (data.scheduleType === "recurring" && data.recurrence === "custom" && !data.cronExpression) {
    return false;
  }
  return true;
}, { message: "Cron expression is required for custom recurrence" });

const campaignUpdateSchema = campaignBaseSchema.partial();

// Keys that must never be traversed when resolving `{{a.b.c}}` template
// variables — they would let a crafted template walk the prototype chain
// and read functions / built-in properties from Object.prototype.
const TEMPLATE_FORBIDDEN_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

function resolveTemplateVariables(template: string, context: Record<string, any>): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, path) => {
    const parts = String(path).split(".");
    let value: any = context;
    for (const part of parts) {
      if (value == null) return match;
      if (TEMPLATE_FORBIDDEN_KEYS.has(part)) return match;
      // Only read own enumerable properties — never inherited ones — so
      // template authors cannot reach `toString`, `hasOwnProperty`, etc.
      if (!Object.prototype.hasOwnProperty.call(value, part)) return match;
      value = value[part];
      // Refuse to interpolate functions / objects as strings.
      if (typeof value === "function") return match;
    }
    if (value == null) return match;
    if (typeof value === "object") return match;
    return String(value);
  });
}

function buildVariableContext(campaign: any, subscriber?: any, promotion?: any, plan?: any) {
  return {
    subscriber: {
      name: subscriber?.name || "Subscriber",
      email: subscriber?.email || "",
      id: subscriber?.id || "",
    },
    campaign: {
      name: campaign?.name || "",
      description: campaign?.description || "",
      type: campaign?.type || "",
      channel: campaign?.channel || "",
    },
    promo: { code: promotion?.code || "", value: promotion?.value || "", type: promotion?.type || "" },
    plan: { name: plan?.name || "", price: plan?.price || "", data: plan?.generalDataAmount || "" },
  };
}

campaignsRouter.get("/", async (req, res) => {
  try {
    const { type, status, search } = req.query;
    const result = await storage.getCampaigns({
      type: type as string,
      status: status as string,
      search: search as string,
    });
    res.json(result);
  } catch (error) {
    console.error("Error fetching campaigns:", error);
    res.status(500).json({ error: "Failed to fetch campaigns" });
  }
});

const updateCampaignSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  type: z.enum(campaignTypeEnum).optional(),
  scheduleType: z.enum(campaignScheduleTypeEnum).nullable().optional(),
  recurrence: z.enum(campaignRecurrenceEnum).nullable().optional(),
  cronExpression: z.string().nullable().optional(),
  scheduledAt: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
}).refine((data) => {
  if (data.startDate && data.endDate) {
    return new Date(data.startDate) <= new Date(data.endDate);
  }
  return true;
}, { message: "Start date must be before or equal to end date" }).refine((data) => {
  if (data.scheduleType === "recurring" && data.recurrence === "custom" && !data.cronExpression) {
    return false;
  }
  return true;
}, { message: "Cron expression is required for custom recurrence" });

const audienceSchema = z.object({
  audienceType: z.enum(audienceTypeEnum),
  filters: z.object({
    audienceType: z.string().optional(),
    combineMode: z.enum(["AND", "OR"]).optional(),
    groupIds: z.array(z.string()).optional(),
    roles: z.array(z.string()).optional(),
    countries: z.array(z.string()).optional(),
    planEligibilities: z.array(z.string()).optional(),
  }).optional(),
  estimatedReach: z.number().optional(),
});

async function getCampaignsLocal(): Promise<Campaign[]> {
  return await db.select().from(campaigns).orderBy(desc(campaigns.createdAt));
}

async function getCampaign(id: string): Promise<Campaign | undefined> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return campaign;
}

async function createCampaignLocal(data: any, userId: string): Promise<Campaign> {
  const [campaign] = await db.insert(campaigns).values({ ...data, createdBy: userId }).returning();
  await db.insert(campaignAuditLog).values({
    campaignId: campaign.id,
    action: "created",
    toStatus: "draft",
    userId,
    details: `Campaign "${campaign.name}" created`,
  });
  return campaign;
}

async function updateCampaignRecord(id: string, data: any): Promise<Campaign | undefined> {
  const [campaign] = await db.update(campaigns)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(campaigns.id, id))
    .returning();
  return campaign;
}

async function deleteCampaignLocal(id: string): Promise<boolean> {
  const result = await db.delete(campaigns).where(eq(campaigns.id, id));
  return (result.rowCount ?? 0) > 0;
}

async function transitionCampaignStatus(
  id: string,
  newStatus: CampaignStatus,
  userId: string,
  userName?: string
): Promise<Campaign | undefined> {
  const campaign = await getCampaign(id);
  if (!campaign) return undefined;

  const currentStatus = campaign.status as CampaignStatus;
  const allowedTransitions = CAMPAIGN_TRANSITIONS[currentStatus] || [];
  if (!allowedTransitions.includes(newStatus)) {
    throw new Error(`Cannot transition from "${currentStatus}" to "${newStatus}". Allowed: ${allowedTransitions.join(", ")}`);
  }

  if (newStatus === "scheduled" && !campaign.scheduledAt && campaign.scheduleType !== "recurring") {
    throw new Error("Cannot schedule a campaign without a scheduled date. Set a date first.");
  }

  const updateData: any = { status: newStatus, updatedAt: sql`CURRENT_TIMESTAMP` };

  if (newStatus === "active" && campaign.scheduleType === "one_time" && !campaign.lastRunAt) {
    updateData.lastRunAt = sql`CURRENT_TIMESTAMP`;
  }

  const [updated] = await db.update(campaigns)
    .set(updateData)
    .where(eq(campaigns.id, id))
    .returning();

  await db.insert(campaignAuditLog).values({
    campaignId: id,
    action: "status_change",
    fromStatus: currentStatus,
    toStatus: newStatus,
    userId,
    userName,
    details: `Status changed from "${currentStatus}" to "${newStatus}"`,
  });

  return updated;
}

async function getCampaignAudiences(campaignId: string): Promise<CampaignAudience[]> {
  return await db.select().from(campaignAudiences)
    .where(eq(campaignAudiences.campaignId, campaignId))
    .orderBy(desc(campaignAudiences.createdAt));
}

async function saveCampaignAudience(data: any): Promise<CampaignAudience> {
  const existing = await db.select().from(campaignAudiences)
    .where(eq(campaignAudiences.campaignId, data.campaignId));

  if (existing.length > 0) {
    const [updated] = await db.update(campaignAudiences)
      .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(campaignAudiences.campaignId, data.campaignId))
      .returning();
    return updated;
  }

  const [audience] = await db.insert(campaignAudiences).values(data).returning();
  return audience;
}

async function estimateAudienceSize(filters: any): Promise<number> {
  const audienceType = filters.audienceType || "all_subscribers";

  if (audienceType === "all_subscribers") {
    const [result] = await db.select({ total: count() }).from(users);
    return result?.total || 0;
  }

  let conditions: any[] = [];

  if (filters.groupIds && filters.groupIds.length > 0) {
    conditions.push(or(...filters.groupIds.map((gid: string) => eq(users.groupId, gid))));
  }

  if (filters.roles && filters.roles.length > 0) {
    conditions.push(or(...filters.roles.map((role: string) => eq(users.role, role))));
  }

  if (filters.countries && filters.countries.length > 0) {
    conditions.push(or(...filters.countries.map((c: string) => eq(users.lastCountry, c))));
  }

  if (filters.planEligibilities && filters.planEligibilities.length > 0) {
    try {
      const eligiblePlans = await db.select({ id: plans.id }).from(plans)
        .where(inArray(plans.eligibility, filters.planEligibilities));
      
      if (eligiblePlans.length > 0) {
        const planIds = eligiblePlans.map(p => p.id);
        const subscribedUsers = await db.select({ userId: userSubscriptions.userId })
          .from(userSubscriptions)
          .where(inArray(userSubscriptions.planId, planIds));
        
        if (subscribedUsers.length > 0) {
          const userIds = [...new Set(subscribedUsers.map(s => s.userId).filter(Boolean))] as string[];
          if (userIds.length > 0) {
            conditions.push(inArray(users.id, userIds));
          }
        } else {
          return 0;
        }
      } else {
        return 0;
      }
    } catch {}
  }

  if (conditions.length === 0) {
    const [result] = await db.select({ total: count() }).from(users);
    return result?.total || 0;
  }

  const combineMode = filters.combineMode || "AND";
  const condition = combineMode === "OR" ? or(...conditions) : and(...conditions);

  const [result] = await db.select({ total: count() }).from(users).where(condition!);
  return result?.total || 0;
}

async function getCampaignAuditLogs(campaignId: string): Promise<CampaignAuditLogEntry[]> {
  return await db.select().from(campaignAuditLog)
    .where(eq(campaignAuditLog.campaignId, campaignId))
    .orderBy(desc(campaignAuditLog.createdAt));
}

campaignsRouter.get("/calendar/events", async (_req, res) => {
  try {
    const allCampaigns = await db.select().from(campaigns)
      .where(
        or(
          eq(campaigns.status, "scheduled"),
          eq(campaigns.status, "active"),
          eq(campaigns.status, "paused")
        )
      )
      .orderBy(campaigns.scheduledAt);
    res.json(allCampaigns);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

const estimateAudienceSchema = z.object({
  audienceType: z.enum(audienceTypeEnum).optional().default("all_subscribers"),
  combineMode: z.enum(["AND", "OR"]).optional(),
  groupIds: z.array(z.string()).optional(),
  roles: z.array(z.string()).optional(),
  countries: z.array(z.string()).optional(),
  planEligibilities: z.array(z.string()).optional(),
});

campaignsRouter.post("/estimate-audience", async (req, res) => {
  try {
    const filters = estimateAudienceSchema.parse(req.body);
    const estimated = await estimateAudienceSize(filters);
    res.json({ estimatedReach: estimated });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: "Invalid audience filters", errors: error.errors });
    }
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.delete("/:id", async (req, res) => {
  try {
    let decisionCtx;
    try { decisionCtx = beginDecision(req); }
    catch (e: any) {
      if (e instanceof DecisionRationaleError) return res.status(422).json({ error: e.message, details: e.details });
      throw e;
    }
    const before = await storage.getCampaign(req.params.id).catch(() => null as any);
    const deleted = await storage.deleteCampaign(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Campaign not found" });
    await decisionCtx.record({
      actionKind: "campaign.delete",
      targetKind: "campaign",
      targetId: req.params.id,
      targetLabel: (before as any)?.name || req.params.id,
      before,
      after: null,
    });
    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting campaign:", error);
    res.status(500).json({ error: "Failed to delete campaign" });
  }
});

campaignsRouter.post("/:id/send", async (req, res) => {
  try {
    const campaign = await storage.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });

    const channel = campaign.channel || "sms";
    const config = (campaign.channelConfig || {}) as any;

    // Role-aware scoping (Task #404): the in-app/content channel is an
    // operational broadcast, so it reaches Owners + Admins only. The other
    // channels (sms/email/webhook) are out of scope for this rule and keep
    // their existing audience.
    const allUsers =
      channel === "content" || channel === "in_app"
        ? await getOperationalRecipients()
        : await storage.getAllUsers();
    const subscribers = allUsers.slice(0, 100);

    if (subscribers.length === 0) {
      return res.status(400).json({ error: "No subscribers found to send to" });
    }

    let parsedWebhookHeaders: Record<string, string> = {};
    if (channel === "webhook" && config.webhookHeaders) {
      try {
        parsedWebhookHeaders = typeof config.webhookHeaders === "string"
          ? JSON.parse(config.webhookHeaders)
          : config.webhookHeaders;
      } catch {
        parsedWebhookHeaders = {};
      }
    }

    const pendingDeliveries: InsertCampaignDelivery[] = [];
    const eligibleSubscribers: typeof subscribers = [];

    for (const subscriber of subscribers) {
      const preferences = await storage.getUserPreferencesData(subscriber.id);

      if (preferences) {
        if (channel === "sms" && preferences.smsNotifications === false) continue;
        if (channel === "email" && preferences.emailNotifications === false) continue;
        if ((channel === "push" || channel === "in_app" || channel === "content") && preferences.pushNotifications === false) continue;
      }

      const context = buildVariableContext(campaign, subscriber);
      const resolvedMessage = campaign.content ? resolveTemplateVariables(campaign.content, context) : campaign.name;

      eligibleSubscribers.push(subscriber);
      pendingDeliveries.push({
        campaignId: campaign.id,
        subscriberId: subscriber.id,
        channel,
        status: "pending",
        message: resolvedMessage,
        sentAt: new Date(),
        metadata: { channelConfig: campaign.channelConfig },
      });
    }

    const createdDeliveries = await storage.createCampaignDeliveries(pendingDeliveries);

    let deliveredCount = 0;
    let failedCount = 0;

    for (let i = 0; i < createdDeliveries.length; i++) {
      const delivery = createdDeliveries[i];
      const subscriber = eligibleSubscribers[i];
      let success = true;
      let errorMessage: string | undefined;

      try {
        if (channel === "content" || channel === "in_app") {
          await storage.createNotification({
            userId: subscriber.id,
            category: config.category || "campaign",
            title: campaign.name,
            message: delivery.message || campaign.name,
            icon: config.icon || "Megaphone",
            metadata: { campaignId: campaign.id, type: campaign.type },
          });
        } else if (channel === "webhook" && config.webhookUrl) {
          const timeoutMs = ((config.timeout as number) || 10) * 1000;
          const resp = await fetch(config.webhookUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...parsedWebhookHeaders,
            },
            body: JSON.stringify({
              campaign: { id: campaign.id, name: campaign.name, type: campaign.type },
              subscriber: { id: subscriber.id, name: subscriber.name, email: subscriber.email },
              message: delivery.message,
              timestamp: new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!resp.ok) {
            success = false;
            errorMessage = `HTTP ${resp.status}: ${resp.statusText}`;
          }
        }
      } catch (e: any) {
        success = false;
        errorMessage = e?.message || "Delivery failed";
        console.error(`Delivery failed for subscriber ${subscriber.id}:`, e);
      }

      if (success) {
        deliveredCount++;
        await storage.updateCampaignDelivery(delivery.id, {
          status: "delivered",
          deliveredAt: new Date(),
        });
      } else {
        failedCount++;
        await storage.updateCampaignDelivery(delivery.id, {
          status: "failed",
          failedAt: new Date(),
          errorMessage,
        });
      }
    }

    await storage.updateCampaign(campaign.id, {
      status: "active",
      sentAt: new Date(),
      totalRecipients: createdDeliveries.length,
      deliveredCount,
      failedCount,
    } as any);

    res.json({
      success: true,
      totalRecipients: createdDeliveries.length,
      deliveredCount,
      failedCount,
    });
  } catch (error) {
    console.error("Error sending campaign:", error);
    res.status(500).json({ error: "Failed to send campaign" });
  }
});

campaignsRouter.get("/:id/deliveries", async (req, res) => {
  try {
    const { status, limit, offset } = req.query;
    const result = await storage.getCampaignDeliveries(req.params.id, {
      status: status as string,
      limit: limit ? parseInt(limit as string) : 50,
      offset: offset ? parseInt(offset as string) : 0,
    });
    res.json(result);
  } catch (error) {
    console.error("Error fetching campaign deliveries:", error);
    res.status(500).json({ error: "Failed to fetch deliveries" });
  }
});

campaignsRouter.get("/:id/analytics", async (req, res) => {
  try {
    const campaign = await storage.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });
    const analytics = await storage.getCampaignAnalytics(req.params.id);
    res.json({ campaign, ...analytics });
  } catch (error) {
    console.error("Error fetching campaign analytics:", error);
    res.status(500).json({ error: "Failed to fetch analytics" });
  }
});

campaignsRouter.post("/preview-message", async (req, res) => {
  try {
    const { template, channel, variables } = req.body;
    if (!template) return res.status(400).json({ error: "Template is required" });

    const sampleContext = {
      subscriber: { name: "John Doe", email: "john@example.com", id: "sub-001" },
      campaign: { name: "Sample Campaign", description: "A test campaign", type: "marketing", channel: channel || "sms" },
      promo: { code: "SAVE20", value: "20", type: "percentage_discount" },
      plan: { name: "Premium Plan", price: "49.99", data: "50" },
      ...variables,
    };

    const resolved = resolveTemplateVariables(template, sampleContext);
    const charCount = resolved.length;
    const smsSegments = Math.ceil(charCount / 160);

    res.json({ original: template, resolved, charCount, smsSegments, variables: Object.keys(sampleContext) });
  } catch (error) {
    console.error("Error previewing message:", error);
    res.status(500).json({ error: "Failed to preview message" });
  }
});

campaignsRouter.get("/campaign-templates", async (_req, res) => {
  try {
    const templates = await storage.getCampaignTemplatesList();
    res.json(templates);
  } catch (error) {
    console.error("Error fetching campaign templates:", error);
    res.status(500).json({ error: "Failed to fetch campaign templates" });
  }
});

campaignsRouter.get("/campaign-templates/:id", async (req, res) => {
  try {
    const template = await storage.getCampaignTemplate(req.params.id);
    if (!template) return res.status(404).json({ error: "Template not found" });
    res.json(template);
  } catch (error) {
    console.error("Error fetching campaign template:", error);
    res.status(500).json({ error: "Failed to fetch campaign template" });
  }
});

campaignsRouter.post("/ai-generate", async (req, res) => {
  try {
    const { description } = req.body;
    if (!description || typeof description !== "string" || description.trim().length < 5) {
      return res.status(400).json({ error: "Please provide a campaign description (at least 5 characters)" });
    }
    const raw = await generateCampaignFromDescription(description.trim());
    const draft = {
      name: typeof raw.name === "string" ? raw.name : "Untitled Campaign",
      description: typeof raw.description === "string" ? raw.description : "",
      type: (VALID_TYPES as readonly string[]).includes(raw.type) ? raw.type : "marketing",
      channel: (VALID_CHANNELS as readonly string[]).includes(raw.channel) ? raw.channel : "sms",
      content: typeof raw.content === "string" ? raw.content : "",
      targetAudience: typeof raw.targetAudience === "string" ? raw.targetAudience : "",
      suggestedSchedule: typeof raw.suggestedSchedule === "string" ? raw.suggestedSchedule : "",
      metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {},
    };
    res.json(draft);
  } catch (error) {
    console.error("Error generating campaign with AI:", error);
    res.status(500).json({ error: "Failed to generate campaign. Please try again." });
  }
});

campaignsRouter.get("/templates", async (_req, res) => {
  try {
    const templates = await storage.getCampaignTemplatesList();
    res.json(templates);
  } catch (error) {
    console.error("Error fetching campaign templates:", error);
    res.status(500).json({ error: "Failed to fetch campaign templates" });
  }
});

campaignsRouter.post("/seed-templates", async (_req, res) => {
  try {
    const templates: InsertCampaignTemplate[] = [
      { name: "Welcome Pack", description: "Initial onboarding sequence for new subscribers", channel: "email", type: "marketing", category: "onboarding", defaultContent: "Welcome to our network, {{subscriber.name}}!" },
      { name: "Low Balance Alert", description: "Notification for subscribers running low on data/credit", channel: "sms", type: "informational", category: "alerts", defaultContent: "Your balance is low. Top up now to stay connected!" },
      { name: "Data Usage Warning", description: "Alert at 80% and 100% data consumption thresholds", channel: "push", type: "informational", category: "alerts", defaultContent: "You have used 80% of your data allowance." },
      { name: "Promo: Weekend Special", description: "Time-limited offer for high-value data add-ons", channel: "sms", type: "marketing", category: "promo", defaultContent: "Get extra data this weekend with code {{promo.code}}!" },
      { name: "SIM Activation Guide", description: "Step-by-step walkthrough for new SIM card provisioning", channel: "in_app", type: "informational", category: "onboarding", defaultContent: "Follow these steps to activate your new SIM card." }
    ];

    for (const template of templates) {
      await db.insert(campaigns).values({
        name: template.name,
        description: template.description,
        channel: template.channel as any,
        type: template.type as any,
        content: template.defaultContent,
        status: "draft",
        metadata: { isTemplate: true }
      });
    }

    res.json({ message: "Campaign templates seeded successfully" });
  } catch (error) {
    console.error("Error seeding templates:", error);
    res.status(500).json({ error: "Failed to seed templates" });
  }
});

// Final CRUD endpoints (mounting points)
campaignsRouter.get("/:id", async (req, res) => {
  try {
    const campaign = await getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ message: "Campaign not found" });
    res.json(campaign);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.post("/", async (req, res) => {
  try {
    const data = campaignCreateSchema.parse(req.body);
    const userId = (req.user as any)?.id || "system";
    const campaign = await createCampaignLocal(data, userId);
    res.status(201).json(campaign);
  } catch (error: any) {
    if (error instanceof z.ZodError) return res.status(400).json({ errors: error.errors });
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.patch("/:id", async (req, res) => {
  try {
    const data = campaignUpdateSchema.parse(req.body);
    const updated = await updateCampaignRecord(req.params.id, data);
    if (!updated) return res.status(404).json({ message: "Campaign not found" });
    res.json(updated);
  } catch (error: any) {
    if (error instanceof z.ZodError) return res.status(400).json({ errors: error.errors });
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.post("/:id/transition", async (req, res) => {
  try {
    let decisionCtx;
    try { decisionCtx = beginDecision(req); }
    catch (e: any) {
      if (e instanceof DecisionRationaleError) return res.status(422).json({ error: e.message, details: e.details });
      throw e;
    }
    const { status } = req.body;
    const userId = (req.user as any)?.id || "system";
    const userName = (req.user as any)?.username || "Admin";
    const before = await storage.getCampaign(req.params.id).catch(() => null as any);
    const updated = await transitionCampaignStatus(req.params.id, status, userId, userName);
    if (!updated) return res.status(404).json({ message: "Campaign not found" });
    await decisionCtx.record({
      actionKind: "campaign.transition",
      targetKind: "campaign",
      targetId: req.params.id,
      targetLabel: (before as any)?.name || req.params.id,
      before: { status: (before as any)?.status },
      after: { status },
    });
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
});

campaignsRouter.get("/:id/audiences", async (req, res) => {
  try {
    const results = await getCampaignAudiences(req.params.id);
    res.json(results);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.post("/:id/audiences", async (req, res) => {
  try {
    const data = audienceSchema.parse(req.body);
    const saved = await saveCampaignAudience({ ...data, campaignId: req.params.id });
    res.json(saved);
  } catch (error: any) {
    if (error instanceof z.ZodError) return res.status(400).json({ errors: error.errors });
    res.status(500).json({ message: error.message });
  }
});

campaignsRouter.get("/:id/audit-logs", async (req, res) => {
  try {
    const logs = await getCampaignAuditLogs(req.params.id);
    res.json(logs);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

export default campaignsRouter;
