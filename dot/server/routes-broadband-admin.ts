// Admin-side endpoints for Home Internet (Task #230, extended in #231).
// Mounted at /api/v1/admin/broadband. Lets staff:
//   - list broadband subscriptions across all users
//   - override the install state machine
//   - (Task #231) manage broadband coverage areas (postal codes + cities
//     that have served broadband). The provider stub consults this table
//     so admins can flip availability for real served addresses.
import { Router } from "express";
import { z } from "zod";
import * as storage from "./storage";
import { insertBroadbandCoverageAreaSchema } from "@shared/schema";

export const broadbandAdminRouter = Router();

const ALLOWED_INSTALL_STATES = [
  "pending",
  "scheduled",
  "shipped",
  "installed",
  "active",
] as const;

broadbandAdminRouter.get("/subscriptions", async (_req, res) => {
  try {
    const rows = await storage.listAllBroadbandSubscriptionsForAdmin();
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

broadbandAdminRouter.patch("/subscriptions/:id/install-status", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "Invalid id" });
    const body = z
      .object({ installStatus: z.enum(ALLOWED_INSTALL_STATES) })
      .parse(req.body);
    const updated = await storage.updateBroadbandSubscription(id, {
      installStatus: body.installStatus,
      ...(body.installStatus === "installed" ? { installCompletedAt: new Date() } : {}),
    });
    if (!updated) return res.status(404).json({ message: "Not found" });
    if (body.installStatus === "active") {
      const currentSubscription = await storage.getUserSubscription(updated.subscriptionId);
      if (!currentSubscription) return res.status(404).json({ message: "Subscription not found" });
      if (currentSubscription.status !== "active") {
        await storage.transitionSubscriptionState(
          updated.subscriptionId,
          "active",
          {
            userId: (req.user as any)?.id || "system",
            role: (req.user as any)?.role || "admin",
          },
          "broadband_activated",
          { broadbandSubscriptionId: updated.id, source: "admin" },
        );
      }
    }
    res.json(updated);
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(500).json({ message: e.message });
  }
});

// ----------------------------------------------------------------------
// Coverage areas — Task #231
// ----------------------------------------------------------------------
broadbandAdminRouter.get("/coverage-areas", async (_req, res) => {
  try {
    const rows = await storage.listBroadbandCoverageAreas();
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

broadbandAdminRouter.post("/coverage-areas", async (req, res) => {
  try {
    const body = insertBroadbandCoverageAreaSchema.parse(req.body);
    const row = await storage.createBroadbandCoverageArea(body);
    res.status(201).json(row);
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(500).json({ message: e.message });
  }
});

broadbandAdminRouter.patch("/coverage-areas/:id", async (req, res) => {
  try {
    const body = insertBroadbandCoverageAreaSchema.partial().parse(req.body);
    const row = await storage.updateBroadbandCoverageArea(req.params.id, body);
    if (!row) return res.status(404).json({ message: "Not found" });
    res.json(row);
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(500).json({ message: e.message });
  }
});

broadbandAdminRouter.delete("/coverage-areas/:id", async (req, res) => {
  try {
    const ok = await storage.deleteBroadbandCoverageArea(req.params.id);
    if (!ok) return res.status(404).json({ message: "Not found" });
    res.status(204).end();
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

const bulkSchema = z.object({
  areas: z.array(insertBroadbandCoverageAreaSchema).min(1),
});
broadbandAdminRouter.post("/coverage-areas/bulk", async (req, res) => {
  try {
    const body = bulkSchema.parse(req.body);
    const result = await storage.bulkCreateBroadbandCoverageAreas(body.areas);
    res.status(201).json(result);
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(500).json({ message: e.message });
  }
});
