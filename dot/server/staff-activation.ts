import crypto from "node:crypto";
import type { Request } from "express";
import { z } from "zod";
import { db, sessionPool, staffActivationLockPool } from "@shared/db";
import { brands, orders, payments } from "@shared/schema";
import { eq } from "drizzle-orm";
import * as storage from "./storage";
import { createOrGetSubscription } from "./subscription-create";
import { provisionOxioLine } from "./oxio-line-provisioning";
import { executeStaffActivationPayment } from "./staff-activation-payment";
import { userHasCurrentEnvLine } from "./payg-offer";
import { notifyUser } from "./notification-targeting";
import {
  STAFF_ACTIVATION_ORDER_PROVENANCE,
  withOrderPaymentProvenance,
} from "./order-payment-provenance";

const e164 = /^\+[1-9]\d{7,14}$/;
const REUSABLE_STATES = new Set([
  "created",
  "pending_activation",
  "active",
  "suspended",
  "grace_period",
  "expired",
]);
const COMPLETED_ATTACH_OUTCOMES = new Set(["attached", "already_attached"]);
const COUNTRY_CODES: Record<string, string> = {
  US: "US",
  USA: "US",
  "UNITED STATES": "US",
  CA: "CA",
  CAN: "CA",
  CANADA: "CA",
  MX: "MX",
  MEX: "MX",
  MEXICO: "MX",
};
const idempotencyKeySchema = z
  .string()
  .trim()
  .min(16)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/, "Idempotency key contains unsupported characters");
const reconciliationInput = z.object({
  idempotencyKey: idempotencyKeySchema,
  reconcile: z.literal(true),
});

export const activationInput = z.object({
  idempotencyKey: idempotencyKeySchema,
  planId: z.string().trim().min(1).max(100),
  operation: z.enum(["new_number", "port_in"]),
  countryCode: z.string().trim().length(2).transform((value) => value.toUpperCase()),
  preferredAreaCode: z.string().trim().regex(/^\d{3}$/).optional(),
  phoneNumber: z.string().trim().min(8).max(16).regex(e164).optional(),
  pin: z.string().trim().min(4).max(20).optional(),
  accountNumber: z.string().trim().min(2).max(40).optional(),
  consentAcknowledged: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.operation !== "port_in") return;
  if (!value.phoneNumber) {
    ctx.addIssue({ code: "custom", path: ["phoneNumber"], message: "Phone number is required for port-in" });
  }
  if (!value.pin) {
    ctx.addIssue({ code: "custom", path: ["pin"], message: "Carrier PIN is required for port-in" });
  }
  if (value.consentAcknowledged !== true) {
    ctx.addIssue({
      code: "custom",
      path: ["consentAcknowledged"],
      message: "Port-in consent acknowledgement is required",
    });
  }
});
export type ActivationInput = z.infer<typeof activationInput>;

function portRequestReference(phoneNumber: string): string {
  return crypto
    .createHash("sha256")
    .update(phoneNumber.replace(/\D/g, ""))
    .digest("hex");
}

export function classifyPortStatus(
  status: string | null | undefined,
): "pending" | "succeeded" | "failed" {
  const normalized = String(status || "").toUpperCase();
  if (/(FAIL|REJECT|CANCEL|DENIED|ERROR)/.test(normalized)) return "failed";
  if (/(COMPLETE|COMPLETED|ACTIVATED|PORTED)/.test(normalized)) return "succeeded";
  return "pending";
}

export function activationCustomerLockKey(targetId: string, environment: string): string {
  return `staff-activation:${targetId}:${environment}`;
}

export function claimMatchesExecution(
  claim: any,
  params: {
    requestHash: string;
    actorId: string;
    targetId: string;
    source: "admin_crm" | "agent_crm";
    environment: string;
  },
): boolean {
  return (
    claim?.request_hash === params.requestHash &&
    claim?.actor_user_id === params.actorId &&
    claim?.target_user_id === params.targetId &&
    claim?.source === params.source &&
    (!claim?.oxio_environment || claim.oxio_environment === params.environment)
  );
}

