import { Router } from "express";
import crypto from "crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@shared/db";
import {
  acpActivationAudits,
  acpActivationPolicies,
  acpActivationApprovalChallenges,
  acpApiKeys,
  acpInvitationPolicies,
  acpInvitationRequests,
  plans,
  simProfiles,
} from "@shared/schema";
import { listActivationAudits } from "./acp-activation";
import { listInvitationAudits } from "./acp-invitation";
import { logConfigActivity } from "./middleware/activity-logger";
import { getProfileIdsAllowedByBrandContracts } from "./storage";
import { getEffectiveRole } from "./middleware/auth";
import {
  activationPolicySchema as policySchema,
  isExactApprovedProductionPolicy,
  parseActivationPolicy,
  productionApprovalRequestSchema,
  productionPolicyHash as policyHash,
  commitProductionApproval,
  commitProductionPolicyMutation,
  type ActivationPolicyInput as PolicyValue,
} from "./acp-production-approval";
import { internalTestCommerceService } from "./internal-test-mcp-service";
import {
  resolveSimulatedFreeEsimProgress,
  validateFreeEsimCheckoutTransition,
} from "./free-esim-checkout";
import { runAcpTransactionPreview } from "./acp-transaction-preview";

const router = Router();

const nullableInvitationScopeId = z.preprocess(
  value => typeof value === "string" && value.trim() === "" ? null : value,
  z.string().trim().min(1).nullable().optional(),
);

const invitationPolicySchema = z.object({
  enabled: z.boolean(),
  organizationId: nullableInvitationScopeId,
  brandId: nullableInvitationScopeId,
  expiresInHours: z.number().int().min(1).max(720),
  perKeyHourlyCap: z.number().int().min(0).max(10000),
  perKeyDailyCap: z.number().int().min(0).max(100000),
}).strict();

router.get("/invitation-policy", async (_req, res) => {
  const rows = await db.select({
    environment: acpInvitationPolicies.environment,
    enabled: sql<number>`CASE WHEN ${acpInvitationPolicies.enabled}=true THEN 1 ELSE 0 END`,
    organizationId: acpInvitationPolicies.organizationId,
    brandId: acpInvitationPolicies.brandId,
    expiresInHours: acpInvitationPolicies.expiresInHours,
    perKeyHourlyCap: acpInvitationPolicies.perKeyHourlyCap,
    perKeyDailyCap: acpInvitationPolicies.perKeyDailyCap,
    updatedAt: sql<string>`${acpInvitationPolicies.updatedAt}::text`,
  }).from(acpInvitationPolicies).orderBy(acpInvitationPolicies.environment);
  res.set("Cache-Control", "no-store, private");
  res.json({ policies: rows.map(row => ({ ...row, enabled: row.enabled === 1 })) });
});

router.post("/preview", async (req, res) => {
  if (getEffectiveRole(req) !== "owner") {
    return res.status(403).json({ error: "Owner access required" });
  }
  const body = z.object({ keyId: z.string().trim().min(1) }).strict().safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Select an ACP API key to preview" });

  const [key] = await db.select({
    keyPrefix: acpApiKeys.keyPrefix,
    isActive: sql<number>`CASE WHEN ${acpApiKeys.isActive}=true THEN 1 ELSE 0 END`,
    permissions: acpApiKeys.permissions,
  }).from(acpApiKeys).where(eq(acpApiKeys.id, body.data.keyId));

  const permissions = Array.isArray(key?.permissions) ? key.permissions as string[] : [];
  const principal = {
    authType: "internal_bearer" as const,
    subject: "internal-test-mcp" as const,
    userId: (req.user as { id: string }).id,
  };
  const result = await runAcpTransactionPreview(
    key ? { keyPrefix: key.keyPrefix, isActive: key.isActive === 1, permissions } : null,
    {
      discoverProducts: () => internalTestCommerceService.searchEsimPlans({}, principal),
      getPaymentQuote: planId => internalTestCommerceService.getCheckoutQuote({ planId, quantity: 1 }, principal),
      validateCheckoutTransition: validateFreeEsimCheckoutTransition,
      progressConnectivity: resolveSimulatedFreeEsimProgress,
    },
  );
  await logConfigActivity(
    (req.user as { id: string }).id,
    "update",
    "acp_transaction_preview",
    "safe-preview",
    "ACP safe transaction preview",
    req,
    { overall: result.overall, keyPrefix: key?.keyPrefix ?? null, steps: result.steps.map(step => ({ id: step.id, status: step.status })) },
  );
  res.set("Cache-Control", "no-store, private");
  res.json(result);
});

