import type { Express, Request, Response } from "express";
import { Router } from "express";
import { requireAdmin } from "./middleware/auth";
import {
  buildAudit,
  generateMarkdownReport,
  parseReadmeRefs,
  walkExpressApp,
} from "./api-audit";

export function registerApiAuditRoutes(app: Express): Router {
  const router = Router();

  router.get("/routes", requireAdmin, (req: Request, res: Response) => {
    try {
      const routes = walkExpressApp(app);
      res.json({ data: routes, meta: { count: routes.length } });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to inventory routes", message: error.message });
    }
  });

  router.get("/readme-refs", requireAdmin, (_req: Request, res: Response) => {
    try {
      const refs = parseReadmeRefs();
      res.json({ data: refs, meta: { count: refs.length } });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to parse README", message: error.message });
    }
  });

  router.get("/report", requireAdmin, (req: Request, res: Response) => {
    try {
      const report = buildAudit(app);
      const format = String(req.query.format || "json").toLowerCase();
      if (format === "markdown" || format === "md") {
        const md = generateMarkdownReport(report);
        res.set("Content-Type", "text/markdown; charset=utf-8");
        res.send(md);
        return;
      }
      res.json(report);
    } catch (error: any) {
      res.status(500).json({ error: "Failed to build audit report", message: error.message });
    }
  });

  app.use("/api/admin/api-audit", router);
  return router;
}
