/**
 * Admin remediation seam for catalog fulfillment diagnostics.
 *
 * This module deliberately does not construct a new carrier request. Catalog
 * refreshes use the existing mirror synchronizer, polls use the existing
 * read-only BOSS recovery API, and retries hand the original durable operation
 * back to the fulfillment worker.  In particular, a partial or ambiguous
 * outcome can only be marked for manual resolution from here.
 */
import { and, eq } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  bossReconciliationObservations,
  type BossEnvironment,
} from "@shared/schema";
import { syncBossCatalog, getFulfillmentBossServiceOrder } from "./boss-repository";
import {
  applyFulfillmentOperationOutcome,
  type FulfillmentState,
} from "./service-order-orchestrator";
import { bossOutcome, dispatchFulfillmentOrder } from "./service-fulfillment-worker";
import { bossOutcomeStatus } from "./boss-order-contract";
import {
  acknowledgeCatalogFulfillmentObservation,
  getCatalogFulfillmentDiagnostics,
  runCatalogFulfillmentIntegrity,
} from "./catalog-fulfillment-integrity";

export class CatalogFulfillmentRemediationError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
  }
}

export async function getCatalogFulfillmentRemediationDiagnostics(
  brandId: string,
  environment: BossEnvironment,
) {
  // The producer receives the environment explicitly; this wrapper never
  // falls back to an all-environments total for an operator request.
  const diagnostics = await getCatalogFulfillmentDiagnostics(brandId, environment);
  if (!diagnostics || typeof diagnostics !== "object" || !Array.isArray((diagnostics as any).observations)) {
    return diagnostics;
  }
  // Eligibility is calculated from durable rows, not from a client-supplied
  // status. The UI can consequently offer a control only when this server has
  // independently proven its constrained safety condition.
  const observations = await Promise.all((diagnostics as any).observations.map(async (item: any) => {
    if (!item || typeof item !== "object" || typeof item.internalEntityId !== "string") return item;
    const operation = item.entityType === "service_fulfillment_operation"
      ? (await transactionDb.select().from(serviceFulfillmentOperations)
        .where(eq(serviceFulfillmentOperations.id, item.internalEntityId)).limit(1))[0]
      : undefined;
    const parentId = operation?.fulfillmentOrderId ??
      (item.entityType === "service_fulfillment_order" ? item.internalEntityId : undefined);
    if (!parentId) return item;
    const [parent] = await transactionDb.select().from(serviceFulfillmentOrders)
      .where(eq(serviceFulfillmentOrders.id, parentId)).limit(1);
    if (!parent) return item;
    const parentActive = activeStates.includes(parent.status as FulfillmentState);
    const manuallyResolvable = terminalForManualResolution.includes(parent.status as FulfillmentState) ||
      (operation ? terminalForManualResolution.includes(operation.status as FulfillmentState) : false);
    return {
      ...item,
      fulfillmentOrderId: parent.id,
      operationId: operation?.id ?? null,
      repollEligible: Boolean(parentActive && operation?.target === "boss" &&
        activeStates.includes(operation.status as FulfillmentState) && operation.externalOperationId),
      retryEligible: Boolean(parentActive && operation && ["boss", "oxio"].includes(operation.target) &&
        activeStates.includes(operation.status as FulfillmentState) && !operation.externalOperationId &&
        operation.idempotencyKey),
      manualResolutionEligible: manuallyResolvable,
    };
  }));
  return { ...diagnostics, observations };
}

/** Runs the read-only integrity evaluator; it never enables a rollout. */
export async function refreshCatalogFulfillmentDiagnostics(
  brandId: string,
  environment: BossEnvironment,
) {
  return runCatalogFulfillmentIntegrity(brandId, environment);
}

/**
 * Mirror source data only. Mapping decisions remain explicit review actions in
 * the catalog UI, so this endpoint can never remap a commercial template.
 */
export async function refreshCatalogFulfillmentMapping(
  brandId: string,
  environment: BossEnvironment,
) {
  const result = await syncBossCatalog(brandId, environment);
  return { ...result, mappingsChanged: false };
}

