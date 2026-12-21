import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePartner, getPartnerOrgScope, getEffectiveRole } from "./middleware/auth";
import { brandReloadService, brandReloadView, editBrandReload, listBrandReloadRows } from "./auto-reload-brands";
import { LiveReloadBlocked } from "./auto-reload-live-test-decision";

const editSchema = z.object({
  version: z.number().int().positive(), enabled: z.boolean().optional(),
  carrierBrandId: z.string().uuid().nullable().optional(),
  triggerId: z.string().uuid().nullable().optional(),
  usageTriggerId: z.string().uuid().nullable().optional(),
}).strict();
export const autoReloadBrandRouter = Router();
autoReloadBrandRouter.use(requireAuth, requirePartner);
autoReloadBrandRouter.use((_req,res,next) => { res.set("Cache-Control","no-store"); next(); });
autoReloadBrandRouter.use(async (req,res,next) => {
  try {
    const org = getPartnerOrgScope(req);
    if (org === "__BLOCKED__") return res.status(403).json({message:"An assigned organization is required"});
    res.locals.brands = await listBrandReloadRows(org);
    next();
  } catch { res.status(503).json({message:"Brand settings storage is unavailable. Publish the additive schema; no purchase was authorized."}); }
});
autoReloadBrandRouter.get("/", (_req,res) => res.json({brands:res.locals.brands.map(brandReloadView)}));
autoReloadBrandRouter.use("/:scopeId", (req,res,next) => {
  const row = res.locals.brands.find((b:any) => b.scope_id === req.params.scopeId);
  if (!row) return res.status(404).json({message:"Brand scope unavailable"});
  res.locals.brand=row; next();
});
autoReloadBrandRouter.get("/:scopeId", async (_req,res) => {
  const row=res.locals.brand;
  res.json({brand:brandReloadView(row),status:await brandReloadService(row).status()});
});
autoReloadBrandRouter.patch("/:scopeId", async (req,res) => {
  try {
    const edit=editSchema.parse(req.body);
    // Carrier bindings affect shared ingress: only platform operators may edit them.
    if (getEffectiveRole(req)==="partner" && ["carrierBrandId","triggerId","usageTriggerId"].some(k=>k in edit)) {
      return res.status(403).json({message:"Carrier bindings require a platform operator; brand preferences remain editable"});
    }
    await editBrandReload(res.locals.brand,req.user!.id,edit);
    res.json({saved:true});
  } catch(e) {
    res.status(e instanceof z.ZodError?400:e instanceof LiveReloadBlocked?409:503)
      .json({message:e instanceof LiveReloadBlocked?e.message:"Settings could not be saved"});
  }
});
autoReloadBrandRouter.post("/:scopeId/evaluate", async (req,res) => {
  if (req.body?.acknowledgeRealCarrierPurchase!==true || Object.keys(req.body).length!==1) {
    return res.status(400).json({message:"Acknowledge real carrier costs before evaluation"});
  }
  try { res.json(await brandReloadService(res.locals.brand).evaluate()); }
  catch(e) { res.status(409).json({message:e instanceof LiveReloadBlocked?e.message:"Evaluation unavailable; no bypass permitted"}); }
});
