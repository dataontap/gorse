import type { Express, Request, Response, RequestHandler } from "express";
import type { z } from "zod";

import {
  requirePartner,
  getPartnerOrgScope,
  getEffectiveRole,
} from "./middleware/auth";
import {
  denyIfBlocked,
  makeEnsurePartnerCanAccessBrand,
  type GetBrandFn,
} from "./middleware/partner-scope";
import {
  beginDecision as defaultBeginDecision,
  DecisionRationaleError,
} from "./middleware/decision-log";

/**
 * Partner-scoped route registrar (Task #204).
 *
 * Every route registered here was previously inlined inside
 * `registerRoutes()` in `server/routes.ts`. They were extracted into this
 * registrar to satisfy two requirements:
 *
 *   1. Code review for Task #204 required automated tests that exercise the
 *      *real* production handlers (not hand-rolled lookalikes). By taking
 *      the storage layer, schemas, decision-log, and document-upload
 *      middleware as injected dependencies, the same registrar can be
 *      mounted against either the production storage module or an
 *      in-memory mock, so tests/partner-org-scope.test.ts assert the actual
 *      partner-scoping behavior.
 *
 *   2. The Partner role (Task #193) needs identical org-scoping semantics
 *      across ~17 endpoints (brands, brand-network-configs, wholesale-
 *      contracts incl. document upload/delete, brand-payment-methods,
 *      activity-dashboard, wnoc/organizations, wnoc/brands). Centralizing
 *      them keeps the guard pattern uniform and makes future audits
 *      tractable.
 *
 * Behavioural notes:
 *   - The activity-dashboard handlers now call `denyIfBlocked` so a partner
 *     without an organizationId gets 403 instead of seeing global staff
 *     activity. This matches the Task #204 specification ("partners without
 *     an org get 403" for every Partner-guarded route family).
 *   - Decision-log writes use the injectable `beginDecision` so tests can
 *     stub the rationale gate; production passes the real one.
 */

export type PartnerRouteDeps = {
  // Brands
  getBrand: GetBrandFn;
  getBrands: () => Promise<any[]>;
  getBrandsByOrganization: (orgId: string) => Promise<any[]>;
  createBrand: (data: any) => Promise<any>;
  updateBrand: (id: string, data: any) => Promise<any | undefined>;
  deleteBrand: (id: string) => Promise<any>;
  setBrandServiceProfiles: (brandId: string, ids: string[]) => Promise<any>;
  getProfileIdsAllowedByBrandContracts: (brandId: string) => Promise<string[]>;

  // Wholesale contracts
  getWholesaleContract: (id: string) => Promise<any>;
  getWholesaleContracts: () => Promise<any[]>;
  getWholesaleContractsByBrand: (brandId: string) => Promise<any[]>;
  createWholesaleContract: (data: any) => Promise<any>;
  updateWholesaleContract: (id: string, data: any) => Promise<any | undefined>;
  deleteWholesaleContract: (id: string) => Promise<any>;
  setWholesaleContractDocument: (
    id: string,
    doc: { documentUrl: string; documentFilename: string } | null,
  ) => Promise<any>;
  setContractServiceProfiles: (contractId: string, ids: string[]) => Promise<any>;

  // Brand network configs (partner-readable subset)
  getBrandNetworkConfigs: (brandId?: string) => Promise<any[]>;
  getBrandNetworkConfigsByType: (brandId: string, configType: string) => Promise<any[]>;

  // Brand payment methods
  getBrandPaymentMethod: (id: string) => Promise<any>;
  getBrandPaymentMethods: () => Promise<any[]>;
  getBrandPaymentMethodsByBrand: (brandId: string) => Promise<any[]>;
  createBrandPaymentMethod: (data: any) => Promise<any>;
  updateBrandPaymentMethod: (id: string, data: any) => Promise<any | undefined>;
  deleteBrandPaymentMethod: (id: string) => Promise<any>;

  // Organizations
  getOrganizations: () => Promise<any[]>;

  // Activity dashboard (storage methods)
  getActivityFeed: (opts: any) => Promise<any>;
  getActivityLeaderboard: (window: string, limit: number) => Promise<any>;
  getActivityStats: (window: string) => Promise<any>;
  getActivityCreators: () => Promise<any>;

  // Document upload (multer in production; a JSON-driven simulator in tests)
  documentUploadMiddleware: RequestHandler;
  safeUnlinkInContractsDir: (urlOrPath: string) => void;

  // Zod schemas — production passes the real ones from @shared/schema; tests
  // pass permissive z.any() stubs so they don't have to import drizzle.
  insertBrandSchema: z.ZodTypeAny;
  insertBrandPaymentMethodSchema: z.ZodTypeAny;
  insertWholesaleContractSchema: z.ZodTypeAny;

  // Decision-log gate (override in tests to skip the rationale requirement).
  beginDecision?: typeof defaultBeginDecision;
};

