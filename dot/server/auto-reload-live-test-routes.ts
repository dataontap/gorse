import { Router } from "express";
import { requireAuth, requireOwner } from "./middleware/auth";
import { liveReloadService } from "./auto-reload-live-test";

export function createLiveReloadRouters(service: Pick<typeof liveReloadService, "status" | "evaluate" | "cancel"> = liveReloadService) {
  const autoReloadLiveTestRouter = Router();
  autoReloadLiveTestRouter.use(requireAuth, requireOwner);
  autoReloadLiveTestRouter.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  autoReloadLiveTestRouter.get("/", async (_req, res) => {
    res.json(await service.status());
  });
  autoReloadLiveTestRouter.post("/evaluate", async (req, res) => {
    if (req.body?.acknowledgeRealCarrierPurchase !== true ||
        Object.keys(req.body ?? {}).some(key => key !== "acknowledgeRealCarrierPurchase")) {
      res.status(400).json({ message: "Explicit acknowledgement of real carrier purchases is required; target identities are not accepted" });
      return;
    }
    try { res.json(await service.evaluate()); }
    catch { res.status(409).json({ message: "Evaluation is blocked or already running. Check live automatic reload status; no retry bypass is available" }); }
  });
  autoReloadLiveTestRouter.post("/cancel", async (req, res) => {
    if (Object.keys(req.body ?? {}).length) {
      res.status(400).json({ message: "Cancellation does not accept target identities or other fields" });
      return;
    }
    try { res.json(await service.cancel()); }
    catch { res.status(409).json({ message: "Cancellation was not confirmed. A submission may be in progress; refresh status and retry cancellation" }); }
  });
  const selfRouter = Router();
  selfRouter.use(requireAuth);
  selfRouter.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store");
    // Identity ONLY from the authenticated session. Query/body target overrides
    // are never interpreted, and self responses cannot evaluate/cancel.
    if (!req.user?.id) { res.status(401).json({ message: "Authentication required" }); return; }
    if (service === liveReloadService) {
      const { getBrandReloadSelfStatus } = await import("./auto-reload-brands");
      try { res.json(await getBrandReloadSelfStatus(req.user.id)); }
      catch { res.status(503).json({message:"Automatic top-up status unavailable"}); }
    } else res.json(await service.status(req.user.id));
  });
  return { autoReloadLiveTestRouter, selfRouter };
}
export const { autoReloadLiveTestRouter, selfRouter: autoReloadLiveSelfRouter } = createLiveReloadRouters();