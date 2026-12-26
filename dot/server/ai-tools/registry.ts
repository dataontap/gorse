// Shared AI-assistant tool registry (Task #266).
//
// A single, role-gated catalog of "tools" both the Home AI Assistant
// (`/api/ai/chat`, Gemini) and the TaaS Help AI (`/api/help/ask-ai`,
// OpenAI Assistants) can invoke on demand.
//
// Contract per handler:
//   * Server re-checks `requiredRoles` before invoking — never trust the
//     model to respect the gate.
//   * Tools whose output may carry subscriber-identifying detail must
//     return masked content unless the caller has already CPNI-ack'd
//     a specific user via the existing two-stage flow (see find_user).
//   * Every invocation is recorded via `logUserActivity` with the tool
//     name, sanitised args, caller role, and a one-line result summary.

import type { Request } from "express";
import { API_ERROR_COUNT_SQL, API_SUCCESS_COUNT_SQL, API_REAL_ERROR_SQL } from "../api-outcome";
import crypto from "crypto";
import { sql, and, eq, gte, desc, count, isNotNull, inArray } from "drizzle-orm";
import { db } from "@shared/db";
import { storage } from "../storage";
import { getOpenApiSpec } from "../openapi-spec-provider";
import { searchCodex } from "../codex-storage";
import { CODEX_KINDS, type CodexKind } from "@shared/schema";
import {
  users,
  userActivityLogs,
  apiCallLogs,
  billingRuns,
  billingModels,
  wholesaleInvoices,
  wholesaleInvoiceLineItems,
  billingAnomalyFlags,
} from "@shared/schema";
import {
  getApiHealthMetrics,
  getNetworkAlerts,
  getNetworkAlertTrends,
  getNetworkAlertFatigueScores,
} from "../storage";
import {
  computeHealthScoreFromAlerts,
  computeThreatIntelligence,
  computeCapacityForecast,
} from "../network-intelligence-ingestion";
import {
  lookupUserFull,
  maskEmail,
  maskName,
  type AssistantRole,
} from "../ai-assistant-user-lookup";
import { logUserActivity } from "../middleware/activity-logger";
import { isBrandScopedRequest, resolveBrandAccess } from "../brand-workspace-access";

export type ToolRole = AssistantRole;

export interface ToolContext {
  req: Request;
  userId: string;
  role: ToolRole;
  // The latest user-authored message in this chat request. Used by the
  // central write-tool confirmation gate (Task #268) to detect an explicit
  // "yes" before proceeding with a previously-summarised write action.
  userMessage?: string;
}

export interface ToolResult {
  success: boolean;
  message: string;
  data?: any;
  // When set, the caller (UI) needs to display a CPNI ack affordance and
  // re-issue the tool call afterwards. Mirrors `find_user`.
  needsCpniAck?: boolean;
  notPermitted?: boolean;
  // When set, the tool is a write action that was intercepted before the
  // handler ran; the assistant must relay the summary to the user and only
  // re-invoke the tool after an explicit user confirmation (Task #268).
  needsConfirmation?: boolean;
}

export interface ToolParameterSchema {
  type: "string" | "number" | "integer" | "boolean" | "object" | "array";
  description: string;
  enum?: string[];
  required?: boolean;
}

export interface AssistantTool {
  name: string;
  description: string;
  requiredRoles: ToolRole[];
  parameters: Record<string, ToolParameterSchema>;
  handler: (args: any, ctx: ToolContext) => Promise<ToolResult>;
  // Task #268: write/destructive tools (create/update/delete) must be
  // intercepted by `executeTool` before the handler runs. The first call
  // returns a needsConfirmation summary; the handler is only invoked once
  // the user has explicitly confirmed in a subsequent chat turn.
  requiresConfirmation?: boolean;
  // Restrict a global tool to one of the two global chat entry points. Most
  // tools remain shared by Home + Help; sensitive action tools can opt into
  // Home only and are enforced both when catalogued and when executed.
  allowedSources?: ToolSource[];
  // Optional server-side normalization/authorization before a confirmation
  // is created. This prevents missing, ambiguous, or out-of-scope targets from
  // receiving a generic confirmation card and keeps canonical args in session.
  prepareConfirmation?: (
    args: any,
    ctx: ToolContext,
  ) => Promise<
    | { ready: true; args: any; confirmationSummary?: string }
    | { ready: false; result: ToolResult }
  >;
  // Task #505/#508: surface scoping. Tools with a non-global `surface` belong
  // ONLY to that page-scoped agent and are never offered to (or executable
  // from) the global home/help assistants — nor any other scoped agent. Tools
  // without a surface are "global" and are excluded from every scoped agent.
  // `getAvailableTools`/`executeTool`/`executePendingConfirmation` enforce this
  // in both directions so no toolset ever leaks into another.
  surface?:
    | "bi"
    | "mop"
    | "support"
    | "roe"
    | "network360"
    | "brand_onboarding"
    | "me_network360"
    | "harness"
    | "lithelp";
}

export type ToolSurface =
  | "global"
  | "bi"
  | "mop"
  | "support"
  | "roe"
  | "network360"
  | "brand_onboarding"
  | "me_network360"
  | "harness"
  | "lithelp";

function toolSurface(t: AssistantTool): ToolSurface {
  return t.surface ?? "global";
}

// ---------------------------------------------------------------------------
// AI Harness (Task #635) — org-wide agent workspace surface.
//
// The harness is deliberately NOT a normal isolated surface: it is the
// org-wide index agent, so it may reach a curated allowlist of READ tools
// from other surfaces plus a small set of confirmation-gated writes. Three
// rules, enforced here (never just in the prompt):
//   1. Hard denials — destructive/line-affecting tools are NEVER callable
//      from the harness, in every security posture.
//   2. Cross-surface access is allowlist-only (HARNESS_SHARED_TOOLS).
//      CPNI-sensitive subscriber lookups and the subscriber-self surface
//      (me_network360) are excluded entirely.
//   3. The org security posture (see server/harness-settings.ts) can force
//      confirmation on EVERY harness tool call ("strict").
// ---------------------------------------------------------------------------

// Destructive operations that are denied on the harness in every posture.
export const HARNESS_HARD_DENIED_TOOLS: ReadonlySet<string> = new Set([
  "delete_plan",
  "delete_brand",
  "suspend_service",
  "deactivate_service",
  "reactivate_line",
  "sim_swap",
  "change_number",
  "submit_port_in",
  "update_subscriber_profile",
  "send_sms",
  "resend_esim",
  "trigger_billing_run",
  "approve_invoice",
  "top_up_subscriber_global_payg",
]);

// Cross-surface tools the harness may reach. Reads are unconditional for the
// caller's role; writes listed here all carry requiresConfirmation and go
// through the standard pending-confirmation flow.
export const HARNESS_SHARED_TOOLS: ReadonlySet<string> = new Set([
  // Global org-wide reads
  "list_brands",
  "list_plans",
  "list_organizations",
  "codex_search",
  "get_network_health",
  "list_active_alerts",
  "get_api_health",
  "get_capacity_threats",
  "top_platform_users",
  "top_api_consumers",
  "top_api_error_users",
  "user_activity_summary",
  "top_endpoints",
  "list_billing_runs",
  "get_wholesale_invoice",
  "list_held_invoices",
  "summarize_anomalies",
  "explain_billing_spec",
  "simulate_billing_run",
  // BI reads
  "list_bi_catalog",
  "get_subscriber_revenue_metrics",
  "list_subscriber_revenue_reports",
  // MOP reads
  "list_maintenance_operations",
  "get_maintenance_operation",
  "list_retrospectives",
  // Support reads
  "list_support_tickets",
  "get_support_ticket",
  "get_support_queue_summary",
  // RoE reads
  "list_ethos_instructions",
  "describe_role_model",
  // Network reads (no subscriber CPNI lookups)
  "network_observability_summary",
  // Brand onboarding reads
  "onboarding_list_organizations",
  "onboarding_list_brands",
  "onboarding_status",
  "search_api_docs",
  // Confirmation-gated writes (all carry requiresConfirmation)
  "create_brand",
  "create_plan",
  "create_organization",
  "update_plan_status",
  "update_brand",
  "create_retrospective",
  "create_semantic_layer",
  "create_dashboard_entry",
]);

// Central surface-membership rule. For every surface except the harness this
// is strict equality (the original Task #505/#508 isolation). The harness
// additionally reaches its curated cross-surface allowlist, minus hard
// denials.
export function isToolAllowedOnSurface(t: AssistantTool, surface: ToolSurface): boolean {
  if (surface === "harness") {
    if (HARNESS_HARD_DENIED_TOOLS.has(t.name)) return false;
    return toolSurface(t) === "harness" || HARNESS_SHARED_TOOLS.has(t.name);
  }
  return toolSurface(t) === surface;
}

// Task #508: the chat surface that invoked a tool. Each page-scoped agent
// passes its own source; the map resolves it to the ToolSurface used for
// isolation. Anything not listed here is treated as a global assistant.
export type ToolSource =
  | "home-assistant"
  | "help-center"
  | "bi-agent"
  | "mop-agent"
  | "support-agent"
  | "roe-agent"
  | "network360-agent"
  | "brand-onboarding-agent"
  | "me-network360-agent"
  | "harness-agent"
  | "lithelp-agent";

const SOURCE_TO_SURFACE: Record<ToolSource, ToolSurface> = {
  "home-assistant": "global",
  "help-center": "global",
  "bi-agent": "bi",
  "mop-agent": "mop",
  "support-agent": "support",
  "roe-agent": "roe",
  "network360-agent": "network360",
  "brand-onboarding-agent": "brand_onboarding",
  "me-network360-agent": "me_network360",
  "harness-agent": "harness",
  "lithelp-agent": "lithelp",
};

// ---------------------------------------------------------------------------
// Helper: clamp window
// ---------------------------------------------------------------------------

const WINDOW_HOURS: Record<string, number> = {
  "1h": 1,
  "24h": 24,
  "7d": 24 * 7,
  "30d": 24 * 30,
};

function windowToHours(w: unknown, fallback = 24): number {
  if (typeof w === "string" && WINDOW_HOURS[w] !== undefined) return WINDOW_HOURS[w];
  if (typeof w === "number" && w > 0 && w <= 24 * 90) return Math.floor(w);
  return fallback;
}

