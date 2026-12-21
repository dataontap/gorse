import { z } from "zod";

/**
 * Shared contract for the brand captive-portal policy.
 *
 * This contract intentionally describes the product policy only.  It does
 * not describe an OXIO ConsumptionsBriefV3 response or invent a carrier
 * enforcement API.  Until those provider definitions are authoritative, the
 * server reports those capabilities as blocked and never calls V3.
 */

export const CAPTIVE_PORTAL_ENVIRONMENTS = ["staging", "production"] as const;
export type CaptivePortalEnvironment = (typeof CAPTIVE_PORTAL_ENVIRONMENTS)[number];

export const CAPTIVE_PORTAL_INTENTS = ["redirect", "stop_data"] as const;
export type CaptivePortalIntent = (typeof CAPTIVE_PORTAL_INTENTS)[number];

export const CAPTIVE_PORTAL_SECTIONS = [
  "consumption",
  "plan",
  "actions",
  "history",
] as const;
export type CaptivePortalSection = (typeof CAPTIVE_PORTAL_SECTIONS)[number];

export const CAPTIVE_PORTAL_ACTIONS = ["top_up", "change_subscription"] as const;
export type CaptivePortalAction = (typeof CAPTIVE_PORTAL_ACTIONS)[number];

export type CaptivePortalSectionFlags = Record<CaptivePortalSection, boolean>;
export type CaptivePortalActionFlags = Record<CaptivePortalAction, boolean>;

/**
 * Event names present in the supplied Webhooks OpenAPI artifact.  These are
 * documented names only; the artifact does not establish an inbound payload
 * or receiver authentication contract, so selecting one does not enable
 * delivery or processing.
 */
export const DOCUMENTED_OXIO_WEBHOOK_EVENTS = [
  "END_USER_CREATED",
  "END_USER_INFO_UPDATED",
  "SIM_STATUS_WARM",
  "SIM_STATUS_HOT",
  "SIM_STATUS_DELETED",
  "SIM_STATUS_SWAPPED",
  "SIM_STATUS_UPDATED",
  "SIM_DEVICE_UPDATED",
  "LINE_STATUS_INITIATING",
  "LINE_STATUS_PENDING",
  "LINE_STATUS_ACTIVATED",
  "LINE_STATUS_ACTIVATION_FAILED",
  "LINE_STATUS_DEACTIVATED",
  "LINE_STATUS_TERMINATED",
  "LINE_STATUS_UPDATED",
  "LINE_AUTO_TERMINATED",
  "LINE_SIM_SWAP",
  "LINE_END_USER_UPDATED",
  "LINE_PORT_IN",
  "LINE_PORT_OUT",
  "USER_PLAN_CREATED",
  "USER_PLAN_STATUS_ACTIVATED",
  "USER_PLAN_STATUS_TERMINATED",
  "USER_PLAN_STATUS_EXPIRED",
  "USER_PLAN_STATUS_CANCELED",
  "USER_PLAN_STATUS_UPDATED",
  "PORT_IN_REQUESTED",
  "PORT_IN_STATUS_UPDATED",
  "PORT_OUT_REQUESTED",
  "PORT_OUT_STATUS_UPDATED",
  "USAGE_TRIGGER_HIT",
] as const;
export type DocumentedOxioWebhookEvent = (typeof DOCUMENTED_OXIO_WEBHOOK_EVENTS)[number];

export const captivePortalSectionFlagsSchema = z.object({
  consumption: z.boolean(),
  plan: z.boolean(),
  actions: z.boolean(),
  history: z.boolean(),
}).strict();

export const captivePortalActionFlagsSchema = z.object({
  top_up: z.boolean(),
  change_subscription: z.boolean(),
}).strict();

export const captivePortalWebhookPreferencesSchema = z.object({
  enabled: z.boolean(),
  eventTypes: z.array(z.enum(DOCUMENTED_OXIO_WEBHOOK_EVENTS)).max(32),
}).strict();
export type CaptivePortalWebhookPreferences = z.infer<
  typeof captivePortalWebhookPreferencesSchema
>;

