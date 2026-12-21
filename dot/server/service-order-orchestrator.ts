/**
 * Task #836: the durable boundary between a catalog decision and downstream
 * fulfillment. This intentionally has no speculative OCS/HSS client: no
 * verified direct upstream command contract exists in this application.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { transactionDb } from "@shared/db";
import {
  catalogCommercialTemplateRevisions,
  catalogCompatibilityMappings,
  catalogExternalBindings,
  catalogAssignments,
  catalogPlanLineage,
  catalogSettingDependencies,
  catalogSettingTargets,
  catalogTechnicalComponents,
  catalogTechnicalTemplateRevisions,
  orders,
  plans,
  subscriptionEvents,
  subscriptionPlanChangeIntents,
  userSubscriptions,
  serviceFulfillmentOperations,
  serviceFulfillmentOrders,
} from "@shared/schema";
import { assertPlanPublishable, CatalogReadinessError } from "./catalog-readiness";
import { getBossConfig } from "./boss-config";
import {
  bossCreateLineCatalogIntentSchema,
  bossPlanProvisioningCatalogIntentSchema,
  bossPlanProvisioningSchema,
  bossServiceOrderCreateSchema,
} from "./boss-contract";
import { mapCatalogCreateLineOrder } from "./boss-service";

export type FulfillmentState =
  | "acknowledged" | "in_progress" | "confirmed" | "partial" | "failed"
  | "cancelled" | "remediation_required" | "simulated";
export type FulfillmentTarget = "boss" | "direct_ocs" | "direct_hss" | "oxio";

/**
 * The supplied BrandVNO API describes plan/user-plan operations, not direct
 * OCS/HSS commands.  This is the one existing coexistence command accepted by
 * the fulfillment boundary: the legacy Dot plan-attach flow.  Keep the
 * command envelope typed and deliberately narrow; a catalog binding must not
 * be able to smuggle an undocumented carrier command into this path.
 */
export const oxioPlanAttachCommandSchema = z.object({
  operation: z.literal("attach_topup_plan"),
  lineId: z.string().trim().min(1),
  planId: z.string().trim().min(1),
}).strict();
export type OxioPlanAttachCommand = z.infer<typeof oxioPlanAttachCommandSchema>;

export class FulfillmentError extends Error {
  constructor(message: string, public readonly status = 409, public readonly code = "FULFILLMENT_BLOCKED") {
    super(message);
    this.name = "FulfillmentError";
  }
}

type Setting = {
  id: string; settingKey: string; ownerTarget: string; deliveryMode: string; required: boolean;
};
type Component = {
  componentKey: string; configuration: unknown; ownerTarget: string; deliveryMode: string;
  externalBindingId: string | null;
};
type Binding = {
  id: string; target: string; externalTemplateId: string; externalVersion: string | null;
  status: string; metadata: unknown;
};

export type FulfillmentPlan = {
  commercialRevisionId: string;
  technicalRevisionId: string;
  compatibilityMappingId: string;
  brandId: string;
  environment: "staging" | "production";
  snapshot: Record<string, unknown>;
  operations: Array<{
    key: string; target: FulfillmentTarget; settingKeys: string[]; dependencyKeys: string[];
    bindingId: string | null; contractVersion: string | null; request: Record<string, unknown>;
  }>;
};

const directTargets = new Set(["direct_ocs", "direct_hss"]);
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const scalar = (value: unknown): string | number | boolean | null | undefined =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null
    ? value : undefined;

/**
 * Pure planner. Ownership is evaluated per setting, not per component, so a
 * mistaken BOSS/direct double writer is rejected before any submission.
 */
