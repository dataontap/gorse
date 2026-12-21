import { z } from "zod";

export const channels = ["voice", "sms", "mms"] as const;
export const aiUses = ["transcription", "summaries", "sentiment", "topic_tagging", "action_items", "support_escalation", "draft_replies"] as const;
const number = z.string().regex(/^\+[1-9]\d{7,14}$/, "Use an E.164 number, including +country code");
const optionalNumber = z.union([number, z.literal("")]);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const scheduleSchema = z.object({
  enabled: z.boolean().default(false),
  timezone: z.string().refine(v => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }, "Use an IANA timezone").default("UTC"),
  days: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5]),
  start: time.default("09:00"), end: time.default("17:00"),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100).default([]),
}).strict();
const messageSchema = z.object({
  inbound: z.boolean().default(false), outbound: z.boolean().default(false),
  forwardTo: optionalNumber.default(""), deliveryStatus: z.boolean().default(false),
}).strict();
export const communicationsPolicySchema = z.object({
  enabled: z.boolean().default(true),
  voice: z.object({
    forwarding: z.object({
      unconditional: optionalNumber.default(""), busy: optionalNumber.default(""),
      unanswered: optionalNumber.default(""), unreachable: optionalNumber.default(""),
    }).strict().default({}),
    hunt: z.array(z.object({ destination: number, timeout: z.number().int().min(5).max(120) }).strict()).max(10).default([]),
    strategy: z.enum(["ordered", "simultaneous"]).default("ordered"),
    overflow: optionalNumber.default(""),
    fallback: z.enum(["voicemail", "deny", "hold"]).default("voicemail"),
    maxHops: z.number().int().min(1).max(5).default(3),
  }).strict().default({}),
  schedule: scheduleSchema.default({}),
  sms: messageSchema.default({}),
  mms: messageSchema.extend({
    attachmentTypes: z.array(z.enum(["image/jpeg", "image/png", "application/pdf"])).max(3).default([]),
    maxAttachmentBytes: z.number().int().min(0).max(10_000_000).default(0),
    safeHandling: z.literal("quarantine_scan_no_remote_fetch").default("quarantine_scan_no_remote_fetch"),
  }).strict().default({}),
  restrictions: z.object({
    fixedNumber: optionalNumber.default(""),
    approved: z.array(number).max(100).default([]), blocked: z.array(number).max(100).default([]),
    channels: z.array(z.enum(channels)).max(3).default([...channels]),
    directions: z.array(z.enum(["inbound", "outbound"])).max(2).default(["inbound", "outbound"]),
    denyInternational: z.boolean().default(false), denyPremium: z.boolean().default(true),
    window: scheduleSchema.default({}),
  }).strict().default({}),
  ai: z.object({
    uses: z.array(z.enum(aiUses)).max(7).default([]),
    processingConsent: z.boolean().default(false),
    providerProcessing: z.boolean().default(false),
    outboundAuthorization: z.boolean().default(false),
  }).strict().default({}),
  compliance: z.object({
    template: z.enum(["none", "support", "financial", "consulting"]).default("none"),
    recording: z.boolean().default(false), disclosure: z.boolean().default(false),
    redaction: z.boolean().default(true), retentionDays: z.number().int().min(1).max(365).default(30),
    informationBarrier: z.boolean().default(false), escalation: z.boolean().default(false),
    jurisdictionReview: z.boolean().default(false),
  }).strict().default({}),
}).strict();
export type CommunicationsPolicy = z.infer<typeof communicationsPolicySchema>;
export const defaultCommunicationsPolicy = (): CommunicationsPolicy => communicationsPolicySchema.parse({});
export const planCommunicationsSchema = z.object({
  defaults: communicationsPolicySchema.default({}),
  editable: z.array(z.enum(["voice", "schedule", "sms", "mms", "restrictions", "ai", "compliance"])).max(7).default([]),
  entitlements: z.array(z.enum(channels)).max(3).default([]),
  aiEntitlements: z.array(z.enum(aiUses)).max(7).default([]),
}).strict();
export type PlanCommunications = z.infer<typeof planCommunicationsSchema>;
export type CommunicationsScope = { subscriptionId: number; lineId: string; brandId: string | null; environment: string };
export type Capability = {
  channel: typeof channels[number]; direction: "inbound" | "outbound"; verified: boolean;
  prerequisites: string[]; scope: CommunicationsScope;
};
// No documented routing/media/callback contract has been approved in this workspace.
// Catalog voice/SMS allowance and endpoint reachability are NOT routing evidence.
export function capabilityInventory(scope: CommunicationsScope): Capability[] {
  return channels.flatMap(channel => (["inbound", "outbound"] as const).map(direction => ({
    channel, direction, verified: false, scope,
    prerequisites: ["Documented external provider routing contract", "Exact line/brand/environment evidence", "Approved test resources", "Reviewed emergency/service exceptions", "Authenticated callback and readback contract"],
  })));
}

