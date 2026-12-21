import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import { communicationsPolicySchema, simulateCommunications } from "@shared/communications-policy";
import {
  CommunicationsError, communicationsScopes, readCommunications, saveCommunications,
  communicationsReviewQueue, reviewCommunications, requestCommunicationsProvision,
} from "./communications-policy-service";
import { getEffectiveRole } from "./middleware/auth";
import { generateCommunicationsDraft, communicationsSample, analyzeCommunicationsSample } from "./communications-insights";
import { submitSyntheticEvidence, evidenceQueue, resolveEvidence, evidenceLifecycle } from "./communications-evidence";

export const communicationsRouter = Router();
communicationsRouter.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
communicationsRouter.use(rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }));
const scopeSchema = z.object({ subscriptionId: z.coerce.number().int().positive(), lineId: z.string().min(1).max(200) });
const userId = (req: any) => req.user.id as string;
const handle = (fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
  try { await fn(req, res); }
  catch (error) {
    // Never expose raw DB/provider errors containing profile or content.
    const status = error instanceof CommunicationsError ? error.status : error instanceof z.ZodError ? 400 : 500;
    res.status(status).json({ message: error instanceof CommunicationsError ? error.message : error instanceof z.ZodError ? error.errors.map(e => `${e.path.join(".")}: ${e.message}`).join("; ") : "Communications operation failed; no success is confirmed" });
  }
};
communicationsRouter.get("/scopes", handle(async (req, res) => res.json({ scopes: await communicationsScopes(userId(req)) })));
communicationsRouter.get("/", handle(async (req, res) => {
  const scope = scopeSchema.parse(req.query);
  res.json(await readCommunications(userId(req), scope.subscriptionId, scope.lineId));
}));
communicationsRouter.post("/save", handle(async (req, res) => {
  const body = scopeSchema.extend({
    expectedRevision: z.number().int().min(0), policy: communicationsPolicySchema, submit: z.boolean(),
  }).strict().parse(req.body);
  res.json(await saveCommunications(userId(req), body));
}));
communicationsRouter.post("/simulate", handle(async (req, res) => {
  const body = scopeSchema.extend({ input: z.unknown(), policy: communicationsPolicySchema.optional() }).strict().parse(req.body);
  const settings = await readCommunications(userId(req), body.subscriptionId, body.lineId);
  // Optional unsaved draft is preview-only, still constrained by authoritative
  // inheritance, entitlements and mandates from the server.
  const resolved = body.policy
    ? { ...settings.resolved, effective: settings.resolved.effective }
    : settings.resolved;
  if (body.policy) {
    const { resolveCommunications } = await import("@shared/communications-policy");
    const mandatory = await transactionDb.execute(sql`
      SELECT policies FROM communications_org_controls WHERE organization_id=${settings.scope.organizationId}
    `);
    Object.assign(resolved, resolveCommunications(settings.plan, body.policy, ((mandatory.rows[0] as any)?.policies ?? []).map((p: unknown) => communicationsPolicySchema.parse(p))));
  }
  res.json(simulateCommunications(resolved, body.input));
}));
communicationsRouter.post("/draft", handle(async (req, res) => {
  const body = scopeSchema.extend({ instruction: z.string().trim().min(1).max(1000) }).strict().parse(req.body);
  const settings = await readCommunications(userId(req), body.subscriptionId, body.lineId);
  res.json(await generateCommunicationsDraft(settings, body.instruction));
}));
communicationsRouter.post("/sample", handle(async (req, res) => {
  const body = scopeSchema.strict().parse(req.body);
  await readCommunications(userId(req), body.subscriptionId, body.lineId);
  res.json(communicationsSample());
}));
communicationsRouter.post("/sample/analyze", handle(async (req, res) => {
  const body = scopeSchema.strict().parse(req.body);
  const settings = await readCommunications(userId(req), body.subscriptionId, body.lineId);
  res.json(await analyzeCommunicationsSample(settings));
}));
communicationsRouter.post("/sample/escalate", handle(async (req, res) => {
  const body = scopeSchema.strict().parse(req.body);
  res.json(await submitSyntheticEvidence(userId(req), body.subscriptionId, body.lineId));
}));
communicationsRouter.get("/evidence-queue", handle(async (req, res) => {
  // Require a reviewer even for an empty queue.
  await communicationsReviewQueue(userId(req));
  res.json({ items: await evidenceQueue(userId(req)) });
}));
communicationsRouter.post("/evidence/:id/resolve", handle(async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  res.json(await resolveEvidence(userId(req), id, req.body));
}));
communicationsRouter.post("/evidence/:id/lifecycle", handle(async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const body = z.object({ action: z.enum(["hold","release","delete"]), reason: z.string().trim().min(1).max(1000) }).strict().parse(req.body);
  res.json(await evidenceLifecycle(userId(req), id, body.action, body.reason));
}));
communicationsRouter.get("/review-queue", handle(async (req, res) => res.json({ items: await communicationsReviewQueue(userId(req)) })));
communicationsRouter.post("/review/:pendingPlanId", handle(async (req, res) => {
  const body = z.object({
    decision: z.enum(["approve", "reject"]), expectedRevision: z.number().int().positive(),
    note: z.string().trim().min(1).max(1000), assignment: z.string().min(1).max(200).optional(),
  }).strict().parse(req.body);
  res.json(await reviewCommunications(userId(req), req.params.pendingPlanId, body));
}));
communicationsRouter.post("/provision/:pendingPlanId", handle(async (req, res) => {
  await requestCommunicationsProvision(userId(req), req.params.pendingPlanId);
}));
// Configuration governance is Owner-only, separate from evidence reveal.
communicationsRouter.put("/reviewers", handle(async (req, res) => {
  if (getEffectiveRole(req) !== "owner") throw new CommunicationsError(403, "Owner authorization required");
  const body = z.object({ organizationId: z.string().min(1), reviewerId: z.string().min(1), enabled: z.boolean() }).strict().parse(req.body);
  await transactionDb.transaction(async tx => {
    const eligible = await tx.execute(sql`SELECT id FROM users WHERE id=${body.reviewerId} AND enabled=true AND organization_id=${body.organizationId}`);
    if (!eligible.rows.length) throw new CommunicationsError(403, "Reviewer must have an admin-controlled assignment in this organization");
    if (body.enabled) await tx.execute(sql`
      INSERT INTO communications_reviewers (organization_id,user_id,assigned_by)
      VALUES (${body.organizationId},${body.reviewerId},${userId(req)}) ON CONFLICT DO NOTHING
    `);
    else await tx.execute(sql`DELETE FROM communications_reviewers WHERE organization_id=${body.organizationId} AND user_id=${body.reviewerId}`);
    await tx.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,action)
      VALUES (${body.organizationId},${userId(req)},${body.enabled ? "reviewer_granted" : "reviewer_revoked"})
    `);
  });
  res.json({ saved: true });
}));
communicationsRouter.get("/organization/:organizationId", handle(async (req, res) => {
  if (getEffectiveRole(req) !== "owner") throw new CommunicationsError(403, "Owner authorization required");
  const rows = await transactionDb.execute(sql`SELECT revision,policies FROM communications_org_controls WHERE organization_id=${req.params.organizationId}`);
  res.json(rows.rows[0] ?? { revision: 0, policies: [] });
}));
communicationsRouter.put("/organization/:organizationId", handle(async (req, res) => {
  if (getEffectiveRole(req) !== "owner") throw new CommunicationsError(403, "Owner authorization required");
  const body = z.object({ expectedRevision: z.number().int().min(0), policies: z.array(communicationsPolicySchema).max(10) }).strict().parse(req.body);
  await transactionDb.transaction(async tx => {
    const org = await tx.execute(sql`SELECT id FROM organizations WHERE id=${req.params.organizationId} FOR UPDATE`);
    if (!org.rows.length) throw new CommunicationsError(404, "Organization unavailable");
    const current = await tx.execute(sql`SELECT revision FROM communications_org_controls WHERE organization_id=${req.params.organizationId}`);
    if (Number((current.rows[0] as any)?.revision ?? 0) !== body.expectedRevision) throw new CommunicationsError(409, "Organization policy changed");
    await tx.execute(sql`
      INSERT INTO communications_org_controls (organization_id,revision,policies,updated_by)
      VALUES (${req.params.organizationId},${body.expectedRevision + 1},${JSON.stringify(body.policies)}::jsonb,${userId(req)})
      ON CONFLICT (organization_id) DO UPDATE SET revision=EXCLUDED.revision,policies=EXCLUDED.policies,updated_by=EXCLUDED.updated_by,updated_at=now()
    `);
    await tx.execute(sql`
      INSERT INTO communications_review_audit (organization_id,actor_id,action)
      VALUES (${req.params.organizationId},${userId(req)},'mandatory_policy_updated')
    `);
  });
  res.json({ saved: true, networkActive: false });
}));
// With no verified contract, accepting even a "test" media callback could store
// covert content or imply carrier support. These routes reject before ingestion.
for (const endpoint of ["/media", "/messages", "/callback", "/analysis", "/export", "/delete-media", "/legal-hold"]) {
  communicationsRouter.post(endpoint, (_req, res) => res.status(409).json({
    message: "Unavailable until verified provider ingestion, scoped consent/notice, redaction, retention/deletion, legal hold and processing contracts are approved. No media is accepted or stored.",
  }));
}