export function buildFulfillmentPlan(input: {
  commercialRevisionId: string; technicalRevisionId: string; compatibilityMappingId: string;
  brandId: string; environment: "staging" | "production"; commercialSnapshot: unknown;
  technicalSnapshot: unknown; settings: Setting[]; components: Component[]; bindings: Binding[];
  dependencies: Array<{ settingTargetId: string; dependsOnSettingTargetId: string }>;
}): FulfillmentPlan {
  const ownerBySetting = new Map<string, string>();
  const settingById = new Map(input.settings.map((setting) => [setting.id, setting]));
  // Establish exclusive ownership before target preflight so a double writer
  // is always reported as such, rather than being masked by an adapter error.
  for (const setting of input.settings) {
    if (setting.deliveryMode === "internal_snapshot") continue;
    if (!["boss", "direct_ocs", "direct_hss"].includes(setting.ownerTarget) ||
      !["boss_characteristic", "direct_api"].includes(setting.deliveryMode)) {
      throw new FulfillmentError(
        `Setting '${setting.settingKey}' has no verified fulfillment delivery mapping`,
        409, "SETTING_DELIVERY_UNBOUND",
      );
    }
    const prior = ownerBySetting.get(setting.settingKey);
    if (prior && prior !== setting.ownerTarget) {
      throw new FulfillmentError(`Setting '${setting.settingKey}' has more than one writer`, 409, "SETTING_OWNERSHIP_CONFLICT");
    }
    ownerBySetting.set(setting.settingKey, setting.ownerTarget);
  }
  for (const setting of input.settings) {
    if (setting.deliveryMode === "internal_snapshot") continue;
    // There is no OCS/HSS command adapter or authenticated upstream command
    // contract in the repository or supplied integration documents. A binding
    // row is declarative metadata, not evidence that a carrier mutation can
    // safely be made. Refuse *before* durable acknowledgement so this cannot
    // become a permanently pending fake order.
    if (directTargets.has(setting.ownerTarget)) {
      throw new FulfillmentError(
        `Setting '${setting.settingKey}' requires ${setting.ownerTarget}, but no verified direct command adapter is available`,
        409, "DIRECT_ADAPTER_UNAVAILABLE",
      );
    }
  }
  const groups = new Map<FulfillmentTarget, string[]>();
  for (const setting of input.settings) {
    if (!setting.required || setting.deliveryMode === "internal_snapshot") continue;
    const target = setting.ownerTarget as FulfillmentTarget;
    if (!groups.has(target)) groups.set(target, []);
    groups.get(target)!.push(setting.settingKey);
  }
  const operationForSetting = new Map<string, string>();
  for (const [target, keys] of groups) for (const key of keys) operationForSetting.set(key, target);
  const operations = [...groups.entries()].map(([target, settingKeys]) => {
    const binding = input.bindings.filter((candidate) => candidate.target === target && candidate.status === "active");
    if (binding.length !== 1) {
      throw new FulfillmentError(`Required ${target} binding is missing, inactive, or ambiguous`, 409, "TARGET_BINDING_INVALID");
    }
    const metadata = object(binding[0].metadata);
    const contractVersion = typeof metadata.contractVersion === "string" ? metadata.contractVersion : null;
    if (target === "boss") {
      const intent = bossCreateLineCatalogIntentSchema.safeParse(metadata.bossIntent);
      const planIntent = bossPlanProvisioningCatalogIntentSchema.safeParse(metadata.bossIntent);
      if (!intent.success) {
        const orderType = object(metadata.bossIntent).orderType;
        if (!planIntent.success) {
          const planContractCode = orderType === "PLAN_PROVISIONING" &&
            object(metadata.bossIntent).payload === undefined
            ? "BOSS_PLAN_CONTRACT_INCOMPLETE"
            : orderType === "PLAN_PROVISIONING" ? "BOSS_PLAN_CONTRACT_INVALID" : "BOSS_INTENT_UNVERIFIED";
          throw new FulfillmentError(
            orderType === "PLAN_PROVISIONING"
              ? object(metadata.bossIntent).payload === undefined
                ? "PLAN_PROVISIONING requires the released package/component payload"
                : "PLAN_PROVISIONING payload does not satisfy the released package/component contract"
              : "BOSS fulfillment requires a pinned tmf641-v4.1.0 CREATE_LINE or PLAN_PROVISIONING catalog intent",
            409,
            planContractCode,
          );
        }
      }
    }
    // Do not turn an operator declaration into a direct adapter. A direct
    // command can only be introduced alongside a verified adapter contract.
    if (directTargets.has(target) && !contractVersion) {
      throw new FulfillmentError(`Required ${target} contract version is not verified`, 409, "DIRECT_CONTRACT_UNVERIFIED");
    }
    const dependencyKeys = [...new Set(input.dependencies.flatMap((edge) => {
      const destination = settingById.get(edge.settingTargetId);
      const source = settingById.get(edge.dependsOnSettingTargetId);
      return destination && source && settingKeys.includes(destination.settingKey)
        ? [operationForSetting.get(source.settingKey)].filter((key): key is string => !!key && key !== target)
        : [];
    }))].sort();
    const components = input.components
      .filter((component) => component.ownerTarget === target)
      .map((component) => ({ componentKey: component.componentKey, configuration: component.configuration }));
    return {
      key: target,
      target,
      settingKeys: [...settingKeys].sort(),
      dependencyKeys,
      bindingId: binding[0].id,
      contractVersion,
      request: {
        externalTemplateId: binding[0].externalTemplateId,
        externalVersion: binding[0].externalVersion,
        components,
        // This exact catalog declaration is copied into the parent intent
        // snapshot; dispatch never consults a mutable offering/profile row.
        ...(target === "boss" && metadata.bossIntent !== undefined
          ? { bossIntent: metadata.bossIntent }
          : {}),
      },
    };
  }).sort((a, b) => a.key.localeCompare(b.key));
  return {
    commercialRevisionId: input.commercialRevisionId,
    technicalRevisionId: input.technicalRevisionId,
    compatibilityMappingId: input.compatibilityMappingId,
    brandId: input.brandId,
    environment: input.environment,
    snapshot: {
      commercial: input.commercialSnapshot,
      technical: input.technicalSnapshot,
      ownership: Object.fromEntries([...ownerBySetting.entries()].sort()),
      bindings: operations.map(({ key, bindingId, contractVersion, request }) => ({ key, bindingId, contractVersion, request })),
    },
    operations,
  };
}

type BossDispatchInput = {
  fulfillmentId: string;
  correlationId: string;
  brandId: string;
  externalBossBrandId: string;
  intentSnapshot: unknown;
  requestedResources: unknown;
  operation: {
    requestSnapshot: unknown;
    idempotencyKey: string;
    settingKeys: unknown;
  };
};

function countryFromPinnedSnapshot(snapshot: unknown): string | null {
  const root = object(snapshot);
  const technical = object(root.technical);
  const serviceProfile = object(technical.serviceProfile);
  const value = typeof serviceProfile.country === "string"
    ? serviceProfile.country
    : typeof technical.country === "string" ? technical.country : null;
  return value && /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : null;
}

function immutableBossCharacteristics(operation: BossDispatchInput["operation"]): Record<string, string | number | boolean | null | Array<string | number | boolean | null>> {
  const request = object(operation.requestSnapshot);
  const components = Array.isArray(request.components) ? request.components : [];
  const declared = new Map<string, unknown>();
  for (const component of components) {
    const configuration = object(object(component).configuration);
    const characteristics = object(configuration.characteristics);
    for (const [name, definition] of Object.entries(characteristics)) {
      const rawValue = object(definition).value;
      const value = scalar(rawValue);
      if (value !== undefined) declared.set(name, value);
      else if (Array.isArray(rawValue) && rawValue.every((item) => scalar(item) !== undefined)) {
        declared.set(name, rawValue);
      }
    }
  }
  const values: Record<string, string | number | boolean | null | Array<string | number | boolean | null>> = {};
  for (const key of Array.isArray(operation.settingKeys) ? operation.settingKeys : []) {
    if (typeof key !== "string" || !key.startsWith("boss.")) continue;
    const name = key.slice("boss.".length);
    if (!declared.has(name)) {
      throw new FulfillmentError(
        `Pinned BOSS characteristic '${name}' is missing from the immutable catalog snapshot`,
        409,
        "BOSS_CHARACTERISTIC_MISSING",
      );
    }
    values[name] = declared.get(name) as typeof values[string];
  }
  return values;
}

/**
 * Prepares only the supplied, documented CREATE_LINE contract. This is pure
 * so recovery resubmits byte-for-byte equivalent business intent under the
 * durable idempotency/correlation identities.
 */
