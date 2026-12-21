import express, { Router, type Request } from "express";
import { z } from "zod";
import { getEffectiveRole, requireAdmin } from "./middleware/auth";
import { db } from "@shared/db";
import { bossBrandConfigs } from "@shared/schema";
import { and, eq } from "drizzle-orm";
import { logUserActivity } from "./middleware/activity-logger";
import {
  BossRepositoryError,
  claimCallbackReplay,
  createStagingLineOrder,
  assignServiceTemplate,
  getServiceTemplateAlignment,
  holdInventoryResource,
  mapServiceProfileToBossOffering,
  listBossCatalogOfferings,
  processBossCallback,
  reconcileBossOrders,
  releaseInventoryHold,
  resolveBossCallbackOwner,
  searchBossInventory,
  syncBossCatalog,
} from "./boss-repository";
import { verifyBossCallback, getBossCallbackSecret } from "./boss-service";
import type { BossEnvironment, User } from "@shared/schema";
import {
  CatalogFulfillmentRemediationError,
  acknowledgeCatalogFulfillmentDrift,
  getCatalogFulfillmentRemediationDiagnostics,
  markCatalogFulfillmentManualResolution,
  refreshCatalogFulfillmentDiagnostics,
  refreshCatalogFulfillmentMapping,
  repollCatalogFulfillmentOrder,
  retryCatalogFulfillmentOperation,
} from "./catalog-fulfillment-remediation";
import {
  BossDiagnosticsError,
  getBossDiagnosticsOptions,
  getScopedBossDiagnostics,
} from "./boss-diagnostics";
import { bossDiagnosticsRequestSchema } from "@shared/boss-diagnostics";

declare global {
  namespace Express {
    interface Request {
      bossRawBody?: Buffer;
    }
  }
}

const environmentSchema = z.enum(["staging", "production"]);
const brandEnvironmentSchema = z.object({
  brandId: z.string().uuid(),
  environment: environmentSchema,
});
// Diagnostics must always name one tenant and one environment. Aggregating
// staging and production is operationally misleading and is never a safe
// basis for a remediation decision.
export const catalogFulfillmentDiagnosticsQuerySchema = brandEnvironmentSchema.strict();
export const catalogFulfillmentScopeSchema = brandEnvironmentSchema.strict();
const technicalRevisionIdSchema = z.union([
  z.string().uuid(),
  z.string().regex(/^[0-9a-f]{32}$/i),
]);
const bossDiagnosticsQuerySchema = z.object({
  mode: z.enum(["global", "project", "cohort"]).optional(),
  brandId: z.string().uuid().optional(),
  environment: environmentSchema.optional(),
  projectId: z.string().uuid().optional(),
  cohortId: z.string().uuid().optional(),
  snapshotId: z.string().uuid().optional(),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  issueLimit: z.string().min(1).optional(),
  issueCursor: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  stage: z.string().min(1).optional(),
  component: z.string().min(1).optional(),
  correlation: z.string().min(1).optional(),
}).strict();

function sendError(res: express.Response, error: unknown) {
  if (error instanceof z.ZodError) return res.status(400).json({ error: "Invalid BOSS request" });
  if (error instanceof BossRepositoryError) return res.status(error.status).json({ error: error.message });
  if (error instanceof CatalogFulfillmentRemediationError) return res.status(error.status).json({ error: error.message });
  if (error instanceof BossDiagnosticsError) return res.status(error.status).json({ error: error.message });
  console.error("[boss] request failed:", error instanceof Error ? error.message : "unknown error");
  return res.status(500).json({ error: "BOSS operation failed" });
}

