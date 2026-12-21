import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  CAPTIVE_PORTAL_ENVIRONMENTS,
  captivePortalPolicySchema,
  getCaptivePortalReadiness,
  type CaptivePortalEnvironment,
  type CaptivePortalSettings,
  type CaptivePortalSubscriberPolicyResponse,
} from "@shared/captive-portal";
import {
  CaptivePortalScopeError,
  CaptivePortalStoredPolicyError,
  CaptivePortalValidationError,
  canUserReadCaptivePortalPolicy,
  getCaptivePortalSettings,
  listCaptivePortalSettingsAudit,
  saveCaptivePortalSettings,
} from "./captive-portal-store";
import {
  buildCaptivePortalContext,
  buildCaptivePortalPreview,
} from "./captive-portal-context";
import { getBrand } from "./storage";
import {
  getPartnerOrgScope,
  getEffectiveRole,
  requireAdmin,
  requireAuth,
  requirePartner,
} from "./middleware/auth";
import { denyIfBlocked } from "./middleware/partner-scope";

export type CaptivePortalRouteDeps = {
  getBrand: typeof getBrand;
  getSettings: typeof getCaptivePortalSettings;
  listAudit: typeof listCaptivePortalSettingsAudit;
  saveSettings: typeof saveCaptivePortalSettings;
  buildContext: typeof buildCaptivePortalContext;
  buildPreview: typeof buildCaptivePortalPreview;
  canReadPolicy: typeof canUserReadCaptivePortalPolicy;
};

const productionDeps: CaptivePortalRouteDeps = {
  getBrand,
  getSettings: getCaptivePortalSettings,
  listAudit: listCaptivePortalSettingsAudit,
  saveSettings: saveCaptivePortalSettings,
  buildContext: buildCaptivePortalContext,
  buildPreview: buildCaptivePortalPreview,
  canReadPolicy: canUserReadCaptivePortalPolicy,
};

const environmentSchema = z.enum(CAPTIVE_PORTAL_ENVIRONMENTS);

