import { randomUUID } from "node:crypto";
import type { Plan } from "@shared/schema";

export const SUBSCRIBER_EDITABLE_ROAMING_FIELDS = [
  "enableRoaming",
  "roamingType",
  "roamingCoverage",
  "roamingCountries",
  "roamingNetworks",
  "roamingHotspot",
  "roamingFup",
  "sendWelcomeSms",
  "welcomeSmsMessage",
  "rlhEnabled",
  "rlhWebhookUrl",
  "rlhTrackTalkUsage",
  "rlhTrackTextUsage",
  "rlhTrackDataUsage",
  "rlhUsageTimeframe",
  "rlhPricePerTimeframe",
  "paygCopyTalk",
  "paygCopyText",
  "paygCopyData",
  "paygTalkRate",
  "paygTextRate",
  "paygDataRate",
] as const;

export const SUBSCRIBER_EDITABLE_ROUTING_FIELDS = [
  "enableAdvancedCallRouting",
  "advancedCallRoutingEndpoint",
  "enableHuntGroup",
  "huntGroupDestinations",
  "huntGroupFallbackToAgent",
  "enableAiVoiceAgent",
  "aiVoiceAgentTrigger",
  "aiVoiceAgentGreeting",
  "aiVoiceAgentLanguage",
  "aiVoiceAgentTone",
  "aiVoiceAgentInstructions",
  "aiVoiceAgentVoice",
] as const;

export const SUBSCRIBER_EDITABLE_PLAN_FIELDS: readonly string[] = [
  ...SUBSCRIBER_EDITABLE_ROAMING_FIELDS,
  ...SUBSCRIBER_EDITABLE_ROUTING_FIELDS,
];

export function buildPendingPlanVersionValues(
  parent: Plan,
  subscriberUserId: string,
  overrides: Record<string, unknown>,
  versionNotes?: string,
  newId: string = randomUUID(),
) {
  const base: Record<string, unknown> = { ...parent };
  delete base.id;
  delete base.createdAt;
  delete base.updatedAt;
  base.sessionUid = null;

  for (const key of SUBSCRIBER_EDITABLE_PLAN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      base[key] = overrides[key];
    }
  }

  return {
    ...base,
    id: newId,
    userId: subscriberUserId,
    status: "pending",
    parentPlanId: parent.id,
    version: (parent.version ?? 1) + 1,
    versionNotes: versionNotes || "Subscriber-requested roaming / call-routing change",
  };
}