export function buildBossFulfillmentRequest(input: BossDispatchInput) {
  const request = object(input.operation.requestSnapshot);
  const rawIntent = request.bossIntent;
  const intent = bossCreateLineCatalogIntentSchema.safeParse(rawIntent);
  const planIntent = bossPlanProvisioningCatalogIntentSchema.safeParse(rawIntent);
  if (!intent.success) {
    if (planIntent.success) {
      const payload = {
        ...planIntent.data.payload,
        externalId: input.fulfillmentId,
        externalReference: planIntent.data.payload.externalReference.map((reference) =>
          reference.externalReferenceType === "transactionId"
            ? { ...reference, id: input.correlationId }
            : reference,
        ),
        relatedParty: [{ id: input.externalBossBrandId }],
      };
      const parsed = bossPlanProvisioningSchema.safeParse(payload);
      if (!parsed.success) {
        throw new FulfillmentError(
          "BOSS PLAN_PROVISIONING durable identities are not valid UUIDs",
          409,
          "BOSS_PLAN_IDENTITY_INVALID",
        );
      }
      return parsed.data;
    }
    throw new FulfillmentError(
      "BOSS dispatch requires a pinned tmf641-v4.1.0 CREATE_LINE or PLAN_PROVISIONING catalog intent",
      409,
      "BOSS_INTENT_UNVERIFIED",
    );
  }
  const offering = typeof request.externalTemplateId === "string" && request.externalTemplateId.trim()
    ? request.externalTemplateId : null;
  const country = countryFromPinnedSnapshot(input.intentSnapshot);
  if (!offering || !country) {
    throw new FulfillmentError(
      "BOSS CREATE_LINE requires an immutable offering reference and ISO country in the pinned catalog snapshot",
      409,
      "BOSS_CREATE_LINE_INPUT_MISSING",
    );
  }
  const resources = object(input.requestedResources);
  const contact = object(resources.bossContact);
  const supportedResources = Array.isArray(resources.bossSupportingResources)
    ? resources.bossSupportingResources : undefined;
  const payload = mapCatalogCreateLineOrder({
    intent: intent.data,
    externalId: input.fulfillmentId,
    transactionId: input.correlationId,
    // This BOSS tenant id is resolved at the gateway boundary, never copied
    // from a mutable catalog offering.
    externalBrandId: input.externalBossBrandId,
    bossOfferingId: offering,
    country,
    characteristics: immutableBossCharacteristics(input.operation),
    contact: Object.fromEntries(Object.entries(contact)
      .filter(([key, value]) => ["city", "stateOrProvince", "postCode", "street1", "street2"].includes(key) && typeof value === "string")),
    supportingResources: supportedResources as any,
  });
  return bossServiceOrderCreateSchema.parse(payload);
}

export function aggregateFulfillmentState(states: FulfillmentState[]): FulfillmentState {
  // An empty graph is absence of carrier evidence, not a successful carrier
  // outcome. Callers must retain it as pending/remediation until an adapter
  // records a real external result.
  if (!states.length) return "acknowledged";
  if (states.every((state) => state === "confirmed")) return "confirmed";
  // A simulation never satisfies a real-world fulfillment promise. Preserve
  // that fact at the parent boundary even if other operations did confirm.
  if (states.some((state) => state === "simulated")) return "simulated";
  if (states.some((state) => state === "remediation_required")) return "remediation_required";
  const terminal = states.filter((state) => ["confirmed", "simulated", "failed", "partial", "cancelled"].includes(state));
  if (terminal.some((state) => state === "failed" || state === "partial") &&
      terminal.some((state) => ["confirmed", "simulated"].includes(state))) return "partial";
  if (terminal.some((state) => state === "failed")) return "failed";
  if (terminal.some((state) => state === "partial")) return "partial";
  if (states.some((state) => state === "in_progress")) return "in_progress";
  return "acknowledged";
}

export function initialFulfillmentState(operationCount: number): FulfillmentState {
  return operationCount > 0 ? "acknowledged" : "remediation_required";
}

const terminalFulfillmentStates = new Set<FulfillmentState>([
  "confirmed", "partial", "failed", "cancelled", "remediation_required", "simulated",
]);

/**
 * Callback state is an ordered stream, not a last-write-wins document. A
 * provider may skip in_progress, but it cannot move an operation backwards or
 * replace a terminal result. Equal states are retained so an exact duplicate
 * can be recognized without touching timestamps/evidence.
 */
const fulfillmentTransitions: Record<FulfillmentState, FulfillmentState[]> = {
  acknowledged: ["acknowledged", "in_progress", "confirmed", "partial", "failed", "cancelled", "remediation_required", "simulated"],
  in_progress: ["in_progress", "confirmed", "partial", "failed", "cancelled", "remediation_required", "simulated"],
  confirmed: ["confirmed"],
  partial: ["partial"],
  failed: ["failed"],
  cancelled: ["cancelled"],
  remediation_required: ["remediation_required"],
  simulated: ["simulated"],
};

export function isTerminalFulfillmentState(state: FulfillmentState): boolean {
  return terminalFulfillmentStates.has(state);
}

export function canTransitionFulfillmentState(
  current: FulfillmentState,
  target: FulfillmentState,
): boolean {
  return fulfillmentTransitions[current]?.includes(target) ?? false;
}

