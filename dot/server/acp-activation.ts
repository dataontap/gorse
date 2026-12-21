import crypto from "crypto";
import type { Request } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, sessionPool } from "@shared/db";
import {
  acpActivationAudits,
  acpActivationPolicies,
  acpActivationRequests,
  acpApiKeys,
  freeEsimCheckouts,
  plans,
  simProfiles,
  users,
} from "@shared/schema";
import { getOxioConfig, resolveOxioBrandId } from "./oxio-client";
import { createFreeEsimCheckout, getFreeEsimPilotPlan } from "./free-esim-checkout";
import { createOrGetSubscription } from "./subscription-create";
import { provisionOxioLine } from "./oxio-line-provisioning";
import * as storage from "./storage";
import {
  GENERIC_INVITATION,
  orchestrateControlledActivation,
  type OrchestrationDeps,
} from "./acp-activation-orchestrator";

export const ACP_ACTIVATION_PERMISSION = "line:activate";
export const ACP_ACCOUNT_URL = "https://OXIOnetwork.com/me";
export const ACP_ACTIVATION_SUCCESS_MESSAGE =
  "Your line is active. Sign in to Dot at https://gorse.dotmobile.app/me/plans to retrieve your eSIM profile.";
export const ACP_GENERIC_INELIGIBLE = GENERIC_INVITATION;

export type AcpActivationOutcome =
  | "completed"
  | "denied"
  | "throttled"
  | "duplicate"
  | "upstream_failure";

