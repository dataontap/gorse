import { normalizeBossBaseUrl } from "./boss-config";

const productionAliases = new Set(["gateway.oxio.com", "api.oxio.com", "boss.oxio.com"]);

export function approvedStagingGateway(url: string): string {
  const normalized = normalizeBossBaseUrl(url);
  const host = new URL(normalized).hostname.toLowerCase();
  const labels = host.split(".");
  const recognizableStaging = labels.some((label) => label === "staging" || label === "sandbox") ||
    host.includes("-staging.") || host.includes("-sandbox.");
  if (!recognizableStaging || productionAliases.has(host) || labels.includes("production") || labels.includes("prod")) {
    throw new Error("approved gateway must be an explicit staging or sandbox HTTPS host");
  }
  return normalized;
}

export function assertApprovedStagingTenant(input: {
  manifestGatewayUrl: string;
  storedGatewayUrl: string | null;
  manifestExternalBrandId: string;
  storedExternalBrandId: string | null;
}) {
  if (!input.storedGatewayUrl || !input.storedExternalBrandId) {
    throw new Error("stored staging gateway tenant is incomplete");
  }
  if (
    approvedStagingGateway(input.manifestGatewayUrl) !== approvedStagingGateway(input.storedGatewayUrl) ||
    input.manifestExternalBrandId !== input.storedExternalBrandId
  ) throw new Error("approved staging gateway tenant does not match stored configuration");
}

export function workerPollTerminalOutcome(input: {
  fulfillmentId: string;
  operationKey: string;
  expectedExternalOperationId: string;
  externalOperationId: string;
  state: string;
  status: "confirmed" | "failed" | "partial";
  completionDate?: string;
  items?: Array<{ id?: string; state?: string; service?: { id?: string } }>;
}) {
  const items = (input.items ?? []).map((item) => ({
    itemId: item.id ?? null,
    state: item.state ?? null,
    serviceId: item.service?.id ?? null,
  }));
  return {
    fulfillmentOrderId: input.fulfillmentId,
    operationKey: input.operationKey,
    status: input.status,
    externalOperationId: input.externalOperationId,
    expectedExternalOperationId: input.expectedExternalOperationId,
    // Deliberately mirrors the worker's terminal BOSS evidence shape. This is
    // a bounded per-fixture poll, not a second carrier interpretation.
    confirmedSnapshot: {
      bossOrderId: input.externalOperationId,
      state: input.state,
      completionDate: input.completionDate ?? null,
      items,
    },
    confirmedResources: { bossOrderId: input.externalOperationId, bossOrderItems: items },
    ...(input.status === "failed" || input.status === "partial"
      ? { failureCode: "BOSS_STAGING_TERMINAL", failureMessage: "staging fixture terminal non-confirmation" }
      : {}),
  };
}

/** The fulfillment subject is always the subscription owner, never the actor. */
export function canonicalFixtureAcknowledgement(input: {
  subscriptionOwnerId: string;
  subscriptionId: number;
  planId: string;
  orderKind: string;
  idempotencyKey: string;
  requestIntentHash: string;
}) {
  return {
    userId: input.subscriptionOwnerId,
    subscriptionId: input.subscriptionId,
    planId: input.planId,
    orderKind: input.orderKind,
    idempotencyKey: input.idempotencyKey,
    requestedResources: { requestIntentHash: input.requestIntentHash },
  };
}

export function assertFulfillmentSubscriptionOwnership(input: {
  subscriptionOwnerId: string;
  parentUserIds: Array<string | null | undefined>;
}) {
  if (!input.subscriptionOwnerId || input.parentUserIds.some((userId) => userId !== input.subscriptionOwnerId)) {
    throw new Error("all fixture fulfillment parents must belong to the isolated subscription owner");
  }
}

export function assertWorkerDispatchAccepted(result: { dispatched: boolean; reason?: string }) {
  if (!result.dispatched) {
    throw new Error(`worker dispatch was not accepted${result.reason ? `: ${result.reason}` : ""}`);
  }
}

export async function dispatchOrAwaitWorkerKick(input: {
  autoKick: boolean;
  dispatch: () => Promise<{ dispatched: boolean; reason?: string }>;
}) {
  if (input.autoKick) return;
  assertWorkerDispatchAccepted(await input.dispatch());
}

export function manualResolutionMarkerAction(parentStatus: string, operationStatus: string) {
  if (parentStatus === "confirmed" && operationStatus === "confirmed") return "skip_confirmed" as const;
  // The remediation API deliberately only admits partial/remediation-required
  // rows. Failed/cancelled rows keep their terminal truth and are reported as
  // an explicit marker failure rather than being regressed.
  if (parentStatus === "failed" || parentStatus === "cancelled") return "marker_failure" as const;
  return "mark_manual_required" as const;
}

export function workerPollStepDecision(input: {
  parentStatus: string;
  operationStatus: string;
  externalOperationId: string | null | undefined;
}) {
  if (input.parentStatus === "confirmed" && input.operationStatus === "confirmed") return "complete" as const;
  if (!input.externalOperationId) return "await_external_id" as const;
  return "poll" as const;
}

export function assertFixturePlanClasses(input: {
  originalPlanClass: string | null | undefined;
  targetPlanClass: string | null | undefined;
  boosterPlanClass: string | null | undefined;
}) {
  if (
    input.originalPlanClass !== "Base" ||
    input.targetPlanClass !== "Base" ||
    input.boosterPlanClass !== "Booster"
  ) throw new Error("approved fixture must use Base original/target plans and a distinct Booster plan");
}