function stableJson(value: unknown): string {
  if (value === undefined) return "__undefined__";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
    .join(",")}}`;
}

function sameJson(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

type EvidenceMergeResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: "evidence_immutable" };

/**
 * Separate operations may contribute separate resource keys. Existing keys,
 * however, are write-once: a provider retry cannot silently rewrite an
 * authoritative resource or evidence value.
 */
export function mergeWriteOnceEvidence(
  current: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown> | undefined,
): EvidenceMergeResult {
  const conflict = Symbol("evidence_conflict");
  const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const merge = (existing: unknown, next: unknown): unknown | typeof conflict => {
    if (next === undefined) return existing;
    if (existing === undefined || existing === null ||
        (isPlainObject(existing) && Object.keys(existing).length === 0)) return next;
    if (isPlainObject(existing) && isPlainObject(next)) {
      const result: Record<string, unknown> = { ...existing };
      for (const [key, value] of Object.entries(next)) {
        const merged = merge(result[key], value);
        if (merged === conflict) return conflict;
        result[key] = merged;
      }
      return result;
    }
    return sameJson(existing, next) ? existing : conflict;
  };
  const merged = merge(current ?? {}, incoming);
  return merged === conflict
    ? { ok: false, reason: "evidence_immutable" }
    : { ok: true, value: (merged ?? {}) as Record<string, unknown> };
}

export function isExactFulfillmentReplay(input: {
  currentStatus: FulfillmentState;
  requestedStatus: FulfillmentState;
  currentExternalOperationId?: string | null;
  requestedExternalOperationId?: string;
  currentConfirmedSnapshot?: Record<string, unknown> | null;
  requestedConfirmedSnapshot?: Record<string, unknown>;
  currentFailureCode?: string | null;
  requestedFailureCode?: string;
  currentFailureMessage?: string | null;
  requestedFailureMessage?: string;
  currentConfirmedResources?: Record<string, unknown> | null;
  requestedConfirmedResources?: Record<string, unknown>;
}): boolean {
  if (input.currentStatus !== input.requestedStatus) return false;
  if (input.requestedExternalOperationId !== undefined &&
      input.currentExternalOperationId !== input.requestedExternalOperationId) return false;
  if (input.requestedConfirmedSnapshot !== undefined &&
      !sameJson(input.currentConfirmedSnapshot ?? {}, input.requestedConfirmedSnapshot)) return false;
  if (input.requestedFailureCode !== undefined &&
      input.currentFailureCode !== input.requestedFailureCode) return false;
  if (input.requestedFailureMessage !== undefined &&
      input.currentFailureMessage !== input.requestedFailureMessage) return false;
  if (input.requestedConfirmedResources !== undefined) {
    const merged = mergeWriteOnceEvidence(
      input.currentConfirmedResources ?? {},
      input.requestedConfirmedResources,
    );
    if (!merged.ok || !sameJson(merged.value, input.currentConfirmedResources ?? {})) return false;
  }
  return true;
}

/** Only an initial/base fulfillment may activate a non-active subscription. */
export function shouldActivateSubscriptionForFulfillment(input: {
  orderKind: string;
  parentStatus: FulfillmentState;
  subscriptionStatus: string;
}): boolean {
  return input.orderKind === "base_plan" &&
    input.parentStatus !== "confirmed" &&
    input.subscriptionStatus !== "active";
}

async function activateBaseSubscriptionInTransaction(
  tx: any,
  parent: { id: string; userId: string; subscriptionId: number | null; orderKind: string },
  fulfillmentStatus: FulfillmentState,
) {
  if (!parent.subscriptionId || fulfillmentStatus !== "confirmed" ||
      parent.orderKind !== "base_plan") return;
  const [subscription] = await tx.select().from(userSubscriptions)
    .where(eq(userSubscriptions.id, parent.subscriptionId))
    .for("update").limit(1);
  if (!subscription || subscription.status === "active") return;
  // Do not reactivate an existing service as a side effect of a failed,
  // partial, or unrelated fulfillment. Initial subscriptions only use the
  // documented created -> pending_activation -> active path.
  if (!["created", "pending_activation", "pending"].includes(subscription.status)) return;
  const activatedAt = new Date();
  const expiresAt = new Date(activatedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  const fromState = subscription.status;
  const [updated] = await tx.update(userSubscriptions).set({
    status: "active",
    activatedAt,
    expiresAt,
    billingCycleStart: activatedAt,
    billingCycleEnd: expiresAt,
    updatedAt: activatedAt,
  }).where(eq(userSubscriptions.id, subscription.id)).returning();
  if (!updated) throw new FulfillmentError(
    "Confirmed fulfillment could not activate the subscription",
    503,
    "SUBSCRIPTION_ACTIVATION_FAILED",
  );
  await tx.insert(subscriptionEvents).values({
    subscriptionId: subscription.id,
    userId: subscription.userId,
    eventType: "fulfillment_confirmed",
    fromState,
    toState: "active",
    actorId: subscription.userId,
    actorRole: "fulfillment_orchestrator",
    metadata: {
      fulfillmentOrderId: parent.id,
      activationAuthoritative: true,
      activatedAt: activatedAt.toISOString(),
      validUntil: expiresAt.toISOString(),
    },
  });
}

export async function resolvePlanFulfillmentPlan(planId: string, database: any = transactionDb): Promise<FulfillmentPlan> {
  // Do not import the broad storage module for a single runtime setting.
  // storage has legacy imports that lead back through subscriber services;
  // keeping this order-boundary module on the narrow configuration dependency
  // prevents scheduler startup from entering that module graph.
  const environment = getBossConfig().environment;
  const [lineage] = await database.select().from(catalogPlanLineage)
    .where(eq(catalogPlanLineage.planId, planId)).limit(1);
  const [plan] = await database.select().from(plans).where(eq(plans.id, planId)).limit(1);
  if (!plan || !lineage || !plan.brandId) throw new FulfillmentError("Order cannot start: canonical plan mapping or brand is missing", 409, "CATALOG_MAPPING_MISSING");
  try {
    await assertPlanPublishable(planId, environment, { database, publicationCandidate: false });
  } catch (error) {
    if (error instanceof CatalogReadinessError) {
      throw new FulfillmentError(error.readiness?.blockers.map((blocker) => blocker.message).join("; ") || error.message, error.status, "CATALOG_NOT_READY");
    }
    throw error;
  }
  const [[commercial], [technical], [mapping], settings, components, bindings] = await Promise.all([
    database.select().from(catalogCommercialTemplateRevisions).where(eq(catalogCommercialTemplateRevisions.id, lineage.commercialRevisionId)).limit(1),
    database.select().from(catalogTechnicalTemplateRevisions).where(eq(catalogTechnicalTemplateRevisions.id, lineage.technicalRevisionId)).limit(1),
    database.select().from(catalogCompatibilityMappings).where(eq(catalogCompatibilityMappings.id, lineage.compatibilityMappingId)).limit(1),
    database.select().from(catalogSettingTargets).where(eq(catalogSettingTargets.technicalRevisionId, lineage.technicalRevisionId)),
    database.select().from(catalogTechnicalComponents).where(eq(catalogTechnicalComponents.technicalRevisionId, lineage.technicalRevisionId)),
    database.select().from(catalogExternalBindings).where(and(
      eq(catalogExternalBindings.technicalRevisionId, lineage.technicalRevisionId),
      eq(catalogExternalBindings.brandId, plan.brandId),
      eq(catalogExternalBindings.environment, environment),
    )),
  ]);
  if (!commercial || !technical || !mapping) throw new FulfillmentError("Order cannot start: pinned catalog revision is unavailable", 409, "PINNED_REVISION_MISSING");
  const settingIds = settings.map((setting: Setting) => setting.id);
  const dependencies = settingIds.length
    ? await database.select().from(catalogSettingDependencies)
      .where(inArray(catalogSettingDependencies.settingTargetId, settingIds))
    : [];
  return buildFulfillmentPlan({
    commercialRevisionId: commercial.id, technicalRevisionId: technical.id, compatibilityMappingId: mapping.id,
    brandId: plan.brandId, environment, commercialSnapshot: commercial.snapshot, technicalSnapshot: technical.snapshot,
    settings, components, bindings, dependencies,
  });
}

/**
 * Exactly one system owns a plan-change carrier write during a rollout.
 * BOSS owns it when its write rollout is enabled; otherwise the explicitly
 * opted-in Dot adapter may be represented as a child operation.  Keeping
 * this decision here prevents storage routes and legacy reconciliation from
 * becoming a second writer.
 */
export function planChangeFulfillmentOwner(
  env: NodeJS.ProcessEnv = process.env,
): "boss" | "oxio" {
  const explicit = env.PLAN_CHANGE_FULFILLMENT_OWNER;
  if (explicit === "boss" || explicit === "oxio") return explicit;
  const stage = getBossConfig(env).stage;
  return ["staging_writes", "beta", "cutover"].includes(stage) ? "boss" : "oxio";
}

/** Durable acknowledgement is idempotent and happens before any downstream work. */
export async function acknowledgeSubscriptionFulfillment(input: {
  userId: string; subscriptionId: number; localOrderId?: number; catalogAssignmentId?: string | null;
  planId: string; idempotencyKey: string; orderKind?: string;
  includeCatalogOperations?: boolean;
  requestedResources?: Record<string, unknown>;
  additionalOperations?: Array<{
    key: string; target: "oxio"; request: Record<string, unknown>; contractVersion?: string | null;
  }>;
}, options: { database?: any } = {}): Promise<{ fulfillment: any; replayed: boolean }> {
  const persist = async (tx: any) => {
    const [existing] = await tx.select().from(serviceFulfillmentOrders).where(and(
      eq(serviceFulfillmentOrders.userId, input.userId),
      eq(serviceFulfillmentOrders.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (existing) {
      // A replay must prove it represents the same durable business request
      // before looking at current catalog readiness. Otherwise a stale retry
      // could turn an already accepted intent into a new catalog decision.
      const persistedHash = object(existing.requestedResources).requestIntentHash;
      const replayHash = object(input.requestedResources).requestIntentHash;
      if ((typeof persistedHash === "string" || typeof replayHash === "string") &&
        (typeof persistedHash !== "string" || typeof replayHash !== "string" || replayHash !== persistedHash)) {
        throw new FulfillmentError(
          "Fulfillment idempotency key conflicts with a different request intent",
          409,
          "FULFILLMENT_INTENT_CONFLICT",
        );
      }
      return { fulfillment: existing, replayed: true };
    }
    const plan = await resolvePlanFulfillmentPlan(input.planId, tx);
    const operations = [...(input.includeCatalogOperations === false ? [] : plan.operations), ...(input.additionalOperations ?? []).map((operation) => ({
      key: operation.key, target: operation.target, settingKeys: [], dependencyKeys: [],
      bindingId: null, contractVersion: operation.contractVersion ?? null,
      request: operation.target === "oxio"
        ? (() => {
          const parsed = oxioPlanAttachCommandSchema.safeParse(operation.request);
          if (!parsed.success) {
            throw new FulfillmentError(
              "Dot coexistence fulfillment requires the documented attach_topup_plan command",
              409,
              "OXIO_COMMAND_UNVERIFIED",
            );
          }
          return parsed.data;
        })()
        : operation.request,
    }))];
    if (new Set(operations.map((operation) => operation.key)).size !== operations.length) {
      throw new FulfillmentError("Fulfillment operation keys must be unique", 409, "OPERATION_KEY_CONFLICT");
    }
    // A legacy path with no configured fulfillment operation must never get a
    // vacuous "confirmed" result. It needs an adapter-backed operation or
    // explicit operator remediation before carrier fulfillment can be claimed.
    const status = initialFulfillmentState(operations.length);
    // The TMF641 transactionId is a UUID; the same durable value is used for
    // callback correlation and retry-safe submission.
    const correlationId = randomUUID();
    const [fulfillment] = await tx.insert(serviceFulfillmentOrders).values({
      userId: input.userId, subscriptionId: input.subscriptionId, localOrderId: input.localOrderId ?? null,
      catalogAssignmentId: input.catalogAssignmentId ?? null, planId: input.planId, brandId: plan.brandId,
      environment: plan.environment, correlationId, idempotencyKey: input.idempotencyKey,
      orderKind: input.orderKind ?? "base_plan", status,
      commercialRevisionId: plan.commercialRevisionId, technicalRevisionId: plan.technicalRevisionId,
      compatibilityMappingId: plan.compatibilityMappingId, intentSnapshot: plan.snapshot,
      requestedResources: input.requestedResources ?? {},
      remediationCode: operations.length ? null : "FULFILLMENT_GRAPH_EMPTY",
      remediationMessage: operations.length
        ? null
        : "No verified carrier fulfillment operation was configured for this order",
      completedAt: null,
    }).returning();
    if (!fulfillment) throw new FulfillmentError("Fulfillment acknowledgement could not be persisted", 503, "ACKNOWLEDGEMENT_FAILED");
    if (operations.length) await tx.insert(serviceFulfillmentOperations).values(operations.map((operation) => ({
      fulfillmentOrderId: fulfillment.id, operationKey: operation.key, target: operation.target,
      status: "acknowledged", dependencyKeys: operation.dependencyKeys, settingKeys: operation.settingKeys,
      contractVersion: operation.contractVersion, externalBindingId: operation.bindingId,
      idempotencyKey: `${input.idempotencyKey}:${operation.key}`, requestSnapshot: operation.request,
    })));
    return { fulfillment, replayed: false };
  };
  // Callers that have already locked subscription/order/catalog rows must
  // remain in that transaction. Starting a nested independent transaction
  // would permit an acknowledged orphan if the outer business write rolls
  // back.
  const result = options.database
    ? await persist(options.database)
    : await transactionDb.transaction(persist);
  // Dispatch after commit; a restart between acknowledgement and this best
  // effort kick is recovered by the durable worker pass.
  if (!options.database && !result.replayed && result.fulfillment.status === "acknowledged") {
    void import("./service-fulfillment-worker")
      .then(({ dispatchFulfillmentOrder }) => dispatchFulfillmentOrder(result.fulfillment.id))
      .catch((error) => console.error("[fulfillment-dispatch] initial dispatch failed:", error instanceof Error ? error.message : "unknown"));
  }
  return result;
}

/** Idempotent outcome handler used by verified callback/poll/direct adapters. */
export async function applyFulfillmentOperationOutcome(input: {
  fulfillmentOrderId: string; operationKey: string; status: FulfillmentState; externalOperationId?: string;
  // Callback/poll paths use this to make an external order identity immutable:
  // outcomes cannot be applied merely because a correlation id was guessed.
  expectedExternalOperationId?: string;
  confirmedSnapshot?: Record<string, unknown>; failureCode?: string; failureMessage?: string;
  confirmedResources?: Record<string, unknown>;
}, options: { database?: any } = {}) {
  const persist = async (tx: any) => {
    // Serialize all child outcomes through the parent row. Without this lock,
    // two callbacks can each calculate an aggregate over a stale sibling set.
    await tx.execute(sql`
      SELECT id FROM service_fulfillment_orders
       WHERE id = ${input.fulfillmentOrderId}
       FOR UPDATE
    `);
    const [parent] = await tx.select().from(serviceFulfillmentOrders)
      .where(eq(serviceFulfillmentOrders.id, input.fulfillmentOrderId)).limit(1);
    if (!parent) throw new FulfillmentError("Fulfillment order not found", 404, "FULFILLMENT_NOT_FOUND");
    const [operation] = await tx.select().from(serviceFulfillmentOperations).where(and(
      eq(serviceFulfillmentOperations.fulfillmentOrderId, input.fulfillmentOrderId),
      eq(serviceFulfillmentOperations.operationKey, input.operationKey),
    )).for("update").limit(1);
    if (!operation) throw new FulfillmentError("Fulfillment operation not found", 404, "OPERATION_NOT_FOUND");
    if (input.expectedExternalOperationId && (
      operation.externalOperationId !== input.expectedExternalOperationId ||
      (input.externalOperationId !== undefined && input.externalOperationId !== input.expectedExternalOperationId)
    )) {
      return { applied: false, reason: "external_order_mismatch" };
    }
    // Even callers that do not supply an expected id must not be able to
    // replace a previously bound external order with a different one.  This
    // protects direct/coexistence adapters as well as BOSS callbacks.
    if (operation.externalOperationId &&
      input.externalOperationId !== undefined &&
      operation.externalOperationId !== input.externalOperationId) {
      return { applied: false, reason: "external_order_mismatch" };
    }
    const currentStatus = operation.status as FulfillmentState;
    if (!canTransitionFulfillmentState(currentStatus, input.status)) {
      return { applied: false, reason: isTerminalFulfillmentState(currentStatus)
        ? "terminal_operation" : "non_monotonic_transition" };
    }
    // Same-state callbacks are no-ops. Do this before plan-change side
    // effects so an exact terminal replay cannot re-run a plan transition.
    if (isExactFulfillmentReplay({
      currentStatus,
      requestedStatus: input.status,
      currentExternalOperationId: operation.externalOperationId,
      requestedExternalOperationId: input.externalOperationId,
      currentConfirmedSnapshot: operation.confirmedSnapshot,
      requestedConfirmedSnapshot: input.confirmedSnapshot,
      currentFailureCode: operation.failureCode,
      requestedFailureCode: input.failureCode,
      currentFailureMessage: operation.failureMessage,
      requestedFailureMessage: input.failureMessage,
      currentConfirmedResources: parent.confirmedResources,
      requestedConfirmedResources: input.confirmedResources,
    })) {
      return { applied: false, replayed: true, reason: "exact_replay", status: parent.status };
    }
    if (currentStatus === input.status) {
      return { applied: false, reason: isTerminalFulfillmentState(currentStatus)
        ? "terminal_evidence_immutable" : "duplicate_state" };
    }
    if (!isTerminalFulfillmentState(input.status) &&
        (input.confirmedSnapshot !== undefined || input.confirmedResources !== undefined)) {
      return { applied: false, reason: "evidence_requires_terminal_outcome" };
    }
    const snapshot = input.confirmedSnapshot === undefined
      ? { ok: true as const, value: (operation.confirmedSnapshot ?? {}) as Record<string, unknown> }
      : mergeWriteOnceEvidence(operation.confirmedSnapshot, input.confirmedSnapshot);
    if (!snapshot.ok) return { applied: false, reason: "terminal_evidence_immutable" };
    const resources = input.confirmedResources === undefined
      ? { ok: true as const, value: (parent.confirmedResources ?? {}) as Record<string, unknown> }
      : mergeWriteOnceEvidence(parent.confirmedResources, input.confirmedResources);
    if (!resources.ok) return { applied: false, reason: "terminal_resources_immutable" };
    // Evaluate the aggregate before writing the child. Returning a rejected
    // outcome from a transaction after writing would commit the child while
    // leaving the parent unchanged.
    const priorOperations = await tx.select({ operationKey: serviceFulfillmentOperations.operationKey, status: serviceFulfillmentOperations.status })
      .from(serviceFulfillmentOperations)
      .where(eq(serviceFulfillmentOperations.fulfillmentOrderId, input.fulfillmentOrderId));
    const projected = aggregateFulfillmentState(priorOperations.map((item: { operationKey: string; status: string }) =>
      (item.operationKey === input.operationKey ? input.status : item.status) as FulfillmentState));
    if (!canTransitionFulfillmentState(parent.status as FulfillmentState, projected)) {
      return { applied: false, reason: "non_monotonic_parent_transition" };
    }
    const terminal = isTerminalFulfillmentState(input.status);
    await tx.update(serviceFulfillmentOperations).set({
      status: input.status, externalOperationId: input.externalOperationId ?? operation.externalOperationId,
      confirmedSnapshot: snapshot.value,
      failureCode: terminal ? (input.failureCode ?? operation.failureCode) : operation.failureCode,
      failureMessage: terminal ? (input.failureMessage ?? operation.failureMessage) : operation.failureMessage,
      completedAt: terminal ? new Date() : null, updatedAt: new Date(),
    }).where(eq(serviceFulfillmentOperations.id, operation.id));
    const operations = await tx.select({ status: serviceFulfillmentOperations.status })
      .from(serviceFulfillmentOperations).where(eq(serviceFulfillmentOperations.fulfillmentOrderId, input.fulfillmentOrderId));
    let next = aggregateFulfillmentState(operations.map((item: { status: string }) => item.status as FulfillmentState));
    let outcomeFailureCode = input.failureCode;
    let outcomeFailureMessage = input.failureMessage;
    // A plan change is not a carrier acknowledgement.  It becomes
    // authoritative only in this transaction, after every required child is
    // confirmed.  Lock and compare the expected old plan so two pending
    // A→B/A→C intents cannot overwrite one another out of order.
    if (parent?.orderKind === "plan_change" && next === "confirmed") {
      const [intent] = await tx.select().from(subscriptionPlanChangeIntents)
        .where(eq(subscriptionPlanChangeIntents.fulfillmentOrderId, parent.id))
        .for("update").limit(1);
      if (!intent) {
        throw new FulfillmentError(
          "Plan-change intent is missing for confirmed fulfillment",
          409,
          "PLAN_CHANGE_INTENT_MISSING",
        );
      }
      const [subscription] = await tx.select().from(userSubscriptions)
        .where(eq(userSubscriptions.id, intent.subscriptionId))
        .for("update").limit(1);
      if (!subscription || subscription.planId !== intent.previousPlanId) {
        next = "failed";
        outcomeFailureCode = "PLAN_CHANGE_PRECONDITION_CHANGED";
        outcomeFailureMessage = "The active subscription changed before this intent fully confirmed";
        await tx.update(subscriptionPlanChangeIntents).set({
          status: "failed",
          failureCode: outcomeFailureCode,
          failureMessage: outcomeFailureMessage,
          updatedAt: new Date(),
        }).where(eq(subscriptionPlanChangeIntents.id, intent.id));
      } else {
        const [updatedSubscription] = await tx.update(userSubscriptions).set({
          planId: intent.newPlanId,
          updatedAt: new Date(),
        }).where(eq(userSubscriptions.id, intent.subscriptionId)).returning();
        if (!updatedSubscription) {
          throw new FulfillmentError(
            "Confirmed plan change could not update the subscription",
            503,
            "PLAN_CHANGE_APPLY_FAILED",
          );
        }
        // The canonical helper reads the already-updated subscription in the
        // same transaction, so there is no window with a new assignment and
        // an old active plan (or vice versa).
        const { assignCanonicalSubscription } = await import("./canonical-catalog");
        const assignment = await assignCanonicalSubscription(intent.subscriptionId, {
          database: tx,
          originatingOrderId: intent.localOrderId,
        });
        if (!assignment) {
          throw new FulfillmentError(
            "Confirmed plan change could not create its canonical assignment",
            503,
            "PLAN_CHANGE_ASSIGNMENT_FAILED",
          );
        }
        await tx.update(serviceFulfillmentOrders).set({
          catalogAssignmentId: assignment.id,
        }).where(eq(serviceFulfillmentOrders.id, parent.id));
        await tx.update(subscriptionPlanChangeIntents).set({
          status: "confirmed",
          updatedAt: new Date(),
        }).where(eq(subscriptionPlanChangeIntents.id, intent.id));
        await tx.insert(subscriptionEvents).values({
          subscriptionId: intent.subscriptionId,
          userId: updatedSubscription.userId,
          eventType: "plan_changed",
          fromState: updatedSubscription.status,
          toState: updatedSubscription.status,
          actorId: intent.actorId,
          actorRole: intent.actorRole,
          metadata: {
            oldPlanId: intent.previousPlanId,
            newPlanId: intent.newPlanId,
            intentId: intent.id,
            fulfillmentOrderId: parent.id,
          },
        });
      }
    } else if (parent?.orderKind === "plan_change" &&
      ["partial", "failed", "cancelled", "remediation_required"].includes(next)) {
      const [intent] = await tx.select().from(subscriptionPlanChangeIntents)
        .where(eq(subscriptionPlanChangeIntents.fulfillmentOrderId, parent.id))
        .for("update").limit(1);
      if (intent) {
        await tx.update(subscriptionPlanChangeIntents).set({
          status: next === "partial" ? "partial" : next === "cancelled" ? "cancelled" : "failed",
          failureCode: outcomeFailureCode ?? null,
          failureMessage: outcomeFailureMessage ?? null,
          updatedAt: new Date(),
        }).where(eq(subscriptionPlanChangeIntents.id, intent.id));
      }
    }
    if (next === "confirmed") {
      if (parent.catalogAssignmentId) {
        const [assignment] = await tx.select().from(catalogAssignments)
          .where(eq(catalogAssignments.id, parent.catalogAssignmentId))
          .for("update").limit(1);
        if (!assignment) throw new FulfillmentError(
          "Confirmed fulfillment is missing its canonical assignment",
          409,
          "CANONICAL_ASSIGNMENT_MISSING",
        );
      }
      await activateBaseSubscriptionInTransaction(tx, parent, next);
    }
    await tx.update(serviceFulfillmentOrders).set({
      status: next,
      completedAt: isTerminalFulfillmentState(next) ? (parent.completedAt ?? new Date()) : null,
      remediationCode: terminal ? (outcomeFailureCode ?? parent.remediationCode) : parent.remediationCode,
      remediationMessage: terminal ? (outcomeFailureMessage ?? parent.remediationMessage) : parent.remediationMessage,
      updatedAt: new Date(),
      confirmedResources: resources.value,
    }).where(eq(serviceFulfillmentOrders.id, input.fulfillmentOrderId));
    // The local order is only completed after every required durable operation
    // confirms. Partial work remains visible as pending/remediation rather than
    // being translated into a false commercial success.
    if (parent?.localOrderId) {
      const localStatus = next === "confirmed" ? "completed"
        : next === "failed" ? "failed"
        : next === "cancelled" ? "cancelled"
        : "pending";
      await tx.update(orders).set({
        status: localStatus,
        completedAt: next === "confirmed" ? (parent.completedAt ?? new Date()) : null,
        failedAt: next === "failed" ? (parent.completedAt ?? new Date()) : null,
        failureReason: terminal ? (outcomeFailureMessage ?? null) : undefined,
        updatedAt: new Date(),
      }).where(eq(orders.id, parent.localOrderId));
    }
    return { applied: true, status: next };
  };
  return options.database ? persist(options.database) : transactionDb.transaction(persist);
}

/**
 * Persist the BOSS order identity before accepting any externally-observed
 * state. In particular, a POST timeout followed by a callback is not enough
 * evidence to bind an arbitrary BOSS order to the local fulfillment.
 */
export async function recordFulfillmentBossExternalOrder(input: {
  fulfillmentOrderId: string; externalOperationId: string;
}) {
  return transactionDb.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT id FROM service_fulfillment_orders
       WHERE id = ${input.fulfillmentOrderId}
       FOR UPDATE
    `);
    const [operation] = await tx.select().from(serviceFulfillmentOperations).where(and(
      eq(serviceFulfillmentOperations.fulfillmentOrderId, input.fulfillmentOrderId),
      eq(serviceFulfillmentOperations.operationKey, "boss"),
    )).limit(1);
    if (!operation || operation.target !== "boss") return { recorded: false, reason: "no_boss_operation" };
    if (operation.externalOperationId && operation.externalOperationId !== input.externalOperationId) {
      return { recorded: false, reason: "external_order_mismatch" };
    }
    if (!operation.externalOperationId) {
      await tx.update(serviceFulfillmentOperations).set({
        externalOperationId: input.externalOperationId,
        updatedAt: new Date(),
      }).where(eq(serviceFulfillmentOperations.id, operation.id));
    }
    return { recorded: true };
  });
}