export function normalizeActivationEmail(value: string): string {
  return value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

export function hasExactActivationPermission(permissions: string[]): boolean {
  // Deliberately no wildcard, `read`, or `order` expansion. This permission is
  // dangerous and must be written explicitly onto the individual key.
  return permissions.includes(ACP_ACTIVATION_PERMISSION);
}

function digest(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

async function audit(input: {
  activationRequestId?: string;
  acpApiKeyId: string;
  targetUserId?: string;
  environment: string;
  profileId?: string;
  outcome: AcpActivationOutcome;
  statusCode: number;
  startedAt: number;
}) {
  await db.insert(acpActivationAudits).values({
    activationRequestId: input.activationRequestId,
    acpApiKeyId: input.acpApiKeyId,
    targetUserId: input.targetUserId,
    environment: input.environment,
    profileId: input.profileId,
    outcome: input.outcome,
    statusCode: input.statusCode,
    latencyMs: Math.max(0, Date.now() - input.startedAt),
  }).catch((error) => console.error("[acp-activation] audit write failed:", error));
}

async function finish(
  id: string,
  outcome: Exclude<AcpActivationOutcome, "duplicate">,
  statusCode: number,
  errorCode: string | null,
  startedAt: number,
  extra: { targetUserId?: string; checkoutId?: string; subscriptionId?: number } = {},
) {
  await db.update(acpActivationRequests).set({
    outcome,
    statusCode,
    errorCode,
    latencyMs: Math.max(0, Date.now() - startedAt),
    completedAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  }).where(eq(acpActivationRequests.id, id));
}

export async function getCurrentActivationPolicy() {
  const { environment } = getOxioConfig();
  // neon-http can coerce direct boolean/timestamp columns. Keep authorization
  // decisions on cast-safe SQL projections, never on driver-decoded values.
  const [policy] = await db.select({
    environment: acpActivationPolicies.environment,
    enabled: sql<number>`CASE WHEN ${acpActivationPolicies.enabled} = true THEN 1 ELSE 0 END`,
    organizationId: acpActivationPolicies.organizationId,
    brandId: acpActivationPolicies.brandId,
    allowedProfileIds: acpActivationPolicies.allowedProfileIds,
    perKeyHourlyCap: acpActivationPolicies.perKeyHourlyCap,
    perKeyDailyCap: acpActivationPolicies.perKeyDailyCap,
    productionApprovedAt: sql<string | null>`${acpActivationPolicies.productionApprovedAt}::text`,
  }).from(acpActivationPolicies).where(eq(acpActivationPolicies.environment, environment));
  return { environment, policy };
}

export async function listPolicySafeProfiles(activationCapable: boolean) {
  if (!activationCapable) return null;
  const { environment, policy } = await getCurrentActivationPolicy();
  if (
    policy?.enabled !== 1 ||
    !Array.isArray(policy.allowedProfileIds) ||
    policy.allowedProfileIds.length === 0 ||
    (environment === "production" && !policy.productionApprovedAt)
  ) return [];
  return (await resolveActivationEligiblePlans(policy)).map((item) => item.profileId);
}

/**
 * The sole eligibility resolver for controlled activation profiles. Keep the
 * model-facing profile list and the mutating action on exactly the same
 * predicate so the former can never advertise a profile the latter rejects.
 */
export async function resolveActivationEligiblePlans(policy: any): Promise<Array<{
  profileId: string;
  plan: Awaited<ReturnType<typeof getFreeEsimPilotPlan>>;
}>> {
  if (!Array.isArray(policy?.allowedProfileIds) || policy.allowedProfileIds.length === 0) return [];
  let allowedServiceProfiles: Set<string> | undefined;
  if (policy.brandId) {
    if (!policy.organizationId) return [];
    // Do not pass the policy value as an override: overrides intentionally
    // echo their input. Compare the active environment's configured brand.
    const configuredBrand = await resolveOxioBrandId();
    if (!configuredBrand.brandId || configuredBrand.brandId !== policy.brandId) return [];
    const { getProfileIdsAllowedByBrandContracts } = await import("./storage");
    allowedServiceProfiles = new Set(await getProfileIdsAllowedByBrandContracts(policy.brandId));
  }
  const rows = await db.select({
    profileId: plans.simProfileId,
    planId: plans.id,
    serviceProfileId: plans.serviceProfileId,
  }).from(plans)
    .innerJoin(simProfiles, eq(plans.simProfileId, simProfiles.id))
    .where(and(
      eq(plans.status, "active"),
      eq(simProfiles.isActive, true),
      sql`${plans.simProfileId} = ANY(${policy.allowedProfileIds}::varchar[])`,
    ));
  const byProfile = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.profileId) continue;
    byProfile.set(row.profileId, [...(byProfile.get(row.profileId) || []), row]);
  }
  const resolved: Array<{ profileId: string; plan: Awaited<ReturnType<typeof getFreeEsimPilotPlan>> }> = [];
  for (const profileId of policy.allowedProfileIds) {
    const candidates = byProfile.get(profileId) || [];
    if (candidates.length !== 1) continue;
    const candidate = candidates[0];
    if (allowedServiceProfiles && !allowedServiceProfiles.has(candidate.serviceProfileId)) continue;
    try {
      const plan = await getFreeEsimPilotPlan(candidate.planId);
      if (Number.isFinite(Number(plan.price)) && Number(plan.price) === 0) {
        resolved.push({ profileId, plan });
      }
    } catch {
      // A non-pilot/missing plan is simply not safe to advertise.
    }
  }
  return resolved;
}

