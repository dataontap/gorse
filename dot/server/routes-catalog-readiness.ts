import { Router } from "express";
import { z } from "zod";
import type { User } from "@shared/schema";
import { db } from "@shared/db";
import { bossReconciliationObservations, brands } from "@shared/schema";
import { eq } from "drizzle-orm";
import { getEffectiveRole, requireAdmin, requireStaff } from "./middleware/auth";
import { logUserActivity } from "./middleware/activity-logger";
import {
  CatalogReadinessError,
  getCatalogChain,
  getCatalogReadiness,
  listCatalogReadiness,
  listMappingHistory,
  listMigrationReviews,
  resolveMigrationReview,
  retireExternalBinding,
  setCompatibilityMapping,
  setExternalBinding,
} from "./catalog-readiness";
import { reconcileCanonicalGlobalTemplates } from "./canonical-catalog";
import {
  acknowledgeCatalogFulfillmentObservation,
  getCatalogFulfillmentDiagnostics,
  runCatalogFulfillmentIntegrity,
} from "./catalog-fulfillment-integrity";

export const catalogReadinessRouter = Router();
catalogReadinessRouter.use(requireStaff);
const environment = z.enum(["staging", "production"]);
const brandIdSchema = z.string().trim().uuid();

/**
 * Canonical catalog rows were initially backfilled with deterministic MD5
 * identities and are now created with UUIDs.  Keep the accepted identifier
 * language deliberately narrow: route parameters must be one of those two
 * database identity formats, never an arbitrary string passed to a query.
 */
export const canonicalCatalogIdSchema = z.string().trim().max(36).refine(
  (value) => z.string().uuid().safeParse(value).success || /^[0-9a-f]{32}$/i.test(value),
  "Canonical catalog IDs must be UUIDs or 32-character hexadecimal IDs",
);

export function isGlobalCatalogAdmin(req: Parameters<typeof getEffectiveRole>[0]) {
  const role = getEffectiveRole(req);
  return role === "admin" || role === "owner";
}

/**
 * A readiness request without a brand is a global canonical-definition read.
 * Agents may inspect readiness only for brands in their administrator-assigned
 * organization.  OrganizationId is the staff tenant assignment; subscriber
 * relationships must never be used as a substitute for it.
 */
async function ensureCatalogBrandScope(
  req: Parameters<typeof getEffectiveRole>[0],
  brandId: string | null,
  res: any,
): Promise<boolean> {
  if (!brandId) {
    if (isGlobalCatalogAdmin(req)) return true;
    res.status(403).json({ message: "Catalog readiness requires an organization-scoped brand" });
    return false;
  }
  if (isGlobalCatalogAdmin(req)) return true;

  const actor = req.user as User | undefined;
  const organizationId = actor?.organizationId ?? null;
  if (!organizationId) {
    res.status(403).json({ message: "Staff member is not assigned to an organization" });
    return false;
  }

  const [brand] = await db.select({
    id: brands.id,
    organizationId: brands.organizationId,
  }).from(brands).where(eq(brands.id, brandId)).limit(1);
  if (!brand) {
    res.status(404).json({ error: "Brand not found" });
    return false;
  }
  if (brand.organizationId !== organizationId) {
    res.status(403).json({ message: "Brand is outside your organization scope" });
    return false;
  }
  return true;
}

function fail(res: any, error: unknown) {
  if (error instanceof z.ZodError) return res.status(400).json({ error: "Invalid catalog readiness request", details: error.issues });
  if (error instanceof CatalogReadinessError) return res.status(error.status).json({
    error: error.message, readiness: error.readiness,
  });
  console.error("[catalog-readiness] request failed", error instanceof Error ? error.message : "unknown");
  return res.status(500).json({ error: "Catalog readiness operation failed" });
}

catalogReadinessRouter.get("/readiness", async (req, res) => {
  try {
    const query = z.object({
      brandId: brandIdSchema.optional(),
      environment: environment.default("staging"),
    }).parse(req.query);
    if (!(await ensureCatalogBrandScope(req, query.brandId ?? null, res))) return;
    res.json(await listCatalogReadiness(query.brandId ?? null, query.environment));
  } catch (error) { fail(res, error); }
});