const activeStates: FulfillmentState[] = ["acknowledged", "in_progress"];
const terminalForManualResolution: FulfillmentState[] = [
  "partial",
  "remediation_required",
];

type FulfillmentScope = { brandId: string; environment: BossEnvironment };

export function fulfillmentMatchesScope(
  fulfillment: { brandId: string | null; environment: string },
  scope: FulfillmentScope,
) {
  return fulfillment.brandId === scope.brandId && fulfillment.environment === scope.environment;
}

type RetryCandidate = {
  id: string;
  target: string;
  status: string;
  externalOperationId: string | null;
  idempotencyKey: string | null;
};

/**
 * Pure, deliberately narrow retry predicate. A new idempotency key is never
 * accepted here: recovery can proceed only from the operation's stored key.
 */
export function isSafeCatalogFulfillmentRetry(
  parentStatus: string,
  operation: RetryCandidate,
) {
  return activeStates.includes(parentStatus as FulfillmentState) &&
    activeStates.includes(operation.status as FulfillmentState) &&
    ["boss", "oxio"].includes(operation.target) &&
    !operation.externalOperationId &&
    Boolean(operation.idempotencyKey);
}

export function hasUnambiguousSafeRetry(
  operationId: string,
  operations: RetryCandidate[],
) {
  const dispatchable = operations.filter((candidate) =>
    ["boss", "oxio"].includes(candidate.target) &&
    activeStates.includes(candidate.status as FulfillmentState) &&
    !candidate.externalOperationId,
  );
  return dispatchable.length === 1 && dispatchable[0].id === operationId;
}

async function getOrderAndOperation(
  fulfillmentOrderId: string,
  scope: FulfillmentScope,
  operationId?: string,
  database: any = transactionDb,
) {
  const [parent] = await database.select().from(serviceFulfillmentOrders)
    .where(eq(serviceFulfillmentOrders.id, fulfillmentOrderId)).limit(1);
  if (!parent) throw new CatalogFulfillmentRemediationError("Fulfillment order not found", 404);
  if (!fulfillmentMatchesScope(parent, scope)) {
    throw new CatalogFulfillmentRemediationError(
      "Fulfillment order does not belong to the requested brand and environment",
      404,
    );
  }
  const operations: Array<typeof serviceFulfillmentOperations.$inferSelect> = await database.select().from(serviceFulfillmentOperations).where(and(
    eq(serviceFulfillmentOperations.fulfillmentOrderId, fulfillmentOrderId),
    operationId ? eq(serviceFulfillmentOperations.id, operationId) : undefined,
  ));
  return { parent, operations };
}

/**
 * Polls a known external BOSS operation. There is no submission fallback:
 * missing external identity is intentionally rejected rather than resent.
 */
export async function repollCatalogFulfillmentOrder(
  fulfillmentOrderId: string,
  scope: FulfillmentScope,
  options: {
    database?: any;
    getBossOrder?: typeof getFulfillmentBossServiceOrder;
  } = {},
) {
  const { parent, operations } = await getOrderAndOperation(fulfillmentOrderId, scope, undefined, options.database);
  if (!activeStates.includes(parent.status as FulfillmentState)) {
    throw new CatalogFulfillmentRemediationError("Only active fulfillment orders can be re-polled");
  }
  const operation = operations.find((item) =>
    item.target === "boss" &&
    activeStates.includes(item.status as FulfillmentState) &&
    Boolean(item.externalOperationId),
  );
  if (!operation?.externalOperationId) {
    throw new CatalogFulfillmentRemediationError(
      "No active BOSS operation with a durable external identity is available to poll",
    );
  }
  if (!parent.brandId) {
    throw new CatalogFulfillmentRemediationError("Fulfillment order has no brand identity", 409);
  }
  const external = await (options.getBossOrder ?? getFulfillmentBossServiceOrder)({
    brandId: parent.brandId,
    environment: parent.environment as BossEnvironment,
    externalOperationId: operation.externalOperationId,
    correlationId: parent.correlationId,
  });
  const state = bossOutcomeStatus(external.state);
  const outcome = await applyFulfillmentOperationOutcome({
    fulfillmentOrderId,
    operationKey: operation.operationKey,
    status: state,
    externalOperationId: external.id,
    expectedExternalOperationId: operation.externalOperationId,
    ...bossOutcome(external),
  }, { database: options.database });
  return { polled: true, operationId: operation.id, outcome };
}