function parseEnvironment(value: unknown): CaptivePortalEnvironment | null {
  const parsed = environmentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function sendEnvironmentError(res: Response) {
  return res.status(400).json({
    error: "environment must be staging or production",
    code: "invalid_environment",
  });
}

function getActorId(req: Request): string | null {
  return (req.user as { id?: string } | undefined)?.id ?? null;
}

/**
 * The production router and route tests use this same registrar. Tests can
 * replace persistence/context functions without replacing authorization
 * middleware or hand-rolling lookalike handlers.
 */
export function createCaptivePortalRouter(
  overrides: Partial<CaptivePortalRouteDeps> = {},
) {
  const deps: CaptivePortalRouteDeps = { ...productionDeps, ...overrides };
  const router = Router();

  async function ensureBrandReadScope(req: Request, res: Response, brandId: string) {
    const scope = getPartnerOrgScope(req);
    if (!denyIfBlocked(scope, res)) return false;
    const brand = await deps.getBrand(brandId);
    if (!brand) {
      res.status(404).json({ error: "Brand not found", code: "brand_not_found" });
      return false;
    }
    if (scope !== null && brand.organizationId !== scope) {
      res.status(403).json({
        error: "Brand is outside your organization scope",
        code: "brand_outside_organization_scope",
      });
      return false;
    }
    return true;
  }

  async function getConfigResponse(
    brandId: string,
    environment: CaptivePortalEnvironment,
  ) {
    const configuration = await deps.getSettings(brandId, environment);
    return {
      configuration,
      // Keep readiness and desired policy separate: neither a saved URL nor
      // an enabled switch claims that the network now enforces behavior.
      readiness: getCaptivePortalReadiness(environment),
      enforcement: {
        status: configuration.enabled ? "blocked" as const : "not_enabled" as const,
        message: configuration.enabled
          ? "Policy saved; carrier enforcement is blocked pending an authoritative enforcement API."
          : "Captive portal policy is disabled.",
      },
    };
  }

  function getSubscriberPolicyResponse(
    configuration: CaptivePortalSettings,
    environment: CaptivePortalEnvironment,
  ): CaptivePortalSubscriberPolicyResponse {
    return {
      configuration: {
        enabled: configuration.enabled,
        intent: configuration.intent,
        portalUrl: configuration.portalUrl,
        subscriberSections: configuration.subscriberSections,
        actions: configuration.actions,
        refresh: configuration.refresh,
      },
      readiness: getCaptivePortalReadiness(environment),
      enforcement: {
        status: configuration.enabled ? "blocked" : "not_enabled",
        message: configuration.enabled
          ? "Policy saved; carrier enforcement is blocked pending an authoritative enforcement API."
          : "Captive portal policy is disabled.",
      },
    };
  }

  async function readAdminConfiguration(req: Request, res: Response) {
    try {
      const environment = parseEnvironment(req.query.environment);
      if (!environment) return sendEnvironmentError(res);
      if (!(await ensureBrandReadScope(req, res, req.params.brandId))) return;
      res.set("Cache-Control", "no-store, private");
      return res.json(await getConfigResponse(req.params.brandId, environment));
    } catch (error) {
      if (error instanceof CaptivePortalStoredPolicyError) {
        return res.status(500).json({ error: error.message, code: error.code });
      }
      console.error("[captive-portal] configuration read failed:", error);
      return res.status(500).json({ error: "Failed to load captive portal configuration" });
    }
  }

  async function readAdminPreview(req: Request, res: Response) {
    try {
      const environment = parseEnvironment(req.query.environment);
      if (!environment) return sendEnvironmentError(res);
      if (!(await ensureBrandReadScope(req, res, req.params.brandId))) return;
      const configuration = await deps.getSettings(req.params.brandId, environment);
      res.set("Cache-Control", "no-store, private");
      return res.json(deps.buildPreview({
        brandId: req.params.brandId,
        environment,
        configuration,
      }));
    } catch (error) {
      if (error instanceof CaptivePortalStoredPolicyError) {
        return res.status(500).json({ error: error.message, code: error.code });
      }
      console.error("[captive-portal] preview read failed:", error);
      return res.status(500).json({ error: "Failed to load captive portal preview" });
    }
  }

  router.get(
    "/admin/brands/:brandId/captive-portal",
    requirePartner,
    readAdminConfiguration,
  );
  router.get(
    "/admin/brands/:brandId/captive-portal/preview",
    requirePartner,
    readAdminPreview,
  );
  router.get(
    "/admin/brands/:brandId/captive-portal/audit",
    requirePartner,
    async (req, res) => {
      try {
        const environment = parseEnvironment(req.query.environment);
        if (!environment) return sendEnvironmentError(res);
        if (!(await ensureBrandReadScope(req, res, req.params.brandId))) return;
        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
        res.set("Cache-Control", "no-store, private");
        return res.json({
          environment,
          entries: await deps.listAudit(req.params.brandId, environment, limit),
        });
      } catch (error) {
        console.error("[captive-portal] audit read failed:", error);
        return res.status(500).json({ error: "Failed to load captive portal audit" });
      }
    },
  );

  async function writeAdminConfiguration(req: Request, res: Response) {
    try {
      const environment = parseEnvironment(req.body?.environment ?? req.query.environment);
      if (!environment) return sendEnvironmentError(res);
      const actorUserId = getActorId(req);
      if (!actorUserId) return res.status(401).json({ error: "Authentication required" });
      const brand = await deps.getBrand(req.params.brandId);
      if (!brand) {
        return res.status(404).json({ error: "Brand not found", code: "brand_not_found" });
      }

      // Accept the contract directly and also the { policy } envelope used by
      // settings clients. No provider credentials are accepted.
      const candidate = req.body?.policy ?? req.body?.configuration ?? req.body;
      const parsed = captivePortalPolicySchema.safeParse(candidate);
      if (!parsed.success) {
        return res.status(400).json({
          error: "Invalid captive portal policy",
          code: "invalid_captive_portal_policy",
          details: parsed.error.issues,
        });
      }
      const configuration = await deps.saveSettings({
        brandId: req.params.brandId,
        environment,
        policy: parsed.data,
        actorUserId,
      });
      return res.status(200).json({
        configuration,
        readiness: getCaptivePortalReadiness(environment),
        enforcement: {
          status: configuration.enabled ? "blocked" as const : "not_enabled" as const,
          message: configuration.enabled
            ? "Policy saved; carrier enforcement is blocked pending an authoritative enforcement API."
            : "Captive portal policy is disabled.",
        },
      });
    } catch (error) {
      if (error instanceof CaptivePortalValidationError) {
        return res.status(400).json({ error: error.message, code: error.code });
      }
      console.error("[captive-portal] configuration write failed:", error);
      return res.status(500).json({ error: "Failed to save captive portal configuration" });
    }
  }

  router.put(
    "/admin/brands/:brandId/captive-portal",
    requireAdmin,
    writeAdminConfiguration,
  );

  async function readSubscriberPolicy(req: Request, res: Response) {
    try {
      const environment = parseEnvironment(req.query.environment);
      if (!environment) return sendEnvironmentError(res);
      const userId = getActorId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const brandId = typeof req.query.brandId === "string" ? req.query.brandId.trim() : "";
      if (!brandId) {
        return res.status(400).json({
          error: "brandId is required",
          code: "brand_id_required",
        });
      }
      const role = getEffectiveRole(req);
      const privileged = role === "admin" || role === "owner";
      if (!privileged && !(await deps.canReadPolicy(userId, brandId))) {
        return res.status(403).json({
          error: "Brand policy is not available for this user",
          code: "brand_policy_not_owned",
        });
      }
      res.set("Cache-Control", "no-store, private");
      const configuration = await deps.getSettings(brandId, environment);
      return res.json(getSubscriberPolicyResponse(configuration, environment));
    } catch (error) {
      if (error instanceof CaptivePortalStoredPolicyError) {
        return res.status(500).json({ error: error.message, code: error.code });
      }
      console.error("[captive-portal] subscriber policy read failed:", error);
      return res.status(500).json({ error: "Failed to load captive portal policy" });
    }
  }

  // Regular authenticated plan users use this read-only surface. It does not
  // inherit partner/admin organization scope and requires an explicit selected
  // brand authorized by an owned subscription or accessible active plan.
  router.get("/v1/me/captive-portal/policy", requireAuth, readSubscriberPolicy);

  async function readLineContext(req: Request, res: Response) {
    try {
      const environment = parseEnvironment(req.query.environment);
      if (!environment) return sendEnvironmentError(res);
      const userId = getActorId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const context = await deps.buildContext({
        userId,
        environment,
        requestedLineId: req.params.lineId || (req.query.lineId as string | undefined),
        requestedBrandId: req.query.brandId as string | undefined,
      });
      res.set("Cache-Control", "no-store, private");
      return res.json(context);
    } catch (error) {
      if (error instanceof CaptivePortalScopeError) {
        const status = error.code === "line_missing" ? 404 : 403;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      if (error instanceof CaptivePortalStoredPolicyError) {
        return res.status(500).json({ error: error.message, code: error.code });
      }
      console.error("[captive-portal] self context read failed:", error);
      return res.status(500).json({ error: "Failed to load captive portal context" });
    }
  }

  // Authenticated self-service only. There is no anonymous portal lookup and
  // no phone-number/group binding.
  router.get("/v1/me/captive-portal/context", requireAuth, readLineContext);
  // Refresh is a read-only alias while the provider adapter is blocked. It
  // does not claim a refresh stamp, cache a response, or mutate state.
  router.get("/v1/me/captive-portal/refresh", requireAuth, readLineContext);
  router.get("/v1/me/captive-portal/context/:lineId", requireAuth, readLineContext);

  // Deliberately fail-closed: supplied artifacts do not define authenticated
  // event payloads or replay semantics. This handler never writes, claims,
  // deduplicates, refreshes, purchases, or authorizes anything.
  router.post("/captive-portal/events", requireAuth, (req, res) => {
    const environment = parseEnvironment(req.query.environment) ?? "staging";
    res.status(503).json({
      error: "Captive portal event receiver is unavailable",
      code: "missing_receiver_auth_definition",
      readiness: getCaptivePortalReadiness(environment).webhookRefresh,
    });
  });

  return router;
}

export const captivePortalRouter = createCaptivePortalRouter();