/**
 * BOSS callback adapters require all of correlation, tenant, environment, and
 * the already-persisted external order id to match before changing fulfillment.
 */
export function isVerifiedBossFulfillmentCallback(input: {
  parent: { correlationId: string; brandId: string; environment: string };
  operation: { target: string; externalOperationId: string | null };
  callback: {
    correlationId: string;
    brandId: string;
    environment: string;
    externalOperationId: string;
  };
}) {
  return input.parent.correlationId === input.callback.correlationId &&
    input.parent.brandId === input.callback.brandId &&
    input.parent.environment === input.callback.environment &&
    input.operation.target === "boss" &&
    input.operation.externalOperationId === input.callback.externalOperationId;
}

export async function applyBossFulfillmentOutcomeByCorrelation(
  input: {
    correlationId: string;
    brandId: string;
    environment: "staging" | "production";
    status: FulfillmentState;
    externalOperationId: string;
    outcome?: { confirmedSnapshot?: Record<string, unknown>; confirmedResources?: Record<string, unknown> };
  },
) {
  const [parent] = await transactionDb.select().from(serviceFulfillmentOrders)
    .where(and(
      eq(serviceFulfillmentOrders.correlationId, input.correlationId),
      eq(serviceFulfillmentOrders.brandId, input.brandId),
      eq(serviceFulfillmentOrders.environment, input.environment),
    )).limit(1);
  if (!parent || !parent.brandId) return { applied: false, reason: "no_fulfillment_correlation" };
  const [operation] = await transactionDb.select({
    target: serviceFulfillmentOperations.target,
    externalOperationId: serviceFulfillmentOperations.externalOperationId,
  }).from(serviceFulfillmentOperations).where(and(
    eq(serviceFulfillmentOperations.fulfillmentOrderId, parent.id),
    eq(serviceFulfillmentOperations.operationKey, "boss"),
  )).limit(1);
  if (!operation || !isVerifiedBossFulfillmentCallback({
    parent: {
      correlationId: parent.correlationId,
      brandId: parent.brandId,
      environment: parent.environment,
    },
    operation,
    callback: {
      correlationId: input.correlationId,
      brandId: input.brandId,
      environment: input.environment,
      externalOperationId: input.externalOperationId,
    },
  })) {
    return { applied: false, reason: "unverified_boss_callback" };
  }
  return applyFulfillmentOperationOutcome({
    fulfillmentOrderId: parent.id, operationKey: "boss", status: input.status,
    externalOperationId: input.externalOperationId,
    expectedExternalOperationId: input.externalOperationId,
    confirmedSnapshot: input.outcome?.confirmedSnapshot,
    confirmedResources: input.outcome?.confirmedResources,
  });
}