export const captivePortalRefreshPolicySchema = z.object({
  intervalSeconds: z.number().int().min(30).max(3600),
  staleAfterSeconds: z.number().int().min(60).max(86400),
}).superRefine((value, ctx) => {
  if (value.staleAfterSeconds < value.intervalSeconds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["staleAfterSeconds"],
      message: "staleAfterSeconds must be at least intervalSeconds",
    });
  }
});

/**
 * Redirect destinations are browser destinations, not server fetch targets.
 * Still reject ambiguous/private destinations and credentials to avoid
 * storing an unsafe portal target or accidentally leaking a secret in a URL.
 */
export function isSafeCaptivePortalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (!url.hostname || !url.hostname.includes(".") || url.username || url.password || url.hash) return false;
    if (url.hostname === "localhost" || url.hostname.endsWith(".localhost")) return false;
    if (url.hostname.endsWith(".local") || url.hostname.endsWith(".internal")) return false;
    // Captive portal destinations must be named HTTPS hosts, not literal
    // private/public IPs. DNS resolution is deliberately not performed here.
    if (/^\[?[0-9a-f:.]+\]?$/i.test(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export const captivePortalUrlSchema = z.string().trim().max(2048).refine(
  isSafeCaptivePortalUrl,
  "portalUrl must be an HTTPS URL with a named host and no credentials or fragment",
);

const captivePortalHostSchema = z.string().trim().toLowerCase().max(253).regex(
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
  "allowedHosts must contain DNS hostnames",
);

export const captivePortalPolicySchema = z.object({
  enabled: z.boolean(),
  intent: z.enum(CAPTIVE_PORTAL_INTENTS),
  portalUrl: captivePortalUrlSchema.nullable(),
  allowedHosts: z.array(captivePortalHostSchema).max(20).default([]),
  subscriberSections: captivePortalSectionFlagsSchema,
  actions: captivePortalActionFlagsSchema,
  refresh: captivePortalRefreshPolicySchema,
  webhook: captivePortalWebhookPreferencesSchema,
}).strict().superRefine((value, ctx) => {
  if (value.intent === "redirect" && value.portalUrl === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["portalUrl"],
      message: "portalUrl is required when intent is redirect",
    });
  }
  if (value.portalUrl) {
    const hostname = new URL(value.portalUrl).hostname.toLowerCase();
    if (value.allowedHosts.length > 0 && !value.allowedHosts.includes(hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowedHosts"],
        message: "allowedHosts must include the portal URL hostname",
      });
    }
  }
});

export type CaptivePortalPolicy = z.infer<typeof captivePortalPolicySchema>;
export type CaptivePortalPolicyInput = z.input<typeof captivePortalPolicySchema>;

export const defaultCaptivePortalPolicy: CaptivePortalPolicy = {
  enabled: false,
  intent: "stop_data",
  portalUrl: null,
  allowedHosts: [],
  subscriberSections: {
    consumption: false,
    plan: false,
    actions: false,
    history: false,
  },
  actions: {
    top_up: false,
    change_subscription: false,
  },
  refresh: {
    intervalSeconds: 300,
    staleAfterSeconds: 900,
  },
  webhook: {
    enabled: false,
    eventTypes: [],
  },
};

export type CaptivePortalSettings = CaptivePortalPolicy & {
  id: string | null;
  brandId: string;
  environment: CaptivePortalEnvironment;
  version: number;
  saved: boolean;
  updatedAt: string | null;
  updatedByUserId: string | null;
};

export type CaptivePortalCapabilityStatus = "blocked" | "unavailable" | "ready";

export type CaptivePortalReadiness = {
  overall: CaptivePortalCapabilityStatus;
  environment: CaptivePortalEnvironment;
  v3Consumption: {
    status: CaptivePortalCapabilityStatus;
    code: "missing_authoritative_response_definition";
    message: string;
  };
  webhookRefresh: {
    status: CaptivePortalCapabilityStatus;
    code: "missing_receiver_auth_definition";
    message: string;
    documentedEventTypes: readonly DocumentedOxioWebhookEvent[];
  };
  carrierEnforcement: {
    status: CaptivePortalCapabilityStatus;
    code: "no_supported_carrier_enforcement_api";
    message: string;
  };
};