export function resolveCommunications(plan: PlanCommunications, requested: CommunicationsPolicy, mandatory: CommunicationsPolicy[]) {
  const effective = structuredClone(plan.defaults);
  const locks: string[] = [];
  for (const key of ["voice", "schedule", "sms", "mms", "restrictions", "ai", "compliance"] as const) {
    if (plan.editable.includes(key)) (effective as any)[key] = structuredClone(requested[key]);
    else locks.push(`${key}: inherited from plan; subscriber override unavailable`);
  }
  effective.enabled = requested.enabled;
  // Restrictions are always additive: selecting a permitted personal override
  // cannot erase restrictions inherited from the plan.
  effective.ai.uses = effective.ai.uses.filter(v => plan.aiEntitlements.includes(v));
  for (const channel of ["sms", "mms"] as const) {
    if (!plan.entitlements.includes(channel)) {
      effective[channel].inbound = false; effective[channel].outbound = false; effective[channel].forwardTo = "";
      locks.push(`${channel}: not entitled`);
    }
  }
  if (!plan.entitlements.includes("voice")) {
    effective.voice = defaultCommunicationsPolicy().voice;
    locks.push("voice: not entitled");
  }
  // Restrictions are conjunctive, not merged allow-lists (union would weaken a mandate).
  // Each layer is evaluated independently in the simulator.
  const restrictionLayers = [plan.defaults.restrictions, effective.restrictions, ...mandatory.map(p => p.restrictions)];
  for (const mandate of mandatory) {
    effective.compliance.recording ||= mandate.compliance.recording;
    effective.compliance.disclosure ||= mandate.compliance.disclosure;
    effective.compliance.redaction ||= mandate.compliance.redaction;
    effective.compliance.informationBarrier ||= mandate.compliance.informationBarrier;
    effective.compliance.escalation ||= mandate.compliance.escalation;
    effective.compliance.retentionDays = Math.min(effective.compliance.retentionDays, mandate.compliance.retentionDays);
    effective.ai.uses = effective.ai.uses.filter(use => mandate.ai.uses.includes(use));
    effective.ai.providerProcessing &&= mandate.ai.providerProcessing;
    effective.ai.processingConsent &&= mandate.ai.processingConsent;
    effective.ai.outboundAuthorization &&= mandate.ai.outboundAuthorization;
  }
  if (mandatory.length) locks.push("Organization restrictions and lifecycle controls are mandatory; restrictive controls win");
  return { effective, restrictionLayers, locks, entitlements: plan.entitlements, networkActive: false as const };
}