/**
 * The gateway integration guide defines serviceOrder.externalId as the BSS
 * correlation key. Canonical dispatch uses the durable fulfillment id as that
 * externalId, so this path is required for sample callback envelopes that do
 * not carry a top-level correlationId.
 */
export async function applyBossFulfillmentOutcomeByExternalId(input: {
  externalId: string;
  brandId: string;
  environment: "staging" | "production";
  status: FulfillmentState;
  externalOperationId: string;
  outcome?: { confirmedSnapshot?: Record<string, unknown>; confirmedResources?: Record<string, unknown> };
}) {
  const [parent] = await transactionDb.select().from(serviceFulfillmentOrders).where(and(
    eq(serviceFulfillmentOrders.id, input.externalId),
    eq(serviceFulfillmentOrders.brandId, input.brandId),
    eq(serviceFulfillmentOrders.environment, input.environment),
  )).limit(1);
  if (!parent) return { applied: false, reason: "no_fulfillment_external_id" };
  const [operation] = await transactionDb.select({
    target: serviceFulfillmentOperations.target,
    externalOperationId: serviceFulfillmentOperations.externalOperationId,
  }).from(serviceFulfillmentOperations).where(and(
    eq(serviceFulfillmentOperations.fulfillmentOrderId, parent.id),
    eq(serviceFulfillmentOperations.operationKey, "boss"),
  )).limit(1);
  if (!operation || !isVerifiedBossFulfillmentCallback({
    parent: { correlationId: parent.correlationId, brandId: parent.brandId!, environment: parent.environment },
    operation,
    callback: {
      correlationId: parent.correlationId,
      brandId: parent.brandId!,
      environment: parent.environment,
      externalOperationId: input.externalOperationId,
    },
  })) return { applied: false, reason: "unverified_boss_callback" };
  return applyFulfillmentOperationOutcome({
    fulfillmentOrderId: parent.id, operationKey: "boss", status: input.status,
    externalOperationId: input.externalOperationId,
    expectedExternalOperationId: input.externalOperationId,
    confirmedSnapshot: input.outcome?.confirmedSnapshot,
    confirmedResources: input.outcome?.confirmedResources,
  });
}

