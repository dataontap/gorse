import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import { plans, userPreferences } from "@shared/schema";
import {
  capabilityInventory, communicationsPolicySchema,
  planCommunicationsSchema, resolveCommunications, type CommunicationsScope,
  type CommunicationsPolicy,
} from "@shared/communications-policy";
import { buildPendingPlanVersionValues } from "./plan-customization";
import { getOxioConfig } from "./oxio-client";
import { notifyUser } from "./notification-targeting";

export class CommunicationsError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const communicationsScopeKey = (scope: CommunicationsScope) => createHash("sha256").update(JSON.stringify([
  scope.subscriptionId, scope.lineId, scope.brandId, scope.environment,
])).digest("hex");
export function canonicalPolicy(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPolicy).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, val]) => `${JSON.stringify(key)}:${canonicalPolicy(val)}`).join(",")}}`;
  return JSON.stringify(value);
}
type Tx = Parameters<Parameters<typeof transactionDb.transaction>[0]>[0];

export async function communicationsScopes(userId: string, tx: Tx | typeof transactionDb = transactionDb) {
  // Canonical subscription linkage only. A user-level mirror, first subscription,
  // or a matching plan ID alone cannot prove which line this policy controls.
  const result = await tx.execute(sql`
    SELECT s.id AS "subscriptionId", l.line_id AS "lineId", p.brand_id AS "brandId",
      l.oxio_environment AS environment, p.id AS "planId", p.name AS "planName",
      b.organization_id AS "organizationId"
    FROM user_subscriptions s JOIN plans p ON p.id = s.plan_id
    LEFT JOIN brands b ON b.id = p.brand_id
    JOIN oxio_lines l ON l.subscription_id = s.id AND l.user_id = s.user_id
    WHERE s.user_id = ${userId} AND s.status = 'active' AND l.archived_at IS NULL
      AND l.oxio_environment = ${getOxioConfig().environment}
    ORDER BY s.id, l.line_id
    ${tx === transactionDb ? sql`` : sql`FOR SHARE OF s,p,l`}
  `);
  return result.rows as unknown as (CommunicationsScope & { planId: string; planName: string; organizationId: string | null })[];
}

async function context(tx: Tx | typeof transactionDb, userId: string, subscriptionId: number, lineId: string) {
  const scope = (await communicationsScopes(userId, tx)).find(s => s.subscriptionId === subscriptionId && s.lineId === lineId);
  if (!scope) throw new CommunicationsError(404, "Exact current subscription/line/brand/environment binding is unavailable");
  const [parent] = await tx.select().from(plans).where(eq(plans.id, scope.planId));
  if (!parent) throw new CommunicationsError(404, "Plan unavailable");
  const plan = planCommunicationsSchema.parse(parent.communicationsRouting ?? {});
  const personalOnly = !scope.brandId || !scope.organizationId;
  // Personal preferences are requests, not new plan entitlements.
  if (personalOnly) plan.editable = ["voice", "schedule", "sms", "mms", "restrictions", "ai", "compliance"];
  const controls = await tx.execute(sql`SELECT policies FROM communications_org_controls WHERE organization_id = ${scope.organizationId}`);
  const mandatory = ((controls.rows[0] as any)?.policies ?? []).map((p: unknown) => communicationsPolicySchema.parse(p));
  const key = communicationsScopeKey(scope);
  const prefs = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  const record = (prefs[0]?.customPreferences as any)?.communications?.[key];
  return { scope, parent, plan, mandatory, key, record, personalOnly };
}

export async function readCommunications(userId: string, subscriptionId: number, lineId: string) {
  const ctx = await context(transactionDb, userId, subscriptionId, lineId);
  const requested = communicationsPolicySchema.parse(ctx.record?.requested ?? ctx.plan.defaults);
  const history = ctx.personalOnly ? { rows: ctx.record?.history ?? [] } : await transactionDb.execute(sql`
    SELECT id, revision, state, requested, diff, actor_id AS "actorId",
      pending_plan_id AS "pendingPlanId", reviewed_by AS "reviewedBy", review_note AS "reviewNote",
      created_at::text AS "createdAt", reviewed_at::text AS "reviewedAt"
    FROM communications_policy_history
    WHERE user_id = ${userId} AND subscription_id = ${subscriptionId}
      AND line_id = ${lineId} AND brand_id = ${ctx.scope.brandId} AND environment = ${ctx.scope.environment}
    ORDER BY revision DESC LIMIT 50
  `);
  const approved = history.rows.find((r: any) => r.state === "approved" || r.state === "verified_active") as any;
  return {
    scope: ctx.scope, plan: ctx.plan, requested, reviewAvailable: !ctx.personalOnly,
    revision: ctx.record?.revision ?? 0, state: ctx.record?.state ?? "draft",
    pendingPlanId: ctx.record?.pendingPlanId ?? null,
    approved: approved ? { revision: approved.revision, requested: approved.requested } : null,
    verified: null, resolved: resolveCommunications(ctx.plan, requested, ctx.mandatory),
    capabilities: capabilityInventory(ctx.scope), history: history.rows,
    notice: "Saved preferences are requested configuration, not carrier enforcement. Plan changes retain requests but require revalidation.",
  };
}

export function policyDiff(previous: unknown, next: CommunicationsPolicy) {
  const prior = communicationsPolicySchema.parse(previous ?? {});
  return Object.keys(next).filter(key => JSON.stringify((prior as any)[key]) !== JSON.stringify((next as any)[key]))
    .map(field => ({ field, before: (prior as any)[field], after: (next as any)[field] }));
}

export async function saveCommunications(userId: string, input: {
  subscriptionId: number; lineId: string; expectedRevision: number;
  policy: CommunicationsPolicy; submit: boolean; legacy?: Record<string, unknown>;
}) {
  const policy = communicationsPolicySchema.parse(input.policy);
  let pendingPlanId: string | null = null;
  await transactionDb.transaction(async tx => {
    // Serialize profile updates and review against a stable user row even when
    // preferences don't exist yet. All mutations stay on this pinned transaction.
    await tx.execute(sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`);
    const ctx = await context(tx, userId, input.subscriptionId, input.lineId);
    const revision = ctx.record?.revision ?? 0;
    if (revision !== input.expectedRevision) throw new CommunicationsError(409, "Settings changed in another session. Reload before saving.");
    const resolved = resolveCommunications(ctx.plan, policy, ctx.mandatory);
    // A saved *request* may exceed current eligibility. Do not erase it on a
    // plan change; resolving and reviewing cannot activate an ineligible value.
    const diff = policyDiff(ctx.record?.requested ?? ctx.plan.defaults, policy);
    if (ctx.personalOnly && input.submit) {
      throw new CommunicationsError(409, "Personal settings can be saved, but organization review requires a verified brand and organization.");
    }
    if (input.submit) {
      // Expand the existing plan-version draft, never a second approval object.
      // Personal requested values remain ONLY in profile/history, not catalog.
      const pendingValues = buildPendingPlanVersionValues(ctx.parent, userId, {}, "Communications policy review (personal profile; no carrier deployment)");
      pendingPlanId = pendingValues.id as string;
      await tx.insert(plans).values(pendingValues as any);
    }
    const state = input.submit ? "pending_review" : "draft";
    const record = {
      requested: policy, revision: revision + 1, state, pendingPlanId,
      scope: ctx.scope, updatedAt: new Date().toISOString(),
      ...(ctx.personalOnly ? { history: [{
        revision: revision + 1, state, requested: policy, diff,
        createdAt: new Date().toISOString(), actorId: userId,
      }, ...(ctx.record?.history ?? [])].slice(0, 50) } : {}),
      ...(input.legacy ? { legacy: input.legacy } : ctx.record?.legacy ? { legacy: ctx.record.legacy } : {}),
    };
    await tx.execute(sql`
      INSERT INTO user_preferences (user_id, custom_preferences) VALUES (${userId}, '{}'::jsonb)
      ON CONFLICT (user_id) DO NOTHING
    `);
    // Update just our nested profile key: preserve voiceClone, call handling and
    // unrelated preference keys, including changes made concurrently.
    await tx.execute(sql`
      UPDATE user_preferences SET custom_preferences =
        jsonb_set(COALESCE(custom_preferences, '{}'::jsonb), '{communications}',
          COALESCE(custom_preferences->'communications','{}'::jsonb) ||
          jsonb_build_object(${ctx.key}::text, ${JSON.stringify(record)}::jsonb)),
        updated_at = now() WHERE user_id = ${userId}
    `);
    if (!ctx.personalOnly) await tx.execute(sql`
      INSERT INTO communications_policy_history
        (user_id,subscription_id,line_id,brand_id,environment,revision,pending_plan_id,
        state,requested,resolved,baseline_plan_id,baseline_policy,diff,actor_id)
      VALUES (${userId},${input.subscriptionId},${input.lineId},${ctx.scope.brandId},${ctx.scope.environment},
        ${revision + 1},${pendingPlanId},${state},${JSON.stringify(policy)}::jsonb,
        ${JSON.stringify(resolved)}::jsonb,${ctx.parent.id},${JSON.stringify(ctx.plan)}::jsonb,
        ${JSON.stringify(diff)}::jsonb,${userId})
    `);
  });
  if (pendingPlanId) {
    // A notification failure must not turn a committed save into an apparent
    // failed persistence operation (or encourage duplicate versions).
    await notifyUser(userId, {
      category: "account_subscription", title: "Communications review requested",
      message: "Your communications request awaits an assigned organizational reviewer. Carrier enforcement remains blocked.",
      metadata: { pendingPlanId, redirectUrl: "/me/advanced-routing" },
    }).catch(() => {});
  }
  return readCommunications(userId, input.subscriptionId, input.lineId);
}