router.put("/invitation-policy/:environment", async (req, res) => {
  const environment = String(req.params.environment);
  if (environment !== "staging" && environment !== "production") {
    return res.status(400).json({ error: "Environment must be staging or production" });
  }
  const parsed = invitationPolicySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid invitation policy" });
  const value = parsed.data;
  if (value.enabled && (!value.perKeyHourlyCap || !value.perKeyDailyCap)) {
    return res.status(400).json({ error: "Enabled policies require positive hourly and daily caps" });
  }
  if (value.perKeyDailyCap && value.perKeyHourlyCap > value.perKeyDailyCap) {
    return res.status(400).json({ error: "Hourly cap cannot exceed daily cap" });
  }
  if (value.brandId && !value.organizationId) {
    return res.status(400).json({ error: "A brand-scoped policy requires an organization" });
  }
  if (value.organizationId) {
    const org = await db.query.organizations.findFirst({ where: (t, { eq: e }) => e(t.id, value.organizationId!) });
    if (!org || org.status !== "active") return res.status(400).json({ error: "Organization is not active" });
  }
  if (value.brandId) {
    const brand = await db.query.brands.findFirst({ where: (t, { eq: e }) => e(t.id, value.brandId!) });
    if (!brand || brand.status !== "active" || brand.organizationId !== value.organizationId) {
      return res.status(400).json({ error: "Brand is not active in the selected organization" });
    }
  }
  const actorId = (req.user as { id: string }).id;
  // neon-http can coerce parameterized nullable varchar values to empty
  // strings. Store true NULL for unscoped policies.
  const organizationId = sql<string | null>`NULLIF(${value.organizationId ?? ""}, '')`;
  const brandId = sql<string | null>`NULLIF(${value.brandId ?? ""}, '')`;
  await db.insert(acpInvitationPolicies).values({
    environment,
    enabled: value.enabled,
    organizationId,
    brandId,
    expiresInHours: value.expiresInHours,
    perKeyHourlyCap: value.perKeyHourlyCap,
    perKeyDailyCap: value.perKeyDailyCap,
    updatedBy: actorId,
  }).onConflictDoUpdate({
    target: acpInvitationPolicies.environment,
    set: {
      enabled: value.enabled,
      organizationId,
      brandId,
      expiresInHours: value.expiresInHours,
      perKeyHourlyCap: value.perKeyHourlyCap,
      perKeyDailyCap: value.perKeyDailyCap,
      updatedBy: actorId,
      updatedAt: new Date(),
    },
  });
  await logConfigActivity(
    actorId, "update", "acp_invitation_policy", environment,
    "ACP invitation policy", req, {
      enabled: value.enabled,
      environment,
      organizationScoped: Boolean(value.organizationId),
      brandScoped: Boolean(value.brandId),
      expiresInHours: value.expiresInHours,
      hourlyCap: value.perKeyHourlyCap,
      dailyCap: value.perKeyDailyCap,
    },
  );
  res.json({ success: true });
});

router.get("/invitation-audits", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const allowed = ["accepted", "reused", "denied", "throttled"];
  const outcome = allowed.includes(String(req.query.outcome)) ? String(req.query.outcome) : undefined;
  res.set("Cache-Control", "no-store, private");
  res.json({ items: await listInvitationAudits(limit, outcome) });
});