export function activationFingerprint(targetId: string, input: ActivationInput): string {
  const canonical = JSON.stringify({
    targetId,
    idempotencyKey: input.idempotencyKey,
    planId: input.planId,
    operation: input.operation,
    countryCode: input.countryCode,
    preferredAreaCode: input.preferredAreaCode ?? null,
    phoneNumber: input.phoneNumber ?? null,
    consentAcknowledged: input.consentAcknowledged ?? null,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function normalizedCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  return COUNTRY_CODES[normalized] ?? (/^[A-Z]{2}$/.test(normalized) ? normalized : null);
}

function planSupportsCountry(plan: any, countryCode?: string): boolean {
  if (!countryCode) return true;
  const countries = Array.isArray(plan.country) ? plan.country : [plan.country].filter(Boolean);
  if (countries.length === 0 || countries.some((country: unknown) => String(country).toLowerCase() === "global")) {
    return true;
  }
  return countries.some((country: unknown) => normalizedCountryCode(country) === countryCode);
}

async function eligiblePlans(countryCode?: string) {
  const all = await storage.getCatalogPlans({});
  const { isVerifiedOxioPlanId } = await import("./oxio-plan-attach");
  return (all as any[]).filter(
    (plan) =>
      plan.status === "active" &&
      (plan.serviceType ?? "wireless") === "wireless" &&
      isVerifiedOxioPlanId(plan.id) &&
      planSupportsCountry(plan, countryCode),
  );
}

async function planScope(plan: any) {
  if (!plan.brandId) return { brandId: null as string | null, organizationId: null as string | null };
  const [brand] = await db
    .select({ id: brands.id, organizationId: brands.organizationId })
    .from(brands)
    .where(eq(brands.id, plan.brandId))
    .limit(1);
  return { brandId: brand?.id ?? null, organizationId: brand?.organizationId ?? null };
}

function assertStaffActor(actor: any, source?: "admin_crm" | "agent_crm") {
  if (!actor?.id || !["owner", "admin", "agent"].includes(actor.role)) {
    throw Object.assign(new Error("Staff activation permission is required"), { statusCode: 403 });
  }
  if (source === "admin_crm" && !["owner", "admin"].includes(actor.role)) {
    throw Object.assign(new Error("Admin or Owner permission is required"), { statusCode: 403 });
  }
}

async function assertScope(actor: any, target: any, plan: any) {
  const scope = await planScope(plan);
  if (!scope.brandId || !scope.organizationId) {
    throw Object.assign(new Error("Plan has no verified brand organization scope"), { statusCode: 403 });
  }
  const targetBrandId = await storage.resolveUserBrandId(target.id);
  if (targetBrandId && targetBrandId !== scope.brandId) {
    throw Object.assign(new Error("Plan brand is outside the subscriber brand scope"), { statusCode: 403 });
  }
  if (target.organizationId && scope.organizationId !== target.organizationId) {
    throw Object.assign(new Error("Plan brand is outside the subscriber organization scope"), { statusCode: 403 });
  }
  if (actor.role === "agent") {
    const actorOrganizationId = actor.organizationId ?? null;
    if (!actorOrganizationId) {
      throw Object.assign(new Error("Agent has no verified organization scope"), { statusCode: 403 });
    }
    if (scope.organizationId !== actorOrganizationId) {
      throw Object.assign(new Error("Plan brand is outside the agent organization scope"), { statusCode: 403 });
    }
  }
}

function projectPlan(plan: any) {
  const countries = Array.isArray(plan.country) ? plan.country : [plan.country].filter(Boolean);
  const countryCodes = countries.map(normalizedCountryCode).filter(Boolean);
  const recurrence = Array.isArray(plan.supportedRecurrence)
    ? plan.supportedRecurrence.join(", ")
    : plan.recurrence ?? plan.fixedTermDuration ?? null;
  return {
    id: plan.id,
    name: plan.name,
    description: plan.description,
    serviceType: plan.serviceType,
    status: plan.status,
    country: countries[0] ?? null,
    countries,
    countryCode: countryCodes[0] ?? "US",
    price: plan.price,
    currency: plan.currency,
    recurrence,
    generalDataAmount: plan.generalDataAmount,
    generalDataUnit: plan.generalDataUnit,
    voiceType: plan.voiceType,
    smsType: plan.smsType,
    planIdentifier: plan.planIdentifier,
    brandId: plan.brandId,
    oxioPlanVerified: true,
    subscribable: true,
    catalogPlanId: plan.id,
  };
}

export async function activationOptions(
  userId: string,
  actor?: any,
  source: "admin_crm" | "agent_crm" = "admin_crm",
) {
  assertStaffActor(actor);
  const user = await storage.getUser(userId);
  if (!user) throw Object.assign(new Error("User not found"), { statusCode: 404 });
  const [{ getOxioConfig, resolveOxioBrandId }, hasLine, candidates, subscriptions] = await Promise.all([
    import("./oxio-client"),
    userHasCurrentEnvLine(userId),
    eligiblePlans(),
    storage.getUserSubscriptions(userId),
  ]);
  const resolved = await resolveOxioBrandId();
  const scoped: any[] = [];
  for (const plan of candidates) {
    const existing = subscriptions.find((subscription) =>
      subscription.planId === plan.id && subscription.status !== "cancelled"
    );
    if (existing && !REUSABLE_STATES.has(existing.status)) continue;
    try {
      await assertScope(actor, user, plan);
      scoped.push(plan);
    } catch {
      // Incompatible plans are omitted rather than leaking another tenant's catalog.
    }
  }
  const config = getOxioConfig();
  const pendingClaim = (
    await sessionPool.query(
      `SELECT idempotency_key,actor_user_id,source,request_plan_id,request_operation,
              request_country_code,request_area_code,carrier_stage,response,order_id
         FROM activation_idempotency
        WHERE target_user_id=$1
          AND status='pending'
          AND (oxio_environment=$2 OR oxio_environment IS NULL)
        ORDER BY updated_at DESC
        LIMIT 1`,
      [userId, config.environment],
    )
  ).rows[0];
  const pendingOperation =
    pendingClaim?.request_operation ?? pendingClaim?.response?.operation ?? null;
  const pendingStage = pendingClaim?.carrier_stage ?? null;
  const canResume = !!pendingClaim &&
    pendingClaim.actor_user_id === actor.id &&
    pendingClaim.source === source;
  return {
    hasLine,
    eligible:
      user.enabled &&
      !hasLine &&
      !pendingClaim &&
      config.configured &&
      !!resolved.brandId &&
      scoped.length > 0,
    plans: scoped.map(projectPlan),
    paymentMode: "test" as const,
    settlementStatus: "simulated" as const,
    paymentLabel: "Simulated test payment — no card or payment provider call",
    environment: config.environment,
    brandId: resolved.brandId,
    pendingActivation: pendingClaim
      ? {
          orderId: pendingClaim.order_id ?? null,
          operation: pendingOperation,
          planId: pendingClaim.request_plan_id ?? null,
          countryCode: pendingClaim.request_country_code ?? null,
          preferredAreaCode: pendingClaim.request_area_code ?? null,
          carrierStage: pendingStage,
          message:
            pendingClaim.response?.message ??
            "This activation is still being reconciled with the carrier.",
          canResume,
          idempotencyKey: canResume ? pendingClaim.idempotency_key : null,
          requiresPortCredentials:
            canResume &&
            pendingOperation === "port_in" &&
            !["port_submitting", "port_submitted"].includes(String(pendingStage || "")),
        }
      : null,
  };
}

function safeLine(line: any) {
  return line
    ? {
        lineId: line.lineId ?? null,
        phoneNumber: line.phoneNumber ?? null,
        status: line.status ?? null,
        countryCode: line.countryCode ?? null,
      }
    : null;
}

async function currentEnvironmentLine(userId: string) {
  const { getOxioConfig } = await import("./oxio-client");
  const rows = await storage.getOxioLines({ userId });
  return rows.find(
    (line: any) => !line.archivedAt && line.oxioEnvironment === getOxioConfig().environment,
  ) ?? null;
}

function orderReference(requestHash: string) {
  return `STAFF-ACT-${requestHash.slice(0, 32).toUpperCase()}`;
}

function paymentReference(requestHash: string) {
  return `staff-activation-${requestHash}`;
}

async function getOrCreateActivationOrder(params: {
  requestHash: string;
  targetId: string;
  subscriptionId: number;
  planId: string;
  source: "admin_crm" | "agent_crm";
  actor: any;
  operation: ActivationInput["operation"];
}) {
  const reference = orderReference(params.requestHash);
  const [existing] = await db.select().from(orders).where(eq(orders.orderNumber, reference)).limit(1);
  if (existing) return existing;
  try {
    return await storage.createOrder(
      withOrderPaymentProvenance(
        {
          orderNumber: reference,
          userId: params.targetId,
          subscriptionId: params.subscriptionId,
          planId: params.planId,
          orderType: "plan_order_staff_activation",
          status: "pending",
          source: params.source,
          actorId: params.actor.id,
          actorRole: params.actor.role,
          newState: "pending_activation",
          metadata: {
            operation: params.operation,
            staffActivationReference: params.requestHash,
          },
        },
        STAFF_ACTIVATION_ORDER_PROVENANCE,
      ),
    );
  } catch (error: any) {
    if (error?.code !== "23505") throw error;
    const [raced] = await db.select().from(orders).where(eq(orders.orderNumber, reference)).limit(1);
    if (!raced) throw error;
    return raced;
  }
}

async function getOrCreateActivationPayment(params: {
  requestHash: string;
  targetId: string;
  subscriptionId: number;
  orderId: number;
  amount: string;
  currency: string;
  source: "admin_crm" | "agent_crm";
  actor: any;
  operation: ActivationInput["operation"];
}) {
  const reference = paymentReference(params.requestHash);
  const [existing] = await db
    .select()
    .from(payments)
    .where(eq(payments.simulationReference, reference))
    .limit(1);
  if (existing) return existing;
  const attempt = await executeStaffActivationPayment({
    amount: params.amount,
    currency: params.currency,
    reference,
  });
  try {
    return await storage.createPayment({
      userId: params.targetId,
      subscriptionId: params.subscriptionId,
      amount: attempt.amount,
      currency: attempt.currency,
      status: "completed",
      paymentMode: attempt.paymentMode,
      settlementStatus: attempt.settlementStatus,
      simulationReference: attempt.reference,
      source: params.source,
      actorId: params.actor.id,
      actorRole: params.actor.role,
      paymentMethod: "test_simulator",
      description: "Staff-assisted activation test payment",
      metadata: {
        operation: params.operation,
        orderId: params.orderId,
        targetUserId: params.targetId,
        actorUserId: params.actor.id,
        source: params.source,
      },
    });
  } catch (error: any) {
    if (error?.code !== "23505") throw error;
    const [raced] = await db
      .select()
      .from(payments)
      .where(eq(payments.simulationReference, reference))
      .limit(1);
    if (!raced) throw error;
    return raced;
  }
}

async function notifyOutcome(
  targetId: string,
  status: "succeeded" | "pending" | "failed",
  operation: ActivationInput["operation"],
  detail?: string,
) {
  try {
    await notifyUser(targetId, {
      category: "account_line",
      title:
        status === "succeeded"
          ? "Your line was activated"
          : status === "pending"
            ? "Your line activation is in progress"
            : "Your line activation needs attention",
      message:
        detail ??
        (operation === "port_in"
          ? "Your number transfer was submitted and is waiting for the losing carrier."
          : "A staff member completed your line activation."),
      icon: status === "failed" ? "AlertTriangle" : "Smartphone",
      metadata: { status, operation, redirectUrl: "/me/plans" },
    });
  } catch (error) {
    console.warn("[staff-activation] customer notification failed");
  }
}

function paymentProjection(payment: any) {
  return payment
    ? {
        paymentMode: "test" as const,
        settlementStatus: "simulated" as const,
        paymentId: payment.id,
        amount: payment.amount,
        currency: payment.currency,
      }
    : null;
}

function activationResponse(params: {
  status: "succeeded" | "pending" | "failed";
  operation: ActivationInput["operation"];
  message: string;
  subscription: any;
  order: any;
  payment: any;
  line?: any;
  portingStatus?: string | null;
  requiresPortCredentials?: boolean;
}) {
  return {
    success: params.status !== "failed",
    status: params.status,
    operation: params.operation,
    message: params.message,
    reconcileRequired: params.status === "pending",
    requiresPortCredentials: params.requiresPortCredentials === true,
    subscriptionId: params.subscription?.id ?? null,
    orderId: params.order?.id ?? null,
    line: safeLine(params.line),
    ...(params.portingStatus ? { portingStatus: params.portingStatus } : {}),
    payment: paymentProjection(params.payment),
  };
}

async function persistPendingClaim(
  client: any,
  claim: any,
  response: any,
  carrierStage: string,
  carrierReference?: string | null,
) {
  await client.query(
    `UPDATE activation_idempotency
        SET status='pending',response=$2,carrier_stage=$3,
            carrier_reference=COALESCE($4,carrier_reference),
            oxio_environment=COALESCE(oxio_environment,$5),
            updated_at=now(),completed_at=NULL,failed_at=NULL
      WHERE idempotency_key=$1
        AND actor_user_id=$6
        AND target_user_id=$7
        AND source=$8
        AND request_hash=$9`,
    [
      claim.idempotency_key,
      response,
      carrierStage,
      carrierReference ?? null,
      claim.oxio_environment,
      claim.actor_user_id,
      claim.target_user_id,
      claim.source,
      claim.request_hash,
    ],
  );
}

async function persistSucceededClaim(client: any, claim: any, response: any) {
  await client.query(
    `UPDATE activation_idempotency
        SET status='succeeded',response=$2,carrier_stage='completed',
            updated_at=now(),completed_at=now(),failed_at=NULL
      WHERE idempotency_key=$1
        AND actor_user_id=$3
        AND target_user_id=$4
        AND source=$5
        AND request_hash=$6`,
    [
      claim.idempotency_key,
      response,
      claim.actor_user_id,
      claim.target_user_id,
      claim.source,
      claim.request_hash,
    ],
  );
}

async function persistFailedClaim(client: any, claim: any, response: any) {
  await client.query(
    `UPDATE activation_idempotency
        SET status='failed',response=$2,carrier_stage='failed',
            updated_at=now(),failed_at=now()
      WHERE idempotency_key=$1
        AND actor_user_id=$3
        AND target_user_id=$4
        AND source=$5
        AND request_hash=$6`,
    [
      claim.idempotency_key,
      response,
      claim.actor_user_id,
      claim.target_user_id,
      claim.source,
      claim.request_hash,
    ],
  );
}

async function persistClaimStage(client: any, claim: any, carrierStage: string): Promise<void> {
  const result = await client.query(
    `UPDATE activation_idempotency
        SET carrier_stage=$2,updated_at=now()
      WHERE idempotency_key=$1
        AND actor_user_id=$3
        AND target_user_id=$4
        AND source=$5
        AND request_hash=$6
        AND status='pending'`,
    [
      claim.idempotency_key,
      carrierStage,
      claim.actor_user_id,
      claim.target_user_id,
      claim.source,
      claim.request_hash,
    ],
  );
  if (result.rowCount !== 1) {
    throw Object.assign(new Error("Activation claim ownership changed"), { statusCode: 409 });
  }
  claim.carrier_stage = carrierStage;
}

async function refreshCurrentEnvironmentLine(targetId: string): Promise<any | null> {
  try {
    const { refreshOxioLinesForUser } = await import("./oxio-line-refresh");
    await refreshOxioLinesForUser(targetId);
  } catch {
    // A failed carrier read is not permission to resubmit an uncertain create.
  }
  return currentEnvironmentLine(targetId);
}

export function safePlanAttachRetry(result: any): boolean {
  const detail = String(result?.detail || "");
  return (
    result?.submissionDisposition === "not_submitted_retryable" ||
    result?.submissionDisposition === "definitive_rejection" ||
    (
      result?.submissionDisposition == null &&
      result?.outcome === "pending" &&
      (/not activated yet/i.test(detail) || /lock|advisory/i.test(detail))
    )
  );
}

export function staffPlanRequiresReadOnlyReconciliation(
  carrierStage: string | null | undefined,
  portSubmissionProtected: boolean,
): boolean {
  return (
    portSubmissionProtected ||
    ["plan_submitting", "plan_attaching"].includes(String(carrierStage || ""))
  );
}

export function staffPlanStageAfterResult(
  carrierStage: string | null | undefined,
  portSubmissionProtected: boolean,
  result: any,
): string {
  if (portSubmissionProtected) return String(carrierStage || "port_submitting");
  return safePlanAttachRetry(result) ? "plan_retryable" : "plan_submitting";
}

export function lineProvisionCanRetrySafely(provision: any): boolean {
  const reason = String(provision?.body?.reason || "");
  const stage = String(provision?.body?.stage || "");
  const submissionDisposition = String(
    provision?.body?.submissionDisposition || "",
  );
  return (
    reason === "provision_lock_unavailable" ||
    reason === "no_end_user_id" ||
    reason === "environment_mismatch" ||
    stage === "identity-preflight" ||
    stage === "line-list" ||
    (
      stage === "create-line" &&
      submissionDisposition === "definitive_rejection"
    )
  );
}

export function staffLineStageAfterProvision(provision: any): string {
  return lineProvisionCanRetrySafely(provision)
    ? "line_retryable"
    : "line_submitting";
}

export function portFailureRecovery(
  submissionDisposition: string | null | undefined,
): { retryCredentials: boolean; advanceAttempt: boolean } {
  const disposition = String(submissionDisposition || "");
  if (disposition === "not_submitted_retryable") {
    return { retryCredentials: true, advanceAttempt: false };
  }
  if (
    disposition === "definitive_rejection" ||
    disposition === "terminal_failed"
  ) {
    return { retryCredentials: true, advanceAttempt: true };
  }
  return { retryCredentials: false, advanceAttempt: false };
}

export function recoveryStageAfterFailure(
  carrierStage: string | null | undefined,
  hasDurableArtifacts: boolean,
): string | null {
  const existing = String(carrierStage || "").trim();
  if (existing) return existing;
  return hasDurableArtifacts ? "initializing" : null;
}

const IRREVERSIBLE_CARRIER_STAGES = new Set([
  "line_submitting",
  "line_reconciling",
  "plan_submitting",
  "plan_attaching",
  "port_submitting",
  "port_submitted",
]);

export function isIrreversibleCarrierStage(stage: string | null | undefined): boolean {
  return IRREVERSIBLE_CARRIER_STAGES.has(String(stage || ""));
}

export function stageRequiresExistingLineRecovery(
  stage: string | null | undefined,
): boolean {
  const normalized = String(stage || "");
  return (
    isIrreversibleCarrierStage(normalized) ||
    normalized === "plan_retryable" ||
    normalized === "port_credentials_required"
  );
}

async function reconcileStaffActivation(
  req: Request,
  targetId: string,
  source: "admin_crm" | "agent_crm",
  idempotencyKey: string,
) {
  const actor: any = req.user;
  assertStaffActor(actor, source);
  const { getOxioConfig, resolveOxioBrandId } = await import("./oxio-client");
  const environment = getOxioConfig().environment;
  const lockKey = activationCustomerLockKey(targetId, environment);
  const client = await staffActivationLockPool.connect().catch(() => {
    throw Object.assign(
      new Error("Activation capacity is temporarily busy; retry shortly"),
      { statusCode: 409 },
    );
  });
  let lockHeld = false;
  try {
    const lock = await client.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) {
      throw Object.assign(
        new Error("Another activation for this customer is still in progress"),
        { statusCode: 409 },
      );
    }
    lockHeld = true;
    const claim = (
      await client.query(
        "SELECT * FROM activation_idempotency WHERE idempotency_key=$1",
        [idempotencyKey],
      )
    ).rows[0];
    if (!claim) throw Object.assign(new Error("Pending activation was not found"), { statusCode: 404 });
    if (
      claim.actor_user_id !== actor.id ||
      claim.target_user_id !== targetId ||
      claim.source !== source ||
      (claim.oxio_environment && claim.oxio_environment !== environment)
    ) {
      throw Object.assign(new Error("Pending activation belongs to a different staff workflow"), {
        statusCode: 409,
      });
    }
    if (claim.status === "succeeded") return claim.response;
    if (claim.status === "failed") {
      throw Object.assign(
        new Error(claim.response?.message || "Previous activation attempt failed"),
        { statusCode: 409 },
      );
    }

    claim.oxio_environment = claim.oxio_environment ?? environment;
    const target: any = await storage.getUser(targetId);
    if (!target) throw Object.assign(new Error("User not found"), { statusCode: 404 });
    let carrierStage = String(claim.carrier_stage || "");
    let line: any = await currentEnvironmentLine(targetId);
    let order: any = claim.order_id ? await storage.getOrder(claim.order_id) : null;
    let payment: any = claim.payment_id ? await storage.getPayment(claim.payment_id) : null;
    let subscription: any = claim.subscription_id
      ? await storage.getUserSubscription(claim.subscription_id)
      : null;
    const planId = claim.request_plan_id ?? order?.planId ?? null;
    const operation =
      (claim.request_operation ?? order?.metadata?.operation ?? claim.response?.operation) as
        | ActivationInput["operation"]
        | undefined;
    if (!planId || !operation) {
      const response = activationResponse({
        status: "pending",
        operation: operation ?? "new_number",
        message:
          "The pending activation is missing its original plan identity and remains locked for operator reconciliation.",
        subscription,
        order,
        payment,
      });
      await persistPendingClaim(client, claim, response, "initializing");
      return response;
    }
    const hasIrreversibleCarrierWork = isIrreversibleCarrierStage(carrierStage);
    if (!target.enabled && !hasIrreversibleCarrierWork) {
      const response = activationResponse({
        status: "failed",
        operation,
        message: "The target account is disabled; no carrier operation was started.",
        subscription,
        order,
        payment,
      });
      if (order?.id) {
        await storage.updateOrder(order.id, {
          status: "failed",
          failedAt: new Date(),
          failureReason: response.message,
        });
      }
      await persistFailedClaim(client, claim, response);
      return response;
    }
    const eligibleSelected: any = claim.request_country_code
      ? (await eligiblePlans(claim.request_country_code)).find((plan: any) => plan.id === planId)
      : null;
    const planIsCurrentlyEligible = Boolean(eligibleSelected);
    const {
      attachPlanForUserLines,
      isVerifiedOxioPlanId,
      reconcileExistingPlanForUserLines,
    } = await import("./oxio-plan-attach");
    const storedSelected: any = hasIrreversibleCarrierWork
      ? await storage.getPlan(planId)
      : null;
    const selected: any =
      eligibleSelected ??
      (
        storedSelected &&
        (storedSelected.serviceType ?? "wireless") === "wireless" &&
        isVerifiedOxioPlanId(storedSelected.id)
          ? storedSelected
          : null
      );
    if (!selected) {
      throw Object.assign(new Error("The activation plan is no longer carrier-verified"), {
        statusCode: 409,
      });
    }
    await assertScope(actor, target, selected);
    const prior = (await storage.getUserSubscriptions(targetId)).find(
      (candidate) => candidate.planId === planId && candidate.status !== "cancelled",
    );
    if (prior && !REUSABLE_STATES.has(prior.status)) {
      throw Object.assign(
        new Error(`Subscription state '${prior.status}' cannot be activated`),
        { statusCode: 409 },
      );
    }
    const hasDurableValidationEvidence =
      Boolean(carrierStage) ||
      Boolean(claim.subscription_id || claim.order_id || claim.payment_id);
    if (!hasDurableValidationEvidence) {
      if (line) {
        const response = activationResponse({
          status: "failed",
          operation,
          message: "Subscriber already had a current-environment line before this activation was validated.",
          subscription,
          order,
          payment,
          line,
        });
        await persistFailedClaim(client, claim, response);
        return response;
      }
      await persistClaimStage(client, claim, "eligibility_validated");
      carrierStage = "eligibility_validated";
    }
    subscription ??= (
      await createOrGetSubscription(
        targetId,
        planId,
        actor.role,
        source,
        actor.id,
        { orderProvenance: STAFF_ACTIVATION_ORDER_PROVENANCE },
      )
    ).subscription;
    order ??= await getOrCreateActivationOrder({
      requestHash: claim.request_hash,
      targetId,
      subscriptionId: subscription.id,
      planId,
      source,
      actor,
      operation,
    });
    payment ??= await getOrCreateActivationPayment({
      requestHash: claim.request_hash,
      targetId,
      subscriptionId: subscription.id,
      orderId: order.id,
      amount: String(selected.price),
      currency: selected.currency || "USD",
      source,
      actor,
      operation,
    });
    await client.query(
      `UPDATE activation_idempotency
          SET subscription_id=$2,order_id=$3,payment_id=$4,updated_at=now()
        WHERE idempotency_key=$1
          AND actor_user_id=$5
          AND target_user_id=$6
          AND source=$7
          AND request_hash=$8`,
      [
        claim.idempotency_key,
        subscription.id,
        order.id,
        payment.id,
        claim.actor_user_id,
        claim.target_user_id,
        claim.source,
        claim.request_hash,
      ],
    );

    if (!line) {
      if (
        !target.enabled ||
        stageRequiresExistingLineRecovery(carrierStage)
      ) {
        line = await refreshCurrentEnvironmentLine(targetId);
      } else if (claim.request_country_code) {
        if (!target.oxioEndUserId) {
          const { provisionUser } = await import("./oxio-provisioning");
          await provisionUser(targetId);
        }
        const carrierBrand = await resolveOxioBrandId();
        if (carrierBrand.brandId) {
          await persistClaimStage(client, claim, "line_submitting");
          carrierStage = "line_submitting";
          const provision = await provisionOxioLine({
            userId: targetId,
            countryCode: claim.request_country_code,
            preferredAreaCode: claim.request_area_code ?? undefined,
            subscriptionId: subscription.id,
            brandId: carrierBrand.brandId,
            actor: { actorUserId: actor.id, req },
          });
          if (provision.ok) {
            line = provision.body;
          } else if (String(provision.body.reason || "").startsWith("already_has_line")) {
            line = await currentEnvironmentLine(targetId);
          }
          if (!line) {
            const nextStage = staffLineStageAfterProvision(provision);
            const response = activationResponse({
              status: "pending",
              operation,
              message:
                String(provision.body.message || "") ||
                "The carrier line is not ready. No duplicate line was submitted.",
              subscription,
              order,
              payment,
            });
            await persistPendingClaim(client, claim, response, nextStage);
            return response;
          }
        }
      }
    }
    if (!line) {
      const response = activationResponse({
        status: "pending",
        operation,
        message: "The carrier line is still reconciling. No duplicate line was submitted.",
        subscription,
        order,
        payment,
      });
      await persistPendingClaim(
        client,
        claim,
        response,
        (!target.enabled && carrierStage) ||
        stageRequiresExistingLineRecovery(carrierStage)
          ? carrierStage
          : "line_retryable",
      );
      return response;
    }
    if (["line_submitting", "line_reconciling"].includes(carrierStage)) {
      const { clearLineSubmissionFenceIfRecovered } = await import(
        "./oxio-line-provisioning"
      );
      await clearLineSubmissionFenceIfRecovered(
        targetId,
        environment,
        [line.lineId],
      );
    }

    if (
      !target.enabled &&
      ["line_submitting", "line_reconciling"].includes(carrierStage)
    ) {
      const response = activationResponse({
        status: "pending",
        operation,
        message:
          "The submitted carrier line was reconciled, but the disabled account blocks starting the next carrier step.",
        subscription,
        order,
        payment,
        line,
      });
      await persistPendingClaim(client, claim, response, carrierStage);
      return response;
    }

    if (
      !planIsCurrentlyEligible &&
      ["line_submitting", "line_reconciling"].includes(carrierStage)
    ) {
      const response = activationResponse({
        status: "pending",
        operation,
        message:
          "The submitted line was recovered, but the selected plan is no longer eligible. No carrier plan was submitted.",
        subscription,
        order,
        payment,
        line,
      });
      await storage.updateOrder(order.id, {
        status: "pending",
        notes: response.message,
      });
      await persistPendingClaim(client, claim, response, carrierStage);
      return response;
    }

    const portSubmissionProtected =
      operation === "port_in" &&
      ["port_submitting", "port_submitted"].includes(carrierStage);
    const readOnlyPlanReconciliation =
      staffPlanRequiresReadOnlyReconciliation(
        carrierStage,
        portSubmissionProtected,
      );
    if (!readOnlyPlanReconciliation) {
      await persistClaimStage(client, claim, "plan_submitting");
      carrierStage = "plan_submitting";
    }
    const attached: any = readOnlyPlanReconciliation
      ? await reconcileExistingPlanForUserLines(targetId, planId, {
          subscriptionId: subscription.id,
        })
      : await attachPlanForUserLines(targetId, planId, {
          subscriptionId: subscription.id,
          staffActivationClaimKey: claim.idempotency_key,
        });
    if (!COMPLETED_ATTACH_OUTCOMES.has(String(attached?.outcome || ""))) {
      const response = activationResponse({
        status: "pending",
        operation,
        message:
          attached?.detail ||
          "The carrier plan is still reconciling; no additional plan was submitted.",
        subscription,
        order,
        payment,
        line,
        requiresPortCredentials: operation === "port_in" && !portSubmissionProtected,
      });
      await storage.updateOrder(order.id, {
        status: "pending",
        newState: "active",
        notes: response.message.slice(0, 500),
      });
      await persistPendingClaim(
        client,
        claim,
        response,
        staffPlanStageAfterResult(
          carrierStage,
          portSubmissionProtected,
          attached,
        ),
      );
      return response;
    }

    // A carrier plan result is not proof that the durable Task-836
    // fulfillment order completed. The worker owns the authoritative
    // subscription activation and local order completion.
    const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
    const fulfillment = await getConfirmedSubscriptionFulfillment(targetId, subscription.id);
    subscription = await storage.getUserSubscription(subscription.id) ?? subscription;
    if (!fulfillment || subscription.status !== "active") {
      const pending = activationResponse({
        status: "pending",
        operation,
        message: "The carrier plan is ready, but subscription fulfillment is still pending confirmation.",
        subscription,
        order,
        payment,
        line,
      });
      await storage.updateOrder(order.id, { status: "pending", notes: pending.message });
      await persistPendingClaim(client, claim, pending, "fulfillment_pending");
      return pending;
    }

    if (operation === "new_number") {
      const completedOrder =
        order.status === "completed"
          ? order
          : await storage.completeOrder(order.id);
      const response = activationResponse({
        status: "succeeded",
        operation,
        message: "The line and carrier plan were activated.",
        subscription,
        order: completedOrder,
        payment,
        line,
      });
      await persistSucceededClaim(client, claim, response);
      await notifyOutcome(targetId, "succeeded", operation, response.message);
      return response;
    }

    if (!["port_submitting", "port_submitted"].includes(carrierStage)) {
      const response = activationResponse({
        status: "pending",
        operation,
        message:
          "The line and plan are ready. Re-enter the number and transfer credentials to submit the port.",
        subscription,
        order,
        payment,
        line,
        requiresPortCredentials: true,
      });
      await persistPendingClaim(client, claim, response, "port_credentials_required");
      return response;
    }

    const { findPortByReference, getPortInStatus } = await import(
      "./oxio-agent-actions"
    );
    const liveStatus: any = await getPortInStatus(await storage.getUser(targetId) as any);
    const requests: any[] = liveStatus.data?.portingRequests || [];
    const fenceReconciliation =
      liveStatus.data?.portSubmissionReconciliation;
    const matched =
      fenceReconciliation?.state &&
      fenceReconciliation.state !== "none"
        ? fenceReconciliation.request
        : findPortByReference(requests, claim.carrier_reference);
    if (!matched) {
      const response = activationResponse({
        status: "pending",
        operation,
        message:
          "The submitted port is not visible from the carrier yet. It was not submitted again.",
        subscription,
        order,
        payment,
        line,
      });
      await persistPendingClaim(
        client,
        claim,
        response,
        carrierStage === "port_submitting" ? "port_submitting" : "port_submitted",
      );
      return response;
    }

    const portingStatus = String(matched.status || "PORTING_REQUESTED");
    const portOutcome = classifyPortStatus(portingStatus);
    if (portOutcome === "failed") {
      const response = activationResponse({
        status: "pending",
        operation,
        message: `The carrier reported that the port attempt failed: ${portingStatus}. Re-enter corrected transfer credentials to try again.`,
        subscription,
        order,
        payment,
        line,
        portingStatus,
        requiresPortCredentials: true,
      });
      await storage.updateOrder(order.id, {
        status: "pending",
        notes: `Port-in ${portingStatus}`,
      });
      await client.query(
        `UPDATE activation_idempotency
            SET port_attempt_number=port_attempt_number+1,updated_at=now()
          WHERE idempotency_key=$1`,
        [claim.idempotency_key],
      );
      claim.port_attempt_number = Number(claim.port_attempt_number || 0) + 1;
      await persistPendingClaim(
        client,
        claim,
        response,
        "port_credentials_required",
      );
      await notifyOutcome(targetId, "pending", operation, response.message);
      return response;
    }
    if (portOutcome === "succeeded") {
      const completedOrder =
        order.status === "completed"
          ? order
          : await storage.completeOrder(order.id);
      const response = activationResponse({
        status: "succeeded",
        operation,
        message: `The carrier completed the port: ${portingStatus}.`,
        subscription,
        order: completedOrder,
        payment,
        line,
        portingStatus,
      });
      await persistSucceededClaim(client, claim, response);
      await notifyOutcome(targetId, "succeeded", operation, response.message);
      return response;
    }

    const response = activationResponse({
      status: "pending",
      operation,
      message: `Port-in is still in progress. Carrier status: ${portingStatus}.`,
      subscription,
      order,
      payment,
      line,
      portingStatus,
    });
    await storage.updateOrder(order.id, {
      status: "pending",
      newState: "active",
      notes: `Port-in ${portingStatus}`,
    });
    await persistPendingClaim(client, claim, response, "port_submitted");
    return response;
  } finally {
    if (lockHeld) {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => undefined);
    }
    client.release();
  }
}

