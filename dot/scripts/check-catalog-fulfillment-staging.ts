/**
 * Opt-in, read-only certification of operator-created BOSS staging fixtures.
 * All gateway traffic goes through the same repository seam used by the
 * fulfillment worker. This script intentionally has no raw fetch or mutation.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../shared/db";
import {
  catalogAssignments,
  catalogPlanLineage,
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
  subscriptionPlanChangeIntents,
  userSubscriptions,
  bossBrandConfigs,
} from "../shared/schema";
import { getFulfillmentBossServiceOrder } from "../server/boss-repository";
import { bossOutcomeStatus } from "../server/boss-order-contract";
import {
  assertApprovedStagingTenant,
  assertFulfillmentSubscriptionOwnership,
} from "../server/catalog-fulfillment-staging-guards";

const required = [
  "CATALOG_FULFILLMENT_STAGING_INTERNAL_BRAND_ID",
  "CATALOG_FULFILLMENT_STAGING_APPROVED_GATEWAY_URL",
  "CATALOG_FULFILLMENT_STAGING_APPROVED_EXTERNAL_BRAND_ID",
  "CATALOG_FULFILLMENT_STAGING_BASE_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_PLAN_CHANGE_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_ROLLBACK_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_OFFERING_ID",
  "CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_OFFERING_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_OFFERING_ID",
] as const;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function offeringReferences(value: unknown): string[] {
  const found = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.name === "planOfferingId" && typeof record.value === "string") found.add(record.value);
    for (const child of Object.values(record)) walk(child);
  };
  walk(value);
  return [...found].sort();
}

async function localFixture(
  brandId: string,
  externalOperationId: string,
) {
  const rows = await db.select({
    parent: serviceFulfillmentOrders,
    operation: serviceFulfillmentOperations,
  }).from(serviceFulfillmentOperations)
    .innerJoin(
      serviceFulfillmentOrders,
      eq(serviceFulfillmentOperations.fulfillmentOrderId, serviceFulfillmentOrders.id),
    )
    .where(and(
      eq(serviceFulfillmentOperations.target, "boss"),
      eq(serviceFulfillmentOperations.externalOperationId, externalOperationId),
      eq(serviceFulfillmentOrders.brandId, brandId),
      eq(serviceFulfillmentOrders.environment, "staging"),
    ));
  if (rows.length !== 1) throw new Error("local fixture identity is absent or ambiguous");
  const row = rows[0]!;
  if (
    row.parent.status !== "confirmed" ||
    row.operation.status !== "confirmed" ||
    !row.parent.subscriptionId ||
    !row.operation.idempotencyKey ||
    !row.operation.externalOperationId
  ) {
    throw new Error("local fixture has not durably confirmed");
  }
  return row;
}

async function assertPinnedLineage(parent: {
  planId: string | null;
  commercialRevisionId: string;
  technicalRevisionId: string;
  compatibilityMappingId: string;
}) {
  if (!parent.planId) throw new Error("fixture parent has no pinned plan");
  const [lineage] = await db.select().from(catalogPlanLineage)
    .where(eq(catalogPlanLineage.planId, parent.planId)).limit(1);
  if (
    !lineage ||
    lineage.commercialRevisionId !== parent.commercialRevisionId ||
    lineage.technicalRevisionId !== parent.technicalRevisionId ||
    lineage.compatibilityMappingId !== parent.compatibilityMappingId
  ) {
    throw new Error("fixture does not retain immutable catalog revision pins");
  }
}

async function main() {
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) throw new Error(`Missing fixture configuration: ${missing.join(", ")}`);
  const brandId = process.env.CATALOG_FULFILLMENT_STAGING_INTERNAL_BRAND_ID!;
  const approvedGatewayUrl = process.env.CATALOG_FULFILLMENT_STAGING_APPROVED_GATEWAY_URL!;
  const approvedExternalBrandId = process.env.CATALOG_FULFILLMENT_STAGING_APPROVED_EXTERNAL_BRAND_ID!;
  const originalPlan = process.env.CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_ID!;
  const targetPlan = process.env.CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_ID!;
  const boosterPlan = process.env.CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_ID!;
  const originalOffering = process.env.CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_OFFERING_ID!;
  const targetOffering = process.env.CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_OFFERING_ID!;
  const fixtures = [
    { role: "base", orderId: process.env.CATALOG_FULFILLMENT_STAGING_BASE_ORDER_ID!, expectedOffering: originalOffering },
    { role: "booster", orderId: process.env.CATALOG_FULFILLMENT_STAGING_BOOSTER_ORDER_ID!, expectedOffering: process.env.CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_OFFERING_ID! },
    { role: "plan_change", orderId: process.env.CATALOG_FULFILLMENT_STAGING_PLAN_CHANGE_ORDER_ID!, expectedOffering: targetOffering },
    // This is required cleanup evidence: a later worker-created reversal must
    // return the pre-provisioned fixture to the known original offering.
    { role: "rollback", orderId: process.env.CATALOG_FULFILLMENT_STAGING_ROLLBACK_ORDER_ID!, expectedOffering: originalOffering },
  ] as const;

  // Prove the configured worker gateway tenant is exactly the pre-approved
  // staging target before any BOSS GET. An arbitrary HTTPS URL is not staging.
  const [storedConfig] = await db.select().from(bossBrandConfigs).where(and(
    eq(bossBrandConfigs.brandId, brandId),
    eq(bossBrandConfigs.environment, "staging"),
  )).limit(1);
  const storedGatewayUrl = storedConfig?.config && typeof storedConfig.config === "object" &&
    typeof (storedConfig.config as Record<string, unknown>).baseUrl === "string"
    ? (storedConfig.config as Record<string, unknown>).baseUrl as string
    : process.env.BOSS_BASE_URL ?? null;
  assertApprovedStagingTenant({
    manifestGatewayUrl: approvedGatewayUrl,
    storedGatewayUrl,
    manifestExternalBrandId: approvedExternalBrandId,
    storedExternalBrandId: storedConfig?.externalBrandId ?? null,
  });

  const local = await Promise.all(fixtures.map((fixture) => localFixture(brandId, fixture.orderId)));
  const [base, booster, planChange, rollback] = local;
  if (new Set(local.map((fixture) => fixture.parent.id)).size !== fixtures.length) {
    throw new Error("fixture roles do not map to distinct durable orders");
  }
  if (new Set(local.map((fixture) => fixture.parent.subscriptionId)).size !== 1) {
    throw new Error("fixture orders are not correlated to one isolated subscriber");
  }
  const [fixtureSubscription] = await db.select().from(userSubscriptions)
    .where(eq(userSubscriptions.id, base!.parent.subscriptionId!)).limit(1);
  if (!fixtureSubscription) throw new Error("isolated fixture subscription no longer exists");
  assertFulfillmentSubscriptionOwnership({
    subscriptionOwnerId: fixtureSubscription.userId,
    parentUserIds: local.map((fixture) => fixture.parent.userId),
  });
  if (
    base!.parent.planId !== originalPlan ||
    booster!.parent.planId !== boosterPlan ||
    planChange!.parent.planId !== targetPlan ||
    rollback!.parent.planId !== originalPlan
  ) {
    throw new Error("fixture plans do not form the expected original-target-rollback chain");
  }
  for (const fixture of local) await assertPinnedLineage(fixture.parent);
  const chronology = local.map((fixture) => fixture.parent.completedAt?.getTime() ?? 0);
  if (
    chronology.some((time) => time === 0) ||
    chronology.some((time, index) => index > 0 && time < chronology[index - 1]!)
  ) {
    throw new Error("fixture orders do not have base-booster-change-rollback chronology");
  }
  const [changeIntent, rollbackIntent] = await Promise.all([
    db.select().from(subscriptionPlanChangeIntents)
      .where(eq(subscriptionPlanChangeIntents.fulfillmentOrderId, planChange!.parent.id)).limit(1),
    db.select().from(subscriptionPlanChangeIntents)
      .where(eq(subscriptionPlanChangeIntents.fulfillmentOrderId, rollback!.parent.id)).limit(1),
  ]);
  if (
    changeIntent[0]?.status !== "confirmed" ||
    changeIntent[0]?.previousPlanId !== originalPlan ||
    changeIntent[0]?.newPlanId !== targetPlan ||
    rollbackIntent[0]?.status !== "confirmed" ||
    rollbackIntent[0]?.previousPlanId !== targetPlan ||
    rollbackIntent[0]?.newPlanId !== originalPlan
  ) {
    throw new Error("plan-change and rollback intents are not durably reversible");
  }
  const subscriptionId = base!.parent.subscriptionId!;
  const [[subscription], [assignment]] = await Promise.all([
    db.select().from(userSubscriptions).where(eq(userSubscriptions.id, subscriptionId)).limit(1),
    db.select().from(catalogAssignments).where(and(
      eq(catalogAssignments.subscriptionId, subscriptionId),
      eq(catalogAssignments.serviceKind, "primary"),
      eq(catalogAssignments.status, "active"),
    )).limit(1),
  ]);
  if (
    !assignment ||
    subscription?.planId !== originalPlan ||
    assignment.planId !== originalPlan ||
    assignment.commercialRevisionId !== base!.parent.commercialRevisionId ||
    assignment.technicalRevisionId !== base!.parent.technicalRevisionId ||
    assignment.compatibilityMappingId !== base!.parent.compatibilityMappingId
  ) {
    throw new Error("rollback has not restored the authoritative local assignment");
  }

  const evidence = [];
  for (const [index, fixture] of fixtures.entries()) {
    const localOrder = local[index]!;
    const order = await getFulfillmentBossServiceOrder({
      brandId,
      environment: "staging",
      externalOperationId: fixture.orderId,
      correlationId: localOrder.parent.correlationId,
    });
    const status = bossOutcomeStatus(order.state);
    const offeringIds = offeringReferences(order);
    if (status !== "confirmed") {
      throw new Error(`${fixture.role} fixture did not reach confirmed state`);
    }
    if (!offeringIds.includes(fixture.expectedOffering)) {
      throw new Error(`${fixture.role} fixture does not contain its expected pinned offering`);
    }
    if (
      order.externalId !== localOrder.parent.id ||
      !order.externalReference?.some((reference) =>
        reference.externalReferenceType === "transactionId" &&
        reference.id === localOrder.parent.correlationId)
    ) {
      throw new Error(`${fixture.role} gateway identity does not match its durable worker correlation`);
    }
    evidence.push({
      role: fixture.role,
      order: digest(fixture.orderId),
      fulfillment: digest(localOrder.parent.id),
      correlation: digest(localOrder.parent.correlationId),
      idempotency: digest(localOrder.operation.idempotencyKey),
      state: order.state,
      status,
      expectedOffering: digest(fixture.expectedOffering),
      observedOfferingCount: offeringIds.length,
      observedOfferings: offeringIds.map(digest),
    });
  }
  console.log(JSON.stringify({
    certified: true,
    certification: "read_only_operator_fixture_contract",
    environment: "staging",
    writes: false,
    internalBrand: digest(brandId),
    evidence,
    reversibility: {
      originalPlan: digest(originalPlan),
      targetPlan: digest(targetPlan),
      boosterPlan: digest(boosterPlan),
      originalOffering: digest(originalOffering),
      targetOffering: digest(targetOffering),
      rollbackVerified: true,
    },
  }));
}

main().catch((error: unknown) => {
  // Do not emit gateway response/error bodies, order ids, offerings,
  // correlations, subscriber data, or credentials.
  console.error(JSON.stringify({
    certified: false,
    certification: "read_only_operator_fixture_contract",
    environment: "staging",
    writes: false,
    error: error instanceof Error && error.message.startsWith("Missing fixture configuration")
      ? "fixture_configuration_missing"
      : "staging_contract_verification_failed",
  }));
  process.exit(1);
});