function maskedUserDisplay(u: {
  email: string | null;
  name: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): { emailMasked: string; nameMasked: string } {
  return {
    emailMasked: maskEmail(u.email),
    nameMasked: maskName(u.firstName, u.lastName, u.name),
  };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const TOOLS: AssistantTool[] = [
  // ---------------------- Existing platform actions ------------------------
  {
    name: "create_brand",
    description:
      "Create a new brand/MVNO on the platform. Use when the user explicitly asks to create, add, or set up a new brand. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      name: { type: "string", description: "Brand name", required: true },
      description: { type: "string", description: "Brand description" },
      primaryColor: { type: "string", description: "Primary hex color (#RRGGBB)" },
      secondaryColor: { type: "string", description: "Secondary hex color (#RRGGBB)" },
      networkDisplayName: { type: "string", description: "Network display name (max 15 chars)" },
      esimAllowance: { type: "number", description: "eSIMs allowed (0–100)" },
    },
    handler: async (params) => {
      if (!params?.name || typeof params.name !== "string" || params.name.trim().length === 0)
        return { success: false, message: "Brand name is required." };
      if (params.name.length > 100)
        return { success: false, message: "Brand name too long (max 100 chars)." };
      if (params.primaryColor && !/^#[0-9A-Fa-f]{6}$/.test(params.primaryColor))
        return { success: false, message: "Primary color must be a hex like #FF5500." };
      if (params.secondaryColor && !/^#[0-9A-Fa-f]{6}$/.test(params.secondaryColor))
        return { success: false, message: "Secondary color must be a hex code." };
      if (params.networkDisplayName && params.networkDisplayName.length > 15)
        return { success: false, message: "Network display name max 15 chars." };
      if (
        params.esimAllowance !== undefined &&
        (typeof params.esimAllowance !== "number" ||
          params.esimAllowance < 0 ||
          params.esimAllowance > 100)
      )
        return { success: false, message: "eSIM allowance must be 0–100." };
      const orgs = await storage.getOrganizations();
      if (orgs.length === 0)
        return {
          success: false,
          message: "No organization exists. Please create one before adding a brand.",
        };
      const existing = await storage.getBrands();
      if (existing.some((b) => b.name.toLowerCase() === params.name.trim().toLowerCase()))
        return { success: false, message: `A brand named "${params.name}" already exists.` };
      const brand = await storage.createBrand({
        name: params.name.trim(),
        description: params.description || null,
        organizationId: orgs[0].id,
        primaryColor: params.primaryColor || null,
        secondaryColor: params.secondaryColor || null,
        networkDisplayName: params.networkDisplayName || null,
        esimAllowance: params.esimAllowance || 0,
        status: "active",
      });
      return {
        success: true,
        message: `Brand "${brand.name}" created.`,
        data: { id: brand.id, name: brand.name, status: brand.status },
      };
    },
  },

  {
    name: "create_plan",
    description:
      "Create a new telecom plan. Use when the user explicitly asks to create or add a plan with specific parameters. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin", "user", "tester"],
    requiresConfirmation: true,
    parameters: {
      name: { type: "string", description: "Plan name", required: true },
      description: { type: "string", description: "Plan description" },
      eligibility: { type: "string", description: "Individual | Pooled | Shared (default Individual)" },
      planClass: { type: "string", description: "Base | Booster (default Base)" },
      recurrence: { type: "string", description: "OneTime | Subscription (default Subscription)" },
      duration: { type: "string", description: "CalendarMonth | 30Days | 7Days | Custom" },
      generalDataAmount: { type: "string", description: "Data amount (e.g. '10' for 10GB)" },
      generalDataUnit: { type: "string", description: "GB | MB | TB (default GB)" },
      voiceType: { type: "string", description: "NoVoice | Custom | Unlimited" },
      voiceMinutes: { type: "string", description: "Voice minutes if Custom" },
      smsType: { type: "string", description: "NoSMS | Custom | Unlimited" },
      smsCount: { type: "string", description: "SMS count if Custom" },
      price: { type: "string", description: "Plan price (e.g. '29.99')" },
      currency: { type: "string", description: "USD | CAD | MXN | EUR (default USD)" },
      country: { type: "string", description: "Country code (default US)" },
      enableRoaming: { type: "boolean", description: "Enable roaming" },
      enableHotspot: { type: "boolean", description: "Enable hotspot" },
    },
    handler: async (params, ctx) => {
      if (!params?.name || typeof params.name !== "string" || params.name.trim().length === 0)
        return { success: false, message: "Plan name is required." };
      if (params.name.length > 200) return { success: false, message: "Plan name too long." };
      const validEligibility = ["Individual", "Pooled", "Shared"];
      const validPlanClass = ["Base", "Booster"];
      const validRecurrence = ["OneTime", "Subscription"];
      const validDuration = ["CalendarMonth", "30Days", "7Days", "Custom"];
      const validVoiceType = ["NoVoice", "Custom", "Unlimited"];
      const validSmsType = ["NoSMS", "Custom", "Unlimited"];
      const validCurrency = ["USD", "CAD", "MXN", "EUR"];
      const eligibility = validEligibility.includes(params.eligibility) ? params.eligibility : "Individual";
      const planClass = validPlanClass.includes(params.planClass) ? params.planClass : "Base";
      const recurrence = validRecurrence.includes(params.recurrence) ? params.recurrence : "Subscription";
      const duration = validDuration.includes(params.duration) ? params.duration : "CalendarMonth";
      const voiceType = validVoiceType.includes(params.voiceType) ? params.voiceType : "Unlimited";
      const smsType = validSmsType.includes(params.smsType) ? params.smsType : "Unlimited";
      const currency = validCurrency.includes(params.currency) ? params.currency : "USD";
      if (params.price && isNaN(parseFloat(params.price)))
        return { success: false, message: "Price must be numeric." };
      if (params.generalDataAmount && isNaN(parseFloat(params.generalDataAmount)))
        return { success: false, message: "Data amount must be numeric." };
      const country = params.country || "US";
      // Every plan needs a service profile (NOT NULL). The AI tool doesn't ask
      // the user to pick one, so choose a sensible default: prefer an active
      // profile whose country matches the plan, otherwise fall back to any
      // active profile. Without this the insert fails the not-null constraint.
      const activeProfiles = await storage.getActiveServiceProfiles();
      if (!activeProfiles.length)
        return {
          success: false,
          message:
            "No active service profiles exist yet, so a plan can't be created. Ask an Owner to set up a service profile first.",
        };
      const countryToProfile: Record<string, string> = {
        US: "USA",
        USA: "USA",
        MX: "Mexico",
        MXN: "Mexico",
        MEX: "Mexico",
        MEXICO: "Mexico",
      };
      const wantCountry = countryToProfile[String(country).toUpperCase()];
      const inCountry = wantCountry
        ? activeProfiles.filter((p) => p.country === wantCountry)
        : [];
      // Prefer the general-purpose consumer profile for the country, then any
      // profile in that country, then any active profile at all.
      const serviceProfile =
        inCountry.find((p) => /consumer mobile/i.test(p.name)) ||
        inCountry[0] ||
        activeProfiles[0];
      const planData: any = {
        name: params.name.trim(),
        description: params.description || `${params.name.trim()} plan`,
        eligibility,
        planClass,
        recurrence,
        duration,
        country,
        serviceProfileId: serviceProfile.id,
        generalDataAmount: params.generalDataAmount || null,
        generalDataUnit: params.generalDataUnit || "GB",
        voiceType,
        voiceMinutes: params.voiceMinutes || null,
        smsType,
        smsCount: params.smsCount || null,
        price: params.price || "0",
        currency,
        enableRoaming: params.enableRoaming === true,
        enableHotspot: params.enableHotspot === true,
        status: "draft",
      };
      const plan = await storage.createPlan(planData, ctx.userId);
      return {
        success: true,
        message: `Plan "${plan.name}" created (draft).`,
        data: {
          id: plan.id,
          name: plan.name,
          status: plan.status,
          price: plan.price,
          currency: plan.currency,
          dataAmount: plan.generalDataAmount,
          dataUnit: plan.generalDataUnit,
        },
      };
    },
  },

  {
    name: "list_brands",
    description: "List all brands on the platform.",
    requiredRoles: ["owner", "admin"],
    parameters: {},
    handler: async () => {
      const brands = await storage.getBrands();
      return {
        success: true,
        message: `Found ${brands.length} brand(s).`,
        data: brands.map((b) => ({
          id: b.id,
          name: b.name,
          status: b.status,
          primaryColor: b.primaryColor,
          networkDisplayName: b.networkDisplayName,
          esimAllowance: b.esimAllowance,
        })),
      };
    },
  },

  {
    name: "list_plans",
    description: "List telecom plans on the platform (admin/owner: all; user: own).",
    requiredRoles: ["owner", "admin", "user", "tester"],
    parameters: {},
    handler: async (_params, ctx) => {
      const plans =
        ctx.role === "owner" || ctx.role === "admin"
          ? await storage.getAllPlans()
          : await storage.getAllPlans(ctx.userId);
      return {
        success: true,
        message: `Found ${plans.length} plan(s).`,
        data: plans.map((p: any) => ({
          id: p.id,
          name: p.name,
          status: p.status,
          price: p.price,
          currency: p.currency,
          country: p.country,
        })),
      };
    },
  },

  {
    name: "list_organizations",
    description: "List all organizations on the platform.",
    requiredRoles: ["owner"],
    parameters: {},
    handler: async () => {
      const orgs = await storage.getOrganizations();
      return {
        success: true,
        message: `Found ${orgs.length} organization(s).`,
        data: orgs.map((o: any) => ({ id: o.id, name: o.name })),
      };
    },
  },

  {
    name: "create_organization",
    description:
      "Create a new organization. Use when the user explicitly asks to create, add, or set up an organization. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner"],
    requiresConfirmation: true,
    parameters: {
      name: { type: "string", description: "Organization name", required: true },
    },
    handler: async (params) => {
      if (!params?.name || typeof params.name !== "string" || params.name.trim().length === 0)
        return { success: false, message: "Organization name is required." };
      if (params.name.length > 200)
        return { success: false, message: "Organization name too long." };
      const existing = await storage.getOrganizations();
      if (existing.some((o: any) => (o.name || "").toLowerCase() === params.name.trim().toLowerCase()))
        return { success: false, message: `An organization named "${params.name}" already exists.` };
      const org = await storage.createOrganization({ name: params.name.trim() } as any);
      return {
        success: true,
        message: `Organization "${org.name}" created.`,
        data: { id: org.id, name: org.name },
      };
    },
  },

  {
    name: "update_plan_status",
    description:
      "Update a plan's status by name. Allowed status: draft | active | archived. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      planName: { type: "string", description: "Plan name to match (exact or contains)", required: true },
      status: { type: "string", description: "draft | active | archived", required: true },
    },
    handler: async (params) => {
      if (!params?.planName) return { success: false, message: "Plan name is required." };
      if (!params?.status || !["draft", "active", "archived"].includes(params.status))
        return { success: false, message: "status must be one of draft|active|archived." };
      const all = await storage.getAllPlans();
      const matches = all.filter((p: any) =>
        p.name.toLowerCase().includes(String(params.planName).toLowerCase()),
      );
      if (matches.length === 0)
        return { success: false, message: `No plan matched "${params.planName}".` };
      if (matches.length > 1)
        return {
          success: false,
          message: `Multiple plans matched "${params.planName}": ${matches.map((p: any) => p.name).join(", ")}. Be more specific.`,
        };
      const updated = await storage.updatePlan(matches[0].id, { status: params.status });
      return {
        success: true,
        message: `Plan "${updated.name}" status updated to "${updated.status}".`,
        data: { id: updated.id, name: updated.name, status: updated.status },
      };
    },
  },

  {
    name: "delete_plan",
    description:
      "Delete a plan by exact name. DESTRUCTIVE write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      planName: { type: "string", description: "Exact plan name", required: true },
    },
    handler: async (params) => {
      if (!params?.planName) return { success: false, message: "Plan name is required." };
      const all = await storage.getAllPlans();
      const matches = all.filter(
        (p: any) => p.name.toLowerCase() === String(params.planName).toLowerCase(),
      );
      if (matches.length === 0)
        return { success: false, message: `No plan matched "${params.planName}" exactly.` };
      if (matches.length > 1)
        return { success: false, message: `Multiple plans share that name — refusing to delete.` };
      await storage.deletePlan(matches[0].id);
      return {
        success: true,
        message: `Plan "${matches[0].name}" deleted.`,
        data: { id: matches[0].id, name: matches[0].name },
      };
    },
  },

  {
    name: "update_brand",
    description:
      "Update a brand by name. Updatable: status, primaryColor, networkDisplayName. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      brandName: { type: "string", description: "Brand name to match (exact or contains)", required: true },
      status: { type: "string", description: "active | inactive" },
      primaryColor: { type: "string", description: "Primary hex color (#RRGGBB)" },
      networkDisplayName: { type: "string", description: "Network display name (max 15 chars)" },
    },
    handler: async (params) => {
      if (!params?.brandName) return { success: false, message: "Brand name is required." };
      const all = await storage.getBrands();
      const matches = all.filter((b: any) =>
        b.name.toLowerCase().includes(String(params.brandName).toLowerCase()),
      );
      if (matches.length === 0)
        return { success: false, message: `No brand matched "${params.brandName}".` };
      if (matches.length > 1)
        return {
          success: false,
          message: `Multiple brands matched "${params.brandName}": ${matches.map((b: any) => b.name).join(", ")}. Be more specific.`,
        };
      const patch: any = {};
      if (params.status && ["active", "inactive"].includes(params.status)) patch.status = params.status;
      if (params.primaryColor) {
        if (!/^#[0-9A-Fa-f]{6}$/.test(params.primaryColor))
          return { success: false, message: "primaryColor must be #RRGGBB." };
        patch.primaryColor = params.primaryColor;
      }
      if (params.networkDisplayName !== undefined) {
        if (String(params.networkDisplayName).length > 15)
          return { success: false, message: "networkDisplayName max 15 chars." };
        patch.networkDisplayName = String(params.networkDisplayName);
      }
      if (Object.keys(patch).length === 0)
        return { success: false, message: "No update fields provided." };
      const updated = await storage.updateBrand(matches[0].id, patch);
      return {
        success: true,
        message: `Brand "${updated.name}" updated.`,
        data: { id: updated.id, name: updated.name, status: updated.status },
      };
    },
  },

  {
    name: "delete_brand",
    description:
      "Delete a brand by exact name. DESTRUCTIVE write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner"],
    requiresConfirmation: true,
    parameters: {
      brandName: { type: "string", description: "Exact brand name", required: true },
    },
    handler: async (params) => {
      if (!params?.brandName) return { success: false, message: "Brand name is required." };
      const all = await storage.getBrands();
      const matches = all.filter(
        (b: any) => b.name.toLowerCase() === String(params.brandName).toLowerCase(),
      );
      if (matches.length === 0)
        return { success: false, message: `No brand matched "${params.brandName}" exactly.` };
      if (matches.length > 1)
        return { success: false, message: `Multiple brands share that name — refusing to delete.` };
      await storage.deleteBrand(matches[0].id);
      return {
        success: true,
        message: `Brand "${matches[0].name}" deleted.`,
        data: { id: matches[0].id, name: matches[0].name },
      };
    },
  },

  {
    name: "find_user",
    description:
      "Look up a real platform user (subscriber/admin/agent) by email, name, phone, or Dot user ID. Two-stage CPNI flow: stage 1 returns masked acknowledgement; stage 2 (full) returns role-tiered details only after the caller has acknowledged CPNI for the matched user via the Reveal button.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {
      query: { type: "string", description: "Email, partial name, phone digits, or full Dot user ID", required: true },
    },
    handler: async (params, ctx) => {
      const query = typeof params?.query === "string" ? params.query.trim() : "";
      if (!query || query.length < 2)
        return { success: false, message: "Provide a name, email, phone, or user ID (>= 2 chars)." };
      const lookup = await lookupUserFull(ctx.req, query, ctx.role);
      if (lookup.revealLevel === "refused")
        return {
          success: false,
          notPermitted: true,
          message: lookup.refusalReason || "Lookup not permitted for your role.",
          data: lookup,
        };
      if (lookup.totalMatches === 0)
        return {
          success: true,
          message: `No platform users matched "${query}".`,
          data: lookup,
        };
      const stageNote =
        lookup.revealLevel === "masked"
          ? `Found ${lookup.totalMatches} match(es) for "${query}". Details masked. Use Reveal Full Details to acknowledge CPNI.`
          : `Found ${lookup.totalMatches} match(es) for "${query}" (CPNI acknowledged, full details).`;
      return {
        success: true,
        message: stageNote,
        data: lookup,
        needsCpniAck: lookup.revealLevel === "masked",
      };
    },
  },

  {
    name: "top_up_subscriber_global_payg",
    description:
      "Owner-only Home action: request one additional 10 GB Global PAYG allotment with a simulated test payment for exactly one subscriber with an eligible active line. No money is collected; carrier delivery still requires positive confirmation. Identify the subscriber by an in-app /admin/users/... profile link, exact email, or exact full name. Never guess or choose among multiple matches; if the target is missing or ambiguous, ask the Owner to provide the profile link or exact email. Requires explicit confirmation naming the subscriber and the 1 GB add-on before submission.",
    requiredRoles: ["owner"],
    allowedSources: ["home-assistant"],
    requiresConfirmation: true,
    parameters: {
      target: {
        type: "string",
        description:
          "Exactly one subscriber reference from the conversation: their in-app user-profile link, exact email, or exact full name.",
        required: true,
      },
    },
    prepareConfirmation: async (args, ctx) => {
      const { prepareOwnerHomeTopUp } = await import("../owner-home-topup");
      return prepareOwnerHomeTopUp(args, ctx);
    },
    handler: async (args, ctx) => {
      const { executeOwnerHomeTopUp } = await import("../owner-home-topup");
      return executeOwnerHomeTopUp(args, ctx);
    },
  },

  // ---------------------- End-user-support OXIO actions (Task #361) --------
  // All of these resolve the subscriber by email and delegate to the single
  // source of truth in ../oxio-agent-actions, which calls the real OXIO API
  // and records an agent_action_events row. Destructive ones set
  // requiresConfirmation so the chat confirmation gate (Task #268) applies.
  {
    name: "resend_esim",
    description:
      "Re-fetch a subscriber's eSIM activation (LPA) from Dot and regenerate the QR/download. Identify the subscriber by email. Real Dot call; records an agent action event.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.resendEsim(user, { userId: ctx.userId, req: ctx.req });
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "suspend_service",
    description:
      "Suspend (pause) a subscriber's Dot line. Identify by email. Real Dot status change (PAUSED); records an agent action event. Destructive — requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.changeServiceStatus(user, "service.suspend", { userId: ctx.userId, req: ctx.req });
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "deactivate_service",
    description:
      "Deactivate a subscriber's Dot line. Identify by email. Real Dot status change (DEACTIVATED); records an agent action event. Destructive — requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.changeServiceStatus(user, "service.deactivate", { userId: ctx.userId, req: ctx.req });
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "reactivate_line",
    description:
      "Reactivate a suspended/expired Dot line. Identify by email. Real Dot status change (ACTIVATED); records an agent action event.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.changeServiceStatus(user, "line.reactivate", { userId: ctx.userId, req: ctx.req });
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "sim_swap",
    description:
      "Swap the SIM on a subscriber's Dot line. Identify by email. newSimType PHYSICAL requires newIccid. Real Dot call; records an agent action event. Destructive — requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
      newSimType: { type: "string", description: "New SIM type", enum: ["PHYSICAL", "EMBEDDED"], required: true },
      newIccid: { type: "string", description: "New ICCID (required for PHYSICAL)" },
      imei: { type: "string", description: "Device IMEI (optional)" },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.simSwap(
        user,
        {
          newSimType: params?.newSimType === "PHYSICAL" ? "PHYSICAL" : "EMBEDDED",
          newIccid: params?.newIccid ? String(params.newIccid) : undefined,
          imei: params?.imei ? String(params.imei) : undefined,
        },
        { userId: ctx.userId, req: ctx.req },
      );
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "change_number",
    description:
      "Assign a new Dot-issued number to a subscriber's line (no other carrier involved). Identify by email; provide an exact phoneNumber (+1XXXXXXXXXX) OR a 3-digit preferredAreaCode. PROD-773: may be staging-limited — the real Dot outcome is surfaced. Destructive — requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
      phoneNumber: { type: "string", description: "Exact new number, E.164 (+1XXXXXXXXXX)" },
      preferredAreaCode: { type: "string", description: "3-digit area code to let Dot pick a number" },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.numberChange(
        user,
        {
          phoneNumber: params?.phoneNumber ? String(params.phoneNumber) : undefined,
          preferredAreaCode: params?.preferredAreaCode ? String(params.preferredAreaCode) : undefined,
        },
        { userId: ctx.userId, req: ctx.req },
      );
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "submit_port_in",
    description:
      "Submit a port-in to bring a subscriber's existing number from another carrier onto their line. Identify by email; needs the phoneNumber to port and the losing carrier PIN (accountNumber for US). Porting is asynchronous — the real PORTING_* status is surfaced, never assumed complete. Destructive — requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
      phoneNumber: { type: "string", description: "Number to port in, E.164", required: true },
      pin: { type: "string", description: "Losing-carrier transfer PIN", required: true },
      accountNumber: { type: "string", description: "Losing-carrier account number (US)" },
      idempotencyKey: { type: "string", description: "A new unique attempt key when retrying a terminally failed port" },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.portIn(
        user,
        {
          phoneNumber: String(params?.phoneNumber || ""),
          pin: String(params?.pin || ""),
          accountNumber: params?.accountNumber ? String(params.accountNumber) : undefined,
          attemptReference: params?.idempotencyKey
            ? String(params.idempotencyKey)
            : undefined,
          allowTerminalRetry: Boolean(params?.idempotencyKey),
        },
        { userId: ctx.userId, req: ctx.req },
      );
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "update_subscriber_profile",
    description:
      "Update a subscriber's Dot end-user profile (name, email, contact phone, address). Identify by email. Real Dot call; records an agent action event. Requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email (to identify the user)", required: true },
      firstName: { type: "string", description: "New first name" },
      lastName: { type: "string", description: "New last name" },
      newEmail: { type: "string", description: "New email address" },
      contactPhoneNumber: { type: "string", description: "Contact phone number" },
      address1: { type: "string", description: "Street address" },
      city: { type: "string", description: "City" },
      state: { type: "string", description: "State" },
      postalCode: { type: "string", description: "Postal code" },
      country: { type: "string", description: "Country" },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.updateSubscriberProfile(
        user,
        {
          firstName: params?.firstName ? String(params.firstName) : undefined,
          lastName: params?.lastName ? String(params.lastName) : undefined,
          email: params?.newEmail ? String(params.newEmail) : undefined,
          contactPhoneNumber: params?.contactPhoneNumber ? String(params.contactPhoneNumber) : undefined,
          address1: params?.address1 ? String(params.address1) : undefined,
          city: params?.city ? String(params.city) : undefined,
          state: params?.state ? String(params.state) : undefined,
          postalCode: params?.postalCode ? String(params.postalCode) : undefined,
          country: params?.country ? String(params.country) : undefined,
        },
        { userId: ctx.userId, req: ctx.req },
      );
      return { success: r.success, message: r.message, data: r.data };
    },
  },
  {
    name: "send_sms",
    description:
      "Send an SMS notification to a subscriber via Dot (SMS only — Dot has NO email channel). Identify by email; body 1–500 chars. Real Dot call; records an agent action event. Requires confirmation.",
    requiredRoles: ["agent", "admin", "owner"],
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "Subscriber email", required: true },
      body: { type: "string", description: "SMS body (1–500 chars)", required: true },
      category: { type: "string", description: "Message category", enum: ["SYSTEM", "PROMOTIONAL"] },
    },
    handler: async (params, ctx) => {
      const mod = await import("../oxio-agent-actions");
      const user = await mod.resolveTargetUser(String(params?.email || ""));
      if (!user) return { success: false, message: `No subscriber found for "${params?.email ?? ""}".` };
      const r = await mod.sendSms(
        user,
        {
          body: String(params?.body || ""),
          category: params?.category === "PROMOTIONAL" ? "PROMOTIONAL" : "SYSTEM",
        },
        { userId: ctx.userId, req: ctx.req },
      );
      return { success: r.success, message: r.message, data: r.data };
    },
  },

  {
    name: "codex_search",
    description:
      "Search the Developer Codex (platform pattern catalog: components, schema tables, API routes, MCP tools, integrations, env vars). Use BEFORE suggesting any new component/table/route to confirm whether something exists.",
    requiredRoles: ["owner", "admin"],
    parameters: {
      query: { type: "string", description: "Search term", required: true },
      kind: {
        type: "string",
        description: "Optional filter: component | schema | api | mcp | integration | env",
      },
      limit: { type: "integer", description: "Max results (1–25, default 10)" },
    },
    handler: async (params) => {
      const query = typeof params?.query === "string" ? params.query.trim() : "";
      if (!query) return { success: false, message: "A search query is required." };
      const kind =
        typeof params.kind === "string" && CODEX_KINDS.includes(params.kind as CodexKind)
          ? (params.kind as CodexKind)
          : undefined;
      const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 25);
      const matches = await searchCodex(query, kind, limit);
      return {
        success: true,
        message:
          matches.length === 0
            ? `No codex entries for "${query}"${kind ? ` in ${kind}` : ""}.`
            : `Found ${matches.length} codex match(es) for "${query}"${kind ? ` in ${kind}` : ""}.`,
        data: matches.map((m) => ({
          kind: m.kind,
          name: m.name,
          path: m.path,
          payload: m.payload,
        })),
      };
    },
  },

  // ---------------------- WNOC read tools ---------------------------------
  {
    name: "get_network_health",
    description:
      "Get the current WNOC network health score (overall 0–100, per-factor breakdown, 7-day historical trend, and API health if available). Use for 'how is the network', 'network health', 'system status'.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {},
    handler: async () => {
      const alerts = await getNetworkAlerts({ limit: 200, excludeDemo: true });
      let apiHealthData: any = null;
      try {
        apiHealthData = await getApiHealthMetrics(24);
      } catch {}
      const health = computeHealthScoreFromAlerts(alerts, apiHealthData);
      return {
        success: true,
        message: `Network health: ${health.overall}/100 (${health.trend}).`,
        data: health,
      };
    },
  },

  {
    name: "list_active_alerts",
    description:
      "List currently active WNOC network alerts. Optionally filter by severity (critical|warning|info). Use for 'show active alerts', 'what's broken', 'any critical incidents'.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {
      severity: { type: "string", description: "Optional: critical | warning | info" },
      limit: { type: "integer", description: "Max alerts to return (1–50, default 10)" },
    },
    handler: async (params) => {
      const severity =
        typeof params?.severity === "string" &&
        ["critical", "warning", "info"].includes(params.severity)
          ? params.severity
          : undefined;
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const alerts = await getNetworkAlerts({
        status: "active",
        severity,
        limit,
        excludeDemo: true,
      });
      const summary = alerts.map((a) => ({
        id: a.id,
        title: a.title,
        severity: a.severity,
        type: a.type,
        region: a.region,
        sourceChannel: a.sourceChannel,
        noveltyScore: a.noveltyScore,
        recurrenceCount: a.recurrenceCount,
        description: a.description,
        recommendation: a.recommendation,
        firstSeenAt: a.firstSeenAt,
      }));
      let trends: any[] = [];
      try {
        trends = await getNetworkAlertTrends(7);
      } catch {}
      let fatigue: any[] = [];
      try {
        fatigue = await getNetworkAlertFatigueScores();
      } catch {}
      return {
        success: true,
        message: `Found ${alerts.length} active alert(s)${severity ? ` at severity ${severity}` : ""}.`,
        data: { alerts: summary, trends7d: trends, fatigue },
      };
    },
  },

  {
    name: "get_api_health",
    description:
      "Get aggregated platform API health (total calls, success rate, error count, avg latency) for a window. Use for 'API health', 'platform stability', 'recent errors'.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 24h)" },
    },
    handler: async (params) => {
      const hours = windowToHours(params?.window, 24);
      const metrics: any = await getApiHealthMetrics(hours);
      const total = Number(metrics?.totalCalls || 0);
      const success = Number(metrics?.successCalls || 0);
      const errors = Number(metrics?.errorCalls || 0);
      const successRate = total > 0 ? Math.round((success / total) * 10000) / 100 : null;
      return {
        success: true,
        message: `API health (${hours}h): ${total} calls, ${successRate ?? "n/a"}% success, ${errors} errors.`,
        data: {
          windowHours: hours,
          totalCalls: total,
          successCalls: success,
          errorCalls: errors,
          successRate,
          avgDurationMs: metrics?.avgDuration ? Math.round(Number(metrics.avgDuration)) : null,
          maxDurationMs: metrics?.maxDuration ? Math.round(Number(metrics.maxDuration)) : null,
        },
      };
    },
  },

  {
    name: "get_capacity_threats",
    description:
      "Get capacity utilization forecast per region and current threat intelligence summary (active threats, threat level, recent mitigations). Use for 'capacity status', 'security threats', 'are we under attack'.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {},
    handler: async () => {
      const alerts = await getNetworkAlerts({ limit: 200, excludeDemo: true });
      const capacity = computeCapacityForecast(alerts);
      const threats = computeThreatIntelligence(alerts);
      return {
        success: true,
        message: `Capacity & threat snapshot: ${capacity.regions?.length || 0} regions tracked, ${threats.activeThreats} active threat(s) (${threats.threatLevel}).`,
        data: { capacity, threats },
      };
    },
  },

  // ---------------------- User-activity / API-usage tools ------------------
  {
    name: "top_platform_users",
    description:
      "List the most active platform users (by user_activity_logs event count) in a window. Returns masked emails+names. Use for 'who is the biggest user', 'top users last 30 days'.",
    requiredRoles: ["admin", "owner"],
    parameters: {
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 30d)" },
      limit: { type: "integer", description: "Top N (1–50, default 10)" },
    },
    handler: async (params) => {
      const hours = windowToHours(params?.window, 24 * 30);
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const rows = await db
        .select({
          userId: userActivityLogs.userId,
          email: users.email,
          name: users.name,
          firstName: users.firstName,
          lastName: users.lastName,
          role: users.role,
          activityCount: count(),
        })
        .from(userActivityLogs)
        .innerJoin(users, eq(users.id, userActivityLogs.userId))
        .where(gte(userActivityLogs.createdAt, cutoff))
        .groupBy(
          userActivityLogs.userId,
          users.email,
          users.name,
          users.firstName,
          users.lastName,
          users.role,
        )
        .orderBy(desc(count()))
        .limit(limit);
      const masked = rows.map((r) => ({
        userId: r.userId,
        ...maskedUserDisplay(r),
        role: r.role,
        activityCount: Number(r.activityCount),
      }));
      return {
        success: true,
        message: `Top ${masked.length} platform user(s) by activity in last ${hours}h. Identities are CPNI-masked. Click Reveal on any row, or call user_activity_summary with that userId after a CPNI ack, to unmask.`,
        data: {
          kind: "top_platform_users" as const,
          windowHours: hours,
          rows: masked,
          maskingNote:
            "Emails and names are masked. Each row carries an opaque userId; the caller must click Reveal (CPNI acknowledgement) to unmask that specific user.",
        },
      };
    },
  },

  {
    name: "top_api_consumers",
    description:
      "List the platform users with the most API calls in a window. Returns masked emails+names. Use for 'top API consumers', 'who uses the API the most'.",
    requiredRoles: ["admin", "owner"],
    parameters: {
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 24h)" },
      limit: { type: "integer", description: "Top N (1–50, default 10)" },
    },
    handler: async (params) => {
      const hours = windowToHours(params?.window, 24);
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const rows = await db
        .select({
          userId: apiCallLogs.userId,
          email: users.email,
          name: users.name,
          firstName: users.firstName,
          lastName: users.lastName,
          role: users.role,
          totalCalls: count(),
          errorCalls: API_ERROR_COUNT_SQL,
          avgDuration: sql<number>`AVG(${apiCallLogs.duration})`,
        })
        .from(apiCallLogs)
        .innerJoin(users, eq(users.id, apiCallLogs.userId))
        .where(and(gte(apiCallLogs.createdAt, cutoff), isNotNull(apiCallLogs.userId)))
        .groupBy(
          apiCallLogs.userId,
          users.email,
          users.name,
          users.firstName,
          users.lastName,
          users.role,
        )
        .orderBy(desc(count()))
        .limit(limit);
      const masked = rows.map((r) => ({
        userId: r.userId,
        ...maskedUserDisplay(r),
        role: r.role,
        totalCalls: Number(r.totalCalls),
        errorCalls: Number(r.errorCalls),
        avgDurationMs: r.avgDuration ? Math.round(Number(r.avgDuration)) : null,
      }));
      return {
        success: true,
        message: `Top ${masked.length} API consumer(s) in last ${hours}h. Identities masked — click Reveal on any row (CPNI ack) to drill in.`,
        data: {
          kind: "top_api_consumers" as const,
          windowHours: hours,
          rows: masked,
          maskingNote:
            "Emails and names are masked. Each row carries an opaque userId; the caller must click Reveal (CPNI acknowledgement) to unmask that specific user.",
        },
      };
    },
  },

  {
    name: "top_api_error_users",
    description:
      "List the users hitting the most API errors (4xx/5xx) in a window. Returns masked identities. Use for 'who is hitting errors', 'top failing users'.",
    requiredRoles: ["admin", "owner"],
    parameters: {
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 24h)" },
      limit: { type: "integer", description: "Top N (1–50, default 10)" },
    },
    handler: async (params) => {
      const hours = windowToHours(params?.window, 24);
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const rows = await db
        .select({
          userId: apiCallLogs.userId,
          email: users.email,
          name: users.name,
          firstName: users.firstName,
          lastName: users.lastName,
          role: users.role,
          errorCount: count(),
        })
        .from(apiCallLogs)
        .innerJoin(users, eq(users.id, apiCallLogs.userId))
        .where(
          and(
            gte(apiCallLogs.createdAt, cutoff),
            API_REAL_ERROR_SQL,
            isNotNull(apiCallLogs.userId),
          ),
        )
        .groupBy(
          apiCallLogs.userId,
          users.email,
          users.name,
          users.firstName,
          users.lastName,
          users.role,
        )
        .orderBy(desc(count()))
        .limit(limit);
      const masked = rows.map((r) => ({
        userId: r.userId,
        ...maskedUserDisplay(r),
        role: r.role,
        errorCount: Number(r.errorCount),
      }));
      return {
        success: true,
        message: `Top ${masked.length} user(s) by API errors in last ${hours}h. Identities masked — click Reveal on any row (CPNI ack) to drill in.`,
        data: {
          kind: "top_api_error_users" as const,
          windowHours: hours,
          rows: masked,
          maskingNote:
            "Emails and names are masked. Each row carries an opaque userId; the caller must click Reveal (CPNI acknowledgement) to unmask that specific user.",
        },
      };
    },
  },

  {
    name: "user_activity_summary",
    description:
      "Per-user activity & API summary for a specific platform user (by userId, email, or name). Returns CPNI-masked identity unless the caller has already acknowledged CPNI for that user; aggregate counts are always returned.",
    requiredRoles: ["agent", "admin", "owner"],
    parameters: {
      query: { type: "string", description: "userId, email, or name" },
      userId: { type: "string", description: "Exact user id (preferred)" },
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 7d)" },
    },
    handler: async (params, ctx) => {
      const hours = windowToHours(params?.window, 24 * 7);
      let target: any = null;
      if (typeof params?.userId === "string" && params.userId.trim()) {
        target = await storage.getUser(params.userId.trim());
      }
      if (!target && typeof params?.query === "string" && params.query.trim()) {
        // Reuse find_user search semantics (covers email/name/phone).
        const lookup = await lookupUserFull(ctx.req, params.query.trim(), ctx.role);
        const first = (lookup.matches as any[])[0];
        if (first?.id) target = await storage.getUser(first.id);
      }
      if (!target) {
        return {
          success: true,
          message: "No matching user found.",
          data: { found: false },
        };
      }
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const [actAgg, apiAgg] = await Promise.all([
        db
          .select({ c: count() })
          .from(userActivityLogs)
          .where(
            and(eq(userActivityLogs.userId, target.id), gte(userActivityLogs.createdAt, cutoff)),
          ),
        db
          .select({
            total: count(),
            errors: API_ERROR_COUNT_SQL,
            avgMs: sql<number>`AVG(${apiCallLogs.duration})`,
          })
          .from(apiCallLogs)
          .where(and(eq(apiCallLogs.userId, target.id), gte(apiCallLogs.createdAt, cutoff))),
      ]);
      const topActions = await db
        .select({ action: userActivityLogs.action, c: count() })
        .from(userActivityLogs)
        .where(and(eq(userActivityLogs.userId, target.id), gte(userActivityLogs.createdAt, cutoff)))
        .groupBy(userActivityLogs.action)
        .orderBy(desc(count()))
        .limit(5);
      const acked = ctx.role !== "user" && ctx.role !== "tester" && ctx.role !== "partner"
        ? (await lookupUserFull(ctx.req, target.email || target.id, ctx.role)).revealLevel === "full"
        : false;
      if (!acked) {
        // Pre-ack: do NOT return any stable identifier (userId/email/name).
        // Counts only, plus a masked role hint. Caller must run find_user
        // and Reveal CPNI for that user before any identifying data is
        // returned.
        return {
          success: true,
          message: `Activity summary for a CPNI-masked user (last ${hours}h). No identifying details (userId, email, name) are returned. Run find_user with the user's email or name and acknowledge CPNI via Reveal to unlock identity-linked details.`,
          data: {
            identity: {
              ...maskedUserDisplay(target),
              role: target.role,
              revealLevel: "masked" as const,
            },
            windowHours: hours,
            activityCount: Number(actAgg[0]?.c ?? 0),
            apiCalls: Number(apiAgg[0]?.total ?? 0),
            apiErrors: Number(apiAgg[0]?.errors ?? 0),
            apiAvgDurationMs: apiAgg[0]?.avgMs ? Math.round(Number(apiAgg[0].avgMs)) : null,
            topActions: topActions.map((r) => ({ action: r.action, count: Number(r.c) })),
          },
          needsCpniAck: true,
        };
      }
      return {
        success: true,
        message: `Activity summary for ${target.email} (last ${hours}h).`,
        data: {
          userId: target.id,
          identity: {
            email: target.email,
            name: target.name || `${target.firstName ?? ""} ${target.lastName ?? ""}`.trim() || null,
            role: target.role,
            revealLevel: "full" as const,
          },
          windowHours: hours,
          activityCount: Number(actAgg[0]?.c ?? 0),
          apiCalls: Number(apiAgg[0]?.total ?? 0),
          apiErrors: Number(apiAgg[0]?.errors ?? 0),
          apiAvgDurationMs: apiAgg[0]?.avgMs ? Math.round(Number(apiAgg[0].avgMs)) : null,
          topActions: topActions.map((r) => ({ action: r.action, count: Number(r.c) })),
        },
      };
    },
  },

  {
    name: "top_endpoints",
    description:
      "List the busiest API endpoints (method + path) in a window with call counts, error counts, and avg latency. Use for 'busiest endpoints', 'most-used API routes'.",
    requiredRoles: ["admin", "owner"],
    parameters: {
      window: { type: "string", description: "Window: 1h | 24h | 7d | 30d (default 24h)" },
      limit: { type: "integer", description: "Top N (1–50, default 10)" },
    },
    handler: async (params) => {
      const hours = windowToHours(params?.window, 24);
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const rows = await db
        .select({
          method: apiCallLogs.method,
          path: apiCallLogs.path,
          totalCalls: count(),
          errorCalls: API_ERROR_COUNT_SQL,
          avgDuration: sql<number>`AVG(${apiCallLogs.duration})`,
        })
        .from(apiCallLogs)
        .where(gte(apiCallLogs.createdAt, cutoff))
        .groupBy(apiCallLogs.method, apiCallLogs.path)
        .orderBy(desc(count()))
        .limit(limit);
      return {
        success: true,
        message: `Top ${rows.length} endpoint(s) in last ${hours}h.`,
        data: {
          windowHours: hours,
          rows: rows.map((r) => ({
            method: r.method,
            path: r.path,
            totalCalls: Number(r.totalCalls),
            errorCalls: Number(r.errorCalls),
            avgDurationMs: r.avgDuration ? Math.round(Number(r.avgDuration)) : null,
          })),
        },
      };
    },
  },

  // -------------------------------------------------------------------------
  // Partner Billing (Task #442 — Phase 1)
  //
  // Read-only tools query the wholesale billing tables directly. Write tools
  // are confirmation-gated stubs: the calculation/commit engine ships in a
  // later phase, so after the user confirms they return a "not yet available"
  // message rather than mutating state. Gated to owner/admin.
  // -------------------------------------------------------------------------
  {
    name: "list_billing_runs",
    description:
      "List recent wholesale billing runs (period, status, dry-run flag). Read-only.",
    requiredRoles: ["owner", "admin"],
    parameters: {
      limit: {
        type: "integer",
        description: "Maximum number of runs to return (1-50). Defaults to 10.",
      },
    },
    handler: async (params) => {
      const limit = Math.min(Math.max(Number(params?.limit) || 10, 1), 50);
      const rows = await db
        .select({
          id: billingRuns.id,
          billingPeriod: billingRuns.billingPeriod,
          status: billingRuns.status,
          dryRun: billingRuns.dryRun,
          createdAt: billingRuns.createdAt,
        })
        .from(billingRuns)
        .orderBy(desc(billingRuns.createdAt))
        .limit(limit);
      return {
        success: true,
        message: `Found ${rows.length} billing run(s).`,
        data: rows,
      };
    },
  },

  {
    name: "get_wholesale_invoice",
    description:
      "Fetch a single wholesale invoice with its line items by invoice id. Read-only.",
    requiredRoles: ["owner", "admin"],
    parameters: {
      invoiceId: {
        type: "string",
        description: "The wholesale invoice id (UUID).",
        required: true,
      },
    },
    handler: async (params) => {
      const invoiceId = String(params?.invoiceId || "").trim();
      if (!invoiceId) {
        return { success: false, message: "invoiceId is required." };
      }
      const [invoice] = await db
        .select()
        .from(wholesaleInvoices)
        .where(eq(wholesaleInvoices.id, invoiceId))
        .limit(1);
      if (!invoice) {
        return { success: false, message: "No invoice found with that id." };
      }
      const lineItems = await db
        .select()
        .from(wholesaleInvoiceLineItems)
        .where(eq(wholesaleInvoiceLineItems.invoiceId, invoiceId))
        .orderBy(wholesaleInvoiceLineItems.sortOrder);
      return {
        success: true,
        message: `Invoice ${invoice.invoiceNumber ?? invoice.id} (${invoice.status}) with ${lineItems.length} line item(s).`,
        data: { invoice, lineItems },
      };
    },
  },

  {
    name: "list_held_invoices",
    description:
      "List wholesale invoices currently held in review (DRAFT, REV_ASSURANCE_REVIEW, FINANCE_REVIEW). Read-only.",
    requiredRoles: ["owner", "admin"],
    parameters: {
      limit: {
        type: "integer",
        description: "Maximum number of invoices to return (1-50). Defaults to 20.",
      },
    },
    handler: async (params) => {
      const limit = Math.min(Math.max(Number(params?.limit) || 20, 1), 50);
      const rows = await db
        .select({
          id: wholesaleInvoices.id,
          brandId: wholesaleInvoices.brandId,
          billingPeriod: wholesaleInvoices.billingPeriod,
          status: wholesaleInvoices.status,
          totalCents: wholesaleInvoices.totalCents,
          currency: wholesaleInvoices.currency,
        })
        .from(wholesaleInvoices)
        .where(
          inArray(wholesaleInvoices.status, [
            "DRAFT",
            "REV_ASSURANCE_REVIEW",
            "FINANCE_REVIEW",
          ]),
        )
        .orderBy(desc(wholesaleInvoices.createdAt))
        .limit(limit);
      return {
        success: true,
        message: `Found ${rows.length} invoice(s) held in review.`,
        data: rows,
      };
    },
  },

  {
    name: "summarize_anomalies",
    description:
      "Summarize unresolved billing anomaly flags grouped by type and severity. Read-only.",
    requiredRoles: ["owner", "admin"],
    parameters: {},
    handler: async () => {
      const rows = await db
        .select({
          flagType: billingAnomalyFlags.flagType,
          severity: billingAnomalyFlags.severity,
          total: count(),
        })
        .from(billingAnomalyFlags)
        .where(eq(billingAnomalyFlags.resolved, false))
        .groupBy(billingAnomalyFlags.flagType, billingAnomalyFlags.severity);
      const totalOpen = rows.reduce((acc, r) => acc + Number(r.total), 0);
      return {
        success: true,
        message: `${totalOpen} unresolved anomaly flag(s) across ${rows.length} group(s).`,
        data: rows.map((r) => ({
          flagType: r.flagType,
          severity: r.severity,
          count: Number(r.total),
        })),
      };
    },
  },

  {
    name: "explain_billing_spec",
    description:
      "Explain a billing model from the registry by its code (e.g. M01–M11): its category, required inputs, proration, and overage behavior. Read-only.",
    requiredRoles: ["owner", "admin"],
    parameters: {
      modelCode: {
        type: "string",
        description: 'The billing model code, e.g. "M01".',
        required: true,
      },
    },
    handler: async (params) => {
      const code = String(params?.modelCode || "").trim().toUpperCase();
      if (!code) {
        return { success: false, message: "modelCode is required." };
      }
      const [model] = await db
        .select()
        .from(billingModels)
        .where(eq(billingModels.code, code))
        .limit(1);
      if (!model) {
        return {
          success: false,
          message: `No billing model found with code ${code}.`,
        };
      }
      return {
        success: true,
        message: `${model.code} — ${model.name} (${model.category}).`,
        data: {
          code: model.code,
          name: model.name,
          category: model.category,
          description: model.description,
          requiredInputs: model.requiredInputs,
          prorationStrategy: model.prorationStrategy,
          overageBehavior: model.overageBehavior,
          status: model.status,
          version: model.version,
        },
      };
    },
  },

  {
    name: "trigger_billing_run",
    description:
      "Trigger a wholesale billing run for a billing period. Write action — requires an explicit user confirmation turn before it runs. (Phase 1: the calculation engine is not yet available.)",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      billingPeriod: {
        type: "string",
        description: 'The billing period to run, formatted "YYYY-MM".',
        required: true,
      },
    },
    handler: async () => {
      return {
        success: false,
        message:
          "Triggering billing runs is not available yet. The Partner Billing calculation engine ships in a later phase.",
      };
    },
  },

  {
    name: "simulate_billing_run",
    description:
      "Run a dry-run simulation of a wholesale billing run for a billing period. Write action — requires an explicit user confirmation turn before it runs. (Phase 1: the calculation engine is not yet available.)",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      billingPeriod: {
        type: "string",
        description: 'The billing period to simulate, formatted "YYYY-MM".',
        required: true,
      },
    },
    handler: async () => {
      return {
        success: false,
        message:
          "Billing simulation is not available yet. The Partner Billing calculation engine ships in a later phase.",
      };
    },
  },

  {
    name: "approve_invoice",
    description:
      "Record a dual-approval review decision (finance or revenue assurance) on a wholesale invoice. Both Finance and Revenue Assurance must approve before an invoice can be committed, and all anomaly flags must be cleared before an approve decision is accepted. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    parameters: {
      invoiceId: {
        type: "string",
        description: "The wholesale invoice id (UUID) to review.",
        required: true,
      },
      reviewerRole: {
        type: "string",
        description: "Which side is recording the decision.",
        enum: ["finance", "rev_assurance"],
        required: true,
      },
      decision: {
        type: "string",
        description: "The review decision. Defaults to approved.",
        enum: ["approved", "rejected"],
      },
      reason: {
        type: "string",
        description: "Optional note explaining the decision (recommended for rejections).",
      },
    },
    handler: async (params, ctx) => {
      const invoiceId = typeof params?.invoiceId === "string" ? params.invoiceId.trim() : "";
      if (!invoiceId) return { success: false, message: "An invoice id is required." };
      const reviewerRole = params?.reviewerRole;
      if (reviewerRole !== "finance" && reviewerRole !== "rev_assurance")
        return { success: false, message: "reviewerRole must be finance or rev_assurance." };
      const decision = params?.decision === "rejected" ? "rejected" : "approved";

      const { getBillingRoles } = await import("../middleware/auth");
      const { recordApproval, BillingReviewError } = await import("../billing-review");
      const billingRoles = await getBillingRoles(ctx.req);
      const actor = {
        userId: ctx.userId,
        actorRole: ctx.role,
        billingRoles,
        isOwner: ctx.role === "owner",
        isAdmin: ctx.role === "owner" || ctx.role === "admin",
      };
      try {
        const state = await recordApproval({
          invoiceId,
          reviewerRole,
          decision,
          reason: typeof params?.reason === "string" ? params.reason : null,
          actor,
        });
        const roleLabel = reviewerRole === "finance" ? "Finance" : "Revenue Assurance";
        const tail = state.bothApproved
          ? " Both sides have now approved — the invoice is ready to commit."
          : state.derivedStatus === "REJECTED"
            ? " The invoice is now marked rejected."
            : " Awaiting the other side's review.";
        return {
          success: true,
          message: `${roleLabel} ${decision} invoice ${invoiceId.slice(0, 8)}.${tail}`,
          data: {
            invoiceId,
            reviewerRole,
            decision,
            derivedStatus: state.derivedStatus,
            bothApproved: state.bothApproved,
            canCommit: state.canCommit,
          },
        };
      } catch (err) {
        if (err instanceof BillingReviewError)
          return { success: false, message: err.message };
        throw err;
      }
    },
  },

  // -------------------------------------------------------------------------
  // Business Intelligence agent tools (Task #505) — surface: "bi" only.
  // These are exclusive to the BI page agent and never appear in the global
  // home/help assistants. Owner/Admin only. Writes require confirmation.
  // -------------------------------------------------------------------------
  {
    name: "list_bi_catalog",
    description:
      "List the Business Intelligence catalog: the built-in and custom semantic layers and dashboards currently on the BI page. Use this before creating a new entry to avoid duplicates and to reference existing ones.",
    requiredRoles: ["admin", "owner"],
    surface: "bi",
    parameters: {},
    handler: async (_args, _ctx) => {
      const { getCustomSemanticLayers, getCustomDashboards } = await import("../bi-catalog");
      const { getBuiltInSemanticLayers, getBuiltInDashboards } = await import("../business-intelligence");
      const [customLayers, customDashboards] = await Promise.all([
        getCustomSemanticLayers(),
        getCustomDashboards(),
      ]);
      const builtInLayers = getBuiltInSemanticLayers();
      const builtInDashboards = getBuiltInDashboards();
      return {
        success: true,
        message: `Catalog: ${builtInLayers.length + customLayers.length} semantic layers (${customLayers.length} custom), ${builtInDashboards.length + customDashboards.length} dashboards (${customDashboards.length} custom).`,
        data: {
          semanticLayers: [
            ...builtInLayers.map((l) => ({ title: l.title, builtIn: true })),
            ...customLayers.map((l) => ({ id: l.id, title: l.title, builtIn: false })),
          ],
          dashboards: [
            ...builtInDashboards.map((d) => ({ name: d.name, builtIn: true })),
            ...customDashboards.map((d) => ({ id: d.id, name: d.name, kind: d.kind, builtIn: false })),
          ],
        },
      };
    },
  },
  {
    name: "create_semantic_layer",
    description:
      "Create a new custom semantic layer catalog entry on the BI page. Provide a clear title, a one-paragraph description, and the key points/definitions. It appears as a badged 'Custom' card in the Semantic Layers tab.",
    requiredRoles: ["admin", "owner"],
    surface: "bi",
    requiresConfirmation: true,
    parameters: {
      title: { type: "string", description: "Short title for the semantic layer.", required: true },
      description: { type: "string", description: "One-paragraph description of what this layer models.", required: true },
      points: {
        type: "string",
        description: "The key points/definitions, one per line (or separated by semicolons). Each becomes a bullet.",
        required: true,
      },
    },
    handler: async (args, ctx) => {
      const { createSemanticLayer } = await import("../bi-catalog");
      const title = String(args?.title ?? "").trim();
      const description = String(args?.description ?? "").trim();
      if (!title || !description) {
        return { success: false, message: "A title and description are both required." };
      }
      const created = await createSemanticLayer({
        title,
        description,
        points: args?.points,
        createdBy: ctx.userId,
      });
      return {
        success: true,
        message: `Created semantic layer "${created.title}" with ${created.points.length} point(s). It now appears as a custom card on the Business Intelligence page.`,
        data: { id: created.id, title: created.title, kind: "semantic_layer" },
      };
    },
  },
  {
    name: "create_dashboard_entry",
    description:
      "Create a new custom dashboard catalog entry on the BI page. Provide a name, a description, and the data sources it is 'powered by'. Appears as a badged 'Custom' card in the Dashboards tab.",
    requiredRoles: ["admin", "owner"],
    surface: "bi",
    requiresConfirmation: true,
    parameters: {
      name: { type: "string", description: "Name of the dashboard.", required: true },
      description: { type: "string", description: "One-paragraph description of what the dashboard shows.", required: true },
      poweredBy: {
        type: "string",
        description: "Data sources / systems that power it, one per line (or separated by semicolons). Each becomes a badge.",
        required: true,
      },
      kind: {
        type: "string",
        description: "Entry kind. Use 'catalog' (default) for a descriptive card, or 'functional' for a real dashboard with a route.",
        enum: ["catalog", "functional"],
      },
      route: {
        type: "string",
        description: "Optional in-app route for a functional dashboard (e.g. /admin/some-dashboard). Leave blank for a catalog entry.",
      },
    },
    handler: async (args, ctx) => {
      const { createDashboardEntry } = await import("../bi-catalog");
      const name = String(args?.name ?? "").trim();
      const description = String(args?.description ?? "").trim();
      if (!name || !description) {
        return { success: false, message: "A name and description are both required." };
      }
      // A dashboard route must be an in-app path — a single leading slash
      // followed by a normal path. Reject absolute URLs, protocol-relative
      // links (//host), and anything with a scheme so a catalog entry can
      // never point off-platform.
      let route: string | null = null;
      const rawRoute = typeof args?.route === "string" ? args.route.trim() : "";
      if (rawRoute) {
        if (!/^\/(?!\/)[A-Za-z0-9\-._~/?#[\]@!$&'()*+,;=%]*$/.test(rawRoute)) {
          return {
            success: false,
            message:
              "The route must be an in-app path starting with a single '/' (e.g. /admin/my-dashboard). External URLs are not allowed.",
          };
        }
        route = rawRoute;
      }
      const created = await createDashboardEntry({
        name,
        description,
        poweredBy: args?.poweredBy,
        kind: args?.kind,
        route,
        createdBy: ctx.userId,
      });
      return {
        success: true,
        message: `Created ${created.kind} dashboard "${created.name}". It now appears as a custom card on the Business Intelligence page.`,
        data: { id: created.id, name: created.name, kind: "dashboard" },
      };
    },
  },

  {
    name: "get_subscriber_revenue_metrics",
    description:
      "Get the live Subscribers & Revenues analytics: gross adds, churn (cancellations + outbound port-outs), net adds, active-base breakdown (Base/Booster/add-on attach), churn cohorts by activation month, service-profile & add-on usage, and ARPU trend + cohorts (org-wide or per brand). Payloads flagged demo:true are seeded sample data shown until real subscriptions exist.",
    requiredRoles: ["admin", "owner"],
    surface: "bi",
    parameters: {
      period: {
        type: "string",
        description: "Analysis window. Defaults to 24h.",
        enum: ["1h", "6h", "12h", "24h", "48h", "7d", "30d"],
      },
      brandId: { type: "string", description: "Optional brand id to scope the metrics to one brand." },
    },
    handler: async (args, _ctx) => {
      const { getSubscriberAnalytics } = await import("../storage-subscriber-analytics");
      const allowed = ["1h", "6h", "12h", "24h", "48h", "7d", "30d"] as const;
      const rawPeriod = String(args?.period ?? "24h");
      const period = (allowed as readonly string[]).includes(rawPeriod) ? (rawPeriod as (typeof allowed)[number]) : "24h";
      const brandId = typeof args?.brandId === "string" && args.brandId.trim() && args.brandId !== "all"
        ? args.brandId.trim()
        : null;
      const result = await getSubscriberAnalytics(period, brandId);
      return {
        success: true,
        message: `Subscribers & Revenues (${period}${brandId ? `, brand ${brandId}` : ", all brands"})${result.demo ? " — DEMO data (no real subscriptions yet)" : ""}: ${result.grossAdds.current} gross adds, ${result.churn.current} churned (${result.churn.cancellations} cancellations + ${result.churn.portOuts} port-outs), ${result.netAdds.current} net adds, ${result.activeBase.total} active subscriptions, ARPU $${result.arpu.current}.`,
        data: result,
      };
    },
  },
  {
    name: "list_subscriber_revenue_reports",
    description:
      "List the persisted monthly Subscribers & Revenues report snapshots (gross adds, churn incl. port-outs, net adds, ending active base, churn rate, MRR, ARPU per calendar month). These are the same reports shown on the Business Intelligence page's Reports tab.",
    requiredRoles: ["admin", "owner"],
    surface: "bi",
    parameters: {
      months: { type: "number", description: "How many recent months to return (1-24). Defaults to 6." },
    },
    handler: async (args, _ctx) => {
      const { getSubscriberMonthlyReports } = await import("../storage-subscriber-analytics");
      const raw = Number(args?.months ?? 6);
      const limit = isFinite(raw) ? Math.min(Math.max(Math.round(raw), 1), 24) : 6;
      const reports = await getSubscriberMonthlyReports(limit);
      const demo = reports.some((r) => r.demo);
      return {
        success: true,
        message: `${reports.length} monthly Subscribers & Revenues report(s)${demo ? " (demo data — no real subscriptions yet)" : ""}.`,
        data: { reports },
      };
    },
  },

  // -------------------------------------------------------------------------
  // Maintenance Operations (MOP) agent tools (Task #508) — surface: "mop".
  // Scoped to /admin/maintenance-operations + /admin/retrospectives. Read the
  // MOP register and the operations "eureka log", and draft a retrospective
  // (confirm-gated). Owner/Admin only. Never leaks to any other surface.
  // -------------------------------------------------------------------------
  {
    name: "list_maintenance_operations",
    description:
      "List Maintenance Operation Procedures (MOPs) — brand configuration change records. Optionally filter by status (draft/scheduled/in_progress/completed/cancelled), changeType, or brandId. Returns the most recent MOPs with their number, title, status, change type, and scheduled window.",
    requiredRoles: ["admin", "owner"],
    surface: "mop",
    parameters: {
      status: { type: "string", description: "Optional status filter (e.g. scheduled, in_progress, completed)." },
      changeType: { type: "string", description: "Optional change-type filter." },
      brandId: { type: "string", description: "Optional brand id filter." },
    },
    handler: async (args, _ctx) => {
      const { getMaintenanceOperations } = await import("../storage");
      const filters: { status?: string; changeType?: string; brandId?: string } = {};
      if (typeof args?.status === "string" && args.status.trim()) filters.status = args.status.trim();
      if (typeof args?.changeType === "string" && args.changeType.trim()) filters.changeType = args.changeType.trim();
      if (typeof args?.brandId === "string" && args.brandId.trim()) filters.brandId = args.brandId.trim();
      const rows = await getMaintenanceOperations(Object.keys(filters).length ? filters : undefined);
      const list = rows.slice(0, 25).map((m: any) => ({
        id: m.id,
        mopNumber: m.mopNumber,
        title: m.title,
        status: m.status,
        changeType: m.changeType,
        brandId: m.brandId,
        scheduledStart: m.scheduledStart,
        scheduledEnd: m.scheduledEnd,
      }));
      return {
        success: true,
        message: `Found ${rows.length} MOP(s)${rows.length > 25 ? " (showing 25)" : ""}.`,
        data: { count: rows.length, mops: list },
      };
    },
  },
  {
    name: "get_maintenance_operation",
    description:
      "Get the full detail of a single Maintenance Operation Procedure (MOP) by its numeric id or its MOP number (e.g. MOP-00042). Returns title, description, status, change type, rollback plan, and scheduled window.",
    requiredRoles: ["admin", "owner"],
    surface: "mop",
    parameters: {
      id: { type: "number", description: "Numeric MOP id." },
      mopNumber: { type: "string", description: "MOP number such as MOP-00042 (used if id is not given)." },
    },
    handler: async (args, _ctx) => {
      const { getMaintenanceOperation, getMaintenanceOperations } = await import("../storage");
      let mop: any;
      const idNum = Number(args?.id);
      if (Number.isFinite(idNum) && idNum > 0) {
        mop = await getMaintenanceOperation(idNum);
      } else if (typeof args?.mopNumber === "string" && args.mopNumber.trim()) {
        const wanted = args.mopNumber.trim().toUpperCase();
        const all = await getMaintenanceOperations();
        mop = all.find((m: any) => String(m.mopNumber || "").toUpperCase() === wanted);
      } else {
        return { success: false, message: "Provide a numeric id or a MOP number." };
      }
      if (!mop) return { success: true, message: "No matching MOP was found.", data: null };
      return {
        success: true,
        message: `MOP ${mop.mopNumber} — ${mop.title} (${mop.status}).`,
        data: mop,
      };
    },
  },
  {
    name: "list_retrospectives",
    description:
      "Search the Operations Eureka Log (retrospectives): lessons captured from completed MOPs, resolved tickets, and critical alerts. Optionally pass a search term to match title/what-happened/root-cause/eureka. Returns the most recent matching entries.",
    requiredRoles: ["admin", "owner"],
    surface: "mop",
    parameters: {
      search: { type: "string", description: "Optional keyword to search titles and bodies." },
      sourceType: { type: "string", description: "Optional source filter: mop, ticket, network_alert, or manual." },
    },
    handler: async (args, _ctx) => {
      const { getRetrospectives } = await import("../storage");
      const filters: any = { limit: 25 };
      if (typeof args?.search === "string" && args.search.trim()) filters.search = args.search.trim();
      if (typeof args?.sourceType === "string" && args.sourceType.trim()) filters.sourceType = args.sourceType.trim();
      const rows = await getRetrospectives(filters);
      const list = rows.map((r: any) => ({
        id: r.id,
        title: r.title,
        sourceType: r.sourceType,
        sourceLabel: r.sourceLabel,
        eureka: r.eureka,
        tags: r.tags,
      }));
      return {
        success: true,
        message: `Found ${rows.length} retrospective(s).`,
        data: { count: rows.length, retrospectives: list },
      };
    },
  },
  {
    name: "create_retrospective",
    description:
      "Draft a new retrospective (Operations Eureka Log entry) capturing a lesson learned. Provide a title and a 'what happened' summary; optionally a root cause, the fix, a one-line eureka takeaway, and tags. Appears in the Retrospectives list. Sensitive — requires confirmation.",
    requiredRoles: ["admin", "owner"],
    surface: "mop",
    requiresConfirmation: true,
    parameters: {
      title: { type: "string", description: "Short title of the retrospective.", required: true },
      whatHappened: { type: "string", description: "What happened — the summary of the event.", required: true },
      rootCause: { type: "string", description: "Optional root cause analysis." },
      fix: { type: "string", description: "Optional description of the fix applied." },
      eureka: { type: "string", description: "Optional one-line 'aha' takeaway." },
      tags: { type: "string", description: "Optional comma- or newline-separated tags." },
    },
    handler: async (args, ctx) => {
      const { createRetrospective } = await import("../storage");
      const title = String(args?.title ?? "").trim();
      const whatHappened = String(args?.whatHappened ?? "").trim();
      if (title.length < 3) return { success: false, message: "Title must be at least 3 characters." };
      if (whatHappened.length < 5) return { success: false, message: "'What happened' must be at least 5 characters." };
      const rawTags = typeof args?.tags === "string" ? args.tags : "";
      const tags = rawTags
        .split(/[,\n;]+/)
        .map((t: string) => t.trim())
        .filter(Boolean);
      const created = await createRetrospective({
        sourceType: "manual",
        title,
        whatHappened,
        rootCause: typeof args?.rootCause === "string" && args.rootCause.trim() ? args.rootCause.trim() : undefined,
        fix: typeof args?.fix === "string" && args.fix.trim() ? args.fix.trim() : undefined,
        eureka: typeof args?.eureka === "string" && args.eureka.trim() ? args.eureka.trim() : undefined,
        tags: tags.length ? tags : undefined,
        authorUserId: ctx.userId,
      } as any);
      return {
        success: true,
        message: `Drafted retrospective "${created.title}". It now appears in the Retrospectives list.`,
        data: { id: created.id, title: created.title },
      };
    },
  },

  // -------------------------------------------------------------------------
  // L1/L2/L3 Support agent tools (Task #508) — surface: "support".
  // Scoped to /agent and /admin/support-ops. Read-only triage advisor over the
  // support ticket queue, ticket history, and team KPIs. Agent/Admin/Owner.
  // -------------------------------------------------------------------------
  {
    name: "list_support_tickets",
    description:
      "List support tickets in the queue. Optionally filter by status (open/in_progress/waiting_on_customer/resolved/closed), priority (low/medium/high/urgent), or category. Returns ticket number, subject, status, priority, category, and assignee.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "support",
    parameters: {
      status: { type: "string", description: "Optional status filter." },
      priority: { type: "string", description: "Optional priority filter." },
      category: { type: "string", description: "Optional category filter." },
    },
    handler: async (args, _ctx) => {
      const { getAllSupportTickets } = await import("../storage");
      const filters: any = {};
      if (typeof args?.status === "string" && args.status.trim()) filters.status = args.status.trim();
      if (typeof args?.priority === "string" && args.priority.trim()) filters.priority = args.priority.trim();
      if (typeof args?.category === "string" && args.category.trim()) filters.category = args.category.trim();
      const rows = await getAllSupportTickets(Object.keys(filters).length ? filters : undefined);
      const list = rows.slice(0, 30).map((t: any) => ({
        id: t.id,
        ticketNumber: t.ticketNumber,
        subject: t.subject,
        status: t.status,
        priority: t.priority,
        category: t.category,
        assignedTo: t.assignedTo,
      }));
      return {
        success: true,
        message: `Found ${rows.length} ticket(s)${rows.length > 30 ? " (showing 30)" : ""}.`,
        data: { count: rows.length, tickets: list },
      };
    },
  },
  {
    name: "get_support_ticket",
    description:
      "Get a single support ticket by its numeric id, including its status, priority, category, assignee, and its event history (status changes, notes, assignments). Use it to advise on next steps for a specific ticket.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "support",
    parameters: {
      id: { type: "number", description: "Numeric support ticket id.", required: true },
    },
    handler: async (args, _ctx) => {
      const { getSupportTicket, getTicketEvents } = await import("../storage");
      const idNum = Number(args?.id);
      if (!Number.isFinite(idNum) || idNum <= 0) return { success: false, message: "Provide a numeric ticket id." };
      const ticket = await getSupportTicket(idNum);
      if (!ticket) return { success: true, message: "No matching ticket was found.", data: null };
      const events = await getTicketEvents(idNum).catch(() => []);
      return {
        success: true,
        message: `Ticket ${ticket.ticketNumber} — ${ticket.subject} (${ticket.status}, ${ticket.priority}).`,
        data: {
          ticket: {
            id: ticket.id,
            ticketNumber: ticket.ticketNumber,
            subject: ticket.subject,
            description: ticket.description,
            status: ticket.status,
            priority: ticket.priority,
            category: ticket.category,
            assignedTo: ticket.assignedTo,
          },
          events: events.map((e: any) => ({ kind: e.kind, note: e.note, createdAt: e.createdAt })),
        },
      };
    },
  },
  {
    name: "get_support_queue_summary",
    description:
      "Summarize the current support queue: how many tickets are open/in-progress/waiting/resolved/closed, and a breakdown by priority. Use it to spot backlog and prioritize triage.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "support",
    parameters: {},
    handler: async (_args, _ctx) => {
      const { getAllSupportTickets } = await import("../storage");
      const rows = await getAllSupportTickets();
      const byStatus: Record<string, number> = {};
      const byPriority: Record<string, number> = {};
      for (const t of rows as any[]) {
        byStatus[t.status] = (byStatus[t.status] || 0) + 1;
        byPriority[t.priority] = (byPriority[t.priority] || 0) + 1;
      }
      return {
        success: true,
        message: `${rows.length} ticket(s) total.`,
        data: { total: rows.length, byStatus, byPriority },
      };
    },
  },
  {
    // Task #547: consent-gated diagnostics for the support surface. The
    // subscriber must have granted the "network_diagnostics" consent category
    // (Data & Value Exchange) — otherwise the tool reports "not shared" and
    // returns nothing. Output is deliberately CPNI-free (no phone/ICCID):
    // line state, provisioning state, plan, and recent network events only.
    name: "get_subscriber_diagnostics",
    description:
      "Fetch consent-gated network diagnostics for a subscriber by email: line status, eSIM provisioning state, subscription status, plan, and recent network events. Only works when the subscriber has granted the 'network diagnostics' data-sharing consent; otherwise reports that diagnostics are not shared. Use this to troubleshoot connectivity issues faster for consented users.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "support",
    parameters: {
      email: { type: "string", description: "The subscriber's email address.", required: true },
    },
    handler: async (args, ctx) => {
      const email = typeof args?.email === "string" ? args.email.trim().toLowerCase() : "";
      if (!email) return { success: false, message: "Provide the subscriber's email." };
      const { getUserByEmail, getUser } = await import("../storage");
      const target = await getUserByEmail(email);
      if (!target) return { success: true, message: "No subscriber found with that email.", data: null };
      // Same org-scope rule as the staff User 360 diagnostics route: org-bound
      // agents may only look at subscribers in their own organization.
      const { staffScopeAllows } = await import("../user360-scope");
      const actor = await getUser(ctx.userId);
      if (
        !staffScopeAllows(
          ctx.role,
          (actor as any)?.organizationId ?? null,
          (target as any)?.organizationId ?? null,
        )
      ) {
        return {
          success: false,
          notPermitted: true,
          message: "That subscriber is outside your organization scope, so their diagnostics can't be accessed.",
        };
      }
      const { hasActiveConsent, getDiagnosticsSummary } = await import("../storage-consent");
      const { DIAGNOSTICS_CONSENT_CATEGORY } = await import("@shared/consent-categories");
      const shared = await hasActiveConsent(target.id, DIAGNOSTICS_CONSENT_CATEGORY);
      if (!shared) {
        return {
          success: true,
          message:
            "This subscriber has NOT granted the network-diagnostics data-sharing consent, so richer diagnostics are not shared. You can let them know that granting 'Network diagnostics for troubleshooting' in their Network 360 → Overview → Data & Value Exchange settings enables faster support.",
          data: { shared: false },
        };
      }
      const diagnostics = await getDiagnosticsSummary(target.id);
      return {
        success: true,
        message: `Diagnostics shared by consent — line: ${diagnostics.lineStatus ?? "unknown"}, provisioning: ${diagnostics.oxioSyncStatus ?? "unknown"}, subscription: ${diagnostics.subscriptionStatus ?? "none"}${diagnostics.planName ? ` (${diagnostics.planName})` : ""}, ${diagnostics.recentNetworkEvents.length} recent network event(s).`,
        data: { shared: true, diagnostics },
      };
    },
  },

  // -------------------------------------------------------------------------
  // Rules of Engagement (RoE) agent tools (Task #508) — surface: "roe".
  // Scoped to /admin/ethos + /admin/role-management. Advisory only: it reads
  // the team's skills/instructions and describes the role model, and can DRAFT
  // an ethos instruction (confirm-gated, Owner only). It NEVER changes any
  // user's role or permissions — there is deliberately no such tool.
  // -------------------------------------------------------------------------
  {
    name: "list_ethos_instructions",
    description:
      "List the team's Rules of Engagement / Ethos instructions and skills (the guiding doctrine documents). Returns each entry's name, description, kind, and version.",
    requiredRoles: ["admin", "owner"],
    surface: "roe",
    parameters: {},
    handler: async (_args, _ctx) => {
      const { getGitInstructions } = await import("../storage");
      const rows = await getGitInstructions();
      const list = rows.map((g: any) => ({
        id: g.id,
        name: g.name,
        description: g.description,
        kind: g.kind,
        version: g.version,
      }));
      return {
        success: true,
        message: `Found ${rows.length} instruction/skill entr${rows.length === 1 ? "y" : "ies"}.`,
        data: { count: rows.length, instructions: list },
      };
    },
  },
  {
    name: "describe_role_model",
    description:
      "Explain the platform's role model and what each role can do (advisory only). Use it to answer questions about who should have which role and the boundaries between roles. This does NOT change anyone's role.",
    requiredRoles: ["admin", "owner"],
    surface: "roe",
    parameters: {},
    handler: async (_args, _ctx) => {
      const roles = [
        { role: "user", summary: "Subscriber / end user. Self-service portal only: their own plans, usage, billing, tickets." },
        { role: "curp", summary: "Mexico self-service subscriber role (CURP-based). Request/approve deactivation only." },
        { role: "agent", summary: "Support agent. Investigations, support tickets, CPNI-gated subscriber lookup, limited CRM read." },
        { role: "admin", summary: "Platform admin. Full CRM + MVNO config (plans, brands, suppliers, campaigns, MOPs, OTA). Cannot reach owner-only pages." },
        { role: "owner", summary: "Platform owner. Everything admin can do, plus Ethos, Product Roadmap, and the session role-view override." },
      ];
      return {
        success: true,
        message: "The platform uses five roles, each strictly a superset of the ones below it in capability.",
        data: {
          roles,
          notes:
            "The role-view override can only downgrade (never elevate). Role and permission changes are made by hand on the Role Management screen — this advisor never performs them.",
        },
      };
    },
  },
  {
    name: "draft_ethos_instruction",
    description:
      "Draft a new Rules of Engagement / Ethos instruction (a doctrine document). Provide a name, a short description, and the body text. It appears on the Ethos page for the team to refine. Sensitive — requires confirmation. Owner only.",
    requiredRoles: ["owner"],
    surface: "roe",
    requiresConfirmation: true,
    parameters: {
      name: { type: "string", description: "Name/title of the instruction.", required: true },
      description: { type: "string", description: "One-line description of what it covers.", required: true },
      body: { type: "string", description: "The full instruction body text.", required: true },
    },
    handler: async (args, _ctx) => {
      const { createGitInstruction } = await import("../storage");
      const name = String(args?.name ?? "").trim();
      const description = String(args?.description ?? "").trim();
      const body = String(args?.body ?? "").trim();
      if (!name || !description || !body) {
        return { success: false, message: "A name, description, and body are all required." };
      }
      const created = await createGitInstruction({
        name,
        description,
        body,
        kind: "ethos",
      } as any);
      return {
        success: true,
        message: `Drafted the "${created.name}" instruction. It now appears on the Ethos page for the team to review.`,
        data: { id: created.id, name: created.name },
      };
    },
  },

  // -------------------------------------------------------------------------
  // Network 360 agent tools (Task #508) — surface: "network360".
  // Scoped to the WNOC Network tab + admin user detail. Read-only. Subscriber
  // lookup honours the same two-stage CPNI acknowledgement flow as the global
  // find_user tool (masked first, full only after the Reveal ack). Staff only.
  // -------------------------------------------------------------------------
  {
    name: "network_observability_summary",
    description:
      "Summarize the core network observability picture: layer health (RAN/core/transport/services), average latency, uptime, and total sessions over the recent window. Use it to answer 'how is the network doing?' questions. Contains no subscriber PII.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "network360",
    parameters: {
      hours: { type: "number", description: "Look-back window in hours (default 24)." },
    },
    handler: async (args, ctx) => {
      const { getCoreNetworkObservability } = await import("../storage");
      const hours = Number.isFinite(Number(args?.hours)) && Number(args?.hours) > 0 ? Number(args.hours) : 24;
      const user = (ctx.req as any)?.user;
      const scope = user?.organizationId ? { organizationId: user.organizationId } : undefined;
      const obs: any = await getCoreNetworkObservability(scope, hours);
      const layers = Array.isArray(obs?.layers)
        ? obs.layers.map((l: any) => ({ key: l.key, title: l.title, summary: l.summary }))
        : [];
      return {
        success: true,
        message: `Network observability over the last ${hours}h${obs?.demoFallback ? " (demo data)" : ""}.`,
        data: {
          timeRange: obs?.timeRange,
          demoFallback: !!obs?.demoFallback,
          layers,
          capacityInsight: obs?.capacity?.keyInsight,
        },
      };
    },
  },
  {
    name: "network360_find_subscriber",
    description:
      "Look up a subscriber to review their network status by email, name, phone, or Dot user ID. Two-stage CPNI flow: stage 1 returns masked details; stage 2 returns the full network profile only after the caller acknowledges CPNI for the matched subscriber via the Reveal button.",
    requiredRoles: ["agent", "admin", "owner"],
    surface: "network360",
    parameters: {
      query: { type: "string", description: "Email, partial name, phone digits, or full Dot user ID.", required: true },
    },
    handler: async (params, ctx) => {
      const query = typeof params?.query === "string" ? params.query.trim() : "";
      if (!query || query.length < 2) return { success: false, message: "Provide a name, email, phone, or user ID (>= 2 chars)." };
      const lookup = await lookupUserFull(ctx.req, query, ctx.role);
      if (lookup.revealLevel === "refused")
        return {
          success: false,
          notPermitted: true,
          message: lookup.refusalReason || "Lookup not permitted for your role.",
          data: lookup,
        };
      if (lookup.totalMatches === 0)
        return { success: true, message: `No subscribers matched "${query}".`, data: lookup };
      const stageNote =
        lookup.revealLevel === "masked"
          ? `Found ${lookup.totalMatches} match(es) for "${query}". Details masked. Use Reveal Full Details to acknowledge CPNI.`
          : `Found ${lookup.totalMatches} match(es) for "${query}" (CPNI acknowledged, full network detail).`;
      return {
        success: true,
        message: stageNote,
        data: lookup,
        needsCpniAck: lookup.revealLevel === "masked",
      };
    },
  },

  // -------------------------------------------------------------------------
  // Brand Onboarding agent tools — surface: "brand_onboarding".
  // Scoped to the Brand Management page. Helps admins/owners onboard a new
  // organization + brand: read the current setup, create orgs/brands (with
  // confirmation), check onboarding readiness, and search the platform API
  // documentation. Payment methods are reported as existence flags only —
  // never card/bank details.
  // -------------------------------------------------------------------------
  {
    name: "onboarding_list_organizations",
    description:
      "List all organizations with how many brands each one has. Use this to check whether an organization already exists before creating anything.",
    requiredRoles: ["owner", "admin"],
    surface: "brand_onboarding",
    parameters: {},
    handler: async () => {
      const [orgs, brands] = await Promise.all([storage.getOrganizations(), storage.getBrands()]);
      const counts = new Map<string, number>();
      for (const b of brands as any[]) {
        if (b.organizationId) counts.set(b.organizationId, (counts.get(b.organizationId) || 0) + 1);
      }
      return {
        success: true,
        message: `Found ${orgs.length} organization(s).`,
        data: orgs.map((o: any) => ({
          id: o.id,
          name: o.name,
          status: o.status ?? null,
          brandCount: counts.get(o.id) || 0,
        })),
      };
    },
  },

  {
    name: "onboarding_list_brands",
    description:
      "List all brands with their organization, status, and network display name. Use to see what already exists before onboarding a new brand.",
    requiredRoles: ["owner", "admin"],
    surface: "brand_onboarding",
    parameters: {},
    handler: async () => {
      const [orgs, brands] = await Promise.all([storage.getOrganizations(), storage.getBrands()]);
      const orgById = new Map((orgs as any[]).map((o: any) => [o.id, o.name]));
      return {
        success: true,
        message: `Found ${brands.length} brand(s).`,
        data: (brands as any[]).map((b: any) => ({
          id: b.id,
          name: b.name,
          status: b.status,
          organization: b.organizationId ? orgById.get(b.organizationId) ?? null : null,
          networkDisplayName: b.networkDisplayName,
          esimAllowance: b.esimAllowance,
        })),
      };
    },
  },

  {
    name: "onboarding_create_organization",
    description:
      "Create a new organization (the parent entity brands belong to). Owner only. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner"],
    requiresConfirmation: true,
    surface: "brand_onboarding",
    parameters: {
      name: { type: "string", description: "Organization name", required: true },
    },
    handler: async (params) => {
      if (!params?.name || typeof params.name !== "string" || params.name.trim().length === 0)
        return { success: false, message: "Organization name is required." };
      if (params.name.length > 200)
        return { success: false, message: "Organization name too long." };
      const existing = await storage.getOrganizations();
      if (existing.some((o: any) => (o.name || "").toLowerCase() === params.name.trim().toLowerCase()))
        return { success: false, message: `An organization named "${params.name}" already exists.` };
      const org = await storage.createOrganization({ name: params.name.trim() } as any);
      return {
        success: true,
        message: `Organization "${org.name}" created.`,
        data: { id: org.id, name: org.name },
      };
    },
  },

  {
    name: "onboarding_create_brand",
    description:
      "Create a new brand and link it to an organization (by organization name; may only be omitted when exactly one organization exists). Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    requiresConfirmation: true,
    surface: "brand_onboarding",
    parameters: {
      name: { type: "string", description: "Brand name", required: true },
      organizationName: { type: "string", description: "Organization to link the brand to (exact or contains match)" },
      description: { type: "string", description: "Brand description" },
      primaryColor: { type: "string", description: "Primary hex color (#RRGGBB)" },
      secondaryColor: { type: "string", description: "Secondary hex color (#RRGGBB)" },
      networkDisplayName: { type: "string", description: "Network display name (max 15 chars)" },
      esimAllowance: { type: "number", description: "eSIMs allowed (0–100)" },
    },
    handler: async (params) => {
      if (!params?.name || typeof params.name !== "string" || params.name.trim().length === 0)
        return { success: false, message: "Brand name is required." };
      if (params.name.length > 100)
        return { success: false, message: "Brand name too long (max 100 chars)." };
      if (params.primaryColor && !/^#[0-9A-Fa-f]{6}$/.test(params.primaryColor))
        return { success: false, message: "Primary color must be a hex like #FF5500." };
      if (params.secondaryColor && !/^#[0-9A-Fa-f]{6}$/.test(params.secondaryColor))
        return { success: false, message: "Secondary color must be a hex code." };
      if (params.networkDisplayName && params.networkDisplayName.length > 15)
        return { success: false, message: "Network display name max 15 chars." };
      if (
        params.esimAllowance !== undefined &&
        (typeof params.esimAllowance !== "number" ||
          params.esimAllowance < 0 ||
          params.esimAllowance > 100)
      )
        return { success: false, message: "eSIM allowance must be 0–100." };
      const orgs = await storage.getOrganizations();
      if (orgs.length === 0)
        return {
          success: false,
          message: "No organization exists yet. Create one first (onboarding_create_organization).",
        };
      if (!params.organizationName && orgs.length > 1)
        return {
          success: false,
          message: `More than one organization exists (${(orgs as any[]).map((o: any) => o.name).join(", ")}). Specify organizationName so the brand is linked to the right one.`,
        };
      let organizationId = orgs[0].id;
      if (params.organizationName && typeof params.organizationName === "string") {
        const q = params.organizationName.trim().toLowerCase();
        const matches = (orgs as any[]).filter((o: any) => (o.name || "").toLowerCase().includes(q));
        if (matches.length === 0)
          return { success: false, message: `No organization matched "${params.organizationName}".` };
        if (matches.length > 1)
          return {
            success: false,
            message: `Multiple organizations matched "${params.organizationName}": ${matches.map((o: any) => o.name).join(", ")}. Be more specific.`,
          };
        organizationId = matches[0].id;
      }
      const existing = await storage.getBrands();
      if (existing.some((b) => b.name.toLowerCase() === params.name.trim().toLowerCase()))
        return { success: false, message: `A brand named "${params.name}" already exists.` };
      const brand = await storage.createBrand({
        name: params.name.trim(),
        description: params.description || null,
        organizationId,
        primaryColor: params.primaryColor || null,
        secondaryColor: params.secondaryColor || null,
        networkDisplayName: params.networkDisplayName || null,
        esimAllowance: params.esimAllowance || 0,
        status: "active",
      });
      return {
        success: true,
        message: `Brand "${brand.name}" created and linked to its organization.`,
        data: { id: brand.id, name: brand.name, status: brand.status, organizationId },
      };
    },
  },

  {
    name: "onboarding_status",
    description:
      "Check launch readiness for one brand (by name) or all brands. Reports each brand's full pre-launch checklist: organization link, active wholesale contract, default billing payment method, network configuration, developer API credentials per environment (dev/staging/sandbox/production, configured vs. missing), and integration test progress (passed/failed/not tested). Use it to answer 'what is brand X missing to launch?' or 'which brands are launch-ready?'. Returns status flags and counts only — never credential or payment values.",
    requiredRoles: ["owner", "admin"],
    surface: "brand_onboarding",
    parameters: {
      brandName: { type: "string", description: "Optional brand name filter (exact or contains)." },
    },
    handler: async (params) => {
      const { computeDeveloperOnboarding } = await import("../developer-onboarding");
      let rows = await computeDeveloperOnboarding();
      const q = typeof params?.brandName === "string" ? params.brandName.trim().toLowerCase() : "";
      if (q) {
        rows = rows.filter((r) => (r.brandName || "").toLowerCase().includes(q));
        if (rows.length === 0)
          return { success: false, message: `No brand matched "${params.brandName}".` };
      }
      const total = rows.length;
      const data = rows.slice(0, 25).map((r) => ({
        brand: r.brandName,
        status: r.brandStatus,
        organization: r.organization,
        readiness: r.readiness,
        ready: r.readiness === "ready",
        missing: r.missing,
        apiCredentials: {
          configuredEnvironments: Object.entries(r.credentials)
            .filter(([, ok]) => ok)
            .map(([env]) => env),
          missingEnvironments: Object.entries(r.credentials)
            .filter(([, ok]) => !ok)
            .map(([env]) => env),
        },
        integrationTests: r.tests.hasChecklist
          ? { total: r.tests.total, passed: r.tests.passed, failed: r.tests.failed, notTested: r.tests.notTested }
          : { checklist: "none" },
        checklist: r.checklist.map((i) => ({ item: i.label, done: i.done, detail: i.detail })),
      }));
      const readyCount = rows.filter((r) => r.readiness === "ready").length;
      return {
        success: true,
        message: `Launch readiness for ${data.length} brand(s)${total > 25 ? " (showing first 25)" : ""}: ${readyCount} ready, ${total - readyCount} with gaps. Credentials and tests are managed on the Developers page; contracts, payments, and network configs on Brand Management.`,
        data,
      };
    },
  },

  {
    name: "search_api_docs",
    description:
      "Search the platform's live API documentation (OpenAPI spec) for endpoints matching a keyword — e.g. 'brand', 'organization', 'payment method', 'wholesale contract', 'esim'. Returns method + path + summary so you can point people at the right API during onboarding.",
    requiredRoles: ["owner", "admin"],
    surface: "brand_onboarding",
    parameters: {
      query: { type: "string", description: "Keyword to search endpoint paths, summaries, and tags for.", required: true },
      limit: { type: "number", description: "Max results (default 12, max 25)." },
    },
    handler: async (params) => {
      const query = typeof params?.query === "string" ? params.query.trim().toLowerCase() : "";
      if (!query || query.length < 2)
        return { success: false, message: "Provide a search keyword (at least 2 characters)." };
      const spec = getOpenApiSpec();
      if (!spec?.paths)
        return { success: false, message: "API documentation is not available right now." };
      const rawLimit = Number(params?.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 25) : 12;
      const httpMethods = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
      const matches: Array<{ method: string; path: string; summary: string; tags: string[] }> = [];
      for (const [p, ops] of Object.entries(spec.paths as Record<string, any>)) {
        if (!ops || typeof ops !== "object") continue;
        for (const [method, op] of Object.entries(ops as Record<string, any>)) {
          if (!httpMethods.has(method) || !op || typeof op !== "object") continue;
          const summary = typeof op.summary === "string" ? op.summary : "";
          const tags = Array.isArray(op.tags) ? op.tags.filter((t: any) => typeof t === "string") : [];
          const hay = `${method} ${p} ${summary} ${tags.join(" ")}`.toLowerCase();
          if (hay.includes(query)) {
            matches.push({ method: method.toUpperCase(), path: p, summary, tags });
          }
        }
      }
      return {
        success: true,
        message: matches.length
          ? `Found ${matches.length} documented endpoint(s) matching "${query}"${matches.length > limit ? ` (showing first ${limit})` : ""}. The full interactive docs live at /api-docs.`
          : `No documented endpoints matched "${query}". Try a broader keyword; the full docs live at /api-docs.`,
        data: matches.slice(0, limit),
      };
    },
  },

  // -------------------------------------------------------------------------
  // My Network 360 agent tools (Task #548) — surface: "me_network360".
  // SUBSCRIBER-scoped: every tool operates ONLY on ctx.userId (the
  // authenticated caller). No tool accepts a target-user parameter, so the
  // agent can never read or change another subscriber's data. All handlers
  // delegate to server/network360-user.ts — the same server-validated
  // functions the /api/v1/me/network360/* UI endpoints use.
  // -------------------------------------------------------------------------
  {
    name: "my_connectivity_state",
    description:
      "Get the caller's own connectivity state: their plan's home countries, roaming support and whether roaming is currently on, per-country network steering setup (available networks, steering mode, their preferred network), and coverage categories including the informational 'Everywhere (in-flight & satellite)' category.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      const { getMyConnectivityState } = await import("../network360-user");
      const state = await getMyConnectivityState(ctx.userId);
      if (!state.hasSubscription)
        return { success: true, message: "You don't have an active subscription yet.", data: state };
      return {
        success: true,
        message: `Connectivity state for your ${state.subscription.planName ?? "current"} plan.`,
        data: state,
      };
    },
  },
  {
    name: "my_usage_summary",
    description:
      "Show the caller's own data allowance and data left, as reported by the carrier. Does not include voice or messages. Their data only.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      // Carrier balances only: the usage simulator must never reach a customer's chat.
      const { getUserPlanBalances } = await import("../oxio-plan-balances");
      const { lines } = await getUserPlanBalances(ctx.userId);
      if (!lines.length) return { success: true, message: "There is no active line on your account yet, so there is no usage to show." };
      if (lines.every((l) => l.status === "unavailable"))
        return { success: false, message: "Your data balance isn't available from the carrier right now. Please try again later." };
      const gb = (kb: number | null) => (kb === null ? null : Math.round((kb / 1_048_576) * 100) / 100);
      return {
        success: true,
        message: "Data balances reported by the carrier.",
        data: lines.map((l) => ({
          balanceStatus: l.status,
          updatedAt: l.updatedAt,
          plans: l.plans.map((p) => ({
            name: p.displayName,
            status: p.status,
            data: p.dataBalances.map((d) => ({ totalGB: gb(d.initialKB), leftGB: gb(d.remainingKB), unlimited: d.unlimited })),
          })),
        })),
      };
    },
  },
  {
    name: "my_carrier_options",
    description:
      "Show the caller's per-country carrier options: the networks available in each country of their plan (with primary/secondary/tertiary priority), live network status from operations alerts, which network they prefer, and whether they are allowed to set a preference. Includes the informational in-flight/satellite category when their plan has it.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      const { getMyCarrierMatrix } = await import("../network360-user");
      const matrix = await getMyCarrierMatrix(ctx.userId);
      if (!matrix.hasSubscription)
        return { success: true, message: "You don't have an active subscription yet.", data: matrix };
      return {
        success: true,
        message: matrix.countries.length
          ? `Carrier options across ${matrix.countries.length} country(ies).`
          : "Your plan has no per-country network steering configured — the network is chosen automatically.",
        data: matrix,
      };
    },
  },
  {
    name: "my_network_alerts",
    description:
      "List active network alerts relevant to the caller's plan footprint (their home and roaming countries). Read-only, no other subscribers' data.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      const { getMyAlerts } = await import("../network360-user");
      const result = await getMyAlerts(ctx.userId);
      if (!result.hasSubscription)
        return { success: true, message: "You don't have an active subscription yet.", data: result };
      return {
        success: true,
        message: result.alerts.length
          ? `${result.alerts.length} active alert(s) may affect your coverage.`
          : "No active network alerts affect your coverage right now.",
        data: result,
      };
    },
  },
  {
    name: "my_connection_quality",
    description:
      "Show the caller's own live connection picture: signal quality, current network and type, roaming state, recent network attach events, and their data sessions. Their line only.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      const { getRecentNetworkSessionsForUser } = await import("../storage");
      // Without recorded sessions the telemetry source falls back to sample data.
      if (!(await getRecentNetworkSessionsForUser(ctx.userId, 1)).length)
        return { success: true, message: "There are no network readings for your line yet, so I can't see your signal, network or location." };
      const { getMyObservability } = await import("../network360-user");
      const obs = await getMyObservability(ctx.userId);
      return {
        success: true,
        message: `You are ${obs.quality.connectionStatus} on ${obs.quality.currentNetwork} (${obs.quality.networkType}), signal ${obs.quality.signalQuality}.`,
        data: obs,
      };
    },
  },
  {
    name: "check_trip_readiness",
    description:
      "Check whether the caller is ready to travel to a destination country: coverage on their plan (home or roaming), whether roaming is on, network options at the destination, and any active network alerts there. Returns a per-item checklist.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {
      destinationCountry: {
        type: "string",
        description: "Destination country name, e.g. 'Mexico' or 'Canada'.",
        required: true,
      },
    },
    handler: async (args, ctx) => {
      const dest = typeof args?.destinationCountry === "string" ? args.destinationCountry.trim() : "";
      if (!dest) return { success: false, message: "Provide a destination country." };
      const { checkTripReadiness } = await import("../network360-user");
      const result = await checkTripReadiness(ctx.userId, dest);
      return {
        success: true,
        message: result.ready
          ? `You're all set for ${result.destinationCountry}.`
          : `Not fully ready for ${result.destinationCountry} — see the checklist.`,
        data: result,
      };
    },
  },
  {
    name: "set_my_roaming",
    description:
      "Turn the caller's own roaming on or off. Server-validated: only works when their plan includes roaming. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      enabled: { type: "boolean", description: "true to turn roaming on, false to turn it off.", required: true },
    },
    handler: async (args, ctx) => {
      const enabled = args?.enabled === true || args?.enabled === "true";
      const { setMyRoaming } = await import("../network360-user");
      try {
        const result = await setMyRoaming(ctx.userId, enabled);
        return {
          success: true,
          message: `Roaming is now ${result.roamingEnabled ? "ON" : "OFF"} (${result.roamingType}).`,
          data: result,
        };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not update roaming." };
      }
    },
  },
  {
    name: "set_my_network_preference",
    description:
      "Set the caller's preferred network for one country on their multi-country plan. Server-validated: the country must have user steering enabled on their plan and the network must be one of that country's configured carriers. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      country: { type: "string", description: "Country to set the preference for.", required: true },
      carrier: { type: "string", description: "Network/carrier name to prefer in that country.", required: true },
    },
    handler: async (args, ctx) => {
      const country = typeof args?.country === "string" ? args.country.trim() : "";
      const carrier = typeof args?.carrier === "string" ? args.carrier.trim() : "";
      if (!country || !carrier) return { success: false, message: "Provide both a country and a network name." };
      const { setMySteeringPreference } = await import("../network360-user");
      try {
        const result = await setMySteeringPreference(ctx.userId, country, carrier);
        return {
          success: true,
          message: `Preferred network in ${result.country} set to ${result.preferredCarrier}.`,
          data: result,
        };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not set the network preference." };
      }
    },
  },
  {
    name: "list_connectivity_events",
    description: "List the caller's own AI agent tasks, including draft/scheduled status and ids. Use before editing or cancelling; clarify ambiguous matches. Simulation schedules are not proof of real execution.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    parameters: {},
    handler: async (_args, ctx) => {
      const { listConnectivityEvents } = await import("../connectivity-events");
      return { success: true, message: "Your own tasks; simulation tasks perform no real actions.", data: await listConnectivityEvents(ctx.userId) };
    },
  },
  {
    name: "create_connectivity_event",
    description:
      "Create a caller-owned simulation task. Personal assistance (replacement parts, comparisons, claims, business contact) uses scheduled_call, never research. Default an undated request to status draft, triggerType time, scheduleMode one_time. Schedule only on explicit request with a future ISO date/time. Recipient and cloned-voice preference are optional; no calls, voice synthesis, purchases or network actions occur. Requires explicit confirmation.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      kind: { type: "string", enum: ["scheduled_call", "data_priority", "network_preference", "call_handling"], description: "Use scheduled_call for personal-assistance simulations.", required: true },
      triggerType: { type: "string", enum: ["time", "location", "both"], description: "Declared trigger; location needs a label.", required: true },
      scheduleMode: { type: "string", enum: ["one_time", "recurring", "until_target"], description: "Declared schedule mode.", required: true },
      title: { type: "string", description: "Short title shown on the caller's event tile.", required: true },
      status: { type: "string", enum: ["draft", "scheduled"], description: "Draft unless the user explicitly requests scheduling." },
      scheduleStart: { type: "string", description: "Future ISO date/time with timezone, required only for scheduled tasks. Omit for undated drafts." },
      scheduleEnd: { type: "string", description: "Optional ISO date/time when the event ends." },
      recurrence: { type: "string", enum: ["daily", "weekly", "monthly"], description: "Recurrence for repeated tasks." },
      locationLabel: { type: "string", description: "User-declared place label, required for location or both triggers." },
      targetDefinition: { type: "object", description: "Until-target definition, for example { target: 4, label: 'quotes' }." },
      targetProgress: { type: "integer", description: "Initial progress for an until-target event." },
      details: { type: "object", description: "Kind-specific details: call recipient/purpose/useClonedVoice; priority; country/carrier; or call-handling mode." },
    },
    prepareConfirmation: async (args) => {
      try {
        const { validateConnectivityTaskInput } = await import("../connectivity-events");
        const value = validateConnectivityTaskInput(args);
        return { ready: true, args: value,
          confirmationSummary: `Create "${value.title}" as ${value.status}${value.scheduleStart ? ` at ${value.scheduleStart.toISOString()}` : " (not scheduled)"}? Simulation — no real action performed.` };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error.message || "Check the task details." } };
      }
    },
    handler: async (args, ctx) => {
      try {
        const { createConnectivityEvent } = await import("../connectivity-events");
        const event = await createConnectivityEvent(ctx.userId, {
          ...args,
          origin: "agent",
          scheduleStart: args?.scheduleStart,
          scheduleEnd: args?.scheduleEnd ?? null,
        });
        if (!event) return { success: false, message: "Could not create the connectivity event." };
        return {
          success: true,
          message: `Created "${event.title}" as ${event.status}. Simulation — no real action performed. Visible in AI agent tasks.`,
          data: event,
        };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not create the connectivity event." };
      }
    },
  },
  {
    name: "cancel_connectivity_event",
    description:
      "Cancel one of the caller's own upcoming contextual connectivity events by its event id. Linked scheduled calls are cancelled too. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      eventId: { type: "integer", description: "The caller's own connectivity event id.", required: true },
    },
    handler: async (args, ctx) => {
      const eventId = Number(args?.eventId);
      if (!Number.isInteger(eventId)) return { success: false, message: "Provide a valid event id." };
      try {
        const { cancelConnectivityEvent } = await import("../connectivity-events");
        const event = await cancelConnectivityEvent(ctx.userId, eventId);
        if (!event) return { success: false, message: "That connectivity event was not found." };
        return { success: true, message: `Connectivity event "${event.title}" is cancelled.`, data: event };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not cancel the connectivity event." };
      }
    },
  },
  {
    name: "update_connectivity_event",
    description:
      "Edit the caller's own simulation draft or scheduled task. Set status scheduled with a future date only on explicit scheduling request; set draft to remove scheduling. No real actions occur. Kind stays fixed. Requires explicit confirmation.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      eventId: { type: "integer", description: "The caller's own upcoming connectivity event id.", required: true },
      title: { type: "string", description: "Optional replacement title." },
      status: { type: "string", enum: ["draft", "scheduled"], description: "Draft to unschedule; scheduled only with explicit user request." },
      scheduleStart: { type: "string", description: "Optional replacement ISO start time." },
      scheduleEnd: { type: "string", description: "Optional replacement ISO end time." },
      triggerType: { type: "string", enum: ["time", "location", "both"], description: "Optional trigger." },
      scheduleMode: { type: "string", enum: ["one_time", "recurring", "until_target"], description: "Optional schedule mode." },
      recurrence: { type: "string", enum: ["daily", "weekly", "monthly"], description: "Optional recurrence." },
      locationLabel: { type: "string", description: "Optional declared place label." },
      targetDefinition: { type: "object", description: "Optional until-target definition." },
      details: { type: "object", description: "Optional kind-specific details." },
    },
    prepareConfirmation: async (args, ctx) => {
      const id = Number(args?.eventId);
      if (!Number.isInteger(id)) return { ready: false, result: { success: false, message: "Provide a valid task id." } };
      const { getConnectivityEvent, validateConnectivityTaskInput } = await import("../connectivity-events");
      const existing = await getConnectivityEvent(ctx.userId, id);
      if (!existing) return { ready: false, result: { success: false, message: "That task was not found." } };
      if (existing.details?.simulation !== true || existing.scheduledCallId || existing.acrRuleKey ||
          !["draft", "scheduled", "upcoming"].includes(existing.status)) {
        return { ready: false, result: { success: false, message: "Only simulation drafts and scheduled tasks can be edited." } };
      }
      try {
        const value = validateConnectivityTaskInput({ ...existing,
          status: existing.status === "upcoming" ? "scheduled" : existing.status,
          ...args, details: { ...existing.details, ...args.details } });
        return { ready: true, args: { ...value, eventId: id },
          confirmationSummary: `Update "${value.title}" to ${value.status}${value.scheduleStart ? ` at ${value.scheduleStart.toISOString()}` : " (not scheduled)"}? Simulation — no real action performed.` };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error.message || "Check the task details." } };
      }
    },
    handler: async (args, ctx) => {
      const eventId = Number(args?.eventId);
      if (!Number.isInteger(eventId)) return { success: false, message: "Provide a valid connectivity event id." };
      try {
        const { updateConnectivityEvent } = await import("../connectivity-events");
        const { eventId: _eventId, ...changes } = args || {};
        const event = await updateConnectivityEvent(ctx.userId, eventId, changes);
        if (!event) return { success: false, message: "That upcoming connectivity event was not found." };
        return { success: true, message: `Updated "${event.title}".`, data: event };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not update the connectivity event." };
      }
    },
  },

  {
    name: "invite_a_friend",
    description:
      "Invite a friend to the platform by email as a referral from the caller. Creates a standard pending invitation with role 'user' and the caller as inviter (the service stays invite-only — no account is created directly). Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["user", "tester"],
    surface: "me_network360",
    requiresConfirmation: true,
    parameters: {
      email: { type: "string", description: "The friend's email address to invite.", required: true },
    },
    handler: async (args, ctx) => {
      const email = typeof args?.email === "string" ? args.email.trim() : "";
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { success: false, message: "Please provide a valid email address to invite." };
      }
      try {
        // Task #748: check active-invite cap before proceeding.
        const { getReferralSummary } = await import("../referral");
        const summary = await getReferralSummary(ctx.userId);
        if (summary.used >= summary.cap) {
          return {
            success: false,
            message: `You've reached the limit of ${summary.cap} active invites. Retract an existing pending invite to free up a slot, then try again.`,
          };
        }
        const { db } = await import("@shared/db");
        const { users } = await import("@shared/schema");
        const { eq } = await import("drizzle-orm");
        const [referrer] = await db.select().from(users).where(eq(users.id, ctx.userId));
        if (!referrer) return { success: false, message: "Could not load your account." };
        const { createReferralInvite } = await import("../referral");
        // Role is hard-coded to "user" inside createReferralInvite; duplicates
        // return the same generic success so account existence never leaks.
        const result = await createReferralInvite(referrer, email);
        return { success: result.ok, message: result.message };
      } catch (e: any) {
        console.error("[invite_a_friend] error:", e?.message);
        return { success: false, message: "Something went wrong sending the invitation. Please try again." };
      }
    },
  },

  // -------------------------------------------------------------------------
  // AI Harness scoped-memory tools (Task #635) — surface: "harness".
  // Per-user durable memory notes the harness reads into its context. Writes
  // are confirmation-gated via the standard pending-confirmation flow.
  // -------------------------------------------------------------------------
  {
    name: "harness_list_memory",
    description:
      "List the caller's durable AI Harness memory notes (per-user scoped memory the harness reads into its context each session).",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    parameters: {},
    handler: async (_args, ctx) => {
      const { listMemoryNotes } = await import("../harness-store");
      const notes = await listMemoryNotes(ctx.userId);
      return {
        success: true,
        message: `You have ${notes.length} memory note(s).`,
        data: notes.map((n) => ({ id: n.id, content: n.content, updatedAt: n.updatedAt })),
      };
    },
  },
  {
    name: "harness_add_memory",
    description:
      "Save a new durable memory note for the caller (per-user scoped memory). Use for stable preferences or facts worth remembering across sessions. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    requiresConfirmation: true,
    parameters: {
      content: { type: "string", description: "The memory note to save (max 1000 chars).", required: true },
    },
    handler: async (args, ctx) => {
      const { addMemoryNote } = await import("../harness-store");
      try {
        const note = await addMemoryNote(ctx.userId, args?.content);
        return { success: true, message: "Memory note saved.", data: { id: note.id, content: note.content } };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not save the memory note." };
      }
    },
  },
  {
    name: "harness_update_memory",
    description:
      "Update an existing AI Harness memory note by id (per-user scoped memory). Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    requiresConfirmation: true,
    parameters: {
      id: { type: "string", description: "Memory note id (full id or the 8-char prefix shown in context).", required: true },
      content: { type: "string", description: "Replacement note content (max 1000 chars).", required: true },
    },
    handler: async (args, ctx) => {
      const { listMemoryNotes, updateMemoryNote } = await import("../harness-store");
      const idArg = typeof args?.id === "string" ? args.id.trim() : "";
      if (!idArg) return { success: false, message: "Memory note id is required." };
      const notes = await listMemoryNotes(ctx.userId);
      const note = notes.find((n) => n.id === idArg || n.id.startsWith(idArg));
      if (!note) return { success: false, message: `No memory note matched id "${idArg}".` };
      try {
        const ok = await updateMemoryNote(ctx.userId, note.id, args?.content);
        return ok
          ? { success: true, message: "Memory note updated.", data: { id: note.id } }
          : { success: false, message: "Memory note not found." };
      } catch (e: any) {
        return { success: false, message: e?.message || "Could not update the memory note." };
      }
    },
  },
  {
    name: "harness_remove_memory",
    description:
      "Delete an AI Harness memory note by id (per-user scoped memory). Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    requiresConfirmation: true,
    parameters: {
      id: { type: "string", description: "Memory note id (full id or the 8-char prefix shown in context).", required: true },
    },
    handler: async (args, ctx) => {
      const { listMemoryNotes, deleteMemoryNote } = await import("../harness-store");
      const idArg = typeof args?.id === "string" ? args.id.trim() : "";
      if (!idArg) return { success: false, message: "Memory note id is required." };
      const notes = await listMemoryNotes(ctx.userId);
      const note = notes.find((n) => n.id === idArg || n.id.startsWith(idArg));
      if (!note) return { success: false, message: `No memory note matched id "${idArg}".` };
      const ok = await deleteMemoryNote(ctx.userId, note.id);
      return ok
        ? { success: true, message: "Memory note deleted.", data: { id: note.id } }
        : { success: false, message: "Memory note not found." };
    },
  },
  // -------------------------------------------------------------------------
  // Walkthrough lifecycle tools (Task #777). Harness-only, Admin/Owner-only,
  // and deliberately narrow: no publish/media-unlock tool exists.
  // -------------------------------------------------------------------------
  {
    name: "harness_walkthrough_propose",
    description:
      "Side-effect-free: match a natural-language documentation request to an existing walkthrough or propose a schema-valid scenario using only approved routes. Never queues or writes.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    parameters: {
      prompt: { type: "string", description: "What the Owner/Admin wants documented.", required: true },
    },
    handler: async (args) => {
      try {
        const { proposeWalkthrough } = await import("../walkthrough-lifecycle");
        const result = await proposeWalkthrough(args?.prompt);
        return { success: true, message: `Walkthrough proposal result: ${result.mode}. No changes were made.`, data: result };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not prepare a walkthrough proposal." };
      }
    },
  },
  {
    name: "harness_walkthrough_list",
    description: "List walkthrough scenarios and each scenario's latest capture run. Read-only.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    parameters: {},
    handler: async () => {
      const { listWalkthroughScenarios } = await import("../walkthrough-lifecycle");
      const scenarios = await listWalkthroughScenarios();
      return { success: true, message: `Found ${scenarios.length} walkthrough scenario(s).`, data: scenarios };
    },
  },
  {
    name: "harness_walkthrough_inspect",
    description:
      "Inspect a scenario's latest capture, canonical article status, media lock state, and capture readiness. Provide scenarioId or runId. Read-only.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    parameters: {
      scenarioId: { type: "string", description: "Walkthrough scenario id." },
      runId: { type: "string", description: "Walkthrough run id." },
    },
    handler: async (args) => {
      try {
        const { inspectWalkthroughLifecycle } = await import("../walkthrough-lifecycle");
        const data = await inspectWalkthroughLifecycle(args || {});
        return { success: true, message: "Walkthrough capture and article status loaded.", data };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not inspect walkthrough status." };
      }
    },
  },
  {
    name: "harness_walkthrough_create_scenario",
    description:
      "Create one proposed walkthrough scenario after explicit confirmation. Accepts only the scenario schema's declarative fields and approved routes; scripts/selectors are rejected. Does not queue capture.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    requiresConfirmation: true,
    parameters: {
      proposal: { type: "object", description: "The complete proposal returned by harness_walkthrough_propose.", required: true },
    },
    prepareConfirmation: async (args) => {
      try {
        const { validateWalkthroughProposal } = await import("../walkthrough-lifecycle");
        const proposal = validateWalkthroughProposal(args?.proposal);
        return {
          ready: true,
          args: { proposal },
          confirmationSummary: `Create walkthrough scenario "${proposal.title}" (${proposal.steps.length} approved route step(s)); do not queue capture.`,
        };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error?.message || "Invalid walkthrough proposal." } };
      }
    },
    handler: async (args, ctx) => {
      try {
        const { createWalkthroughScenario } = await import("../walkthrough-lifecycle");
        const scenario = await createWalkthroughScenario(args?.proposal, ctx.userId);
        return { success: true, message: `Walkthrough scenario "${scenario.title}" created. Capture was not queued.`, data: scenario };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not create walkthrough scenario." };
      }
    },
  },
  {
    name: "harness_walkthrough_queue_capture",
    description:
      "Queue a new capture for an active scenario after explicit confirmation and readiness preflight. This is separate from scenario creation and retry.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    requiresConfirmation: true,
    parameters: {
      scenarioId: { type: "string", description: "Active walkthrough scenario id.", required: true },
    },
    prepareConfirmation: async (args) => {
      try {
        const { inspectWalkthroughLifecycle } = await import("../walkthrough-lifecycle");
        const data = await inspectWalkthroughLifecycle({ scenarioId: String(args?.scenarioId || "") });
        if (!data.captureReadiness.available) {
          return { ready: false, result: { success: false, message: data.captureReadiness.reason || "Capture is not ready." } };
        }
        return {
          ready: true,
          args: { scenarioId: data.scenario.id, requestKey: crypto.randomUUID() },
          confirmationSummary: `Queue a new versioned capture for walkthrough "${data.scenario.title}".`,
        };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error?.message || "Capture preflight failed." } };
      }
    },
    handler: async (args, ctx) => {
      try {
        const { queueWalkthroughCapture } = await import("../walkthrough-lifecycle");
        if (!args.requestKey) return { success: false, message: "Request a new capture confirmation." };
        const data = await queueWalkthroughCapture(args.scenarioId, ctx.userId, args.requestKey);
        return { success: true, message: "Walkthrough capture queued.", data };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not queue walkthrough capture." };
      }
    },
  },
  {
    name: "harness_walkthrough_retry_capture",
    description: "Retry one failed capture as a fresh versioned run after explicit confirmation and readiness preflight.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    requiresConfirmation: true,
    parameters: {
      runId: { type: "string", description: "Failed walkthrough run id.", required: true },
    },
    prepareConfirmation: async (args) => {
      try {
        const { inspectWalkthroughLifecycle } = await import("../walkthrough-lifecycle");
        const data = await inspectWalkthroughLifecycle({ runId: String(args?.runId || "") });
        if (data.run?.status !== "failed") {
          return { ready: false, result: { success: false, message: "Only failed capture runs can be retried." } };
        }
        if (!data.captureReadiness.available) {
          return { ready: false, result: { success: false, message: data.captureReadiness.reason || "Capture is not ready." } };
        }
        return {
          ready: true,
          args: { runId: data.run.id },
          confirmationSummary: `Retry failed capture v${data.run.version} for walkthrough "${data.scenario.title}" as a new run.`,
        };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error?.message || "Retry preflight failed." } };
      }
    },
    handler: async (args, ctx) => {
      try {
        const { retryWalkthroughCapture } = await import("../walkthrough-lifecycle");
        const data = await retryWalkthroughCapture(args.runId, ctx.userId);
        return { success: true, message: "Walkthrough capture retry queued.", data };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not retry walkthrough capture." };
      }
    },
  },
  {
    name: "harness_walkthrough_preview_article",
    description:
      "Compose a canonical article preview from a ready capture without saving, publishing, or unlocking media. Read-only.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    parameters: {
      runId: { type: "string", description: "Ready walkthrough run id.", required: true },
      skipAi: { type: "boolean", description: "Use deterministic captions instead of AI prose (normally false)." },
    },
    handler: async (args) => {
      try {
        const { previewWalkthroughArticle } = await import("../walkthrough-lifecycle");
        const data = await previewWalkthroughArticle(String(args?.runId || ""), args?.skipAi === true);
        return { success: true, message: "Article preview composed. Nothing was saved or published.", data };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not preview walkthrough article." };
      }
    },
  },
  {
    name: "harness_walkthrough_save_draft",
    description:
      "Save a confirmed canonical Help Center draft for a ready run. Creates once, then versions/updates the same scenario-linked article. Always draft; never publishes or unlocks media.",
    requiredRoles: ["owner", "admin"],
    surface: "harness",
    allowedSources: ["harness-agent"],
    requiresConfirmation: true,
    parameters: {
      runId: { type: "string", description: "Ready walkthrough run id.", required: true },
      title: { type: "string", description: "Draft title.", required: true },
      summary: { type: "string", description: "Draft summary." },
      content: { type: "string", description: "Complete preview Markdown.", required: true },
      audienceRole: { type: "string", description: "engineer | retail | support | all" },
      category: { type: "string", description: "Help Center category." },
      market: { type: "string", description: "Market (defaults to all)." },
    },
    prepareConfirmation: async (args) => {
      try {
        const { inspectWalkthroughLifecycle } = await import("../walkthrough-lifecycle");
        const data = await inspectWalkthroughLifecycle({ runId: String(args?.runId || "") });
        if (data.run?.status !== "ready") {
          return { ready: false, result: { success: false, message: `Run is not ready (status: ${data.run?.status || "unknown"}).` } };
        }
        if (!args?.content || typeof args.content !== "string") {
          return { ready: false, result: { success: false, message: "Complete draft content is required." } };
        }
        return {
          ready: true,
          args: { ...args, runId: data.run.id },
          confirmationSummary: `${data.article ? "Update and version" : "Create"} the canonical draft article for walkthrough "${data.scenario.title}". It will remain draft and media will remain locked.`,
        };
      } catch (error: any) {
        return { ready: false, result: { success: false, message: error?.message || "Draft preflight failed." } };
      }
    },
    handler: async (args, ctx) => {
      try {
        const { saveCanonicalWalkthroughDraft } = await import("../walkthrough-lifecycle");
        const result = await saveCanonicalWalkthroughDraft(args.runId, args, ctx.userId);
        return {
          success: true,
          message: `Canonical walkthrough article ${result.action === "create" ? "created" : "updated/versioned"} as a draft. Media remains locked until normal publication.`,
          data: { article: result.article, action: result.action },
        };
      } catch (error: any) {
        return { success: false, message: error?.message || "Could not save canonical walkthrough draft." };
      }
    },
  },

  // -------------------------------------------------------------------------
  // LitHelp (Litigation Help) agent tools — surface: "lithelp".
  // Admin/Owner only, and every tool acts ONLY on ctx.userId (the signed-in
  // admin's own LitHelp settings and simulated tasks). Read-only plus one
  // confirm-gated settings write. No tool places, answers or records a call.
  // -------------------------------------------------------------------------
  {
    name: "lithelp_get_settings",
    description:
      "Read the caller's own LitHelp settings: voice mode (Dry / Wet / Kiedis), selected voice, and incoming-call handling (trigger, action, greeting, instructions).",
    requiredRoles: ["admin", "owner"],
    surface: "lithelp",
    parameters: {},
    handler: async (_args, ctx) => {
      const { getSettings, voiceLabel, VOICE_MODE_LABELS, TRIGGER_LABELS, ACTION_LABELS } = await import("../lithelp");
      const s = await getSettings(ctx.userId);
      return {
        success: true,
        message: "Your LitHelp settings.",
        data: {
          voiceMode: VOICE_MODE_LABELS[s.voiceMode],
          voice: voiceLabel(s.voice),
          incomingTrigger: TRIGGER_LABELS[s.incomingTrigger] ?? s.incomingTrigger,
          incomingAction: ACTION_LABELS[s.incomingAction] ?? s.incomingAction,
          greeting: s.greeting || null,
          instructions: s.instructions || null,
          forwardTo: s.forwardTo || null,
        },
      };
    },
  },
  {
    name: "lithelp_list_tasks",
    description:
      "List the caller's own LitHelp tasks (scheduled calls and personal ACR rules) with their SIMULATED status and whether a demo report exists. Nothing listed is a real call.",
    requiredRoles: ["admin", "owner"],
    surface: "lithelp",
    parameters: {},
    handler: async (_args, ctx) => {
      const { listTasks } = await import("../lithelp");
      const tasks = await listTasks(ctx.userId);
      return {
        success: true,
        message: `Found ${tasks.length} LitHelp task(s). All statuses are simulated.`,
        data: tasks.slice(0, 50).map((t) => ({
          id: t.id,
          kind: t.kind,
          title: t.title,
          recipient: t.recipient,
          scheduledAt: t.scheduledAt,
          recurrence: t.recurrence,
          summary: t.kind === "acr_task" ? t.summary : undefined,
          simulatedStatus: t.status,
          hasDemoReport: !!t.report,
        })),
      };
    },
  },
  {
    name: "lithelp_update_settings",
    description:
      "Change the caller's own LitHelp settings. Only saves preferences — it never places or answers a call and applies no audio processing. Write action — requires an explicit user confirmation turn before it runs.",
    requiredRoles: ["admin", "owner"],
    surface: "lithelp",
    requiresConfirmation: true,
    parameters: {
      voiceMode: { type: "string", description: "Voice mode label only (wetwhisper is shown to users as \"Wet\")", enum: ["dry", "wetwhisper", "kiedis"] },
      incomingTrigger: { type: "string", description: "When LitHelp handles incoming calls", enum: ["unanswered", "all_calls", "manual"] },
      incomingAction: { type: "string", description: "What LitHelp does", enum: ["answer_greeting", "take_message", "forward", "summarize_notify"] },
      greeting: { type: "string", description: "Greeting text (max 1000 chars)" },
      instructions: { type: "string", description: "Handling instructions (max 4000 chars)" },
    },
    handler: async (args, ctx) => {
      const { saveSettings, LITHELP_VOICE_MODES, INCOMING_TRIGGERS, INCOMING_ACTIONS } = await import("../lithelp");
      const patch: Record<string, string> = {};
      if (args?.voiceMode !== undefined) {
        if (!(LITHELP_VOICE_MODES as readonly string[]).includes(args.voiceMode)) return { success: false, message: "voiceMode must be dry, wetwhisper (shown as \"Wet\") or kiedis." };
        patch.voiceMode = args.voiceMode;
      }
      if (args?.incomingTrigger !== undefined) {
        if (!(INCOMING_TRIGGERS as readonly string[]).includes(args.incomingTrigger)) return { success: false, message: "Invalid incomingTrigger." };
        patch.incomingTrigger = args.incomingTrigger;
      }
      if (args?.incomingAction !== undefined) {
        if (!(INCOMING_ACTIONS as readonly string[]).includes(args.incomingAction)) return { success: false, message: "Invalid incomingAction." };
        patch.incomingAction = args.incomingAction;
      }
      if (args?.greeting !== undefined) {
        if (typeof args.greeting !== "string" || args.greeting.length > 1000) return { success: false, message: "Greeting must be text up to 1000 characters." };
        patch.greeting = args.greeting;
      }
      if (args?.instructions !== undefined) {
        if (typeof args.instructions !== "string" || args.instructions.length > 4000) return { success: false, message: "Instructions must be text up to 4000 characters." };
        patch.instructions = args.instructions;
      }
      if (!Object.keys(patch).length) return { success: false, message: "No setting to change was provided." };
      const saved = await saveSettings(ctx.userId, patch as any);
      return { success: true, message: "LitHelp settings saved (preferences only).", data: saved };
    },
  },
];

