export type AgentActionStatus = "yes" | "no" | "unsure" | "backlog";

export type AgentActionCategory =
  | "end_user_support"
  | "payment_support"
  | "regulatory_compliance"
  | "management";

export const AGENT_ACTION_CATEGORY_LABEL: Record<AgentActionCategory, string> = {
  end_user_support: "End User Support",
  payment_support: "Payment Support",
  regulatory_compliance: "Regulatory & Compliance",
  management: "Management",
};

export interface AgentActionDefinition {
  id: string;
  category: AgentActionCategory;
  label: string;
  status: AgentActionStatus;
  location?: string;
  notes?: string;
}

export const AGENT_ACTIONS: AgentActionDefinition[] = [
  { id: "line.activate", category: "end_user_support", label: "Activate new line (eSIM/pSIM)", status: "yes", location: "End User screen" },
  { id: "line.reactivate", category: "end_user_support", label: "Reactivate line after plan expiry", status: "yes", location: "End User screen" },
  { id: "plan.add", category: "end_user_support", label: "Add plan to subscriber", status: "yes", location: "End User screen" },
  { id: "plan.change", category: "end_user_support", label: "Change subscriber plan", status: "yes", location: "End User screen" },
  { id: "port.submit", category: "end_user_support", label: "Submit port request", status: "yes", location: "End User screen", notes: "Real OXIO port-in; asynchronous & staging-limited — surfaces the live PORTING_* status, never assumed complete" },
  { id: "port.resubmit", category: "end_user_support", label: "Resubmit failed port", status: "unsure", notes: "Resolve missing or incorrect data" },
  { id: "ntp.regenerate", category: "end_user_support", label: "Retrieve / regenerate NTP", status: "unsure", notes: "Lost or stolen devices" },
  { id: "service.suspend", category: "end_user_support", label: "Suspend service", status: "yes", location: "End User screen" },
  { id: "service.deactivate", category: "end_user_support", label: "Deactivate service", status: "yes", location: "End User screen" },
  { id: "sim.swap", category: "end_user_support", label: "SIM swap", status: "yes", location: "End User screen" },
  { id: "device.change", category: "end_user_support", label: "Device change", status: "no", notes: "End-user driven today" },
  { id: "number.change", category: "end_user_support", label: "Number change", status: "backlog", notes: "Real OXIO PUT /v3/lines/{id}; staging-limited (PROD-773) — surfaces the real outcome" },
  { id: "subscriber.mfa", category: "end_user_support", label: "MFA validate subscriber for PII", status: "unsure" },
  { id: "subscriber.update", category: "end_user_support", label: "Add / update subscriber profile", status: "yes", location: "End User screen" },
  { id: "notify.email", category: "end_user_support", label: "Send email notification", status: "yes", location: "Notifications", notes: "Not an OXIO API — OXIO has no email channel; uses the internal notification system" },
  { id: "notify.sms", category: "end_user_support", label: "Send SMS notification", status: "yes", location: "End User screen", notes: "Real OXIO SMS send" },
  { id: "greeting.send", category: "end_user_support", label: "Send first-day greeting", status: "yes", location: "Admin Dashboard / WNOC Network", notes: "Custom greeting to a first-day subscriber — OXIO SMS to the active line, in-app notification fallback when no line" },
  { id: "ota.resend", category: "end_user_support", label: "Resend SIM OTA", status: "no" },
  { id: "registration.resend", category: "end_user_support", label: "Resend registration", status: "unsure" },
  { id: "provisioning.resend", category: "end_user_support", label: "Resend provisioning", status: "unsure" },
  { id: "esim.resend", category: "end_user_support", label: "Resend eSIM download", status: "yes", location: "End User screen" },
  { id: "apn.push", category: "end_user_support", label: "Push APN", status: "no" },

  { id: "payment.update_method", category: "payment_support", label: "Update payment method", status: "no", notes: "Stripe / Vesta admin today" },
  { id: "payment.resubmit", category: "payment_support", label: "Resubmit payment transaction", status: "no", notes: "Stripe / Vesta admin today" },
  { id: "payment.credit", category: "payment_support", label: "Issue payment credit", status: "no", notes: "Stripe / Vesta admin today" },
  { id: "payment.refund", category: "payment_support", label: "Issue payment refund", status: "no", notes: "Stripe / Vesta admin today" },

  { id: "compliance.lawful_intercept", category: "regulatory_compliance", label: "Lawful intercept", status: "no" },
  { id: "compliance.privacy", category: "regulatory_compliance", label: "Privacy request", status: "no" },
  { id: "compliance.accessibility", category: "regulatory_compliance", label: "Accessibility request", status: "no" },
  { id: "compliance.regulator", category: "regulatory_compliance", label: "FCC / BBB / IFT inquiry", status: "no" },

  { id: "org.create", category: "management", label: "Create org", status: "yes", location: "Org/Brand Settings", notes: "OXIO admins only" },
  { id: "brand.create", category: "management", label: "Create brand", status: "yes", location: "Org/Brand Settings" },
  { id: "sim_inventory.move", category: "management", label: "Move SIM inventory across brands", status: "yes", location: "SIM Inventory" },
  { id: "plan.create", category: "management", label: "Create plan", status: "yes", location: "Plans" },
];

export const AGENT_ACTION_BY_ID: Record<string, AgentActionDefinition> = Object.fromEntries(
  AGENT_ACTIONS.map((a) => [a.id, a]),
);

export const AGENT_ACTION_IDS = AGENT_ACTIONS.map((a) => a.id);

export const trackAgentActionPayloadSchema = {
  actionId: AGENT_ACTION_IDS,
} as const;