export async function isCommunicationsPendingPlan(planId: string) {
  const result = await transactionDb.execute(sql`SELECT id FROM communications_policy_history WHERE pending_plan_id = ${planId}`);
  return result.rows.length > 0;
}

async function reviewerOrganizations(tx: Tx | typeof transactionDb, actorId: string) {
  // A staff role, subscriber relationship or Owner role alone cannot reveal
  // communication evidence. Even owners need an explicit reviewer assignment.
  const result = await tx.execute(sql`
    SELECT r.organization_id FROM communications_reviewers r JOIN users u ON u.id = r.user_id
    WHERE r.user_id = ${actorId} AND u.enabled = true
  `);
  if (!result.rows.length) throw new CommunicationsError(403, "Organizational compliance reviewer assignment required");
  return result.rows.map((r: any) => r.organization_id as string);
}
export async function communicationsReviewQueue(actorId: string) {
  const organizations = await reviewerOrganizations(transactionDb, actorId);
  const result = await transactionDb.execute(sql`
    SELECT h.id, h.pending_plan_id AS "pendingPlanId", h.state, h.revision, h.diff,
      h.assignment, h.reasons, h.review_note AS "reviewNote",
      jsonb_build_object('subscriptionId',h.subscription_id,'lineId',h.line_id,'brandId',h.brand_id,'environment',h.environment) AS scope
    FROM communications_policy_history h JOIN brands b ON b.id=h.brand_id
    WHERE b.organization_id = ANY(${sql.param(organizations)}::varchar[])
      AND h.state IN ('pending_review','approved','unknown','failed')
    ORDER BY h.created_at DESC LIMIT 100
  `);
  // Sensitive queue reveals are audited, without copying communication content.
  for (const org of organizations) await transactionDb.execute(sql`
    INSERT INTO communications_review_audit (organization_id,actor_id,action) VALUES (${org},${actorId},'queue_reveal')
  `);
  return result.rows;
}