export const bossCallbackRouter = Router();
bossCallbackRouter.post(
  "/callback",
  express.json({
    limit: "1mb",
    verify: (req: Request, _res, buffer) => { req.bossRawBody = Buffer.from(buffer); },
  }),
  async (req, res) => {
    let authenticated = false;
    const externalBrandId = String(req.header("x-boss-brand-id") ?? "");
    const environmentResult = environmentSchema.safeParse(req.header("x-boss-environment"));
    const eventId =
      req.body && typeof req.body === "object" && typeof req.body.eventId === "string"
        ? req.body.eventId
        : "";
    if (!externalBrandId || !environmentResult.success || !eventId || !req.bossRawBody) {
      return res.status(400).json({ accepted: false });
    }
    try {
      let owner: Awaited<ReturnType<typeof resolveBossCallbackOwner>> | undefined;
      const verified = await verifyBossCallback(
        req.bossRawBody,
        {
          signature: req.header("x-boss-signature"),
          timestamp: req.header("x-boss-timestamp"),
        },
        {
          claim: async () => {
            // verifyBossCallback performs tenant-bound HMAC and schema checks
            // before invoking this closure, so tenant lookup/claim cannot run
            // for an unauthenticated request.
            authenticated = true;
            owner = await resolveBossCallbackOwner(externalBrandId, environmentResult.data);
            return claimCallbackReplay(owner.brandId, owner.environment, eventId);
          },
        },
        {
          callbackSecret: getBossCallbackSecret(),
          signedTenant: { externalBrandId, environment: environmentResult.data },
        },
      );
      if (!owner) throw new BossRepositoryError("Callback tenant could not be resolved", 503);
      await processBossCallback(
        owner.brandId,
        owner.environment,
        verified.callback,
      );
      return res.status(202).json({ accepted: true });
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ accepted: false });
      if (!authenticated) return res.status(401).json({ accepted: false });
      if (error instanceof BossRepositoryError && error.status >= 500) {
        return res.status(error.status).json({ accepted: false });
      }
      if (error instanceof Error && error.message === "Replayed BOSS callback") {
        return res.status(200).json({ accepted: true });
      }
      if (error instanceof BossRepositoryError && error.status < 500) {
        return res.status(401).json({ accepted: false });
      }
      console.error("[boss-callback] callback infrastructure failure:", error instanceof Error ? error.message : "unknown");
      return res.status(503).json({ accepted: false });
    } finally {
      req.bossRawBody = undefined;
    }
  },
);

export const bossAdminRouter = Router();

const testerBetaConfigSchema = z.object({
  enabled: z.boolean().optional(),
  cohorts: z.array(z.enum(["direct_tester", "staff_preview"])).max(2).optional(),
  allowedOperations: z.array(z.enum(["suspend", "resume"])).max(2).optional(),
  freshnessSeconds: z.number().int().min(60).max(86_400).optional(),
  emergencyDisable: z.boolean().optional(),
}).strict();

function sanitizedTesterBetaConfig(config: unknown) {
  const root = config && typeof config === "object" && !Array.isArray(config)
    ? config as Record<string, unknown> : {};
  const beta = root.testerNetworkBeta && typeof root.testerNetworkBeta === "object" &&
    !Array.isArray(root.testerNetworkBeta) ? root.testerNetworkBeta as Record<string, unknown> : {};
  return {
    enabled: beta.enabled === true,
    healthy: beta.healthy !== false,
    cohorts: Array.isArray(beta.cohorts) ? beta.cohorts.filter((x): x is string =>
      x === "direct_tester" || x === "staff_preview") : [],
    allowedOperations: Array.isArray(beta.operations) ? beta.operations.filter((x): x is string =>
      x === "suspend" || x === "resume") : [],
    freshnessSeconds: typeof beta.freshnessSeconds === "number" ? beta.freshnessSeconds : 900,
  };
}

