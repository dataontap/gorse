import { Router } from "express";
import path from "path";
import fs from "fs";
import archiver from "archiver";
import { requireAuth, requireAdmin } from "./middleware/auth";

export const angularExportRouter = Router();

angularExportRouter.get("/download", requireAdmin, (req, res) => {
  try {
    const exportDir = path.join(process.cwd(), "angular-cms-export");

    const requiredFiles = [
      "package.json",
      "angular.json",
      "tsconfig.json",
      "src/main.ts",
      "src/index.html",
      "src/app/app.component.ts",
      "src/app/services/cms-api.service.ts"
    ];

    const missing = requiredFiles.filter(
      (f) => !fs.existsSync(path.join(exportDir, f))
    );
    if (missing.length > 0) {
      return res.status(500).json({
        error: "Angular export project is incomplete",
        missingFiles: missing
      });
    }

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", "attachment; filename=cms-angular-app.zip");

    const archive = archiver("zip", { zlib: { level: 9 } });

    archive.on("error", (err: Error) => {
      console.error("Archive error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to create zip archive" });
      }
    });

    archive.pipe(res);
    archive.directory(exportDir, "cms-angular-app");
    archive.finalize();
  } catch (error: any) {
    console.error("Export error:", error);
    res.status(500).json({ error: "Failed to export Angular project", message: error.message });
  }
});