export async function reviewCommunications(actorId: string, pendingPlanId: string, input: {
  decision: "approve" | "reject"; expectedRevision: number; note: string; assignment?: string;
}) {
  let subscriberId = "";
  await transactionDb.transaction(async tx => {
    const organizations = await reviewerOrganizations(tx, actorId);
    const candidate = await tx.execute(sql`
      SELECT h.*, b.organization_id FROM communications_policy_history h
      JOIN brands b ON b.id=h.brand_id WHERE h.pending_plan_id=${pendingPlanId}
        AND b.organization_id = ANY(${sql.param(organizations)}::varchar[])
    `);
    const row = candidate.rows[0] as any;
    if (!row) throw new CommunicationsError(404, "Review not found");
    subscriberId = row.user_id;
    await tx.execute(sql`SELECT id FROM users WHERE id=${subscriberId} FOR UPDATE`);
    const ctx = await context(tx, subscriberId, row.subscription_id, row.line_id);
    if (ctx.scope.brandId !== row.brand_id || ctx.scope.environment !== row.environment ||
      ctx.parent.id !== row.baseline_plan_id || canonicalPolicy(ctx.plan) !== canonicalPolicy(row.baseline_policy)) {
      throw new CommunicationsError(409, "Scope or plan policy changed. Resubmit for revalidation.");
    }
    if (ctx.record?.revision !== input.expectedRevision || row.revision !== input.expectedRevision || ctx.record.pendingPlanId !== pendingPlanId || ctx.record.state !== "pending_review") {
      throw new CommunicationsError(409, "This is not the current pending revision");
    }
    if (input.assignment) {
      const assigned = await tx.execute(sql`SELECT user_id FROM communications_reviewers WHERE user_id=${input.assignment} AND organization_id=${row.organization_id}`);
      if (!assigned.rows.length) throw new CommunicationsError(403, "Assignee must be a reviewer in this organization");
    }
    const requested = communicationsPolicySchema.parse(row.requested);
    const resolved = resolveCommunications(ctx.plan, requested, ctx.mandatory);
    if (input.decision === "approve" && requested.compliance.template !== "none" && !requested.compliance.jurisdictionReview) {
      throw new CommunicationsError(409, "Organizational/jurisdiction template review is required");
    }
    const state = input.decision === "approve" ? "approved" : "failed";
    const record = { ...ctx.record, state };
    await tx.execute(sql`
      UPDATE communications_policy_history SET state=${state},review_note=${input.note},
        reviewed_by=${actorId},reviewed_at=now(),assignment=${input.assignment ?? actorId},
        resolved=${JSON.stringify(resolved)}::jsonb
      WHERE id=${row.id}
    `);
    await tx.execute(sql`
      UPDATE user_preferences SET custom_preferences=jsonb_set(custom_preferences,
        ARRAY['communications',${ctx.key}],${JSON.stringify(record)}::jsonb),updated_at=now()
      WHERE user_id=${subscriberId}
    `);
    await tx.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,history_id,action,note)
      VALUES (${row.organization_id},${actorId},${row.id},${input.decision},${input.note})
    `);
    // Catalog status is not deployed/active. Pending plan remains a non-orderable
    // review draft; assigning it through the old catalog path is prohibited.
  });
  await notifyUser(subscriberId, {
    category: "account_subscription", title: "Communications policy reviewed",
    message: input.decision === "approve" ? "Your request is approved. Network activation remains blocked pending provider verification." : "Your communications request was rejected. Review the decision in settings.",
    metadata: { pendingPlanId, redirectUrl: "/me/advanced-routing" },
  }).catch(() => {});
  return { decision: input.decision, networkActive: false };
}

export async function requestCommunicationsProvision(actorId: string, pendingPlanId: string) {
  const organizations = await reviewerOrganizations(transactionDb, actorId);
  await transactionDb.transaction(async tx => {
    const rows = await tx.execute(sql`
      SELECT h.* FROM communications_policy_history h JOIN brands b ON b.id=h.brand_id
      WHERE h.pending_plan_id=${pendingPlanId} AND b.organization_id=ANY(${sql.param(organizations)}::varchar[])
      FOR UPDATE OF h
    `);
    const row = rows.rows[0] as any;
    if (!row) throw new CommunicationsError(404, "Request not found");
    if (row.state !== "approved") throw new CommunicationsError(409, "Exact-version approval required");
    // Durable operation identity with a unique revision fence. No external
    // adapter is enabled, so no carrier request, retry, callback or readback can
    // mark this network-active, including disable and rollback requests.
    await tx.execute(sql`
      INSERT INTO communications_operations (history_id,status,reason)
      VALUES (${row.id},'blocked','Verified external routing, media, emergency and readback contracts plus approved test resources required')
      ON CONFLICT (history_id) DO NOTHING
    `);
  });
  throw new CommunicationsError(409, "Provisioning blocked: verified external provider contract, emergency exceptions, callbacks/readback and approved test resources are required");
}