export type CaptivePortalEnforcement = {
  status: "not_enabled" | "blocked";
  message: string;
};

export type CaptivePortalConfigurationResponse = {
  configuration: CaptivePortalSettings;
  readiness: CaptivePortalReadiness;
  enforcement: CaptivePortalEnforcement;
};

/** Minimal read-only DTO consumed by subscriber/plan-wizard surfaces. */
export type CaptivePortalSubscriberPolicy = {
  enabled: boolean;
  intent: CaptivePortalIntent;
  portalUrl: string | null;
  subscriberSections: CaptivePortalSectionFlags;
  actions: CaptivePortalActionFlags;
  refresh: {
    intervalSeconds: number;
    staleAfterSeconds: number;
  };
};

export type CaptivePortalSubscriberPolicyResponse = {
  configuration: CaptivePortalSubscriberPolicy;
  readiness: CaptivePortalReadiness;
  enforcement: CaptivePortalEnforcement;
};

export type CaptivePortalActionAvailability = {
  enabledByPolicy: boolean;
  eligible: "unknown" | "yes" | "no";
  available: false;
  reason:
    | "provider_contract_incomplete"
    | "portal_disabled"
    | "action_disabled_by_policy"
    | "not_authorized";
};

export type CaptivePortalContext = {
  brandId: string;
  environment: CaptivePortalEnvironment;
  environmentScope: {
    requested: CaptivePortalEnvironment;
    source: "canonical_line_environment";
    canonicalLineEnvironment: CaptivePortalEnvironment;
  };
  line: {
    lineId: string;
    ownership: "self";
  };
  configuration: CaptivePortalSettings;
  readiness: CaptivePortalReadiness;
  source: {
    kind: "none";
    status: "blocked";
    code: "missing_authoritative_response_definition";
    freshness: "unknown";
    fetchedAt: null;
  };
  consumption: null;
  actions: Record<CaptivePortalAction, CaptivePortalActionAvailability>;
  history: {
    available: boolean;
    links: CaptivePortalHistoryLink[];
    reason: "provider_contract_incomplete" | "history_not_verified" | null;
  };
};

export type CaptivePortalPreview = {
  brandId: string;
  environment: CaptivePortalEnvironment;
  configuration: CaptivePortalSettings;
  readiness: CaptivePortalReadiness;
  enforcement: CaptivePortalEnforcement;
  currentConsumption: {
    status: "blocked";
    value: null;
    reason: "missing_authoritative_response_definition";
  };
  actions: Record<CaptivePortalAction, CaptivePortalActionAvailability>;
  history: {
    available: false;
    links: CaptivePortalHistoryLink[];
    reason: "history_not_verified";
  };
};

export type CaptivePortalHistoryLink = {
  href: "/api/v1/me/oxio/history";
  label: "line_action_history";
  source: "local";
  coverage: "local_user_verified_line_scope_unverified";
};

export const captivePortalSettingsUpdateSchema = captivePortalPolicySchema;

export function getCaptivePortalReadiness(
  environment: CaptivePortalEnvironment,
): CaptivePortalReadiness {
  return {
    overall: "blocked",
    environment,
    v3Consumption: {
      status: "blocked",
      code: "missing_authoritative_response_definition",
      message:
        "GetCurrentConsumptionsBriefV3 request/response definitions and entitlement are not authoritative; live V3 reads remain disabled.",
    },
    webhookRefresh: {
      status: "blocked",
      code: "missing_receiver_auth_definition",
      message:
        "Webhook event names are documented, but payload and receiver authentication definitions are missing; refresh delivery remains disabled.",
      documentedEventTypes: DOCUMENTED_OXIO_WEBHOOK_EVENTS,
    },
    carrierEnforcement: {
      status: "blocked",
      code: "no_supported_carrier_enforcement_api",
      message:
        "Saved redirect/stop-data intent is policy only; no documented carrier enforcement API is enabled.",
    },
  };
}