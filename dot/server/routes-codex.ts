import type { Express, Request, Response } from "express";
import { Router } from "express";
import { requireAdmin, requireOwner } from "./middleware/auth";
import {
  getCodexCounts,
  getCodexEntry,
  getCodexStatus,
  listCodexEntries,
  regenerateCodex,
} from "./codex-storage";
import { CODEX_KINDS, type CodexKind } from "@shared/schema";

/**
 * Routes for the Developer Codex (Task #170).
 *
 *   GET  /api/admin/codex                  list+search+paginate (admin)
 *   GET  /api/admin/codex/status           last-run timestamp + counts (admin)
 *   GET  /api/admin/codex/:kind/:name      single entry detail (admin)
 *   POST /api/admin/codex/refresh          regenerate now (owner only)
 */
export function registerCodexRoutes(app: Express): Router {
  const router = Router();

  router.get("/status", requireAdmin, async (_req: Request, res: Response) => {
    try {
      const [counts, status] = await Promise.all([getCodexCounts(), Promise.resolve(getCodexStatus())]);
      res.json({ ...status, counts });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to load codex status", message: error.message });
    }
  });

  router.get("/", requireAdmin, async (req: Request, res: Response) => {
    try {
      const kindRaw = typeof req.query.kind === "string" ? req.query.kind : undefined;
      const kind = kindRaw && CODEX_KINDS.includes(kindRaw as CodexKind) ? (kindRaw as CodexKind) : undefined;
      const search = typeof req.query.q === "string" ? req.query.q : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 100;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      const result = await listCodexEntries({ kind, search, limit, offset });
      res.json({ data: result.entries, meta: { total: result.total, limit, offset } });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to list codex entries", message: error.message });
    }
  });

  router.get("/:kind/:name", requireAdmin, async (req: Request, res: Response) => {
    try {
      const kind = req.params.kind as CodexKind;
      if (!CODEX_KINDS.includes(kind)) {
        return res.status(400).json({ error: `Invalid kind. Must be one of: ${CODEX_KINDS.join(", ")}` });
      }
      const entry = await getCodexEntry(kind, decodeURIComponent(req.params.name));
      if (!entry) return res.status(404).json({ error: "Not found" });
      res.json({ data: entry });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to load entry", message: error.message });
    }
  });

  router.post("/refresh", requireOwner, async (_req: Request, res: Response) => {
    try {
      const result = await regenerateCodex();
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("[codex] refresh failed:", error);
      res.status(500).json({ success: false, error: "Failed to regenerate codex", message: error.message });
    }
  });

  app.use("/api/admin/codex", router);
  return router;
}