// Operational evidence is kept alongside catalog readiness rather than in the
// BOSS route: the API includes closed direct-target evidence and applies the
// same organization scope checks as canonical catalog reads.
catalogReadinessRouter.get("/fulfillment-diagnostics", async (req, res) => {
  try {
    const query = z.object({
      brandId: brandIdSchema.optional(),
      environment: environment.default("staging"),
    }).parse(req.query);
    if (!(await ensureCatalogBrandScope(req, query.brandId ?? null, res))) return;
    res.json(await getCatalogFulfillmentDiagnostics(query.brandId, query.environment));
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.post("/fulfillment-integrity/run", requireAdmin, async (req, res) => {
  try {
    const input = z.object({
      brandId: brandIdSchema,
      environment,
    }).strict().parse(req.body);
    if (!(await ensureCatalogBrandScope(req, input.brandId, res))) return;
    const result = await runCatalogFulfillmentIntegrity(input.brandId, input.environment);
    res.json(result);
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.patch("/fulfillment-observations/:id/acknowledge", requireAdmin, async (req, res) => {
  try {
    const input = z.object({ note: z.string().trim().min(3).max(1000) }).strict().parse(req.body);
    const actor = req.user as User;
    const observationId = canonicalCatalogIdSchema.parse(req.params.id);
    const [existing] = await db.select({
      brandId: bossReconciliationObservations.brandId,
      source: bossReconciliationObservations.source,
    }).from(bossReconciliationObservations)
      .where(eq(bossReconciliationObservations.id, observationId)).limit(1);
    if (!existing || existing.source !== "catalog_fulfillment_integrity") {
      return res.status(404).json({ error: "Catalog fulfillment observation not found" });
    }
    if (!(await ensureCatalogBrandScope(req, existing.brandId, res))) return;
    const observation = await acknowledgeCatalogFulfillmentObservation(
      observationId, actor.id, input.note,
    );
    res.json({ observation });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.get("/commercial-revisions/:id/readiness", async (req, res) => {
  try {
    const query = z.object({
      brandId: brandIdSchema.optional(),
      environment: environment.default("staging"),
    }).parse(req.query);
    if (!(await ensureCatalogBrandScope(req, query.brandId ?? null, res))) return;
    res.json(await getCatalogReadiness(
      canonicalCatalogIdSchema.parse(req.params.id),
      query.brandId ?? null,
      query.environment,
    ));
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.get("/technical-revisions/:id", requireAdmin, async (req, res) => {
  try { res.json(await getCatalogChain(canonicalCatalogIdSchema.parse(req.params.id))); }
  catch (error) { fail(res, error); }
});

catalogReadinessRouter.get("/technical-revisions", requireAdmin, async (_req, res) => {
  try { res.json(await getCatalogChain()); } catch (error) { fail(res, error); }
});

catalogReadinessRouter.get("/history", requireAdmin, async (req, res) => {
  try {
    const id = canonicalCatalogIdSchema.optional().parse(req.query.commercialRevisionId);
    res.json(await listMappingHistory(id));
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.post("/compatibility-mappings", requireAdmin, async (req, res) => {
  try {
    const input = z.object({
      commercialRevisionId: canonicalCatalogIdSchema,
      technicalRevisionId: canonicalCatalogIdSchema,
      constraints: z.record(z.unknown()).optional(),
      reason: z.string().trim().min(3).max(500),
    }).strict().parse(req.body);
    const actor = req.user as User;
    const mapping = await setCompatibilityMapping({ ...input, actorId: actor.id });
    await logUserActivity(actor.id, "catalog_compatibility_mapping_changed", "catalog",
      input.reason, req, "catalog_compatibility_mapping", mapping.id, {
        commercialRevisionId: input.commercialRevisionId,
        technicalRevisionId: input.technicalRevisionId,
        compatibilityVersion: mapping.compatibilityVersion,
      });
    res.status(201).json({ mapping });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.post("/external-bindings", requireAdmin, async (req, res) => {
  try {
    const input = z.object({
      technicalRevisionId: canonicalCatalogIdSchema,
      brandId: brandIdSchema,
      environment,
      target: z.enum(["boss", "direct_ocs", "direct_hss", "direct_other"]),
      externalTemplateId: z.string().trim().min(1).max(200),
      externalVersion: z.string().trim().max(100).optional(),
      // This is an operator-supplied requested contract version only.  The
      // route intentionally does not accept health or requiredContractVersion:
      // callers cannot self-attest direct-target readiness.
      contractVersion: z.string().trim().max(100).optional(),
      reason: z.string().trim().min(3).max(500),
    }).strict().parse(req.body);
    if (!(await ensureCatalogBrandScope(req, input.brandId, res))) return;
    const actor = req.user as User;
    const binding = await setExternalBinding({ ...input, actorId: actor.id });
    await logUserActivity(actor.id, "catalog_external_binding_changed", "catalog",
      input.reason, req, "catalog_external_binding", binding.id, {
        technicalRevisionId: input.technicalRevisionId, brandId: input.brandId,
        environment: input.environment, target: input.target,
        externalTemplateId: input.externalTemplateId, externalVersion: input.externalVersion,
      });
    res.status(201).json({ binding });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.delete("/external-bindings/:id", requireAdmin, async (req, res) => {
  try {
    const input = z.object({
      reason: z.string().trim().min(3).max(500),
    }).strict().parse(req.body);
    const actor = req.user as User;
    const binding = await retireExternalBinding(
      canonicalCatalogIdSchema.parse(req.params.id),
      actor.id,
      input.reason,
    );
    await logUserActivity(actor.id, "catalog_external_binding_retired", "catalog",
      input.reason, req, "catalog_external_binding", binding.id, {
        technicalRevisionId: binding.technicalRevisionId,
        brandId: binding.brandId,
        environment: binding.environment,
        target: binding.target,
        externalTemplateId: binding.externalTemplateId,
      });
    res.json({ binding });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.get("/reviews", requireAdmin, async (req, res) => {
  try {
    const status = z.enum(["pending", "approved", "rejected", "resolved"]).default("pending").parse(req.query.status);
    res.json({ items: await listMigrationReviews(status) });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.patch("/reviews/:id", requireAdmin, async (req, res) => {
  try {
    const input = z.object({
      status: z.enum(["approved", "rejected", "resolved"]),
      resolution: z.string().trim().min(3).max(1000),
    }).strict().parse(req.body);
    const actor = req.user as User;
    const review = await resolveMigrationReview(
      canonicalCatalogIdSchema.parse(req.params.id),
      actor.id,
      input.status,
      input.resolution,
    );
    await logUserActivity(actor.id, "catalog_review_resolved", "catalog",
      input.resolution, req, "catalog_migration_review", review.id, { status: input.status });
    res.json({ review });
  } catch (error) { fail(res, error); }
});

catalogReadinessRouter.post("/reconcile-global-templates", requireAdmin, async (req, res) => {
  try {
    const input = z.object({ reason: z.string().trim().min(3).max(500) }).strict().parse(req.body);
    const result = await reconcileCanonicalGlobalTemplates();
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_global_templates_reconciled", "catalog",
      input.reason, req, "catalog_reconciliation", "global-templates", result);
    res.json(result);
  } catch (error) { fail(res, error); }
});