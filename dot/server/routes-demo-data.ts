// server/routes-demo-data.ts
//
// Task #622 — Admin endpoints for the unified demo data lifecycle. Backs the
// Admin console header toggle; the WNOC Intelligence tab seed/clear buttons
// delegate to the same service (see routes-intelligence.ts).

import { Router } from "express";
import { requireAdmin } from "./middleware/auth";
import {
  seedAllDemoData,
  clearAllDemoData,
  getDemoDataStatus,
} from "./demo-data-service";

const router = Router();

router.get("/status", requireAdmin, async (_req, res) => {
  try {
    res.json(await getDemoDataStatus());
  } catch (error) {
    console.error("Error fetching demo data status:", error);
    res.status(500).json({ error: "Failed to fetch demo data status" });
  }
});

router.post("/seed", requireAdmin, async (req, res) => {
  try {
    const result = await seedAllDemoData((req.user as any)?.id ?? null);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error("Error seeding demo data:", error);
    res.status(500).json({ error: "Failed to seed demo data" });
  }
});

router.post("/clear", requireAdmin, async (_req, res) => {
  try {
    const result = await clearAllDemoData();
    res.json({ success: true, ...result });
  } catch (error) {
    console.error("Error clearing demo data:", error);
    res.status(500).json({ error: "Failed to clear demo data" });
  }
});

export default router;