let staffActivationReconciliationStarted = false;
let staffActivationReconciliationRunning = false;

export function startStaffActivationReconciliation() {
  if (staffActivationReconciliationStarted) return;
  staffActivationReconciliationStarted = true;
  const run = async () => {
    if (staffActivationReconciliationRunning) return;
    staffActivationReconciliationRunning = true;
    try {
      const { getOxioConfig } = await import("./oxio-client");
      const environment = getOxioConfig().environment;
      const pending = (
        await sessionPool.query(
          `SELECT idempotency_key,actor_user_id,target_user_id,source
             FROM activation_idempotency
            WHERE status='pending'
              AND (oxio_environment=$1 OR oxio_environment IS NULL)
            ORDER BY updated_at ASC
            LIMIT 25`,
          [environment],
        )
      ).rows;
      for (const claim of pending) {
        const actor = await storage.getUser(claim.actor_user_id);
        if (!actor) continue;
        const req = {
          user: actor,
          body: { idempotencyKey: claim.idempotency_key, reconcile: true },
          headers: {},
          socket: {},
        } as unknown as Request;
        await reconcileStaffActivation(
          req,
          claim.target_user_id,
          claim.source,
          claim.idempotency_key,
        ).catch((error) => {
          console.warn(
            `[staff-activation] reconciliation deferred for ${claim.idempotency_key}:`,
            String(error?.message || error),
          );
        });
      }
    } catch (error) {
      console.error("[staff-activation] reconciliation pass failed:", error);
    } finally {
      staffActivationReconciliationRunning = false;
    }
  };
  const first = setTimeout(run, 60_000);
  first.unref?.();
  const timer = setInterval(run, 5 * 60_000);
  timer.unref?.();
  console.log("[staff-activation] reconciliation scheduled every 5 minutes");
}