export function registerPartnerScopedRoutes(app: Express, deps: PartnerRouteDeps) {
  const ensurePartnerCanAccessBrand = makeEnsurePartnerCanAccessBrand(deps.getBrand);
  const beginDecision = deps.beginDecision ?? defaultBeginDecision;

  const {
    getBrand,
    getBrands,
    getBrandsByOrganization,
    createBrand,
    updateBrand,
    deleteBrand,
    setBrandServiceProfiles,
    getProfileIdsAllowedByBrandContracts,
    getWholesaleContract,
    getWholesaleContracts,
    getWholesaleContractsByBrand,
    createWholesaleContract,
    updateWholesaleContract,
    deleteWholesaleContract,
    setWholesaleContractDocument,
    setContractServiceProfiles,
    getBrandNetworkConfigs,
    getBrandNetworkConfigsByType,
    getBrandPaymentMethod,
    getBrandPaymentMethods,
    getBrandPaymentMethodsByBrand,
    createBrandPaymentMethod,
    updateBrandPaymentMethod,
    deleteBrandPaymentMethod,
    getOrganizations,
    getActivityFeed,
    getActivityLeaderboard,
    getActivityStats,
    getActivityCreators,
    documentUploadMiddleware,
    safeUnlinkInContractsDir,
    insertBrandSchema,
    insertBrandPaymentMethodSchema,
    insertWholesaleContractSchema,
  } = deps;

  // ==================== Real-Time Activity Dashboard ====================
  // Task #204: deny mis-provisioned partners (no org) so global staff
  // activity isn't surfaced to them. Admin/owner are still unscoped.
  app.get("/api/admin/activity-dashboard/feed", requirePartner, async (req, res) => {
    try {
      if (!denyIfBlocked(getPartnerOrgScope(req), res)) return;
      const typeParam = (req.query.type as string) || "both";
      const type = typeParam === "plan" || typeParam === "template" ? typeParam : "both";
      const userId = (req.query.userId as string) || undefined;
      const limit = req.query.limit
        ? Math.min(parseInt(String(req.query.limit), 10) || 50, 200)
        : 50;
      const cursor = (req.query.cursor as string) || undefined;
      const feed = await getActivityFeed({ type, userId, limit, cursor });
      res.json(feed);
    } catch (error) {
      console.error("Error fetching activity feed:", error);
      res.status(500).json({ error: "Failed to fetch activity feed" });
    }
  });

  app.get("/api/admin/activity-dashboard/leaderboard", requirePartner, async (req, res) => {
    try {
      if (!denyIfBlocked(getPartnerOrgScope(req), res)) return;
      const window = (req.query.window as string) || "7d";
      const limit = req.query.limit
        ? Math.min(parseInt(String(req.query.limit), 10) || 10, 100)
        : 10;
      const leaderboard = await getActivityLeaderboard(window, limit);
      res.json(leaderboard);
    } catch (error) {
      console.error("Error fetching activity leaderboard:", error);
      res.status(500).json({ error: "Failed to fetch leaderboard" });
    }
  });

  app.get("/api/admin/activity-dashboard/stats", requirePartner, async (req, res) => {
    try {
      if (!denyIfBlocked(getPartnerOrgScope(req), res)) return;
      const window = (req.query.window as string) || "7d";
      const stats = await getActivityStats(window);
      res.json(stats);
    } catch (error) {
      console.error("Error fetching activity stats:", error);
      res.status(500).json({ error: "Failed to fetch activity stats" });
    }
  });

  app.get("/api/admin/activity-dashboard/creators", requirePartner, async (req, res) => {
    try {
      if (!denyIfBlocked(getPartnerOrgScope(req), res)) return;
      const creators = await getActivityCreators();
      res.json(creators);
    } catch (error) {
      console.error("Error fetching activity creators:", error);
      res.status(500).json({ error: "Failed to fetch creators" });
    }
  });

  // ==================== Brands ====================
  app.get("/api/admin/brands", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const allBrands = scope ? await getBrandsByOrganization(scope) : await getBrands();
      res.json(allBrands || []);
    } catch (error) {
      console.error("Error fetching brands:", error);
      res.status(500).json({ error: "Failed to fetch brands" });
    }
  });

  app.post("/api/admin/brands", requirePartner, async (req, res) => {
    try {
      const { serviceProfileIds, ...brandBody } = (req.body ?? {}) as {
        serviceProfileIds?: string[];
      } & Record<string, unknown>;
      const validated = insertBrandSchema.parse(brandBody) as Record<string, any>;
      const createScope = getPartnerOrgScope(req);
      if (!denyIfBlocked(createScope, res)) return;
      if (createScope) {
        validated.organizationId = createScope;
      }
      if (validated.networkDisplayName && validated.networkDisplayName.length > 15) {
        return res.status(400).json({ error: "Network display name must be 15 characters or fewer" });
      }
      if (validated.esimAllowance != null && (validated.esimAllowance < 0 || validated.esimAllowance > 100)) {
        return res.status(400).json({ error: "eSIM allowance must be between 0 and 100" });
      }
      const wantsProfiles =
        Array.isArray(serviceProfileIds) && getEffectiveRole(req) === "owner";
      if (wantsProfiles && serviceProfileIds!.length > 0) {
        return res.status(400).json({
          error:
            "A new brand has no wholesale contracts yet — first create the brand and its contracts, then assign allowed Service Profiles.",
          invalidProfileIds: serviceProfileIds,
        });
      }
      const brand = await createBrand(validated);
      if (wantsProfiles) {
        await setBrandServiceProfiles(brand.id, serviceProfileIds!);
      }
      res.status(201).json(brand);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error creating brand:", error);
      res.status(500).json({ error: "Failed to create brand" });
    }
  });

  app.put("/api/admin/brands/:id", requirePartner, async (req, res) => {
    try {
      let decisionCtx;
      try {
        decisionCtx = beginDecision(req);
      } catch (e: any) {
        if (e instanceof DecisionRationaleError)
          return res.status(422).json({ error: e.message, details: e.details });
        throw e;
      }
      const partialSchema = (insertBrandSchema as any).partial();
      const { serviceProfileIds, ...brandBody } = decisionCtx.body as {
        serviceProfileIds?: string[];
      } & Record<string, unknown>;
      const validated = partialSchema.parse(brandBody) as Record<string, any>;
      const editScope = getPartnerOrgScope(req);
      if (!denyIfBlocked(editScope, res)) return;
      if (!(await ensurePartnerCanAccessBrand(editScope, req.params.id, res))) return;
      if (editScope) {
        validated.organizationId = editScope;
      }
      if (validated.networkDisplayName && validated.networkDisplayName.length > 15) {
        return res.status(400).json({ error: "Network display name must be 15 characters or fewer" });
      }
      if (validated.esimAllowance != null && (validated.esimAllowance < 0 || validated.esimAllowance > 100)) {
        return res.status(400).json({ error: "eSIM allowance must be between 0 and 100" });
      }

      const isOwner = getEffectiveRole(req) === "owner";
      if (isOwner && Array.isArray(serviceProfileIds)) {
        const allowedByContracts = await getProfileIdsAllowedByBrandContracts(req.params.id);
        const allowedSet = new Set(allowedByContracts);
        const invalid = serviceProfileIds.filter((id) => !allowedSet.has(id));
        if (invalid.length > 0) {
          return res.status(400).json({
            error: "Some profiles are not permitted by this brand's wholesale contracts",
            invalidProfileIds: invalid,
          });
        }
      }

      const before = await getBrand(req.params.id);
      const updated = await updateBrand(req.params.id, validated);
      if (!updated) return res.status(404).json({ error: "Brand not found" });
      if (isOwner && Array.isArray(serviceProfileIds)) {
        await setBrandServiceProfiles(req.params.id, serviceProfileIds);
      }
      await decisionCtx.record({
        actionKind: "brand.update",
        targetKind: "brand",
        targetId: req.params.id,
        targetLabel: (updated as any).name ?? (before as any)?.name ?? null,
        before,
        after: updated,
      });
      res.json(updated);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error updating brand:", error);
      res.status(500).json({ error: "Failed to update brand" });
    }
  });

  app.delete("/api/admin/brands/:id", requirePartner, async (req, res) => {
    try {
      const delScope = getPartnerOrgScope(req);
      if (!denyIfBlocked(delScope, res)) return;
      if (!(await ensurePartnerCanAccessBrand(delScope, req.params.id, res))) return;
      let decisionCtx;
      try {
        decisionCtx = beginDecision(req);
      } catch (e: any) {
        if (e instanceof DecisionRationaleError)
          return res.status(422).json({ error: e.message, details: e.details });
        throw e;
      }
      const before = await getBrand(req.params.id);
      await deleteBrand(req.params.id);
      await decisionCtx.record({
        actionKind: "brand.delete",
        targetKind: "brand",
        targetId: req.params.id,
        targetLabel: (before as any)?.name ?? null,
        before,
        after: null,
      });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting brand:", error);
      res.status(500).json({ error: "Failed to delete brand" });
    }
  });

  // ==================== Brand Network Configs (read-only for partners) ====================
  app.get("/api/admin/brand-network-configs", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const brandId = req.query.brandId as string | undefined;
      if (scope) {
        if (!brandId) {
          const orgBrands = await getBrandsByOrganization(scope);
          const ids = new Set(orgBrands.map((b: any) => b.id));
          const all = await getBrandNetworkConfigs();
          return res.json((all || []).filter((c: any) => ids.has(c.brandId)));
        }
        if (!(await ensurePartnerCanAccessBrand(scope, brandId, res))) return;
      }
      const configs = await getBrandNetworkConfigs(brandId);
      res.json(configs || []);
    } catch (error) {
      console.error("Error fetching brand network configs:", error);
      res.status(500).json({ error: "Failed to fetch network configurations" });
    }
  });

  app.get("/api/admin/brand-network-configs/by-type", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const { brandId, configType } = req.query as { brandId: string; configType: string };
      if (!brandId || !configType)
        return res.status(400).json({ error: "brandId and configType are required" });
      if (!(await ensurePartnerCanAccessBrand(scope, brandId, res))) return;
      const configs = await getBrandNetworkConfigsByType(brandId, configType);
      res.json(configs || []);
    } catch (error) {
      console.error("Error fetching brand network configs by type:", error);
      res.status(500).json({ error: "Failed to fetch network configurations" });
    }
  });

  // ==================== Wholesale Contracts ====================
  app.get("/api/admin/wholesale-contracts", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const brandId = req.query.brandId as string | undefined;
      if (scope) {
        if (brandId) {
          if (!(await ensurePartnerCanAccessBrand(scope, brandId, res))) return;
          return res.json((await getWholesaleContractsByBrand(brandId)) || []);
        }
        const orgBrands = await getBrandsByOrganization(scope);
        const ids = new Set(orgBrands.map((b: any) => b.id));
        const all = await getWholesaleContracts();
        return res.json((all || []).filter((c: any) => ids.has(c.brandId)));
      }
      const contracts = brandId
        ? await getWholesaleContractsByBrand(brandId)
        : await getWholesaleContracts();
      res.json(contracts || []);
    } catch (error) {
      console.error("Error fetching wholesale contracts:", error);
      res.status(500).json({ error: "Failed to fetch wholesale contracts" });
    }
  });

  app.get("/api/admin/wholesale-contracts/:id", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const contract = await getWholesaleContract(req.params.id);
      if (!contract) return res.status(404).json({ error: "Contract not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, contract.brandId, res))) return;
      res.json(contract);
    } catch (error) {
      console.error("Error fetching wholesale contract:", error);
      res.status(500).json({ error: "Failed to fetch contract" });
    }
  });

  app.post("/api/admin/wholesale-contracts", requirePartner, async (req, res) => {
    try {
      const { serviceProfileIds, ...contractBody } = (req.body ?? {}) as {
        serviceProfileIds?: string[];
      } & Record<string, unknown>;
      const validated = insertWholesaleContractSchema.parse(contractBody) as Record<string, any>;
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      if (!(await ensurePartnerCanAccessBrand(scope, validated.brandId, res))) return;
      const contract = await createWholesaleContract(validated);
      if (Array.isArray(serviceProfileIds) && getEffectiveRole(req) === "owner") {
        await setContractServiceProfiles(contract.id, serviceProfileIds);
      }
      res.status(201).json(contract);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error creating wholesale contract:", error);
      res.status(500).json({ error: "Failed to create contract" });
    }
  });

  app.put("/api/admin/wholesale-contracts/:id", requirePartner, async (req, res) => {
    try {
      let decisionCtx;
      try {
        decisionCtx = beginDecision(req);
      } catch (e: any) {
        if (e instanceof DecisionRationaleError)
          return res.status(422).json({ error: e.message, details: e.details });
        throw e;
      }
      const partialSchema = (insertWholesaleContractSchema as any).partial();
      const { serviceProfileIds, ...contractBody } = decisionCtx.body as {
        serviceProfileIds?: string[];
      } & Record<string, unknown>;
      const validated = partialSchema.parse(contractBody) as Record<string, any>;
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const existing = await getWholesaleContract(req.params.id);
      if (!existing) return res.status(404).json({ error: "Contract not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, existing.brandId, res))) return;
      if (validated.brandId && validated.brandId !== existing.brandId) {
        if (!(await ensurePartnerCanAccessBrand(scope, validated.brandId, res))) return;
      }
      const before = existing;
      const updated = await updateWholesaleContract(req.params.id, validated);
      if (!updated) return res.status(404).json({ error: "Contract not found" });
      if (Array.isArray(serviceProfileIds) && getEffectiveRole(req) === "owner") {
        await setContractServiceProfiles(req.params.id, serviceProfileIds);
      }
      await decisionCtx.record({
        actionKind: "wholesale_contract.update",
        targetKind: "wholesale_contract",
        targetId: req.params.id,
        targetLabel: (updated as any)?.name ?? (before as any)?.name ?? null,
        before,
        after: updated,
      });
      res.json(updated);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error updating wholesale contract:", error);
      res.status(500).json({ error: "Failed to update contract" });
    }
  });

  app.delete("/api/admin/wholesale-contracts/:id", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const existing = await getWholesaleContract(req.params.id);
      if (!existing) return res.status(404).json({ error: "Contract not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, existing.brandId, res))) return;
      let decisionCtx;
      try {
        decisionCtx = beginDecision(req);
      } catch (e: any) {
        if (e instanceof DecisionRationaleError)
          return res.status(422).json({ error: e.message, details: e.details });
        throw e;
      }
      const before = existing;
      await deleteWholesaleContract(req.params.id);
      await decisionCtx.record({
        actionKind: "wholesale_contract.delete",
        targetKind: "wholesale_contract",
        targetId: req.params.id,
        targetLabel: (before as any)?.name ?? null,
        before,
        after: null,
      });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting wholesale contract:", error);
      res.status(500).json({ error: "Failed to delete contract" });
    }
  });

  // ==================== Wholesale Contract Document Upload ====================
  app.post(
    "/api/admin/wholesale-contracts/:id/document",
    requirePartner,
    documentUploadMiddleware,
    async (req, res) => {
      try {
        if (!req.file) return res.status(400).json({ error: "No file uploaded" });
        const docScope = getPartnerOrgScope(req);
        if (docScope === "__BLOCKED__") {
          safeUnlinkInContractsDir(req.file.filename);
          return res.status(403).json({ error: "Partner is not assigned to an organization" });
        }
        const existing = await getWholesaleContract(req.params.id);
        if (existing && docScope) {
          const brand = await getBrand(existing.brandId);
          if (!brand || brand.organizationId !== docScope) {
            safeUnlinkInContractsDir(req.file.filename);
            return res.status(403).json({ error: "Brand is outside your organization scope" });
          }
        }
        if (!existing) {
          safeUnlinkInContractsDir(req.file.filename);
          return res.status(404).json({ error: "Contract not found" });
        }
        if (existing.documentUrl) {
          safeUnlinkInContractsDir(existing.documentUrl);
        }
        const documentUrl = `/uploads/contracts/${req.file.filename}`;
        const updated = await setWholesaleContractDocument(req.params.id, {
          documentUrl,
          documentFilename: req.file.originalname,
        });
        res.json(updated);
      } catch (error: any) {
        console.error("Error uploading contract document:", error);
        res.status(500).json({ error: error?.message || "Failed to upload document" });
      }
    },
  );

  app.delete("/api/admin/wholesale-contracts/:id/document", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const existing = await getWholesaleContract(req.params.id);
      if (!existing) return res.status(404).json({ error: "Contract not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, existing.brandId, res))) return;
      if (existing.documentUrl) {
        safeUnlinkInContractsDir(existing.documentUrl);
      }
      const updated = await setWholesaleContractDocument(req.params.id, null);
      res.json(updated);
    } catch (error) {
      console.error("Error removing contract document:", error);
      res.status(500).json({ error: "Failed to remove document" });
    }
  });

  // ==================== Brand Payment Methods ====================
  app.get("/api/admin/brand-payment-methods", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const brandId = req.query.brandId as string | undefined;
      if (scope) {
        if (brandId) {
          if (!(await ensurePartnerCanAccessBrand(scope, brandId, res))) return;
          return res.json((await getBrandPaymentMethodsByBrand(brandId)) || []);
        }
        const orgBrands = await getBrandsByOrganization(scope);
        const ids = new Set(orgBrands.map((b: any) => b.id));
        const all = await getBrandPaymentMethods();
        return res.json((all || []).filter((m: any) => ids.has(m.brandId)));
      }
      const methods = brandId
        ? await getBrandPaymentMethodsByBrand(brandId)
        : await getBrandPaymentMethods();
      res.json(methods || []);
    } catch (error) {
      console.error("Error fetching brand payment methods:", error);
      res.status(500).json({ error: "Failed to fetch payment methods" });
    }
  });

  app.get("/api/admin/brand-payment-methods/:id", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const pm = await getBrandPaymentMethod(req.params.id);
      if (!pm) return res.status(404).json({ error: "Payment method not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, pm.brandId, res))) return;
      res.json(pm);
    } catch (error) {
      console.error("Error fetching brand payment method:", error);
      res.status(500).json({ error: "Failed to fetch payment method" });
    }
  });

  app.post("/api/admin/brand-payment-methods", requirePartner, async (req, res) => {
    try {
      const validated = insertBrandPaymentMethodSchema.parse(req.body) as Record<string, any>;
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      if (!(await ensurePartnerCanAccessBrand(scope, validated.brandId, res))) return;
      const pm = await createBrandPaymentMethod(validated);
      res.status(201).json(pm);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error creating brand payment method:", error);
      res.status(500).json({ error: "Failed to create payment method" });
    }
  });

  app.put("/api/admin/brand-payment-methods/:id", requirePartner, async (req, res) => {
    try {
      const validated = (insertBrandPaymentMethodSchema as any).partial().parse(req.body) as Record<string, any>;
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const existing = await getBrandPaymentMethod(req.params.id);
      if (!existing) return res.status(404).json({ error: "Payment method not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, existing.brandId, res))) return;
      if (validated.brandId && validated.brandId !== existing.brandId) {
        if (!(await ensurePartnerCanAccessBrand(scope, validated.brandId, res))) return;
      }
      const updated = await updateBrandPaymentMethod(req.params.id, validated);
      if (!updated) return res.status(404).json({ error: "Payment method not found" });
      res.json(updated);
    } catch (error: any) {
      if (error?.name === "ZodError")
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      console.error("Error updating brand payment method:", error);
      res.status(500).json({ error: "Failed to update payment method" });
    }
  });

  app.delete("/api/admin/brand-payment-methods/:id", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const existing = await getBrandPaymentMethod(req.params.id);
      if (!existing) return res.status(404).json({ error: "Payment method not found" });
      if (!(await ensurePartnerCanAccessBrand(scope, existing.brandId, res))) return;
      await deleteBrandPaymentMethod(req.params.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting brand payment method:", error);
      res.status(500).json({ error: "Failed to delete payment method" });
    }
  });

  // ==================== WNOC pickers ====================
  app.get("/api/wnoc/organizations", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const orgs = await getOrganizations();
      const filtered = scope ? (orgs || []).filter((o: any) => o.id === scope) : orgs || [];
      res.json(filtered);
    } catch (error) {
      console.error("Error fetching wnoc organizations:", error);
      res.json([]);
    }
  });

  app.get("/api/wnoc/brands", requirePartner, async (req, res) => {
    try {
      const scope = getPartnerOrgScope(req);
      if (!denyIfBlocked(scope, res)) return;
      const data = scope ? await getBrandsByOrganization(scope) : await getBrands();
      res.json(data || []);
    } catch (error) {
      console.error("Error fetching wnoc brands:", error);
      res.json([]);
    }
  });
}
