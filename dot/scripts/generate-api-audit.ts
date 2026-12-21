/**
 * Generate `docs/api-audit.md` by booting the Express app, registering all
 * routes via `registerRoutes`, walking the resulting router stack, and
 * reconciling against `README.md`.
 *
 * Run with:
 *   npx tsx scripts/generate-api-audit.ts
 */
import express from "express";
import fs from "fs";
import path from "path";
import { registerRoutes } from "../server/routes";
import { buildAudit, generateMarkdownReport } from "../server/api-audit";

async function main() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: false, limit: "10mb" }));

  // Stub passport-style helpers required by some middleware checks
  app.use((req, _res, next) => {
    if (typeof (req as any).isAuthenticated !== "function") {
      (req as any).isAuthenticated = () => false;
    }
    next();
  });

  await registerRoutes(app);
  const report = buildAudit(app);
  const md = generateMarkdownReport(report);

  const outDir = path.join(process.cwd(), "docs");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "api-audit.md");
  fs.writeFileSync(outPath, md);

  const { summary } = report;
  console.log(
    `✓ Wrote ${outPath}\n  total=${summary.totalRoutes} documented=${summary.documented} partial=${summary.partial} undocumented=${summary.undocumented} stale=${summary.staleRefs}`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("Failed to generate api-audit:", err);
  process.exit(1);
});
