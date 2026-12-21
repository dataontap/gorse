import { Router, type Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@shared/db";
import {
  bossBrandConfigs,
  bossServiceOrders,
  plans,
  userSubscriptions,
  type BossBrandConfig,
} from "@shared/schema";
import { getEffectiveRole } from "./middleware/auth";
import { BossRepositoryError, submitTesterNetworkBetaAction } from "./boss-repository";

export const TESTER_NETWORK_BETA_OPERATIONS = ["suspend", "resume"] as const;
export type TesterNetworkBetaOperation = (typeof TESTER_NETWORK_BETA_OPERATIONS)[number];

export interface TesterNetworkBetaPolicyInput {
  effectiveRole: string | undefined;
  cohort: "direct_tester" | "staff_preview";
  globalEnabled: boolean;
  globalKillSwitch: boolean;
  environment: string;
  brandPresent: boolean;
  targetPresent?: boolean;
  brandEnabled: boolean;
  rolloutStage: string;
  allowedCohorts: readonly string[];
  allowedOperations: readonly string[];
  healthy: boolean;
}

export interface TesterNetworkBetaPolicy {
  eligible: boolean;
  actionsAllowed: boolean;
  allowedOperations: TesterNetworkBetaOperation[];
  reason: string | null;
}

/**
 * Pure, fail-closed policy used by both routes. Keep every server-side gate
 * explicit here so a UI flag can never authorize a network mutation.
 */
export function evaluateTesterNetworkBetaPolicy(
  input: TesterNetworkBetaPolicyInput,
): TesterNetworkBetaPolicy {
  const allowedOperations = TESTER_NETWORK_BETA_OPERATIONS.filter((operation) =>
    input.allowedOperations.includes(operation),
  );
  const blocked = (reason: string): TesterNetworkBetaPolicy => ({
    eligible: false,
    actionsAllowed: false,
    allowedOperations: [],
    reason,
  });
  if (input.effectiveRole !== "tester") return blocked("tester_role_required");
  if (input.globalKillSwitch) return blocked("global_kill_switch");
  if (!input.globalEnabled) return blocked("global_gate_closed");
  if (input.environment !== "staging") return blocked("staging_only");
  if (!input.brandPresent) return blocked("brand_not_resolved");
  if (input.targetPresent === false) return blocked("service_target_not_resolved");
  if (!input.brandEnabled) return blocked("brand_gate_closed");
  if (input.rolloutStage === "killed") return blocked("brand_kill_switch");
  if (!["staging_writes", "beta"].includes(input.rolloutStage)) {
    return blocked("rollout_stage_blocked");
  }
  if (!input.allowedCohorts.includes(input.cohort)) return blocked("cohort_not_allowed");
  if (!input.healthy) return blocked("source_unhealthy_or_stale");
  if (!allowedOperations.length) return blocked("operation_allowlist_empty");
  return { eligible: true, actionsAllowed: true, allowedOperations, reason: null };
}

type OrderSource = {
  id: string;
  orderType: string;
  status: string;
  requestedState: unknown;
  confirmedState: unknown;
  failureCode: string | null;
  lastPolledAt: Date | null;
  submittedAt: Date | null;
  updatedAt: Date;
};

/** Pure source contract: intentionally excludes line, SIM, provider and correlation IDs. */
export function toTesterNetworkBetaStatus(
  order: OrderSource | null,
  source: { fresh: boolean; lastCheckedAt: Date | null },
) {
  return {
    requestedState: order && isPlainObject(order.requestedState) ? order.requestedState : null,
    confirmedState: order && isPlainObject(order.confirmedState) ? order.confirmedState : null,
    source: {
      name: "boss",
      freshness: source.fresh ? "fresh" : "stale",
      lastCheckedAt: source.lastCheckedAt?.toISOString() ?? null,
    },
    order: order ? {
      id: order.id,
      operation: order.orderType.toLowerCase(),
      state: order.status,
      pending: order.status === "pending" || order.status === "in_progress",
      failureCode: order.failureCode,
      submittedAt: order.submittedAt?.toISOString() ?? null,
      updatedAt: order.updatedAt.toISOString(),
    } : null,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function enabled(raw: string | undefined): boolean {
  return raw === "true" || raw === "1";
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function betaConfig(row: BossBrandConfig) {
  const root = isPlainObject(row.config) ? row.config : {};
  const beta = isPlainObject(root.testerNetworkBeta) ? root.testerNetworkBeta : {};
  return {
    enabled: beta.enabled === true,
    healthy: beta.healthy !== false,
    cohorts: stringList(beta.cohorts),
    operations: stringList(beta.operations),
    freshnessSeconds: positiveInteger(beta.freshnessSeconds, 900),
  };
}

function cohortFor(req: Request): "direct_tester" | "staff_preview" {
  return req.user?.role === "admin" || req.user?.role === "owner"
    ? "staff_preview"
    : "direct_tester";
}

async function resolveContext(req: Request) {
  const userId = req.user!.id;
  // This surface never follows the general BOSS production target. A process
  // explicitly configured for production remains fail-closed even if a stale
  // staging brand row exists.
  const runtimeEnvironment = process.env.BOSS_ENVIRONMENT?.trim() || "staging";
  const subscriptions = await db.select({ brandId: plans.brandId })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(and(eq(userSubscriptions.userId, userId), eq(userSubscriptions.status, "active")));
  const brandIds = [...new Set(
    subscriptions
      .map((subscription) => subscription.brandId)
      .filter((value): value is string => Boolean(value)),
  )];
  // Never choose a tenant arbitrarily when a subscriber has active service
  // across multiple brands. Multiple lines within one brand are resolved from
  // confirmed BOSS service identities below.
  const brandId = brandIds.length === 1 ? brandIds[0] : null;
  const [config] = brandId && runtimeEnvironment === "staging"
    ? await db.select().from(bossBrandConfigs).where(and(
        eq(bossBrandConfigs.brandId, brandId),
        eq(bossBrandConfigs.environment, "staging"),
      )).limit(1)
    : [];
  const beta = config ? betaConfig(config) : {
    enabled: false, healthy: false, cohorts: [], operations: [], freshnessSeconds: 900,
  };
  const confirmedOrders = brandId
    ? await db.select({
        orderType: bossServiceOrders.orderType,
        requestedState: bossServiceOrders.requestedState,
        requestedCharacteristics: bossServiceOrders.requestedCharacteristics,
        responsePayload: bossServiceOrders.responsePayload,
        lastPolledAt: bossServiceOrders.lastPolledAt,
        completedAt: bossServiceOrders.completedAt,
        updatedAt: bossServiceOrders.updatedAt,
      }).from(bossServiceOrders).where(and(
        eq(bossServiceOrders.userId, userId),
        eq(bossServiceOrders.brandId, brandId),
        eq(bossServiceOrders.environment, "staging"),
        eq(bossServiceOrders.status, "confirmed"),
      )).orderBy(desc(bossServiceOrders.updatedAt)).limit(20)
    : [];
  const observations = confirmedOrders.flatMap((order) => {
    const response = isPlainObject(order.responsePayload) ? order.responsePayload : {};
    const itemStates = Array.isArray(response.itemStates) ? response.itemStates : [];
    return itemStates.flatMap((item) =>
      isPlainObject(item) && typeof item.serviceId === "string" && item.serviceId.trim()
        ? [{ order, serviceId: item.serviceId }]
        : []);
  });
  const serviceIds = [...new Set(observations.map((observation) => observation.serviceId))];
  const targetObservation = serviceIds.length === 1
    ? observations.find((observation) => observation.serviceId === serviceIds[0]) ?? null
    : null;
  const targetRequestedState =
    targetObservation && isPlainObject(targetObservation.order.requestedState)
      ? targetObservation.order.requestedState
      : {};
  const targetCharacteristics =
    targetObservation && isPlainObject(targetObservation.order.requestedCharacteristics)
      ? targetObservation.order.requestedCharacteristics
      : {};
  const confirmedLifecycleState =
    typeof targetRequestedState.lifecycleState === "string"
      ? targetRequestedState.lifecycleState
      : targetObservation?.order.orderType === "CREATE_LINE"
        ? "active"
        : targetCharacteristics.operation === "suspend"
          ? "suspended"
          : targetCharacteristics.operation === "resume"
            ? "active"
            : null;
  const lastCheckedAt =
    targetObservation?.order.lastPolledAt ??
    targetObservation?.order.completedAt ??
    null;
  const fresh = Boolean(
    lastCheckedAt &&
    Date.now() - lastCheckedAt.getTime() <= beta.freshnessSeconds * 1_000,
  );
  const policy = evaluateTesterNetworkBetaPolicy({
    effectiveRole: getEffectiveRole(req),
    cohort: cohortFor(req),
    globalEnabled: enabled(process.env.TESTER_NETWORK_BETA_ENABLED),
    globalKillSwitch: enabled(process.env.TESTER_NETWORK_BETA_KILL_SWITCH),
    environment: runtimeEnvironment,
    brandPresent: Boolean(brandId && config?.externalBrandId),
    targetPresent: serviceIds.length === 1 && Boolean(confirmedLifecycleState),
    brandEnabled: Boolean(
      beta.enabled &&
      config?.orderSubmissionEnabled &&
      config?.reconciliationEnabled &&
      config?.callbackProcessingEnabled,
    ),
    rolloutStage: config?.rolloutStage ?? "simulation",
    allowedCohorts: beta.cohorts,
    allowedOperations: beta.operations,
    healthy: beta.healthy && fresh,
  });
  return { userId, brandId, config, policy, fresh, lastCheckedAt, confirmedLifecycleState };
}

function safeIdempotencyKey(req: Request): string | null {
  const value = req.header("idempotency-key")?.trim();
  return value && /^[A-Za-z0-9._:-]{8,128}$/.test(value) ? value : null;
}

async function audit(
  userId: string,
  action: string,
  description: string,
  req: Request,
  entityId: string | null,
  metadata: Record<string, unknown>,
) {
  const { logUserActivity } = await import("./middleware/activity-logger");
  return logUserActivity(
    userId, action, "network", description, req, "boss_service_order", entityId, metadata,
  );
}

const statusViewAuditAt = new Map<string, number>();

function shouldAuditStatusView(userId: string): boolean {
  const now = Date.now();
  const previous = statusViewAuditAt.get(userId) ?? 0;
  if (now - previous < 5 * 60_000) return false;
  statusViewAuditAt.set(userId, now);
  return true;
}

class BetaInputError extends Error {}

const actionSchema = {
  parse(body: unknown): { operation: TesterNetworkBetaOperation; confirmation: string } {
    if (!isPlainObject(body)) throw new BetaInputError("Invalid request body");
    if (!TESTER_NETWORK_BETA_OPERATIONS.includes(body.operation as TesterNetworkBetaOperation)) {
      throw new BetaInputError("Unsupported operation");
    }
    if (body.confirmation !== "CONFIRM_STAGING_NETWORK_ACTION") {
      throw new BetaInputError("Explicit confirmation is required");
    }
    return body as { operation: TesterNetworkBetaOperation; confirmation: string };
  },
};

export const testerNetworkBetaRouter = Router();
testerNetworkBetaRouter.use(rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip || "127.0.0.1"),
}));

testerNetworkBetaRouter.use((req, res, next) => {
  if (getEffectiveRole(req) !== "tester") {
    return res.status(403).json({ message: "Tester access required" });
  }
  next();
});

testerNetworkBetaRouter.get("/", async (req, res) => {
  try {
    const context = await resolveContext(req);
    const orders = context.brandId
      ? await db.select().from(bossServiceOrders).where(and(
          eq(bossServiceOrders.userId, context.userId),
          eq(bossServiceOrders.brandId, context.brandId),
          eq(bossServiceOrders.environment, "staging"),
          inArray(bossServiceOrders.orderType, ["SUSPEND", "RESUME"]),
        )).orderBy(desc(bossServiceOrders.createdAt))
      : [];
    const betaOrder = orders.find((candidate) =>
      isPlainObject(candidate.requestedCharacteristics) &&
      candidate.requestedCharacteristics.betaOrigin === "tester_network_beta",
    ) ?? null;
    const publicStatus = toTesterNetworkBetaStatus(betaOrder, {
      fresh: context.fresh,
      lastCheckedAt: context.lastCheckedAt,
    });
    if (context.confirmedLifecycleState && !Object.keys(publicStatus.confirmedState ?? {}).length) {
      publicStatus.confirmedState = { lifecycleState: context.confirmedLifecycleState };
    }
    if (shouldAuditStatusView(context.userId)) {
      void audit(
        context.userId,
        "tester_network_beta_status_viewed",
        "Viewed sanitized Tester network beta status",
        req,
        betaOrder?.id ?? null,
        {
          outcome: "viewed",
          source: "boss",
          freshness: context.fresh ? "fresh" : "stale",
          policyReason: context.policy.reason,
        },
      );
    }
    res.json({
      beta: {
        eligible: context.policy.eligible,
        actionsAllowed: context.policy.actionsAllowed,
        allowedOperations: context.policy.allowedOperations,
        reason: context.policy.reason,
      },
      status: publicStatus,
      services: [{
        key: "line_lifecycle",
        name: "Line lifecycle",
        explanation:
          "Temporarily suspend or resume your own staging line while preserving the subscription and SIM.",
        eligible: context.policy.eligible,
        testable: context.policy.actionsAllowed,
        requestedState:
          betaOrder && isPlainObject(betaOrder.requestedState) ? betaOrder.requestedState : null,
        confirmedState: publicStatus.confirmedState,
        source: {
          name: "boss",
          freshness: context.fresh ? "fresh" : "stale",
          lastCheckedAt: context.lastCheckedAt?.toISOString() ?? null,
        },
        freshness: context.fresh ? "fresh" : "stale",
        checkedAt: context.lastCheckedAt?.toISOString() ?? null,
        order: betaOrder ? {
          state: betaOrder.status,
          pending: betaOrder.status === "pending" || betaOrder.status === "in_progress",
          failed: betaOrder.status === "failed" || betaOrder.status === "partial",
        } : null,
      }],
    });
  } catch {
    res.status(503).json({ message: "Tester network status is unavailable" });
  }
});

testerNetworkBetaRouter.post("/actions", async (req, res) => {
  const userId = req.user!.id;
  const startedAt = Date.now();
  try {
    const input = actionSchema.parse(req.body);
    const idempotencyKey = safeIdempotencyKey(req);
    if (!idempotencyKey) {
      void audit(userId, "tester_network_beta_denied",
        "Tester staging network action denied because idempotency was invalid", req, null,
        { reason: "invalid_idempotency_key" });
      return res.status(400).json({ message: "A valid Idempotency-Key header is required" });
    }
    const context = await resolveContext(req);
    if (!context.policy.actionsAllowed || !context.policy.allowedOperations.includes(input.operation)) {
      void audit(userId, "tester_network_beta_denied",
        "Tester staging network action denied by server policy", req, null,
        { operation: input.operation, reason: context.policy.reason ?? "operation_not_allowed" });
      return res.status(403).json({ message: "Action blocked by tester network policy", reason: context.policy.reason });
    }
    const result = await submitTesterNetworkBetaAction({
      brandId: context.brandId!, userId, requestedByUserId: userId, idempotencyKey, operation: input.operation,
      cohort: cohortFor(req),
    });
    await audit(userId, result.replayed ? "tester_network_beta_action_replayed" : "tester_network_beta_action_requested",
      `Requested allowlisted staging network ${input.operation} action`, req,
      result.order.id, {
        actorId: userId,
        subscriberId: userId,
        operation: input.operation,
        environment: "staging",
        source: "boss",
        outcome: result.replayed ? "replayed" : "accepted_pending",
        state: result.order.status,
        correlationId: result.order.correlationId,
        latencyMs: Date.now() - startedAt,
        failureCategory: result.order.failureCode ?? null,
      });
    return res.status(202).json({
      accepted: true,
      pending: result.order.status === "pending" || result.order.status === "in_progress",
      replayed: result.replayed,
      status: toTesterNetworkBetaStatus(result.order, { fresh: context.fresh, lastCheckedAt: context.lastCheckedAt }),
    });
  } catch (error) {
    const invalid = error instanceof BetaInputError;
    const repositoryError = error instanceof BossRepositoryError;
    void audit(userId, "tester_network_beta_denied",
      invalid
        ? "Tester staging network action request was invalid"
        : "Tester staging network action could not be processed",
      req, null, {
        actorId: userId,
        subscriberId: userId,
        outcome: "denied",
        reason: invalid || repositoryError ? "request_rejected" : "service_unavailable",
        latencyMs: Date.now() - startedAt,
        failureCategory: invalid
          ? "validation"
          : repositoryError
            ? "policy_or_state"
            : "integration",
      });
    res.status(invalid ? 400 : repositoryError ? error.status : 503).json({
      message: invalid || repositoryError ? error.message : "Tester network action is temporarily unavailable",
    });
  }
});