const TOOL_INDEX: Record<string, AssistantTool> = Object.fromEntries(
  TOOLS.map((t) => [t.name, t]),
);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getAvailableTools(
  role: ToolRole,
  surface: ToolSurface = "global",
  source?: ToolSource,
): AssistantTool[] {
  return TOOLS.filter(
    (t) =>
      t.requiredRoles.includes(role) &&
      isToolAllowedOnSurface(t, surface) &&
      (!t.allowedSources || !source || t.allowedSources.includes(source)),
  );
}

export function getToolByName(name: string): AssistantTool | undefined {
  return TOOL_INDEX[name];
}

export interface ToolInvocation {
  name: string;
  args: Record<string, any>;
  result: ToolResult;
}

const MAX_ARG_LEN = 200;

function sanitizeArgsForAudit(args: any): any {
  if (!args || typeof args !== "object") return args;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string") {
      out[k] = v.length > MAX_ARG_LEN ? `${v.slice(0, MAX_ARG_LEN)}…` : v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    } else {
      out[k] = "[omitted]";
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Write-action confirmation gate (Task #268)
// ---------------------------------------------------------------------------
//
// Any tool flagged `requiresConfirmation` is intercepted before the handler
// runs. The first invocation in a session always returns a needsConfirmation
// result describing what would happen — it is up to the assistant to relay
// that summary to the user. The handler only runs on a subsequent invocation
// in which:
//   1. A matching pending confirmation exists in the session (proves the
//      summary was issued in a previous chat turn), AND
//   2. The latest user-authored message in the current request contains an
//      explicit affirmation token (yes / confirm / proceed / etc).
//
// Both conditions are required so the model cannot self-confirm: even if it
// re-invokes the same tool twice in the same agent loop, the pending entry
// was created in this same request and is rejected; and even if a stale
// pending entry survives from an earlier request, the user must have typed
// a fresh "yes" in the current turn for it to be honoured.

interface PendingAiToolConfirmation {
  tool: string;
  argsHash: string;
  summary: string;
  args: any;
  // Unsanitised args needed to recompute the same argsHash when the user
  // re-confirms after a refresh / slide-out reopen (Task #272). Kept in the
  // server-side session only — never sent to the client untouched.
  argsRaw?: any;
  createdAt: number;
  // The assistant surface that created this pending confirmation. A pending
  // write raised from the BI assistant must never be visible to — or
  // confirmable/cancellable from — the global assistant, and vice versa.
  // Entries created before this field existed are treated as "global".
  surface?: ToolSurface;
}

const PENDING_TTL_MS = 10 * 60 * 1000;

const AFFIRMATION_RE =
  /\b(y|yes|yep|yeah|yup|confirm|confirmed|proceed|approve|approved|go ahead|do it|ok|okay|sure|please do)\b/i;

function canonicalize(v: any): any {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(canonicalize);
  return Object.keys(v)
    .sort()
    .reduce((acc: Record<string, any>, k) => {
      acc[k] = canonicalize(v[k]);
      return acc;
    }, {});
}

function hashArgs(args: any): string {
  try {
    const stable = JSON.stringify(canonicalize(args ?? {}));
    return crypto.createHash("sha256").update(stable).digest("hex").slice(0, 16);
  } catch {
    return "0";
  }
}

function getPendingList(req: Request): PendingAiToolConfirmation[] {
  const session: any = (req as any).session;
  if (!session) return [];
  if (!Array.isArray(session.pendingAiToolConfirmations)) {
    session.pendingAiToolConfirmations = [];
  }
  const now = Date.now();
  session.pendingAiToolConfirmations = session.pendingAiToolConfirmations.filter(
    (p: PendingAiToolConfirmation) => now - p.createdAt < PENDING_TTL_MS,
  );
  return session.pendingAiToolConfirmations;
}

function setPending(req: Request, entry: PendingAiToolConfirmation): void {
  const list = getPendingList(req);
  // Keyed by tool + argsHash + surface: an identical write raised from two
  // different surfaces (possible now that the harness reuses cross-surface
  // tools) must keep one independent pending entry per surface.
  const idx = list.findIndex(
    (p) =>
      p.tool === entry.tool &&
      p.argsHash === entry.argsHash &&
      pendingSurface(p) === pendingSurface(entry),
  );
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
}

// A pending entry belongs to a surface. Entries created before the `surface`
// field existed are treated as "global" so legacy sessions keep working.
function pendingSurface(p: PendingAiToolConfirmation): ToolSurface {
  return p.surface ?? "global";
}

function clearPending(
  req: Request,
  tool: string,
  argsHash: string,
  surface?: ToolSurface,
): boolean {
  const session: any = (req as any).session;
  if (!session || !Array.isArray(session.pendingAiToolConfirmations)) return false;
  const before = session.pendingAiToolConfirmations.length;
  session.pendingAiToolConfirmations = session.pendingAiToolConfirmations.filter(
    (p: PendingAiToolConfirmation) =>
      !(
        p.tool === tool &&
        p.argsHash === argsHash &&
        (surface === undefined || pendingSurface(p) === surface)
      ),
  );
  return session.pendingAiToolConfirmations.length < before;
}

// Public helpers (Task #272): list / cancel / execute pending confirmations
// from the chat surface so users can resume them after a page refresh or
// after closing and reopening the assistant slide-out.
export interface PendingConfirmationView {
  tool: string;
  argsHash: string;
  summary: string;
  args: Record<string, any>;
  createdAt: number;
  expiresAt: number;
}

// Task #505: callers must scope the listing to their own surface so the BI
// assistant never surfaces a pending global write (and vice versa). Defaults
// to "global" to preserve existing global-assistant behaviour.
export function listPendingConfirmations(
  req: Request,
  surface: ToolSurface = "global",
): PendingConfirmationView[] {
  const list = getPendingList(req).filter((p) => pendingSurface(p) === surface);
  return list.map((p) => ({
    tool: p.tool,
    argsHash: p.argsHash,
    summary: p.summary,
    args: (p.args && typeof p.args === "object" ? p.args : {}) as Record<string, any>,
    createdAt: p.createdAt,
    expiresAt: p.createdAt + PENDING_TTL_MS,
  }));
}

export function cancelPendingConfirmation(
  req: Request,
  tool: string,
  argsHash: string,
  surface: ToolSurface = "global",
): boolean {
  return clearPending(req, tool, argsHash, surface);
}

// Execute a pending confirmation directly (bypassing the LLM). Used by the
// chat surface when the user clicks "Confirm" on a confirmation card that was
// rehydrated from the server after a page refresh (Task #272). The role gate
// and audit log still apply.
export async function executePendingConfirmation(
  tool: string,
  argsHash: string,
  ctx: ToolContext,
  expectedSurface: ToolSurface = "global",
): Promise<ToolResult> {
  // Task #505: only ever look at pending entries that belong to the confirming
  if (isBrandScopedRequest(ctx.req) || (await resolveBrandAccess(ctx.req))?.scoped) {
    return {success:false,notPermitted:true,message:"Generic tools are unavailable in BrandAdmin mode"};
  }
  // surface. A global confirm endpoint can neither see nor clear a BI-scoped
  // pending write, and vice versa — a wrong-surface confirm simply finds
  // nothing and leaves the other surface's entry untouched.
  const list = getPendingList(ctx.req);
  const entry = list.find(
    (p) =>
      p.tool === tool &&
      p.argsHash === argsHash &&
      pendingSurface(p) === expectedSurface,
  );
  if (!entry) {
    return {
      success: false,
      message:
        "No matching pending confirmation was found. It may have expired or already been resolved.",
    };
  }
  const toolDef = getToolByName(tool);
  if (!toolDef) {
    clearPending(ctx.req, tool, argsHash, expectedSurface);
    return { success: false, message: `Unknown tool: ${tool}` };
  }
  // Defence-in-depth: the tool's own declared surface must also match. This
  // should always hold because the entry was created with its tool's surface,
  // but we never clear a foreign-surface entry here.
  if (!isToolAllowedOnSurface(toolDef, expectedSurface)) {
    return {
      success: false,
      notPermitted: true,
      message: `Tool "${tool}" is not available on this assistant.`,
    };
  }
  if (!toolDef.requiredRoles.includes(ctx.role)) {
    return {
      success: false,
      notPermitted: true,
      message: `Tool "${tool}" is not permitted for your role (${ctx.role}).`,
    };
  }
  // Clear before running so a repeat click requires a fresh confirmation.
  clearPending(ctx.req, tool, argsHash, expectedSurface);
  let result: ToolResult;
  try {
    result = await toolDef.handler(entry.argsRaw ?? {}, ctx);
  } catch (err: any) {
    console.error(`[AI Tool ${tool}] confirmed-invoke error:`, err?.message || err);
    result = {
      success: false,
      message: `Failed to execute ${tool}: ${err?.message || "unknown error"}`,
    };
  }
  try {
    const summary = (result.message || "").slice(0, 200);
    await logUserActivity(
      ctx.userId,
      "ai_assistant_tool_confirmed_invoked",
      "ai",
      `AI tool ${tool}: user-confirmed — ${result.success ? "ok" : "fail"} — ${summary}`,
      ctx.req,
      "ai_tool",
      null,
      {
        source: "chat-confirmation-card",
        tool,
        role: ctx.role,
        args: entry.args,
        success: result.success,
      },
    );
  } catch { /* audit best-effort */ }
  return result;
}

// Public helpers for the cancel-pending endpoint (Task #273).
export function hashAiToolArgs(args: any): string {
  return hashArgs(args);
}

export function clearPendingAiTool(
  req: Request,
  tool: string,
  argsHash: string,
  surface: ToolSurface = "global",
): boolean {
  return clearPending(req, tool, argsHash, surface);
}

export function findPendingAiTool(
  req: Request,
  tool: string,
  argsHash: string,
  surface: ToolSurface = "global",
): { tool: string; argsHash: string; summary: string } | null {
  const list = getPendingList(req);
  const match = list.find(
    (p) =>
      p.tool === tool &&
      p.argsHash === argsHash &&
      pendingSurface(p) === surface,
  );
  if (!match) return null;
  return { tool: match.tool, argsHash: match.argsHash, summary: match.summary };
}

function getRequestLocalCreated(req: Request): Set<string> {
  const r = req as any;
  if (!(r.__aiConfirmsCreatedThisRequest instanceof Set)) {
    r.__aiConfirmsCreatedThisRequest = new Set<string>();
  }
  return r.__aiConfirmsCreatedThisRequest as Set<string>;
}

function summarizeWriteAction(tool: string, args: any): string {
  const a = args || {};
  switch (tool) {
    case "create_brand":
      return `Create a new brand "${a.name ?? ""}"${a.description ? ` — ${String(a.description).slice(0, 80)}` : ""}.`;
    case "create_plan":
      return `Create a new plan "${a.name ?? ""}" (price ${a.price ?? "0"} ${a.currency ?? "USD"}, ${a.generalDataAmount ?? "?"}${a.generalDataUnit ?? "GB"} data).`;
    case "create_organization":
      return `Create a new organization "${a.name ?? ""}".`;
    case "update_plan_status":
      return `Update plan "${a.planName ?? ""}" status to "${a.status ?? ""}".`;
    case "update_brand": {
      const fields: string[] = [];
      if (a.status) fields.push(`status=${a.status}`);
      if (a.primaryColor) fields.push(`primaryColor=${a.primaryColor}`);
      if (a.networkDisplayName !== undefined) fields.push(`networkDisplayName=${a.networkDisplayName}`);
      return `Update brand "${a.brandName ?? ""}"${fields.length ? ` (${fields.join(", ")})` : ""}.`;
    }
    case "delete_plan":
      return `Permanently delete plan "${a.planName ?? ""}".`;
    case "delete_brand":
      return `Permanently delete brand "${a.brandName ?? ""}".`;
    case "suspend_service":
      return `Suspend (pause) the Dot line for subscriber ${a.email ?? ""}.`;
    case "deactivate_service":
      return `Deactivate the Dot line for subscriber ${a.email ?? ""}.`;
    case "reactivate_line":
      return `Reactivate the Dot line for subscriber ${a.email ?? ""}.`;
    case "sim_swap":
      return `Swap the SIM (${a.newSimType ?? "EMBEDDED"}) on subscriber ${a.email ?? ""}'s line${a.newIccid ? ` to ICCID ${a.newIccid}` : ""}.`;
    case "change_number":
      return `Change subscriber ${a.email ?? ""}'s Dot number${a.phoneNumber ? ` to ${a.phoneNumber}` : a.preferredAreaCode ? ` (area code ${a.preferredAreaCode})` : ""}.`;
    case "submit_port_in":
      return `Submit a port-in of ${a.phoneNumber ?? ""} onto subscriber ${a.email ?? ""}'s line.`;
    case "update_subscriber_profile": {
      const f: string[] = [];
      for (const k of ["firstName", "lastName", "newEmail", "contactPhoneNumber", "address1", "city", "state", "postalCode", "country"]) {
        if (a[k] !== undefined && a[k] !== "") f.push(k);
      }
      return `Update subscriber ${a.email ?? ""}'s Dot profile${f.length ? ` (${f.join(", ")})` : ""}.`;
    }
    case "send_sms":
      return `Send an SMS to subscriber ${a.email ?? ""}: "${String(a.body ?? "").slice(0, 60)}".`;
    case "top_up_subscriber_global_payg":
      return "Request an additional 10 GB Global PAYG allotment for the selected subscriber using a test payment. No money is collected; carrier delivery must be confirmed separately.";
    case "approve_invoice": {
      const role = a.reviewerRole === "rev_assurance" ? "Revenue Assurance" : "Finance";
      const dec = a.decision === "rejected" ? "reject" : "approve";
      return `Record a ${role} ${dec} decision on invoice ${String(a.invoiceId ?? "").slice(0, 8)}.`;
    }
    case "create_semantic_layer":
      return `Create a new custom semantic layer "${a.title ?? ""}" on the Business Intelligence page.`;
    case "create_dashboard_entry":
      return `Create a new custom ${a.kind === "functional" ? "functional " : ""}dashboard "${a.name ?? ""}" on the Business Intelligence page.`;
    case "harness_add_memory":
      return `Save a new harness memory note: "${String(a.content ?? "").slice(0, 80)}".`;
    case "harness_update_memory":
      return `Update harness memory note ${String(a.id ?? "").slice(0, 8)} to: "${String(a.content ?? "").slice(0, 80)}".`;
    case "harness_remove_memory":
      return `Delete harness memory note ${String(a.id ?? "").slice(0, 8)}.`;
    case "harness_walkthrough_create_scenario":
      return `Create walkthrough scenario "${a.proposal?.title ?? ""}" without queueing capture.`;
    case "harness_walkthrough_queue_capture":
      return `Queue a new versioned walkthrough capture for scenario ${String(a.scenarioId ?? "").slice(0, 12)}.`;
    case "harness_walkthrough_retry_capture":
      return `Retry failed walkthrough run ${String(a.runId ?? "").slice(0, 12)} as a new capture.`;
    case "harness_walkthrough_save_draft":
      return `Save/update the canonical walkthrough article "${a.title ?? ""}" as draft only.`;
    default:
      return `Run tool "${tool}" with the provided arguments.`;
  }
}

// Execute a tool by name with role gating + audit logging.
// Never trusts the LLM to respect required roles — re-checks here.
export async function executeTool(
  name: string,
  args: any,
  ctx: ToolContext,
  source: ToolSource = "home-assistant",
): Promise<ToolResult> {
  const tool = getToolByName(name);
  if (isBrandScopedRequest(ctx.req) || (await resolveBrandAccess(ctx.req))?.scoped) {
    return {success:false,notPermitted:true,message:"Generic tools are unavailable in BrandAdmin mode"};
  }
  if (!tool) {
    return { success: false, message: `Unknown tool: ${name}` };
  }
  // Task #505/#508: surface enforcement. A scoped tool can only run from its
  // own agent, and a global tool can only run from the global assistants —
  // no toolset ever leaks across surfaces.
  const callingSurface: ToolSurface = SOURCE_TO_SURFACE[source] ?? "global";
  if (!isToolAllowedOnSurface(tool, callingSurface)) {
    // Audit hard denials from the harness — they are security-relevant.
    if (callingSurface === "harness" && HARNESS_HARD_DENIED_TOOLS.has(name)) {
      try {
        await logUserActivity(
          ctx.userId,
          "harness_tool_hard_denied",
          "security",
          `AI Harness hard-denied destructive tool ${name} (role=${ctx.role})`,
          ctx.req,
          "ai_tool",
          null,
          { source, tool: name, role: ctx.role, args: sanitizeArgsForAudit(args) },
        );
      } catch {}
      return {
        success: false,
        notPermitted: true,
        message: `Tool "${name}" is a destructive operation and is permanently denied on the AI Harness, in every security posture. Use the tool's dedicated admin page instead.`,
      };
    }
    return {
      success: false,
      notPermitted: true,
      message: `Tool "${name}" is not available on this assistant.`,
    };
  }
  if (!tool.requiredRoles.includes(ctx.role)) {
    const result: ToolResult = {
      success: false,
      notPermitted: true,
      message: `Tool "${name}" is not permitted for your role (${ctx.role}). Allowed: ${tool.requiredRoles.join(", ")}.`,
    };
    try {
      await logUserActivity(
        ctx.userId,
        "ai_assistant_tool_denied",
        "security",
        `AI tool ${name} denied (role=${ctx.role}, requires=${tool.requiredRoles.join("|")})`,
        ctx.req,
        "ai_tool",
        null,
        { source, tool: name, role: ctx.role, args: sanitizeArgsForAudit(args) },
      );
    } catch {}
    return result;
  }
  if (tool.allowedSources && !tool.allowedSources.includes(source)) {
    const result: ToolResult = {
      success: false,
      notPermitted: true,
      message: `Tool "${name}" is not available from this assistant.`,
    };
    try {
      await logUserActivity(
        ctx.userId,
        "ai_assistant_tool_source_denied",
        "security",
        `AI tool ${name} denied from source=${source}`,
        ctx.req,
        "ai_tool",
        null,
        { source, tool: name, role: ctx.role },
      );
    } catch {}
    return result;
  }

  let effectiveArgs = args || {};
  let preparedConfirmationSummary: string | undefined;
  if (tool.prepareConfirmation) {
    let prepared:
      | { ready: true; args: any; confirmationSummary?: string }
      | { ready: false; result: ToolResult };
    try {
      prepared = await tool.prepareConfirmation(effectiveArgs, ctx);
    } catch (err: any) {
      console.error(`[AI Tool ${name}] confirmation preparation error:`, err?.message || err);
      return {
        success: false,
        message: `Failed to prepare ${name}: ${err?.message || "unknown error"}`,
      };
    }
    if (!prepared.ready) {
      try {
        await logUserActivity(
          ctx.userId,
          "ai_assistant_tool_preflight_rejected",
          prepared.result.notPermitted ? "security" : "ai",
          `AI tool ${name} preflight rejected — ${prepared.result.message.slice(0, 200)}`,
          ctx.req,
          "ai_tool",
          null,
          { source, tool: name, role: ctx.role, notPermitted: !!prepared.result.notPermitted },
        );
      } catch {}
      return prepared.result;
    }
    effectiveArgs = prepared.args ?? {};
    preparedConfirmationSummary = prepared.confirmationSummary;
  }

  // Org security posture (Task #635): on the harness surface, the "strict"
  // posture forces the confirmation gate onto EVERY tool call — reads
  // included. "auto" keeps per-tool requiresConfirmation behavior.
  let forceConfirmation = false;
  if (callingSurface === "harness") {
    try {
      const { getHarnessPosture } = await import("../harness-settings");
      forceConfirmation = (await getHarnessPosture()) === "strict";
    } catch {
      forceConfirmation = false;
    }
  }

  // Write-action confirmation gate (Task #268).
  if (tool.requiresConfirmation || forceConfirmation) {
    const argsHash = hashArgs(effectiveArgs);
    const summary = preparedConfirmationSummary ?? summarizeWriteAction(name, effectiveArgs);
    const pending = getPendingList(ctx.req);
    // Only a pending entry created from THIS calling surface can satisfy the
    // confirmation — tool name + args hash alone would let a confirmation
    // raised on one surface be consumed from another (cross-surface writes
    // reuse tool names now that the harness exists).
    const matching = pending.find(
      (p) =>
        p.tool === name &&
        p.argsHash === argsHash &&
        pendingSurface(p) === callingSurface,
    );
    const requestCreated = getRequestLocalCreated(ctx.req);
    const reqKey = `${name}:${argsHash}`;
    const userMsg = (ctx.userMessage || "").trim();
    const hasAffirmation = !!userMsg && AFFIRMATION_RE.test(userMsg);
    const matchingIsFromPriorRequest = !!matching && !requestCreated.has(reqKey);
    const canExecute = matchingIsFromPriorRequest && hasAffirmation;

    if (!canExecute) {
      if (!matching || !matchingIsFromPriorRequest) {
        setPending(ctx.req, {
          tool: name,
          argsHash,
          summary,
          args: sanitizeArgsForAudit(effectiveArgs),
          argsRaw: effectiveArgs,
          createdAt: Date.now(),
          // Stamp the CALLING surface (not the tool's native surface) so a
          // cross-surface write raised from the harness is confirmable only
          // from the harness. For every other surface these are identical.
          surface: callingSurface,
        });
        requestCreated.add(reqKey);
      }
      const reason = !matchingIsFromPriorRequest
        ? `Confirmation required before this write action runs. ${summary} Relay this summary to the user and ask for an explicit yes/confirm before re-invoking this tool. Do not re-invoke it in the same turn.`
        : `Confirmation still pending. ${summary} Wait for the user to reply with an explicit "yes" or "confirm" in their next message before re-invoking this tool.`;
      const confirmResult: ToolResult = {
        success: false,
        needsConfirmation: true,
        message: reason,
        data: { tool: name, argsHash, summary, args: sanitizeArgsForAudit(effectiveArgs) },
      };
      try {
        await logUserActivity(
          ctx.userId,
          "ai_assistant_tool_needs_confirmation",
          "ai",
          `AI tool ${name} awaiting user confirmation — ${summary}`,
          ctx.req,
          "ai_tool",
          null,
          {
            source,
            tool: name,
            role: ctx.role,
            args: sanitizeArgsForAudit(effectiveArgs),
            hasAffirmation,
            hadPendingFromPriorRequest: matchingIsFromPriorRequest,
          },
        );
      } catch {}
      return confirmResult;
    }

    // Confirmation satisfied; clear pending before running the handler so a
    // repeat call requires a fresh confirmation cycle. Scoped to the calling
    // surface so an identical pending entry on another surface survives.
    clearPending(ctx.req, name, argsHash, callingSurface);
  }

  let result: ToolResult;
  try {
    result = await tool.handler(effectiveArgs, ctx);
  } catch (err: any) {
    console.error(`[AI Tool ${name}] error:`, err?.message || err);
    result = {
      success: false,
      message: `Failed to execute ${name}: ${err?.message || "unknown error"}`,
    };
  }
  try {
    const summary = (result.message || "").slice(0, 200);
    await logUserActivity(
      ctx.userId,
      "ai_assistant_tool_invoked",
      "ai",
      `AI tool ${name}: ${result.success ? "ok" : "fail"} — ${summary}`,
      ctx.req,
      "ai_tool",
      null,
      {
        source,
        tool: name,
        role: ctx.role,
        args: sanitizeArgsForAudit(effectiveArgs),
        success: result.success,
        needsCpniAck: !!result.needsCpniAck,
        needsConfirmation: !!result.needsConfirmation,
      },
    );
  } catch {}
  return result;
}

// ---------------------------------------------------------------------------
// LLM schema conversions
// ---------------------------------------------------------------------------

// Gemini function declaration (uses uppercase Type strings).
export function toGeminiFunctionDeclarations(tools: AssistantTool[]): any[] {
  return tools.map((t) => {
    const properties: Record<string, any> = {};
    const required: string[] = [];
    for (const [k, p] of Object.entries(t.parameters)) {
      properties[k] = {
        type: p.type.toUpperCase(),
        description: p.description,
        ...(p.enum ? { enum: p.enum } : {}),
      };
      if (p.required) required.push(k);
    }
    const decl: any = {
      name: t.name,
      description: t.description,
    };
    if (Object.keys(properties).length > 0) {
      decl.parameters = {
        type: "OBJECT",
        properties,
        ...(required.length ? { required } : {}),
      };
    }
    return decl;
  });
}

// OpenAI chat-completion tools schema (JSON Schema).
export function toOpenAIToolSchemas(tools: AssistantTool[]): any[] {
  return tools.map((t) => {
    const properties: Record<string, any> = {};
    const required: string[] = [];
    for (const [k, p] of Object.entries(t.parameters)) {
      properties[k] = {
        type: p.type,
        description: p.description,
        ...(p.enum ? { enum: p.enum } : {}),
      };
      if (p.required) required.push(k);
    }
    return {
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: {
          type: "object",
          properties,
          ...(required.length ? { required } : {}),
        },
      },
    };
  });
}

export function getToolsCatalogSummary(
  role: ToolRole,
  surface: ToolSurface = "global",
  source?: ToolSource,
): string {
  const tools = getAvailableTools(role, surface, source);
  if (tools.length === 0) return "No tools available for your role.";
  return tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
}