/**
 * The worker reuses the child operation's persisted idempotency key and
 * request snapshot. It will reject a disabled gate, dependencies, terminal
 * operations, or anything that has an external operation identity to poll.
 */
export async function retryCatalogFulfillmentOperation(
  fulfillmentOrderId: string,
  operationId: string,
  scope: FulfillmentScope,
) {
  const { parent, operations } = await getOrderAndOperation(fulfillmentOrderId, scope, operationId);
  const operation = operations[0];
  if (!operation) throw new CatalogFulfillmentRemediationError("Fulfillment operation not found", 404);
  if (!isSafeCatalogFulfillmentRetry(parent.status, operation)) {
    throw new CatalogFulfillmentRemediationError(
      "This operation is not eligible for an idempotent retry; re-poll or resolve it manually",
    );
  }
  // dispatchFulfillmentOrder accepts a parent id, so prove that its next
  // dispatchable child is exactly the operation approved by this request. This
  // avoids a manual retry button accidentally advancing a sibling operation.
  const siblings = await transactionDb.select().from(serviceFulfillmentOperations).where(
    eq(serviceFulfillmentOperations.fulfillmentOrderId, fulfillmentOrderId),
  );
  if (!hasUnambiguousSafeRetry(operation.id, siblings)) {
    throw new CatalogFulfillmentRemediationError(
      "Safe retry requires one unambiguous original operation; re-poll or resolve the order manually",
    );
  }
  const result = await dispatchFulfillmentOrder(fulfillmentOrderId);
  return {
    ...result,
    operationId: operation.id,
    idempotencyKeyReused: true,
  };
}

/**
 * Preserve an ambiguous outcome for operator follow-up without modifying any
 * child command, requested resources, or idempotency key.
 */
export async function markCatalogFulfillmentManualResolution(
  fulfillmentOrderId: string,
  note: string,
  scope: FulfillmentScope,
) {
  const { parent, operations } = await getOrderAndOperation(fulfillmentOrderId, scope);
  const resolutionEligible = terminalForManualResolution.includes(parent.status as FulfillmentState) ||
    operations.some((operation) => terminalForManualResolution.includes(operation.status as FulfillmentState));
  if (!resolutionEligible) {
    throw new CatalogFulfillmentRemediationError(
      "Manual resolution is restricted to partial or remediation-required outcomes",
    );
  }
  const [updated] = await transactionDb.update(serviceFulfillmentOrders).set({
    remediationCode: "MANUAL_RESOLUTION_REQUIRED",
    remediationMessage: note,
    updatedAt: new Date(),
  }).where(eq(serviceFulfillmentOrders.id, fulfillmentOrderId)).returning({
    id: serviceFulfillmentOrders.id,
    status: serviceFulfillmentOrders.status,
    remediationCode: serviceFulfillmentOrders.remediationCode,
  });
  return { updated: true, fulfillment: updated };
}

export async function acknowledgeCatalogFulfillmentDrift(
  observationId: string,
  actorId: string,
  note: string,
  scope: FulfillmentScope,
) {
  const [observation] = await transactionDb.select({
    brandId: bossReconciliationObservations.brandId,
    environment: bossReconciliationObservations.environment,
    source: bossReconciliationObservations.source,
  }).from(bossReconciliationObservations)
    .where(eq(bossReconciliationObservations.id, observationId)).limit(1);
  if (!observation || observation.source !== "catalog_fulfillment_integrity" ||
    observation.brandId !== scope.brandId || observation.environment !== scope.environment) {
    throw new CatalogFulfillmentRemediationError(
      "Observation does not belong to the requested brand and environment",
      404,
    );
  }
  return acknowledgeCatalogFulfillmentObservation(observationId, actorId, note);
}