/** Links a locally-created commercial order without changing fulfillment state. */
export async function linkFulfillmentLocalOrder(fulfillmentOrderId: string, localOrderId: number) {
  await transactionDb.transaction(async (tx) => {
    const [parent] = await tx.select().from(serviceFulfillmentOrders)
      .where(eq(serviceFulfillmentOrders.id, fulfillmentOrderId)).for("update").limit(1);
    if (!parent) throw new FulfillmentError("Fulfillment order not found", 404, "FULFILLMENT_NOT_FOUND");
    await tx.update(serviceFulfillmentOrders).set({ localOrderId, updatedAt: new Date() })
      .where(eq(serviceFulfillmentOrders.id, fulfillmentOrderId));
    // A staging-only simulated Dot response is observable but never a
    // completed commercial order.
    if (parent.status === "simulated") {
      await tx.update(orders).set({ status: "pending", completedAt: null, updatedAt: new Date() })
        .where(eq(orders.id, localOrderId));
    }
  });
}

export async function getSubscriberFulfillmentStatus(userId: string, subscriptionId?: number) {
  const rows = await transactionDb.select().from(serviceFulfillmentOrders).where(and(
    eq(serviceFulfillmentOrders.userId, userId),
    subscriptionId === undefined ? undefined : eq(serviceFulfillmentOrders.subscriptionId, subscriptionId),
  )).orderBy(sql`${serviceFulfillmentOrders.createdAt} DESC`);
  const ids = rows.map((row) => row.id);
  const operations = ids.length ? await transactionDb.select().from(serviceFulfillmentOperations)
    .where(inArray(serviceFulfillmentOperations.fulfillmentOrderId, ids)) : [];
  const now = Date.now();
  return rows.map((row) => {
    const childOperations = operations.filter((operation) => operation.fulfillmentOrderId === row.id);
    const incomplete = childOperations.find((operation) =>
      !["confirmed", "simulated"].includes(operation.status));
    const observedAt = row.updatedAt ?? row.completedAt ?? row.acknowledgedAt;
    const ageSeconds = observedAt ? Math.max(0, Math.floor((now - observedAt.getTime()) / 1_000)) : null;
    const requestedRevisions = {
      commercial: row.commercialRevisionId,
      technical: row.technicalRevisionId,
      compatibility: row.compatibilityMappingId,
    };
    return {
    id: row.id, subscriptionId: row.subscriptionId, status: row.status, orderKind: row.orderKind,
    requestedRevisions,
    // Revision ids are confirmation metadata only after every required
    // operation confirms; no carrier snapshot is disclosed to subscribers.
    confirmedRevisions: row.status === "confirmed" ? requestedRevisions : null,
    currentStage: row.remediationCode ? "remediation_required"
      : incomplete ? `${incomplete.target}_${incomplete.status}` : row.status,
    freshness: {
      state: ageSeconds !== null && ageSeconds > 120 && ["acknowledged", "in_progress"].includes(row.status)
        ? "stale" : "fresh",
      ageSeconds,
      observedAt: observedAt?.toISOString() ?? null,
    },
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
    remediation: row.remediationCode
      ? { code: row.remediationCode, message: row.remediationMessage } : null,
    operations: childOperations.map((operation) => ({
      target: operation.target, status: operation.status, settingCount: Array.isArray(operation.settingKeys) ? operation.settingKeys.length : 0,
      retryable: ["acknowledged", "in_progress"].includes(operation.status),
      remediation: operation.failureCode ? { code: operation.failureCode, message: operation.failureMessage } : null,
    })),
    };
  });
}