export const simulationInputSchema = z.object({
  channel: z.enum(channels), direction: z.enum(["inbound", "outbound"]),
  destination: z.string().max(40), at: z.string().datetime(),
  condition: z.enum(["unconditional", "busy", "unanswered", "unreachable"]).default("unconditional"),
  international: z.boolean().default(false), premium: z.boolean().default(false),
  failedDestinations: z.array(number).max(20).default([]),
  visited: z.array(number).max(10).default([]),
  delivery: z.enum(["confirmed", "unknown", "failed"]).default("confirmed"),
  attachmentType: z.string().max(100).default(""), attachmentBytes: z.number().int().min(0).default(0),
}).strict();
export function inSchedule(schedule: z.infer<typeof scheduleSchema>, at: string) {
  if (!schedule.enabled) return true;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: schedule.timezone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  const p = Object.fromEntries(parts.map(v => [v.type, v.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  if (schedule.holidays.includes(date)) return false;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  const clock = `${p.hour}:${p.minute}`;
  if (schedule.start <= schedule.end) return schedule.days.includes(weekday) && clock >= schedule.start && clock < schedule.end;
  return (schedule.days.includes(weekday) && clock >= schedule.start) ||
    (schedule.days.includes((weekday + 6) % 7) && clock < schedule.end);
}
export function normalizeNumber(value: string) {
  return value.replace(/[ ()-]/g, "");
}
export function simulateCommunications(resolved: ReturnType<typeof resolveCommunications>, raw: unknown) {
  const input = simulationInputSchema.parse(raw);
  const destination = normalizeNumber(input.destination);
  const reasons: string[] = [];
  const result = (outcome: string, targets: string[] = []) => ({ synthetic: true, networkActive: false, outcome, targets, reasons, providerOutcome: "blocked: unverified provider contract", usageCost: "Unavailable: verified additional-leg usage and pricing required" });
  // Do not infer provider/jurisdiction-reviewed exceptions from a number alone.
  // Protected service candidates bypass personal fixed-number denial and are held
  // for review rather than falsely claiming an emergency call was allowed/blocked.
  if (["911", "112", "988", "611", "999"].includes(destination)) {
    reasons.push("Protected emergency/service candidate: requires jurisdiction/provider-reviewed exception; personal restrictions are not applied");
    return result("held_exception_review");
  }
  if (!number.safeParse(destination).success) { reasons.push("Invalid or ambiguous E.164 destination"); return result("denied"); }
  const denyTarget = (target: string) => {
    for (const restriction of resolved.restrictionLayers) {
      if (!restriction.channels.includes(input.channel) || !restriction.directions.includes(input.direction)) return "Channel/direction prohibited";
      if (restriction.blocked.includes(target)) return "Blocked destination takes precedence";
      if (restriction.fixedNumber && restriction.fixedNumber !== target) return "Fixed-number restriction";
      if (restriction.approved.length && !restriction.approved.includes(target)) return "Destination not in approved list";
      if (restriction.denyInternational && input.international) return "International destination prohibited";
      if (restriction.denyPremium && input.premium) return "Premium destination prohibited";
      if (!inSchedule(restriction.window, input.at)) return "Outside permitted time window";
    }
    return null;
  };
  const denied = denyTarget(destination);
  if (denied) { reasons.push(denied); return result("denied"); }
  const p = resolved.effective;
  if (!resolved.entitlements.includes(input.channel)) { reasons.push("Channel not included in plan entitlements"); return result("denied"); }
  if (input.channel === "mms" && (!p.mms.attachmentTypes.includes(input.attachmentType as any) || input.attachmentBytes > p.mms.maxAttachmentBytes)) {
    reasons.push("Attachment type/size disallowed; quarantine, scanning and approved media contract required"); return result("held");
  }
  if (input.channel !== "voice" && !p[input.channel][input.direction]) { reasons.push("Channel direction disabled or not entitled"); return result("denied"); }
  if (!p.enabled) { reasons.push("Policy disabled: personal routing is off; mandatory restrictions still apply"); return result("allowed"); }
  if (!inSchedule(p.schedule, input.at)) { reasons.push("Outside business hours or holiday"); return result(p.voice.fallback); }
  if (input.delivery === "unknown") { reasons.push("Ambiguous delivery: do not retry or claim delivery"); return result("held_unknown"); }
  const targets = input.channel === "voice"
    ? [p.voice.forwarding.unconditional || p.voice.forwarding[input.condition], ...p.voice.hunt.map(v => v.destination), p.voice.overflow].filter(Boolean)
    : [p[input.channel].forwardTo].filter(Boolean);
  if (p.voice.strategy === "simultaneous" && input.channel === "voice") { reasons.push("Simultaneous ringing unavailable without verified provider support"); return result("held"); }
  let hops = input.visited.length;
  for (const target of targets) {
    if (target === destination || input.visited.includes(target) || ++hops > p.voice.maxHops) { reasons.push("Loop or hop limit reached"); return result("held"); }
    const restriction = denyTarget(target);
    if (restriction) { reasons.push(`Forwarded leg denied: ${restriction}`); continue; }
    if (input.failedDestinations.includes(target) || input.delivery === "failed") { reasons.push("Destination failed; trying ordered fallback"); continue; }
    reasons.push("Eligible synthetic forwarded leg; caller identity, latency and cost require provider verification");
    return result("forwarded", [target]);
  }
  if (targets.length) { reasons.push("No eligible destination remains; fallback must not initiate a new unauthorized AI call"); return result(p.voice.fallback); }
  reasons.push("No matching routing rule; mandatory restrictions satisfied"); return result("allowed");
}

export const complianceTemplates = {
  support: { disclosure: true, redaction: true, escalation: true, informationBarrier: false },
  financial: { disclosure: true, redaction: true, escalation: true, informationBarrier: true },
  consulting: { disclosure: true, redaction: true, escalation: true, informationBarrier: true },
};
export const lifecycleStates = ["draft", "pending_review", "approved", "provisioning", "verified_active", "failed", "unknown", "disabled"] as const;