router.get("/invitation-stats", async (_req, res) => {
  const rows = await db.select({
    outcome: acpInvitationRequests.outcome,
    count: sql<number>`count(*)::int`,
    averageLatencyMs: sql<number>`coalesce(avg(${acpInvitationRequests.latencyMs}), 0)::int`,
  }).from(acpInvitationRequests).groupBy(acpInvitationRequests.outcome);
  res.set("Cache-Control", "no-store, private");
  res.json({ outcomes: rows });
});

async function validatePolicy(value: PolicyValue): Promise<string | null> {
  if (value.enabled && (value.perKeyHourlyCap <= 0 || value.perKeyDailyCap <= 0 || value.allowedProfileIds.length === 0)) {
    return "Enabled policies require allowed profiles and positive hourly/day caps";
  }
  if (value.organizationId) {
    const org = await db.query.organizations.findFirst({ where: (t, { eq: e }) => e(t.id, value.organizationId!) });
    if (!org || org.status !== "active") return "Organization is not active";
  }
  if (value.brandId) {
    if (!value.organizationId) return "A brand-scoped policy requires an organization";
    const brand = await db.query.brands.findFirst({ where: (t, { eq: e }) => e(t.id, value.brandId!) });
    if (!brand || brand.status !== "active" || brand.organizationId !== value.organizationId) return "Brand is not active in the selected organization";
  }
  if (value.allowedProfileIds.length) {
    const ids = [...new Set(value.allowedProfileIds)];
    const valid = await db.select({ id: simProfiles.id }).from(simProfiles)
      .where(and(eq(simProfiles.isActive, true), sql`${simProfiles.id} = ANY(${ids}::varchar[])`));
    if (valid.length !== ids.length) return "Every allowed profile must exist and be active";
    const candidates = await db.select({ simProfileId: plans.simProfileId, price: plans.price }).from(plans)
      .where(and(eq(plans.status, "active"), sql`${plans.simProfileId} = ANY(${ids}::varchar[])`));
    if (ids.some(id => {
      const profilePlans = candidates.filter(p => p.simProfileId === id);
      return profilePlans.length !== 1 || Number(profilePlans[0].price) !== 0;
    })) return "Every allowed profile must have exactly one active free plan";
    if (value.brandId) {
      const allowed = new Set(await getProfileIdsAllowedByBrandContracts(value.brandId));
      const contracts = await db.select({ simProfileId: plans.simProfileId, serviceProfileId: plans.serviceProfileId }).from(plans)
        .where(and(eq(plans.status, "active"), sql`${plans.simProfileId} = ANY(${ids}::varchar[])`));
      if (ids.some(id => !contracts.some(p => p.simProfileId === id && !!p.serviceProfileId && allowed.has(p.serviceProfileId)))) return "Every brand-scoped profile must be authorized by the brand's active contracts";
    }
  }
  return null;
}

function safePolicySelection() {
  return {
    environment: acpActivationPolicies.environment,
    enabled: sql<number>`CASE WHEN ${acpActivationPolicies.enabled} = true THEN 1 ELSE 0 END`,
    organizationId: acpActivationPolicies.organizationId,
    brandId: acpActivationPolicies.brandId,
    allowedProfileIds: acpActivationPolicies.allowedProfileIds,
    perKeyHourlyCap: acpActivationPolicies.perKeyHourlyCap,
    perKeyDailyCap: acpActivationPolicies.perKeyDailyCap,
    productionApprovedAt: sql<string | null>`${acpActivationPolicies.productionApprovedAt}::text`,
    productionApprovedBy: acpActivationPolicies.productionApprovedBy,
    updatedBy: acpActivationPolicies.updatedBy,
    updatedAt: sql<string | null>`${acpActivationPolicies.updatedAt}::text`,
  };
}