export async function activateForAcp(input: {
  acpApiKeyId: string;
  actorUserId: string;
  permissions: string[];
  requestKey: string;
  email: string;
  profileId: string;
  countryCode: string;
  preferredAreaCode?: string;
  req?: Request;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  // The request record, cap claim, and non-idempotent carrier work must be
  // serialized across app instances. The session lock is deliberately held
  // while Drizzle uses HTTP connections: advisory locks are global to
  // Postgres, not tied to the query connection doing the work.
  // neon's overloaded Pool.connect typing selects the callback overload under
  // ReturnType; keep this local session client structural rather than `void`.
  let client: { query: (text: string, values?: unknown[]) => Promise<unknown>; release: () => void } | undefined;
  try {
    client = await sessionPool.connect() as unknown as typeof client;
    await client!.query("SELECT pg_advisory_lock($1, hashtext($2))", [789, input.acpApiKeyId]);
  } catch (error) {
    client?.release();
    console.error("[acp-activation] key claim lock unavailable:", error);
    return { status: 503, body: { success: false, error: "activation_unavailable", message: "Activation is temporarily unavailable." } };
  }
  try {
    return await activateForAcpLocked(input);
  } finally {
    await client!.query("SELECT pg_advisory_unlock($1, hashtext($2))", [789, input.acpApiKeyId]).catch(() => undefined);
    client!.release();
  }
}

async function activateForAcpLocked(input: {
  acpApiKeyId: string; actorUserId: string; permissions: string[]; requestKey: string;
  email: string; profileId: string; countryCode: string; preferredAreaCode?: string; req?: Request;
}) {
  const startedAt = Date.now();
  const { environment } = getOxioConfig();
  const payloadHash = digest(JSON.stringify({
    email: normalizeActivationEmail(input.email), profileId: input.profileId,
    countryCode: input.countryCode.toUpperCase(), preferredAreaCode: input.preferredAreaCode || null,
  }));
  let policyRow: any;
  let targetUserId: string | undefined;
  const deps: OrchestrationDeps = {
    claim: async (orchestrationInput) => {
      try {
        const rows = await db.insert(acpActivationRequests).values({
          acpApiKeyId: input.acpApiKeyId, requestKey: input.requestKey,
          requestHash: orchestrationInput.payloadHash, environment, profileId: input.profileId,
        }).returning({ id: acpActivationRequests.id });
        const row = rows[0] ?? await db.query.acpActivationRequests.findFirst({
          where: (t, { and: a, eq: e }) => a(e(t.acpApiKeyId, input.acpApiKeyId), e(t.requestKey, input.requestKey)),
        });
        if (!row) throw new Error("Activation claim could not be loaded");
        return { kind: "new", id: row.id };
      } catch (error: any) {
        if (error?.code !== "23505") throw error;
        const prior = await db.query.acpActivationRequests.findFirst({
          where: (t, { and: a, eq: e }) => a(e(t.acpApiKeyId, input.acpApiKeyId), e(t.requestKey, input.requestKey)),
        });
        if (!prior || prior.requestHash !== orchestrationInput.payloadHash) return { kind: "conflict" };
        if (prior.outcome === "completed") return { kind: "completed" };
        if (prior.outcome === "processing") return { kind: "processing" };
        return { kind: "prior_failure", status: prior.statusCode || 409 };
      }
    },
    policy: async () => {
      const loaded = await getCurrentActivationPolicy(); policyRow = loaded.policy;
      return { allowed: policyRow?.enabled === 1 && (environment !== "production" || !!policyRow.productionApprovedAt) };
    },
    capAllowed: async () => {
      const [counts] = await db.select({
        hourly: sql<number>`count(*) FILTER (WHERE ${acpActivationRequests.createdAt} >= now() - interval '1 hour')::int`,
        daily: sql<number>`count(*) FILTER (WHERE ${acpActivationRequests.createdAt} >= now() - interval '1 day')::int`,
      }).from(acpActivationRequests).where(eq(acpActivationRequests.acpApiKeyId, input.acpApiKeyId));
      return policyRow.perKeyHourlyCap > 0 && policyRow.perKeyDailyCap > 0 &&
        (counts?.hourly || 0) <= policyRow.perKeyHourlyCap && (counts?.daily || 0) <= policyRow.perKeyDailyCap;
    },
    subscriber: async (email) => {
      const matches = await db.select({
        id: users.id, organizationId: users.organizationId, oxioSyncStatus: users.oxioSyncStatus,
        oxioEndUserId: users.oxioEndUserId, oxioLastSyncEnv: users.oxioLastSyncEnv,
        enabled: sql<number>`CASE WHEN ${users.enabled} = true THEN 1 ELSE 0 END`,
      }).from(users).where(sql`lower(btrim(${users.email})) = ${normalizeActivationEmail(email)}`).limit(2);
      const target = matches.length === 1 ? matches[0] : undefined;
      const eligible = target && target.enabled === 1 && target.oxioSyncStatus === "linked" &&
        !!target.oxioEndUserId && target.oxioLastSyncEnv === getOxioConfig().baseUrl &&
        (!policyRow.organizationId || target.organizationId === policyRow.organizationId);
      if (!eligible) return { eligible: false };
      targetUserId = target.id;
      await db.update(acpActivationRequests).set({ targetUserId, updatedAt: new Date() })
        .where(and(eq(acpActivationRequests.acpApiKeyId, input.acpApiKeyId), eq(acpActivationRequests.requestKey, input.requestKey)));
      return { eligible: true, userId: target.id };
    },
    eligibleProfile: async (profileId) => {
      const selected = (await resolveActivationEligiblePlans(policyRow)).find((item) => item.profileId === profileId);
      return selected ? { eligible: true, plan: selected.plan } : { eligible: false };
    },
    checkout: async (userId, rawPlan, requestId) => {
      const plan = rawPlan as Awaited<ReturnType<typeof getFreeEsimPilotPlan>>;
      const result = await createFreeEsimCheckout({
        userId, idempotencyKey: `acp:${input.acpApiKeyId}:${requestId}`, planId: plan.id,
        countryCode: input.countryCode, preferredAreaCode: input.preferredAreaCode,
      });
      await db.update(freeEsimCheckouts).set({ status: "subscription_creating", confirmedAt: new Date(), updatedAt: new Date() })
        .where(eq(freeEsimCheckouts.id, result.checkout.id));
      return result;
    },
    subscription: async (userId, rawPlan, rawCheckout) => {
      const plan = rawPlan as Awaited<ReturnType<typeof getFreeEsimPilotPlan>>;
      const checkout = rawCheckout as Awaited<ReturnType<typeof createFreeEsimCheckout>>;
      const result = await createOrGetSubscription(userId, plan.id, "acp", "acp_chatgpt_activation", input.actorUserId);
      await db.update(freeEsimCheckouts).set({ status: "line_provisioning", subscriptionId: result.subscription.id, updatedAt: new Date() })
        .where(eq(freeEsimCheckouts.id, checkout.checkout.id));
      return result;
    },
    provision: async (userId, _checkout, rawSubscription) => {
      const subscription = rawSubscription as Awaited<ReturnType<typeof createOrGetSubscription>>;
      const result = await provisionOxioLine({
        userId, countryCode: input.countryCode, preferredAreaCode: input.preferredAreaCode,
        brandId: policyRow.brandId || undefined, subscriptionId: subscription.subscription.id,
        actor: { actorUserId: input.actorUserId, req: input.req },
      });
      if (!result.ok) return { ok: false };
      const { getConfirmedSubscriptionFulfillment } = await import("./subscription-create");
      const current = await storage.getUserSubscription(subscription.subscription.id);
      const fulfillment = await getConfirmedSubscriptionFulfillment(userId, subscription.subscription.id);
      return {
        ok: true,
        pending: !fulfillment || current?.status !== "active",
      };
    },
    finalize: async (requestId, outcome, status, context: any) => {
      const checkoutId = context?.checkout?.checkout?.id;
      const subscriptionId = context?.subscription?.subscription?.id;
      if (checkoutId) await db.update(freeEsimCheckouts).set(outcome === "completed"
        ? { status: "completed", completedAt: new Date(), updatedAt: new Date() }
        : { status: "failed", failureCode: "upstream_failure", failureMessage: "Line activation failed", updatedAt: new Date() })
        .where(eq(freeEsimCheckouts.id, checkoutId));
      await finish(requestId, outcome, status, outcome === "completed" ? null : outcome, startedAt,
        { ...(targetUserId ? { targetUserId } : {}), ...(checkoutId ? { checkoutId } : {}), ...(subscriptionId ? { subscriptionId } : {}) });
    },
    audit: async (outcome, status, requestId) => audit({
      activationRequestId: requestId, acpApiKeyId: input.acpApiKeyId, targetUserId,
      environment, profileId: input.profileId, outcome, statusCode: status, startedAt,
    }),
  };
  return orchestrateControlledActivation({
    permissions: input.permissions, requestKey: input.requestKey, payloadHash,
    email: input.email, profileId: input.profileId,
  }, deps);
}

export async function listActivationAudits(limit: number, outcome?: AcpActivationOutcome) {
  return db.select({
    keyPrefix: acpApiKeys.keyPrefix,
    environment: acpActivationAudits.environment,
    outcome: acpActivationAudits.outcome,
    statusCode: acpActivationAudits.statusCode,
    latencyMs: acpActivationAudits.latencyMs,
    createdAt: sql<string | null>`${acpActivationAudits.createdAt}::text`,
  }).from(acpActivationAudits)
    .leftJoin(acpApiKeys, eq(acpActivationAudits.acpApiKeyId, acpApiKeys.id))
    .where(outcome ? eq(acpActivationAudits.outcome, outcome) : sql`true`)
    .orderBy(desc(acpActivationAudits.createdAt)).limit(limit);
}