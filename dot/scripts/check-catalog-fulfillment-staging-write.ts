/**
 * Deliberately separate from the read-only verifier. This is the only
 * opt-in path that submits staging fixture writes, and it uses canonical
 * acknowledgement/change-plan APIs plus the fulfillment worker exclusively.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, transactionDb } from "../shared/db";
import {
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  subscriptionPlanChangeIntents,
  userSubscriptions,
  bossBrandConfigs,
  plans,
} from "../shared/schema";
import {
  acknowledgeSubscriptionFulfillment,
  applyFulfillmentOperationOutcome,
  resolvePlanFulfillmentPlan,
} from "../server/service-order-orchestrator";
import { dispatchFulfillmentOrder } from "../server/service-fulfillment-worker";
import { getFulfillmentBossServiceOrder } from "../server/boss-repository";
import { bossOutcomeStatus } from "../server/boss-order-contract";
import { changeSubscriptionPlan } from "../server/storage";
import { markCatalogFulfillmentManualResolution } from "../server/catalog-fulfillment-remediation";
import {
  assertApprovedStagingTenant,
  approvedStagingGateway,
  canonicalFixtureAcknowledgement,
  assertFixturePlanClasses,
  dispatchOrAwaitWorkerKick,
  manualResolutionMarkerAction,
  workerPollStepDecision,
  workerPollTerminalOutcome,
} from "../server/catalog-fulfillment-staging-guards";

type Manifest = {
  version: 1;
  approvalId: string;
  environment: "staging";
  internalBrandId: string;
  approvedExternalBrandId: string;
  approvedGatewayUrl: string;
  isolatedSubscriberId: number;
  allowlistedSubscriberIds: number[];
  actor: { userId: string; role: string };
  originalPlanId: string;
  targetPlanId: string;
  boosterPlanId: string;
  originalPins: { commercialRevisionId: string; technicalRevisionId: string; compatibilityMappingId: string };
  targetPins: { commercialRevisionId: string; technicalRevisionId: string; compatibilityMappingId: string };
  boosterPins: { commercialRevisionId: string; technicalRevisionId: string; compatibilityMappingId: string };
  originalPlanOfferingId: string;
  targetPlanOfferingId: string;
  boosterPlanOfferingId: string;
  cleanupIntent: "rollback_to_original";
  flows: { base: { idempotencyKey: string }; booster: { idempotencyKey: string } };
  maxPollAttempts?: number;
};

const digest = (value: string | number) =>
  createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function manifest(): Manifest {
  const path = process.env.CATALOG_FULFILLMENT_STAGING_FIXTURE_MANIFEST!;
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("fixture manifest is unreadable"); }
  const value = parsed as Partial<Manifest>;
  if (
    value.version !== 1 || value.environment !== "staging" || !value.approvalId ||
    !value.internalBrandId || !Number.isInteger(value.isolatedSubscriberId) ||
    !value.approvedExternalBrandId || !value.approvedGatewayUrl ||
    !Array.isArray(value.allowlistedSubscriberIds) ||
    !value.allowlistedSubscriberIds.includes(value.isolatedSubscriberId!) ||
    !value.actor?.userId || !value.actor.role || !value.originalPlanId || !value.targetPlanId ||
    !value.boosterPlanId || new Set([value.originalPlanId, value.targetPlanId, value.boosterPlanId]).size !== 3 ||
    !value.originalPlanOfferingId || !value.targetPlanOfferingId || !value.boosterPlanOfferingId ||
    !value.originalPins?.commercialRevisionId || !value.originalPins.technicalRevisionId ||
    !value.originalPins.compatibilityMappingId || !value.targetPins?.commercialRevisionId ||
    !value.targetPins.technicalRevisionId || !value.targetPins.compatibilityMappingId ||
    !value.boosterPins?.commercialRevisionId || !value.boosterPins.technicalRevisionId ||
    !value.boosterPins.compatibilityMappingId ||
    value.originalPlanId === value.targetPlanId || value.cleanupIntent !== "rollback_to_original" ||
    !value.flows?.base?.idempotencyKey || !value.flows.booster.idempotencyKey ||
    value.flows.base.idempotencyKey === value.flows.booster.idempotencyKey
  ) throw new Error("fixture manifest is not an approved isolated staging write manifest");
  approvedStagingGateway(value.approvedGatewayUrl);
  return value as Manifest;
}

async function getBossChild(fulfillmentId: string) {
  const rows = await db.select({ parent: serviceFulfillmentOrders, operation: serviceFulfillmentOperations })
    .from(serviceFulfillmentOperations)
    .innerJoin(serviceFulfillmentOrders, eq(serviceFulfillmentOperations.fulfillmentOrderId, serviceFulfillmentOrders.id))
    .where(and(eq(serviceFulfillmentOperations.fulfillmentOrderId, fulfillmentId), eq(serviceFulfillmentOperations.target, "boss")))
  if (rows.length !== 1) throw new Error("worker acknowledgement must have exactly one BOSS child");
  return rows[0]!;
}

async function submitAndPoll(fulfillmentId: string, input: Manifest, autoKicked = false): Promise<void> {
  const initiallyPersisted = await getBossChild(fulfillmentId);
  if (workerPollStepDecision({
    parentStatus: initiallyPersisted.parent.status,
    operationStatus: initiallyPersisted.operation.status,
    externalOperationId: initiallyPersisted.operation.externalOperationId,
  }) === "complete") return;
  // changeSubscriptionPlan has its own post-commit worker kick. Dispatching
  // again would race the worker's idempotent POST and is intentionally banned.
  await dispatchOrAwaitWorkerKick({
    autoKick: autoKicked,
    dispatch: () => dispatchFulfillmentOrder(fulfillmentId),
  });
  const attempts = Math.min(Math.max(input.maxPollAttempts ?? 12, 1), 20);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const local = await getBossChild(fulfillmentId);
    const decision = workerPollStepDecision({
      parentStatus: local.parent.status,
      operationStatus: local.operation.status,
      externalOperationId: local.operation.externalOperationId,
    });
    if (decision === "complete") return;
    if (["partial", "failed", "remediation_required", "cancelled"].includes(local.parent.status)) {
      throw new Error("terminal_nonconfirmed");
    }
    if (decision === "poll") {
      const external = await getFulfillmentBossServiceOrder({
        brandId: input.internalBrandId, environment: "staging",
        externalOperationId: local.operation.externalOperationId, correlationId: local.parent.correlationId,
      });
      const state = bossOutcomeStatus(external.state);
      if (state === "confirmed" || state === "failed" || state === "partial") {
        const terminalStatus = state as "confirmed" | "failed" | "partial";
        await applyFulfillmentOperationOutcome(workerPollTerminalOutcome({
          fulfillmentId,
          operationKey: local.operation.operationKey,
          status: terminalStatus,
          externalOperationId: external.id,
          expectedExternalOperationId: local.operation.externalOperationId,
          state: external.state,
          completionDate: external.completionDate,
          items: external.orderItem ?? external.serviceOrderItem,
        }));
      }
    }
    await pause(1_000);
  }
  throw new Error("poll_timeout_ambiguous");
}

async function acknowledge(
  subscriptionOwnerId: string,
  planId: string,
  orderKind: string,
  idempotencyKey: string,
  input: Manifest,
) {
  return transactionDb.transaction((tx) => acknowledgeSubscriptionFulfillment(
    canonicalFixtureAcknowledgement({
      subscriptionOwnerId,
      subscriptionId: input.isolatedSubscriberId,
      planId,
      orderKind,
      idempotencyKey,
      requestIntentHash: digest(`${input.approvalId}:${orderKind}:${idempotencyKey}`),
    }),
    { database: tx },
  ));
}

async function latestPlanChange(subscriptionId: number, targetPlanId: string) {
  const [intent] = await db.select().from(subscriptionPlanChangeIntents).where(and(
    eq(subscriptionPlanChangeIntents.subscriptionId, subscriptionId),
    eq(subscriptionPlanChangeIntents.newPlanId, targetPlanId),
  )).orderBy(desc(subscriptionPlanChangeIntents.createdAt)).limit(1);
  if (!intent?.fulfillmentOrderId) throw new Error("canonical plan-change order was not persisted");
  return intent.fulfillmentOrderId;
}

function matchesPins(
  plan: { commercialRevisionId: string; technicalRevisionId: string; compatibilityMappingId: string },
  pins: Manifest["originalPins"],
) {
  return plan.commercialRevisionId === pins.commercialRevisionId &&
    plan.technicalRevisionId === pins.technicalRevisionId &&
    plan.compatibilityMappingId === pins.compatibilityMappingId;
}

async function invokeReadOnlyVerifier(input: Manifest, fulfillmentIds: string[]) {
  const children = await Promise.all(fulfillmentIds.map(getBossChild));
  const env = {
    ...process.env,
    CATALOG_FULFILLMENT_STAGING_INTERNAL_BRAND_ID: input.internalBrandId,
    CATALOG_FULFILLMENT_STAGING_APPROVED_GATEWAY_URL: input.approvedGatewayUrl,
    CATALOG_FULFILLMENT_STAGING_APPROVED_EXTERNAL_BRAND_ID: input.approvedExternalBrandId,
    CATALOG_FULFILLMENT_STAGING_BASE_ORDER_ID: children[0]!.operation.externalOperationId!,
    CATALOG_FULFILLMENT_STAGING_BOOSTER_ORDER_ID: children[1]!.operation.externalOperationId!,
    CATALOG_FULFILLMENT_STAGING_PLAN_CHANGE_ORDER_ID: children[2]!.operation.externalOperationId!,
    CATALOG_FULFILLMENT_STAGING_ROLLBACK_ORDER_ID: children[3]!.operation.externalOperationId!,
    CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_ID: input.originalPlanId,
    CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_ID: input.targetPlanId,
    CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_ID: input.boosterPlanId,
    CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_OFFERING_ID: input.originalPlanOfferingId,
    CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_OFFERING_ID: input.targetPlanOfferingId,
    CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_OFFERING_ID: input.boosterPlanOfferingId,
  };
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/check-catalog-fulfillment-staging.ts"], {
    env, stdio: "inherit",
  });
  if (result.status !== 0) throw new Error("read_only_chain_verifier_failed");
}

async function recordManualRequired(fulfillmentIds: string[], input: Manifest) {
  let marked = 0;
  let markerFailures = 0;
  for (const fulfillmentOrderId of fulfillmentIds) {
    try {
      const local = await getBossChild(fulfillmentOrderId);
      // Never mutate a complete, confirmed historical step merely because a
      // later fixture step is ambiguous. Only the actual unresolved/terminal
      // failure is marked, and each marker failure is isolated from siblings.
      const action = manualResolutionMarkerAction(local.parent.status, local.operation.status);
      if (action === "skip_confirmed") continue;
      if (action === "marker_failure") {
        markerFailures++;
        continue;
      }
      if (!["partial", "remediation_required"].includes(local.parent.status)) {
        await applyFulfillmentOperationOutcome({
          fulfillmentOrderId,
          operationKey: local.operation.operationKey,
          status: "remediation_required",
          expectedExternalOperationId: local.operation.externalOperationId ?? undefined,
          failureCode: "STAGING_WRITE_MANUAL_REQUIRED",
          failureMessage: "Approved staging fixture requires manual resolution",
        });
      }
      await markCatalogFulfillmentManualResolution(
        fulfillmentOrderId,
        "Staging-write certification stopped; manual resolution is required",
        { brandId: input.internalBrandId, environment: "staging" },
      );
      marked++;
    } catch {
      markerFailures++;
    }
  }
  return { marked, markerFailures };
}

async function main() {
  if (
    process.env.BOSS_ENVIRONMENT !== "staging" ||
    process.env.BOSS_ROLLOUT_STAGE !== "staging_writes" ||
    process.env.BOSS_RECONCILIATION_SCHEDULER !== "enabled" ||
    process.env.BOSS_ALLOW_PRODUCTION_WRITES !== undefined
  ) throw new Error("write runner must be invoked through the staging-only worker gate");
  const input = manifest();
  const [subscription] = await db.select().from(userSubscriptions)
    .where(eq(userSubscriptions.id, input.isolatedSubscriberId)).limit(1);
  if (!subscription || subscription.status !== "active" || subscription.planId !== input.originalPlanId) {
    throw new Error("allowlisted isolated subscriber is not pinned to the approved original plan");
  }
  const [storedConfig] = await db.select().from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.brandId, input.internalBrandId),
    eq(bossBrandConfigs.environment, "staging"),
  )).limit(1);
  const storedGatewayUrl = storedConfig?.config && typeof storedConfig.config === "object" &&
    typeof (storedConfig.config as Record<string, unknown>).baseUrl === "string"
    ? (storedConfig.config as Record<string, unknown>).baseUrl as string
    : process.env.BOSS_BASE_URL ?? null;
  assertApprovedStagingTenant({
    manifestGatewayUrl: input.approvedGatewayUrl,
    storedGatewayUrl,
    manifestExternalBrandId: input.approvedExternalBrandId,
    storedExternalBrandId: storedConfig?.externalBrandId ?? null,
  });
  const [original, target, booster, planRows] = await Promise.all([
    resolvePlanFulfillmentPlan(input.originalPlanId),
    resolvePlanFulfillmentPlan(input.targetPlanId),
    resolvePlanFulfillmentPlan(input.boosterPlanId),
    db.select().from(plans).where(inArray(plans.id, [
      input.originalPlanId, input.targetPlanId, input.boosterPlanId,
    ])),
  ]);
  const planById = new Map(planRows.map((plan) => [plan.id, plan]));
  if (
    original.brandId !== input.internalBrandId || target.brandId !== input.internalBrandId ||
    booster.brandId !== input.internalBrandId || original.environment !== "staging" ||
    target.environment !== "staging" || booster.environment !== "staging" ||
    !matchesPins(original, input.originalPins) || !matchesPins(target, input.targetPins) ||
    !matchesPins(booster, input.boosterPins) ||
    !original.operations.some((operation) => operation.target === "boss") ||
    !target.operations.some((operation) => operation.target === "boss") ||
    !booster.operations.some((operation) => operation.target === "boss")
  ) throw new Error("approved manifest pins do not resolve to staging BOSS fulfillment");
  assertFixturePlanClasses({
    originalPlanClass: planById.get(input.originalPlanId)?.planClass,
    targetPlanClass: planById.get(input.targetPlanId)?.planClass,
    boosterPlanClass: planById.get(input.boosterPlanId)?.planClass,
  });

  const created: string[] = [];
  let targetConfirmed = false;
  try {
    const base = await acknowledge(subscription.userId, input.originalPlanId, "base_plan", input.flows.base.idempotencyKey, input);
    if (base.replayed) throw new Error("base idempotency key was already consumed");
    created.push(base.fulfillment.id);
    await submitAndPoll(base.fulfillment.id, input);
    const boosterOrder = await acknowledge(subscription.userId, input.boosterPlanId, "booster", input.flows.booster.idempotencyKey, input);
    if (boosterOrder.replayed) throw new Error("booster idempotency key was already consumed");
    created.push(boosterOrder.fulfillment.id);
    await submitAndPoll(boosterOrder.fulfillment.id, input);
    await changeSubscriptionPlan(input.isolatedSubscriberId, input.targetPlanId, { ...input.actor, environment: "staging" });
    const change = await latestPlanChange(input.isolatedSubscriberId, input.targetPlanId);
    created.push(change);
    await submitAndPoll(change, input, true);
    targetConfirmed = true;
  } finally {
    // A partial/failed/timeout state is intentionally never “fixed” here.
    // It is surfaced as manual-required and no rollback write is attempted.
    if (targetConfirmed) {
      try {
        await changeSubscriptionPlan(input.isolatedSubscriberId, input.originalPlanId, { ...input.actor, environment: "staging" });
        const rollback = await latestPlanChange(input.isolatedSubscriberId, input.originalPlanId);
        created.push(rollback);
        await submitAndPoll(rollback, input, true);
      } catch {
        const marker = await recordManualRequired(created, input);
        console.error(JSON.stringify({ certified: false, writes: true, cleanup: marker.markerFailures ? "marker_failure" : "manual_required", markers: marker, approval: digest(input.approvalId) }));
        process.exitCode = 1;
      }
    } else if (created.length) {
      const marker = await recordManualRequired(created, input);
      console.error(JSON.stringify({ certified: false, writes: true, cleanup: marker.markerFailures ? "marker_failure" : "manual_required", markers: marker, approval: digest(input.approvalId) }));
    }
  }
  if (!targetConfirmed || created.length !== 4 || process.exitCode) throw new Error("staging write chain requires manual resolution");
  await invokeReadOnlyVerifier(input, created);
  console.log(JSON.stringify({ certified: true, certification: "worker_submitted_staging_write_chain", writes: true, approval: digest(input.approvalId) }));
}

main().catch(() => {
  console.error(JSON.stringify({ certified: false, writes: true, error: "staging_write_certification_failed" }));
  process.exit(1);
});