function policyDto(row: any) {
  return {
    ...row,
    enabled: row.enabled === 1,
    productionApproved: Boolean(row.productionApprovedAt),
  };
}

router.get("/policy", async (_req, res) => {
  const policies = await db.select(safePolicySelection()).from(acpActivationPolicies)
    .orderBy(acpActivationPolicies.environment);
  res.set("Cache-Control", "no-store, private");
  res.json({ policies: policies.map(policyDto) });
});

router.put("/policy/:environment", async (req, res) => {
  const environment = String(req.params.environment);
  if (environment !== "staging" && environment !== "production") {
    return res.status(400).json({ error: "Environment must be staging or production" });
  }
  const parsed = parseActivationPolicy(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid activation policy" });
  const value = parsed.data;
  const actorId = (req.user as { id: string }).id;
  // A production kill switch must not be blocked by stale/invalid allowlist
  // metadata. It always clears the prior approval stamp.
  if (environment === "production" && !value.enabled) {
    await db.transaction(async tx => {
      await tx.insert(acpActivationPolicies).values({ environment, enabled: false }).onConflictDoNothing({ target: acpActivationPolicies.environment });
      await commitProductionPolicyMutation({
        withLockedPolicy: async work => {
          const result: any = await tx.execute(sql`SELECT revision FROM acp_activation_policies WHERE environment = 'production' FOR UPDATE`);
          return work(Number((result.rows?.[0] ?? result[0]).revision));
        },
      }, async nextRevision => {
        await tx.update(acpActivationPolicies).set({
        enabled: false, organizationId: value.organizationId || null, brandId: value.brandId || null,
        allowedProfileIds: [...new Set(value.allowedProfileIds)].sort(), perKeyHourlyCap: value.perKeyHourlyCap,
        perKeyDailyCap: value.perKeyDailyCap, productionApprovedAt: null, productionApprovedBy: null,
          updatedBy: actorId, updatedAt: new Date(), revision: nextRevision,
        }).where(eq(acpActivationPolicies.environment, "production"));
      });
    });
    const [policy] = await db.select(safePolicySelection()).from(acpActivationPolicies).where(eq(acpActivationPolicies.environment, environment));
    await logConfigActivity(actorId, "update", "acp_activation_policy", environment, "ACP production activation kill switch", req, { environment, enabled: false });
    return res.json({ policy: policy ? policyDto(policy) : null });
  }
  const validationError = await validatePolicy(value);
  if (validationError) return res.status(400).json({ error: validationError });
  let productionApprovedAt: Date | null = null;
  let productionApprovedBy: string | null = null;
  if (environment === "production" && value.enabled) {
    const [existing] = await db.select(safePolicySelection()).from(acpActivationPolicies)
      .where(eq(acpActivationPolicies.environment, "production"));
    const exactApproved = isExactApprovedProductionPolicy(value, existing ? {
        enabled: existing.enabled === 1, organizationId: existing.organizationId, brandId: existing.brandId,
        allowedProfileIds: existing.allowedProfileIds || [], perKeyHourlyCap: existing.perKeyHourlyCap, perKeyDailyCap: existing.perKeyDailyCap,
        productionApprovedAt: existing.productionApprovedAt,
      } : null);
    if (!existing?.productionApprovedAt || !exactApproved) return res.status(409).json({ error: "approval_required", message: "Use the production approval challenge flow." });
    productionApprovedAt = new Date(existing.productionApprovedAt);
    productionApprovedBy = existing.productionApprovedBy;
  }
  if (value.organizationId) {
    const org = await db.query.organizations.findFirst({ where: (t, { eq: e }) => e(t.id, value.organizationId!) });
    if (!org || org.status !== "active") return res.status(400).json({ error: "Organization is not active" });
  }
  if (value.brandId) {
    if (!value.organizationId) {
      return res.status(400).json({ error: "A brand-scoped policy requires an organization" });
    }
    const brand = await db.query.brands.findFirst({ where: (t, { eq: e }) => e(t.id, value.brandId!) });
    if (!brand || brand.status !== "active" || (value.organizationId && brand.organizationId !== value.organizationId)) {
      return res.status(400).json({ error: "Brand is not active in the selected organization" });
    }
  }
  if (value.allowedProfileIds.length) {
    const valid = await db.select({ id: simProfiles.id }).from(simProfiles)
      .where(and(eq(simProfiles.isActive, true), sql`${simProfiles.id} = ANY(${value.allowedProfileIds}::varchar[])`));
    if (valid.length !== new Set(value.allowedProfileIds).size) {
      return res.status(400).json({ error: "Every allowed profile must exist and be active" });
    }
    if (value.brandId) {
      const allowedServiceProfiles = new Set(await getProfileIdsAllowedByBrandContracts(value.brandId));
      // A policy profile is a SIM profile. It is eligible for a brand only
      // where exactly one of its active catalog plans maps to a service
      // profile granted by that brand's wholesale contracts.
      const candidatePlans = await db.select({
        simProfileId: plans.simProfileId,
        serviceProfileId: plans.serviceProfileId,
      }).from(plans)
        .where(and(
          eq(plans.status, "active"),
          sql`${plans.simProfileId} = ANY(${value.allowedProfileIds}::varchar[])`,
        ));
      const authorizedProfiles = new Set(candidatePlans
        .filter((plan) => plan.simProfileId && plan.serviceProfileId && allowedServiceProfiles.has(plan.serviceProfileId))
        .map((plan) => plan.simProfileId!));
      if (authorizedProfiles.size !== new Set(value.allowedProfileIds).size) {
        return res.status(400).json({ error: "Every brand-scoped profile must be authorized by the brand's active contracts" });
      }
    }
  }
  const policyValues = {
    environment,
    enabled: value.enabled,
    organizationId: value.organizationId || null,
    brandId: value.brandId || null,
    allowedProfileIds: [...new Set(value.allowedProfileIds)],
    perKeyHourlyCap: value.perKeyHourlyCap,
    perKeyDailyCap: value.perKeyDailyCap,
    productionApprovedAt,
    productionApprovedBy,
    updatedBy: actorId,
    updatedAt: new Date(),
  };
  if (environment === "production") {
    let committed = false;
    await db.transaction(async tx => {
      const result: any = await tx.execute(sql`SELECT *, production_approved_at::text AS approved_at FROM acp_activation_policies WHERE environment = 'production' FOR UPDATE`);
      const row = result.rows?.[0] ?? result[0];
      if (!isExactApprovedProductionPolicy(value, {
        enabled: row.enabled, organizationId: row.organization_id, brandId: row.brand_id,
        allowedProfileIds: row.allowed_profile_ids, perKeyHourlyCap: row.per_key_hourly_cap,
        perKeyDailyCap: row.per_key_daily_cap, productionApprovedAt: row.approved_at,
      })) return;
      await tx.update(acpActivationPolicies).set({ ...policyValues, revision: Number(row.revision) + 1 })
        .where(eq(acpActivationPolicies.environment, "production"));
      committed = true;
    });
    if (!committed) return res.status(409).json({ error: "approval_required", message: "Use the production approval challenge flow." });
  } else await db.insert(acpActivationPolicies).values(policyValues).onConflictDoUpdate({
    target: acpActivationPolicies.environment,
    set: {
      enabled: value.enabled,
      organizationId: value.organizationId || null,
      brandId: value.brandId || null,
      allowedProfileIds: [...new Set(value.allowedProfileIds)],
      perKeyHourlyCap: value.perKeyHourlyCap,
      perKeyDailyCap: value.perKeyDailyCap,
      productionApprovedAt,
       productionApprovedBy,
      updatedBy: actorId,
      updatedAt: new Date(),
    },
  });
  const [policy] = await db.select(safePolicySelection()).from(acpActivationPolicies)
    .where(eq(acpActivationPolicies.environment, environment));
  await logConfigActivity(
    actorId, "update", "acp_activation_policy", environment, "ACP controlled activation policy", req,
    {
      environment,
      enabled: value.enabled,
      organizationScoped: Boolean(value.organizationId),
      brandScoped: Boolean(value.brandId),
      allowedProfileCount: new Set(value.allowedProfileIds).size,
      hourlyCap: value.perKeyHourlyCap,
      dailyCap: value.perKeyDailyCap,
      productionApproved: Boolean(productionApprovedAt),
    },
  );
  res.json({ policy: policy ? policyDto(policy) : null });
});

router.post("/policy/production/challenge", async (req, res) => {
  const parsed = parseActivationPolicy(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid activation policy" });
  const value = parsed.data;
  if (!value.enabled) return res.status(400).json({ error: "Production approval is only required for enabled policies" });
  const validationError = await validatePolicy(value);
  if (validationError) return res.status(400).json({ error: validationError });
  const actorUserId = (req.user as { id: string }).id;
  const id = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  await db.transaction(async tx => {
    await tx.insert(acpActivationPolicies).values({ environment: "production", enabled: false })
      .onConflictDoNothing({ target: acpActivationPolicies.environment });
    const result: any = await tx.execute(sql`SELECT revision FROM acp_activation_policies WHERE environment = 'production' FOR UPDATE`);
    const revision = Number((result.rows?.[0] ?? result[0]).revision);
    await tx.insert(acpActivationApprovalChallenges).values({ id, actorUserId, policyHash: policyHash(value), policyRevision: revision, expiresAt });
  });
  await logConfigActivity(actorUserId, "create", "acp_activation_production_challenge", id, "ACP production approval challenge", req, { expiresAt: expiresAt.toISOString() });
  res.set("Cache-Control", "no-store, private");
  res.status(201).json({ challengeId: id, expiresAt: expiresAt.toISOString() });
});

router.post("/policy/production/approve", async (req, res) => {
  const body = productionApprovalRequestSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Invalid approval request" });
  const value = body.data.policy;
  if (!value.enabled) return res.status(400).json({ error: "Production approval requires an enabled policy" });
  const validationError = await validatePolicy(value);
  if (validationError) return res.status(400).json({ error: validationError });
  const actorId = (req.user as { id: string }).id;
  const approved = await commitProductionApproval({
    withLockedState: (challengeId, work) => db.transaction(async tx => {
      const challengeResult: any = await tx.execute(sql`SELECT id, actor_user_id, policy_hash, policy_revision, expires_at, consumed_at FROM acp_activation_approval_challenges WHERE id = ${challengeId} FOR UPDATE`);
      const policyResult: any = await tx.execute(sql`SELECT revision FROM acp_activation_policies WHERE environment = 'production' FOR UPDATE`);
      const row = challengeResult.rows?.[0] ?? challengeResult[0];
      const lockedPolicy = policyResult.rows?.[0] ?? policyResult[0];
      return work({
        challenge: row ? { actorUserId: row.actor_user_id, policyHash: row.policy_hash, policyRevision: Number(row.policy_revision), expiresAt: row.expires_at, consumedAt: row.consumed_at } : null,
        policyRevision: Number(lockedPolicy.revision),
        consumeAndWrite: async nextRevision => {
          await tx.update(acpActivationApprovalChallenges).set({ consumedAt: new Date() }).where(eq(acpActivationApprovalChallenges.id, challengeId));
          await tx.update(acpActivationPolicies).set({
            enabled: true, organizationId: value.organizationId || null, brandId: value.brandId || null,
            allowedProfileIds: [...new Set(value.allowedProfileIds)].sort(), perKeyHourlyCap: value.perKeyHourlyCap, perKeyDailyCap: value.perKeyDailyCap,
            productionApprovedAt: new Date(), productionApprovedBy: actorId, updatedBy: actorId, updatedAt: new Date(), revision: nextRevision,
          }).where(eq(acpActivationPolicies.environment, "production"));
        },
      });
    }),
  }, { challengeId: body.data.challengeId, actorUserId: actorId, policy: value });
  if (!approved) return res.status(409).json({ error: "approval_invalid", message: "Challenge is invalid, expired, used, or does not match this policy." });
  const [policy] = await db.select(safePolicySelection()).from(acpActivationPolicies).where(eq(acpActivationPolicies.environment, "production"));
  await logConfigActivity(actorId, "update", "acp_activation_production_policy", "production", "ACP production activation policy", req, { enabled: true, allowedProfileCount: new Set(value.allowedProfileIds).size });
  res.json({ policy: policy ? policyDto(policy) : null });
});

const permissionSchema = z.object({
  permissions: z.array(z.enum([
    "profile:read",
    "order:list",
    "order:status",
    "order:esim",
    "order:physical",
    "line:activate",
    "invite:create",
    // Reserved exact grants for the private OAuth MCP only. ACP REST does not
    // expose delivery/status operations.
    "esim:deliver",
    "esim:status",
  ])).max(20),
}).strict();

router.patch("/keys/:keyId/permissions", async (req, res) => {
  const parsed = permissionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid permission set" });
  const permissions = [...new Set(parsed.data.permissions)];
  const [key] = await db.select({ id: acpApiKeys.id, name: acpApiKeys.name, keyPrefix: acpApiKeys.keyPrefix })
    .from(acpApiKeys).where(eq(acpApiKeys.id, req.params.keyId));
  if (!key) return res.status(404).json({ error: "ACP key not found" });
  await db.update(acpApiKeys).set({ permissions, updatedAt: new Date() })
    .where(eq(acpApiKeys.id, key.id));
  const actorId = (req.user as { id: string }).id;
  await logConfigActivity(
    actorId, "update", "acp_key_permissions", key.id, key.keyPrefix, req,
    {
      permissionCount: permissions.length,
      activationGranted: permissions.includes("line:activate"),
      invitationGranted: permissions.includes("invite:create"),
    },
  );
  res.json({ keyPrefix: key.keyPrefix, permissions });
});

router.get("/audits", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const allowed = ["completed", "denied", "throttled", "duplicate", "upstream_failure"];
  const outcome = allowed.includes(String(req.query.outcome)) ? String(req.query.outcome) as any : undefined;
  res.set("Cache-Control", "no-store, private");
  res.json({ items: await listActivationAudits(limit, outcome) });
});

router.get("/stats", async (_req, res) => {
  const rows = await db.select({
    outcome: acpActivationAudits.outcome,
    count: sql<number>`count(*)::int`,
    averageLatencyMs: sql<number>`coalesce(avg(${acpActivationAudits.latencyMs}), 0)::int`,
  }).from(acpActivationAudits).groupBy(acpActivationAudits.outcome);
  res.set("Cache-Control", "no-store, private");
  res.json({ outcomes: rows });
});

router.get("/attribution", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const rows = await db.select({
    keyPrefix: acpApiKeys.keyPrefix,
    environment: acpActivationAudits.environment,
    outcome: acpActivationAudits.outcome,
    statusCode: acpActivationAudits.statusCode,
    latencyMs: acpActivationAudits.latencyMs,
    createdAt: sql<string | null>`${acpActivationAudits.createdAt}::text`,
  }).from(acpActivationAudits)
    .leftJoin(acpApiKeys, eq(acpActivationAudits.acpApiKeyId, acpApiKeys.id))
    .orderBy(desc(acpActivationAudits.createdAt)).limit(limit);
  res.set("Cache-Control", "no-store, private");
  res.json({ items: rows });
});

export default router;