export async function activateStaff(
  req: Request,
  targetId: string,
  source: "admin_crm" | "agent_crm",
) {
  const actor: any = req.user;
  assertStaffActor(actor, source);
  if (req.body?.reconcile === true) {
    const reconcile = reconciliationInput.parse(req.body);
    return reconcileStaffActivation(req, targetId, source, reconcile.idempotencyKey);
  }
  const input = activationInput.parse(req.body);
  const requestHash = activationFingerprint(targetId, input);
  const { getOxioConfig } = await import("./oxio-client");
  const environment = getOxioConfig().environment;
  const lockKey = activationCustomerLockKey(targetId, environment);
  const client = await staffActivationLockPool.connect().catch(() => {
    throw Object.assign(
      new Error("Activation capacity is temporarily busy; retry shortly"),
      { statusCode: 409 },
    );
  });
  let lockHeld = false;
  let executionClaimOwned = false;
  let order: any = null;
  let payment: any = null;
  let subscription: any = null;
  let claim: any = null;
  try {
    const lock = await client.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) {
      throw Object.assign(
        new Error("Another activation for this customer is still in progress"),
        { statusCode: 409 },
      );
    }
    lockHeld = true;
    claim = (
      await client.query(
        "SELECT * FROM activation_idempotency WHERE idempotency_key=$1",
        [input.idempotencyKey],
      )
    ).rows[0];
    if (claim && !claimMatchesExecution(claim, {
      requestHash,
      actorId: actor.id,
      targetId,
      source,
      environment,
    })) {
      throw Object.assign(
        new Error("Idempotency key was already used for a different activation"),
        { statusCode: 409 },
      );
    }
    if (claim?.status === "succeeded") return claim.response;
    if (claim?.status === "failed") {
      throw Object.assign(
        new Error(claim.response?.message || "Previous activation attempt failed"),
        { statusCode: 409 },
      );
    }
    if (!claim) {
      const otherPending = (
        await client.query(
          `SELECT idempotency_key,order_id
             FROM activation_idempotency
            WHERE target_user_id=$1
              AND status='pending'
              AND (oxio_environment=$2 OR oxio_environment IS NULL)
              AND idempotency_key<>$3
            ORDER BY updated_at DESC
            LIMIT 1`,
          [targetId, environment, input.idempotencyKey],
        )
      ).rows[0];
      if (otherPending) {
        throw Object.assign(
          new Error(
            `Another activation for this customer is still pending${
              otherPending.order_id ? ` (order ${otherPending.order_id})` : ""
            }. Reconcile it before starting another.`,
          ),
          { statusCode: 409 },
        );
      }
      await client.query(
        `INSERT INTO activation_idempotency
          (idempotency_key,actor_user_id,target_user_id,source,request_hash,status,
           oxio_environment,request_plan_id,request_operation,request_country_code,request_area_code)
         VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10)`,
        [
          input.idempotencyKey,
          actor.id,
          targetId,
          source,
          requestHash,
          environment,
          input.planId,
          input.operation,
          input.countryCode,
          input.preferredAreaCode ?? null,
        ],
      );
      claim = (
        await client.query(
          "SELECT * FROM activation_idempotency WHERE idempotency_key=$1",
          [input.idempotencyKey],
        )
      ).rows[0];
    }
    executionClaimOwned = true;
    await client.query(
      `UPDATE activation_idempotency
          SET oxio_environment=COALESCE(oxio_environment,$2),
              request_plan_id=COALESCE(request_plan_id,$3),
              request_operation=COALESCE(request_operation,$4),
              request_country_code=COALESCE(request_country_code,$5),
              request_area_code=COALESCE(request_area_code,$6),
              updated_at=now()
        WHERE idempotency_key=$1
          AND actor_user_id=$7
          AND target_user_id=$8
          AND source=$9
          AND request_hash=$10`,
      [
        input.idempotencyKey,
        environment,
        input.planId,
        input.operation,
        input.countryCode,
        input.preferredAreaCode ?? null,
        actor.id,
        targetId,
        source,
        requestHash,
      ],
    );
    claim.oxio_environment = claim.oxio_environment ?? environment;
    claim.request_plan_id = claim.request_plan_id ?? input.planId;
    claim.request_operation = claim.request_operation ?? input.operation;
    claim.request_country_code = claim.request_country_code ?? input.countryCode;
    claim.request_area_code = claim.request_area_code ?? input.preferredAreaCode ?? null;

    const target: any = await storage.getUser(targetId);
    if (!target) throw Object.assign(new Error("User not found"), { statusCode: 404 });
    if (!target.enabled) {
      throw Object.assign(new Error("Target account is disabled"), { statusCode: 403 });
    }
    if (!claim.order_id && await userHasCurrentEnvLine(targetId)) {
      throw Object.assign(
        new Error("Subscriber already has a current-environment line"),
        { statusCode: 409 },
      );
    }
    const selected: any = (await eligiblePlans(input.countryCode)).find(
      (plan: any) => plan.id === input.planId,
    );
    if (!selected) {
      throw Object.assign(
        new Error("Plan is not active, wireless, current-environment verified, and country-compatible"),
        { statusCode: 400 },
      );
    }
    await assertScope(actor, target, selected);
    const prior = (await storage.getUserSubscriptions(targetId)).find(
      (candidate) => candidate.planId === input.planId && candidate.status !== "cancelled",
    );
    if (prior && !REUSABLE_STATES.has(prior.status)) {
      throw Object.assign(
        new Error(`Subscription state '${prior.status}' cannot be activated`),
        { statusCode: 409 },
      );
    }
    if (!claim.carrier_stage) {
      await persistClaimStage(client, claim, "eligibility_validated");
    }

    subscription = (
      await createOrGetSubscription(
        targetId,
        input.planId,
        actor.role,
        source,
        actor.id,
        { orderProvenance: STAFF_ACTIVATION_ORDER_PROVENANCE },
      )
    ).subscription;
    order = claim.order_id ? await storage.getOrder(claim.order_id) : null;
    order ??= await getOrCreateActivationOrder({
      requestHash,
      targetId,
      subscriptionId: subscription.id,
      planId: input.planId,
      source,
      actor,
      operation: input.operation,
    });
    await client.query(
      `UPDATE activation_idempotency
          SET order_id=$2,subscription_id=$3,updated_at=now()
        WHERE idempotency_key=$1`,
      [input.idempotencyKey, order.id, subscription.id],
    );

    payment = claim.payment_id ? await storage.getPayment(claim.payment_id) : null;
    payment ??= await getOrCreateActivationPayment({
      requestHash,
      targetId,
      subscriptionId: subscription.id,
      orderId: order.id,
      amount: String(selected.price),
      currency: selected.currency || "USD",
      source,
      actor,
      operation: input.operation,
    });
    await client.query(
      `UPDATE activation_idempotency
          SET payment_id=$2,updated_at=now()
        WHERE idempotency_key=$1`,
      [input.idempotencyKey, payment.id],
    );

    if (!target.oxioEndUserId) {
      const { provisionUser } = await import("./oxio-provisioning");
      const identity: any = await provisionUser(targetId);
      if (identity.status !== "linked" && !identity.endUserId) {
        throw new Error(identity.error || "Could not provision the subscriber Dot identity");
      }
    }
    const { resolveOxioBrandId } = await import("./oxio-client");
    const carrierBrand = await resolveOxioBrandId();
    if (!carrierBrand.brandId) {
      throw Object.assign(new Error("No verified carrier brand is configured"), { statusCode: 503 });
    }

    let line: any = await currentEnvironmentLine(targetId);
    if (!line) {
      const currentStage = String(claim.carrier_stage || "");
      if (stageRequiresExistingLineRecovery(currentStage)) {
        line = await refreshCurrentEnvironmentLine(targetId);
      } else {
        await persistClaimStage(client, claim, "line_submitting");
        const provision = await provisionOxioLine({
          userId: targetId,
          countryCode: input.countryCode,
          preferredAreaCode: input.preferredAreaCode,
          subscriptionId: subscription.id,
          brandId: carrierBrand.brandId,
          actor: { actorUserId: actor.id, req },
        });
        if (provision.ok) {
          line = provision.body;
        } else if (String(provision.body.reason || "").startsWith("already_has_line")) {
          line = await currentEnvironmentLine(targetId);
        }
        if (!line) {
          const message =
            String(provision.body.message || "") ||
            "The carrier line is not ready. No duplicate line was submitted.";
          const pending = activationResponse({
            status: "pending",
            operation: input.operation,
            message,
            subscription,
            order,
            payment,
          });
          await storage.updateOrder(order.id, {
            status: "pending",
            notes: message.slice(0, 500),
          });
          await persistPendingClaim(
            client,
            claim,
            pending,
            staffLineStageAfterProvision(provision),
          );
          await notifyOutcome(targetId, "pending", input.operation, message);
          return pending;
        }
      }
    }
    if (!line) {
      const message =
        "The prior line submission is still reconciling. No duplicate line was submitted.";
      const pending = activationResponse({
        status: "pending",
        operation: input.operation,
        message,
        subscription,
        order,
        payment,
      });
      await storage.updateOrder(order.id, {
        status: "pending",
        notes: message,
      });
      await persistPendingClaim(
        client,
        claim,
        pending,
        stageRequiresExistingLineRecovery(String(claim.carrier_stage || ""))
          ? String(claim.carrier_stage)
          : "line_retryable",
      );
      return pending;
    }
    if (
      ["line_submitting", "line_reconciling"].includes(
        String(claim.carrier_stage || ""),
      )
    ) {
      const { clearLineSubmissionFenceIfRecovered } = await import(
        "./oxio-line-provisioning"
      );
      await clearLineSubmissionFenceIfRecovered(
        targetId,
        environment,
        [line.lineId],
      );
    }

    const {
      attachPlanForUserLines,
      reconcileExistingPlanForUserLines,
    } = await import("./oxio-plan-attach");
    let currentPlanStage = String(claim.carrier_stage || "");
    const portSubmissionProtected =
      input.operation === "port_in" &&
      ["port_submitting", "port_submitted"].includes(currentPlanStage);
    const readOnlyPlanReconciliation =
      staffPlanRequiresReadOnlyReconciliation(
        currentPlanStage,
        portSubmissionProtected,
      );
    if (!readOnlyPlanReconciliation) {
      await persistClaimStage(client, claim, "plan_submitting");
      currentPlanStage = "plan_submitting";
    }
    const attached: any = readOnlyPlanReconciliation
      ? await reconcileExistingPlanForUserLines(targetId, input.planId, {
          subscriptionId: subscription.id,
        })
      : await attachPlanForUserLines(targetId, input.planId, {
          subscriptionId: subscription.id,
          staffActivationClaimKey: claim.idempotency_key,
        });
    if (!COMPLETED_ATTACH_OUTCOMES.has(String(attached?.outcome || ""))) {
      const message =
        attached?.detail || "The carrier plan is still reconciling; no additional plan was submitted.";
      const pending = activationResponse({
        status: "pending",
        operation: input.operation,
        message,
        subscription,
        order,
        line,
        payment,
        requiresPortCredentials: input.operation === "port_in" && !portSubmissionProtected,
      });
      await storage.updateOrder(order.id, {
        status: "pending",
        newState: "active",
        notes: String(message).slice(0, 500),
      });
      await persistPendingClaim(
        client,
        claim,
        pending,
        staffPlanStageAfterResult(
          currentPlanStage,
          portSubmissionProtected,
          attached,
        ),
      );
      await notifyOutcome(targetId, "pending", input.operation, String(message));
      return pending;
    }

    const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
    const fulfillment = await getConfirmedSubscriptionFulfillment(targetId, subscription.id);
    subscription = await storage.getUserSubscription(subscription.id) ?? subscription;
    if (!fulfillment || subscription.status !== "active") {
      const pending = activationResponse({
        status: "pending",
        operation: input.operation,
        message: "The carrier plan is ready, but subscription fulfillment is still pending confirmation.",
        subscription,
        order,
        payment,
        line,
      });
      await storage.updateOrder(order.id, { status: "pending", notes: pending.message });
      await persistPendingClaim(client, claim, pending, "fulfillment_pending");
      await notifyOutcome(targetId, "pending", input.operation, pending.message);
      return pending;
    }

    let portingStatus: string | null = null;
    if (input.operation === "port_in") {
      const refreshed: any = await storage.getUser(targetId);
      const { findPortByReference, getPortInStatus, portIn } = await import(
        "./oxio-agent-actions"
      );
      const liveStatus: any = await getPortInStatus(refreshed);
      const existingPort = findPortByReference(
        liveStatus.data?.portingRequests || [],
        portRequestReference(input.phoneNumber!),
      );
      const existingPortOutcome = existingPort
        ? classifyPortStatus(String(existingPort.status || ""))
        : null;
      const existingPortBelongsToClaim =
        ["port_submitting", "port_submitted"].includes(
          String(claim.carrier_stage || ""),
        );
      if (
        existingPort &&
        (existingPortOutcome !== "failed" || existingPortBelongsToClaim)
      ) {
        portingStatus = String(existingPort.status || "PORTING_REQUESTED");
        const existingPortReference = portRequestReference(input.phoneNumber!);
        await client.query(
          `UPDATE activation_idempotency
              SET carrier_stage='port_submitted',carrier_reference=$2,updated_at=now()
            WHERE idempotency_key=$1`,
          [input.idempotencyKey, existingPortReference],
        );
        claim.carrier_stage = "port_submitted";
        claim.carrier_reference = existingPortReference;
      } else {
        if (["port_submitting", "port_submitted"].includes(String(claim.carrier_stage || ""))) {
          const message =
            "A prior port submission may still be propagating. Carrier reconciliation is required before another submission.";
          const pending = {
            success: true,
            status: "pending",
            operation: input.operation,
            reconcileRequired: true,
            message,
            subscriptionId: subscription.id,
            orderId: order.id,
            line: safeLine(line),
            payment: {
              paymentMode: "test",
              settlementStatus: "simulated",
              paymentId: payment.id,
              amount: payment.amount,
              currency: payment.currency,
            },
          };
          await storage.updateOrder(order.id, {
            status: "pending",
            newState: "active",
            notes: message,
          });
          await client.query(
            `UPDATE activation_idempotency
                SET status='pending',response=$2,updated_at=now()
              WHERE idempotency_key=$1`,
            [input.idempotencyKey, pending],
          );
          await notifyOutcome(targetId, "pending", input.operation, message);
          return pending;
        }
        await client.query(
          `UPDATE activation_idempotency
              SET carrier_stage='port_submitting',carrier_reference=$2,updated_at=now()
            WHERE idempotency_key=$1`,
          [input.idempotencyKey, portRequestReference(input.phoneNumber!)],
        );
        claim.carrier_stage = "port_submitting";
        claim.carrier_reference = portRequestReference(input.phoneNumber!);
        const port = await portIn(
          refreshed,
          {
            phoneNumber: input.phoneNumber!,
            pin: input.pin!,
            accountNumber: input.accountNumber,
            submissionOwner: claim.idempotency_key,
            attemptReference: `${claim.idempotency_key}:${Number(claim.port_attempt_number || 0)}`,
            allowTerminalRetry: true,
          },
          { userId: actor.id, req },
        );
        if (!port.success) {
          const message = port.message || "The port-in result is uncertain and requires reconciliation.";
          const disposition = String(
            port.data?.submissionDisposition || "uncertain",
          );
          const recovery = portFailureRecovery(disposition);
          const nextStage = recovery.retryCredentials
            ? "port_credentials_required"
            : "port_submitting";
          const pending = {
            success: true,
            status: "pending",
            operation: input.operation,
            reconcileRequired: !recovery.retryCredentials,
            message,
            subscriptionId: subscription.id,
            orderId: order.id,
            line: safeLine(line),
            requiresPortCredentials: recovery.retryCredentials,
            payment: {
              paymentMode: "test",
              settlementStatus: "simulated",
              paymentId: payment.id,
              amount: payment.amount,
              currency: payment.currency,
            },
          };
          await storage.updateOrder(order.id, {
            status: "pending",
            newState: "active",
            notes: String(message).slice(0, 500),
          });
          await client.query(
            `UPDATE activation_idempotency
                SET status='pending',
                    response=$2,
                    carrier_stage=$3,
                    port_attempt_number=port_attempt_number+$4,
                    updated_at=now()
              WHERE idempotency_key=$1`,
            [
              input.idempotencyKey,
              pending,
              nextStage,
              recovery.advanceAttempt ? 1 : 0,
            ],
          );
          claim.carrier_stage = nextStage;
          if (recovery.advanceAttempt) {
            claim.port_attempt_number =
              Number(claim.port_attempt_number || 0) + 1;
          }
          await notifyOutcome(targetId, "pending", input.operation, message);
          return pending;
        }
        portingStatus = String(port.data?.portingStatus || "PORTING_REQUESTED");
        await client.query(
          `UPDATE activation_idempotency
              SET carrier_stage='port_submitted',updated_at=now()
            WHERE idempotency_key=$1`,
          [input.idempotencyKey],
        );
        claim.carrier_stage = "port_submitted";
      }
    }

    const status =
      input.operation === "port_in" ? classifyPortStatus(portingStatus) : "succeeded";
    if (status === "failed") {
      const response = activationResponse({
        status: "pending",
        operation: input.operation,
        message: `The carrier reported that the port attempt failed: ${portingStatus}. Re-enter corrected transfer credentials to try again.`,
        subscription,
        order,
        payment,
        line,
        portingStatus,
        requiresPortCredentials: true,
      });
      order = await storage.updateOrder(order.id, {
        status: "pending",
        notes: `Port-in ${portingStatus}`,
      });
      await client.query(
        `UPDATE activation_idempotency
            SET port_attempt_number=port_attempt_number+1,updated_at=now()
          WHERE idempotency_key=$1`,
        [claim.idempotency_key],
      );
      claim.port_attempt_number = Number(claim.port_attempt_number || 0) + 1;
      await persistPendingClaim(
        client,
        claim,
        response,
        "port_credentials_required",
      );
      await notifyOutcome(
        targetId,
        "pending",
        input.operation,
        response.message,
      );
      return response;
    }
    if (status === "succeeded") {
      await storage.updateOrder(order.id, { newState: "active" });
      order = await storage.completeOrder(order.id);
    } else {
      order = await storage.updateOrder(order.id, {
        status: "pending",
        newState: "active",
        notes: `Port-in ${portingStatus}`,
      });
    }
    const response = activationResponse({
      status,
      operation: input.operation,
      message:
        input.operation === "port_in"
          ? `Port-in submitted. Carrier status: ${portingStatus || "PORTING_REQUESTED"}.`
          : "The line and carrier plan were activated.",
      subscription,
      order,
      line,
      payment,
      portingStatus,
    });
    if (status === "succeeded") {
      await persistSucceededClaim(client, claim, response);
    } else {
      await persistPendingClaim(client, claim, response, "port_submitted");
    }
    await notifyOutcome(targetId, status, input.operation, response.message);
    return response;
  } catch (error: any) {
    const message = String(error?.message || "Activation failed");
    if (executionClaimOwned && claim) {
      const latest = (
        await client.query(
          "SELECT carrier_stage FROM activation_idempotency WHERE idempotency_key=$1",
          [input.idempotencyKey],
        ).catch(() => ({ rows: [] }))
      ).rows[0];
      const carrierStage = String(latest?.carrier_stage || claim.carrier_stage || "");
      const hasDurableArtifacts = Boolean(
        subscription?.id ||
        order?.id ||
        payment?.id ||
        claim.subscription_id ||
        claim.order_id ||
        claim.payment_id,
      );
      const preservedStage = recoveryStageAfterFailure(carrierStage, hasDurableArtifacts);
      if (preservedStage) {
        const uncertaintyMessage =
          ["port_submitting", "port_submitted"].includes(preservedStage)
            ? "The port outcome is uncertain. Carrier reconciliation will continue without resubmitting it."
            : ["line_submitting", "line_reconciling"].includes(preservedStage)
              ? "The line outcome is uncertain. Carrier reconciliation will continue without submitting another line."
              : ["plan_submitting", "plan_attaching"].includes(preservedStage)
                ? "The plan outcome is uncertain. Carrier reconciliation will continue without submitting another plan."
                : "Activation was interrupted after durable progress was recorded. Reconciliation will resume from the same stage.";
        const pending = activationResponse({
          status: "pending",
          operation: input.operation,
          message: uncertaintyMessage,
          subscription,
          order,
          payment,
        });
        if (order?.id) {
          await storage.updateOrder(order.id, {
            status: "pending",
            notes: pending.message,
          }).catch(() => undefined);
        }
        await persistPendingClaim(client, claim, pending, preservedStage).catch(() => undefined);
      } else {
        if (order?.id) {
          await storage.updateOrder(order.id, {
            status: "failed",
            failedAt: new Date(),
            failureReason: message.slice(0, 500),
          }).catch(() => undefined);
          await notifyOutcome(targetId, "failed", input.operation, message);
        }
        await persistFailedClaim(
          client,
          claim,
          { success: false, status: "failed", operation: input.operation, message },
        ).catch(() => undefined);
      }
    }
    throw error;
  } finally {
    if (lockHeld) {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => undefined);
    }
    client.release();
  }
}