// These controls intentionally expose only the Tester beta sub-document. They
// never return BOSS URLs, credentials, callback secrets, or unrelated config.
bossAdminRouter.get("/tester-network-beta", requireAdmin, async (req, res) => {
  try {
    const requestedBrand = typeof req.query.brandId === "string" ? req.query.brandId : null;
    const rows = await db.select().from(bossBrandConfigs).where(requestedBrand
      ? and(eq(bossBrandConfigs.brandId, requestedBrand), eq(bossBrandConfigs.environment, "staging"))
      : eq(bossBrandConfigs.environment, "staging"));
    res.json({ configs: rows.map((row) => ({
      brandId: row.brandId,
      environment: "staging",
      rolloutStage: row.rolloutStage,
      orderSubmissionEnabled: row.orderSubmissionEnabled,
      reconciliationEnabled: row.reconciliationEnabled,
      callbackProcessingEnabled: row.callbackProcessingEnabled,
      lastCatalogSyncAt: row.lastCatalogSyncAt?.toISOString() ?? null,
      ...sanitizedTesterBetaConfig(row.config),
    })) });
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.patch("/tester-network-beta/:brandId", requireAdmin, async (req, res) => {
  try {
    const update = testerBetaConfigSchema.parse(req.body);
    const [existing] = await db.select().from(bossBrandConfigs).where(and(
      eq(bossBrandConfigs.brandId, req.params.brandId),
      eq(bossBrandConfigs.environment, "staging"),
    )).limit(1);
    if (!existing) return res.status(404).json({ error: "Staging BOSS brand configuration not found" });
    const root = existing.config && typeof existing.config === "object" && !Array.isArray(existing.config)
      ? { ...(existing.config as Record<string, unknown>) } : {};
    const current = sanitizedTesterBetaConfig(root);
    root.testerNetworkBeta = {
      enabled: update.emergencyDisable === true ? false : update.enabled ?? current.enabled,
      healthy: current.healthy,
      cohorts: update.cohorts ?? current.cohorts,
      operations: update.allowedOperations ?? current.allowedOperations,
      freshnessSeconds: update.freshnessSeconds ?? current.freshnessSeconds,
    };
    const [saved] = await db.update(bossBrandConfigs).set({ config: root, updatedAt: new Date() })
      .where(eq(bossBrandConfigs.id, existing.id)).returning();
    const actor = req.user as User;
    await logUserActivity(actor.id, "tester_network_beta_config_updated", "network",
      `Updated Tester network beta configuration for staging brand ${existing.brandId}`, req,
      "boss_brand_config", existing.id, {
        brandId: existing.brandId, environment: "staging",
        emergencyDisable: update.emergencyDisable === true,
        beta: sanitizedTesterBetaConfig(saved?.config ?? root),
      });
    res.json({
      brandId: existing.brandId, environment: "staging",
      ...sanitizedTesterBetaConfig(saved?.config ?? root),
    });
  } catch (error) {
    sendError(res, error);
  }
});

// Scoped diagnostics are read-only and always return private no-store evidence.
// Legacy unscoped repository metrics are intentionally not composed here.
bossAdminRouter.get("/diagnostics/options", requireAdmin, async (req, res) => {
  try {
    res.set("Cache-Control", "private, no-store");
    res.json(await getBossDiagnosticsOptions({
      role: getEffectiveRole(req),
      organizationId: (req.user as any)?.organizationId ?? null,
    }));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.get("/diagnostics", requireAdmin, async (req, res) => {
  try {
    // The unparameterized existing URL is a global landing view. It contains
    // separately labelled contexts; it never merges environments into health.
    const raw = bossDiagnosticsQuerySchema.parse(req.query);
    const scope: Record<string, unknown> = Object.keys(raw).length === 0
      ? { mode: "global" }
      : { mode: raw.mode };
    // Copy every declared scope input, not just the fields used by its mode.
    // The strict discriminated scope schema then rejects irrelevant values
    // instead of silently broadening or stripping a request.
    for (const key of ["brandId", "environment", "projectId", "cohortId", "snapshotId"] as const) {
      if (raw[key] !== undefined) scope[key] = raw[key];
    }
    const candidate = {
      scope,
      ...(raw.from || raw.to ? { observationWindow: { from: raw.from, to: raw.to } } : {}),
      ...(raw.issueLimit !== undefined ? { issueLimit: raw.issueLimit } : {}),
      ...(raw.issueCursor !== undefined ? { issueCursor: raw.issueCursor } : {}),
      ...(raw.category !== undefined ? { issueCategory: raw.category } : {}),
      ...(raw.stage !== undefined ? { issueStage: raw.stage } : {}),
      ...(raw.component !== undefined ? { issueComponent: raw.component } : {}),
      ...(raw.correlation !== undefined ? { safeCorrelationReference: raw.correlation } : {}),
    };
    // Parse at the route boundary before composition. The service parses again
    // to retain a safe direct-call boundary for non-HTTP callers.
    const input = bossDiagnosticsRequestSchema.parse(candidate);
    res.set("Cache-Control", "private, no-store");
    res.json(await getScopedBossDiagnostics(input, {
      userId: (req.user as any)?.id,
      role: getEffectiveRole(req),
      organizationId: (req.user as any)?.organizationId ?? null,
    }));
  } catch (error) {
    sendError(res, error);
  }
});

/**
 * Fulfillment diagnostics intentionally live under the existing admin-only
 * BOSS router. They report the catalog-to-parent/child chain but expose no
 * carrier payloads, subscriber data, credentials, or rollout mutation.
 */
bossAdminRouter.get("/catalog-fulfillment/diagnostics", requireAdmin, async (req, res) => {
  try {
    const input = catalogFulfillmentDiagnosticsQuerySchema.parse(req.query);
    res.json(await getCatalogFulfillmentRemediationDiagnostics(input.brandId, input.environment));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog-fulfillment/diagnostics/refresh", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.parse(req.body);
    const result = await refreshCatalogFulfillmentDiagnostics(input.brandId, input.environment);
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_fulfillment_diagnostics_refreshed", "catalog",
      `Refreshed catalog fulfillment diagnostics for ${input.brandId}/${input.environment}`, req,
      "boss_brand_config", input.brandId, input);
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// This refreshes mirrored source records only. It explicitly never creates or
// changes a commercial-to-BOSS mapping.
bossAdminRouter.post("/catalog-fulfillment/catalog/refresh", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.parse(req.body);
    const result = await refreshCatalogFulfillmentMapping(input.brandId, input.environment);
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_fulfillment_mapping_refresh_requested", "catalog",
      `Refreshed catalog source records without remapping for ${input.brandId}/${input.environment}`, req,
      "boss_brand_config", input.brandId, { ...input, mappingsChanged: false });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog-fulfillment/orders/:fulfillmentOrderId/poll", requireAdmin, async (req, res) => {
  try {
    const fulfillmentOrderId = z.string().uuid().parse(req.params.fulfillmentOrderId);
    const scope = catalogFulfillmentScopeSchema.parse(req.body);
    const result = await repollCatalogFulfillmentOrder(fulfillmentOrderId, scope);
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_fulfillment_order_repolled", "catalog",
      "Re-polled a durable BOSS fulfillment operation; no operation was submitted", req,
      "service_fulfillment_order", fulfillmentOrderId, { ...scope, operationId: result.operationId });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog-fulfillment/orders/:fulfillmentOrderId/retry", requireAdmin, async (req, res) => {
  try {
    const fulfillmentOrderId = z.string().uuid().parse(req.params.fulfillmentOrderId);
    const input = catalogFulfillmentScopeSchema.extend({ operationId: z.string().uuid() }).strict().parse(req.body);
    const result = await retryCatalogFulfillmentOperation(fulfillmentOrderId, input.operationId, input);
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_fulfillment_safe_retry_requested", "catalog",
      "Requested recovery using the operation's original durable idempotency key", req,
      "service_fulfillment_order", fulfillmentOrderId, {
        ...input,
        idempotencyKeyReused: result.idempotencyKeyReused,
        dispatched: result.dispatched,
      });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog-fulfillment/orders/:fulfillmentOrderId/manual-resolution", requireAdmin, async (req, res) => {
  try {
    const fulfillmentOrderId = z.string().uuid().parse(req.params.fulfillmentOrderId);
    const input = catalogFulfillmentScopeSchema.extend({ note: z.string().trim().min(3).max(500) }).strict().parse(req.body);
    const result = await markCatalogFulfillmentManualResolution(fulfillmentOrderId, input.note, input);
    const actor = req.user as User;
    await logUserActivity(actor.id, "catalog_fulfillment_manual_resolution_marked", "catalog",
      "Marked partial or ambiguous fulfillment for manual resolution; no operation was resent", req,
      "service_fulfillment_order", fulfillmentOrderId, {
        brandId: input.brandId, environment: input.environment, remediationCode: "MANUAL_RESOLUTION_REQUIRED",
      });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog-fulfillment/observations/:observationId/acknowledge", requireAdmin, async (req, res) => {
  try {
    const observationId = z.string().uuid().parse(req.params.observationId);
    const input = catalogFulfillmentScopeSchema.extend({ note: z.string().trim().min(3).max(500) }).strict().parse(req.body);
    const actor = req.user as User;
    const result = await acknowledgeCatalogFulfillmentDrift(observationId, actor.id, input.note, input);
    await logUserActivity(actor.id, "catalog_fulfillment_drift_acknowledged", "catalog",
      "Acknowledged catalog fulfillment drift for operator follow-up", req,
      "catalog_fulfillment_observation", observationId, {
        brandId: input.brandId, environment: input.environment, note: input.note,
      });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog/sync", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.parse(req.body);
    const result = await syncBossCatalog(input.brandId, input.environment);
    const actor = req.user as User;
    await logUserActivity(actor.id, "boss_catalog_sync_requested", "catalog",
      `Synchronized BOSS catalog for ${input.brandId}/${input.environment}`, req,
      "boss_brand_config", input.brandId, { ...input, result });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.get("/catalog/offerings", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.extend({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional(),
    }).parse(req.query);
    res.json(await listBossCatalogOfferings(input));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/reconcile", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.parse(req.body);
    res.json(await reconcileBossOrders(input.brandId, input.environment, "manual"));
  } catch (error) {
    sendError(res, error);
  }
});

const assignmentSchema = z.object({
  brandId: z.string().uuid().optional(),
  environment: environmentSchema.optional(),
  userId: z.string().uuid(),
  serviceProfileId: z.string().uuid(),
  source: z.string().min(1).max(80).default("admin"),
  reason: z.string().max(300).optional(),
  externalTemplateId: z.string().min(1).max(200).optional(),
  templateVersion: z.string().max(100).optional(),
});

bossAdminRouter.post("/assignments", requireAdmin, async (req, res) => {
  try {
    const input = assignmentSchema.parse(req.body);
    const actor = req.user as User;
    const assignment = await assignServiceTemplate({ ...input, assignedByUserId: actor.id });
    res.status(201).json({
      id: assignment.id, userId: assignment.userId, serviceProfileId: assignment.serviceProfileId,
      revision: assignment.revision, externalTemplateId: assignment.externalTemplateId,
    });
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/catalog/profile-mappings", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.extend({
      offeringId: z.string().uuid(),
      serviceProfileId: z.string().uuid(),
      // Mapping must be sourced from the exact technical revision shown to the
      // operator; service-profile identity alone is not a revision selection.
      technicalRevisionId: technicalRevisionIdSchema,
      reason: z.string().trim().min(3).max(500),
    }).strict().parse(req.body);
    const mapped = await mapServiceProfileToBossOffering(input);
    const actor = req.user as User;
    await logUserActivity(actor.id, "boss_catalog_profile_mapping_changed", "catalog",
      input.reason, req, "boss_catalog_offering", mapped.id, {
        brandId: input.brandId,
        environment: input.environment,
        serviceProfileId: input.serviceProfileId,
        technicalRevisionId: input.technicalRevisionId,
        offeringId: mapped.id,
        offeringVersion: mapped.version,
      });
    res.status(200).json({
      offeringId: mapped.id,
      serviceProfileId: mapped.serviceProfileId,
      technicalRevisionId: input.technicalRevisionId,
      sourceState: mapped.sourceState,
      lifecycleStatus: mapped.lifecycleStatus,
    });
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.get("/assignments/:userId/alignment", requireAdmin, async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    res.json(await getServiceTemplateAlignment(userId));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.get("/inventory/search", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.extend({
      status: z.string().max(30).optional(),
      npa: z.coerce.number().int().min(100).max(999).optional(),
      perPage: z.coerce.number().int().min(1).max(100).optional(),
    }).parse(req.query);
    res.json(await searchBossInventory(input.brandId, input.environment, input));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/inventory/hold", requireAdmin, async (req, res) => {
  try {
    const input = brandEnvironmentSchema.extend({
      userId: z.string().uuid(),
      resourceId: z.string().uuid(),
      idempotencyKey: z.string().min(8).max(200),
      holdMinutes: z.number().int().min(1).max(60).optional(),
    }).parse(req.body);
    res.status(201).json(await holdInventoryResource(input));
  } catch (error) {
    sendError(res, error);
  }
});

bossAdminRouter.post("/inventory/holds/:holdId/release", requireAdmin, async (req, res) => {
  try {
    const holdId = z.string().uuid().parse(req.params.holdId);
    const owner = brandEnvironmentSchema.extend({ userId: z.string().uuid() }).parse(req.body);
    await releaseInventoryHold(holdId, owner);
    res.status(204).end();
  } catch (error) {
    sendError(res, error);
  }
});

const createLineSchema = z.object({
  brandId: z.string().uuid(),
  userId: z.string().uuid(),
  idempotencyKey: z.string().min(8).max(200),
  contact: z.object({
    city: z.string().max(100).optional(),
    stateOrProvince: z.string().max(100).optional(),
    postCode: z.string().max(30).optional(),
    street1: z.string().max(200).optional(),
    street2: z.string().max(200).optional(),
  }),
  supportingResources: z.array(z.object({
    name: z.enum(["MSISDN", "ESIM", "PSIM"]),
    id: z.string().min(1).max(100),
    status: z.literal("HOLD"),
  })).max(3).optional(),
});

/** Initial reversible operation: staging-only and simulation unless all repository gates pass. */
bossAdminRouter.post("/orders/create-line-staging", requireAdmin, async (req, res) => {
  try {
    const input = createLineSchema.parse(req.body);
    const actor = req.user as User;
    const result = await createStagingLineOrder({ ...input, requestedByUserId: actor.id });
    res.status(result.replayed ? 200 : 202).json({
      id: result.order.id,
      status: result.order.status,
      replayed: result.replayed,
      outbound: result.outbound,
    });
  } catch (error) {
    sendError(res, error);
  }
});