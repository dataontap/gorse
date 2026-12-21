import { Router, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { applicationPool } from "@shared/db";
import { requireAdmin, requireAuth } from "./middleware/auth";
import { AutoReloadError, editAutoReloadPolicy, getAutoReloadState, receiveAutoReloadFixture } from "./auto-reload";
import { usageReceiverReadiness } from "./oxio-usage-receiver";
export { unavailableAutoReloadProvider } from "./oxio-usage-receiver";

const policyEdit = z.object({
  version: z.number().int().positive(),
  enabled: z.boolean().optional(),
  thresholdPercent: z.union([z.literal(10), z.literal(20), z.literal(30)]).optional(),
  maxReloads: z.number().int().min(1).max(10000).nullable().optional(),
  maxSpendMinor: z.number().int().min(1).max(100000000).nullable().optional(),
  resetPeriod: z.enum(["day", "month"]).optional(),
}).strict().refine((value) => Object.keys(value).length > 1, "Provide at least one preference change");

// Explicit fixture contract. It is neither named nor accepted as Dot data.
export const autoReloadFixtureSchema = z.object({
  deliveryKey: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  lineKey: z.string().min(1).max(100),
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  allocationKey: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  remainingPercent: z.number().min(0).max(100),
  usable: z.boolean(),
  observedAt: z.string().datetime(),
}).strict();

function failure(error: unknown, res: Response) {
  if (error instanceof z.ZodError) return res.status(400).json({ message: "Invalid auto-reload input", details: error.flatten().fieldErrors });
  if (error instanceof AutoReloadError) return res.status(error.status).json({ message: error.message });
  return res.status(503).json({ message: "Auto-reload storage is unavailable; no purchase was authorized" });
}
export const autoReloadRouter = Router();
autoReloadRouter.use(requireAuth);
autoReloadRouter.use(rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false }));
autoReloadRouter.get("/", async (req, res) => {
  try { res.json(await getAutoReloadState(req.user!.id)); } catch (error) { failure(error, res); }
});
autoReloadRouter.patch("/", async (req, res) => {
  try { res.json(await editAutoReloadPolicy(req.user!.id, policyEdit.parse(req.body))); }
  catch (error) { failure(error, res); }
});
autoReloadRouter.post("/fixtures", requireAdmin, async (req, res) => {
  try {
    if (Buffer.byteLength(JSON.stringify(req.body ?? {}), "utf8") > 4096) return res.status(413).json({ message: "Fixture exceeds 4 KB limit" });
    const ack = await receiveAutoReloadFixture(req.user!.id, autoReloadFixtureSchema.parse(req.body));
    res.status(202).json(ack); // durable transaction completed before acknowledgement
  } catch (error) { failure(error, res); }
});
// Deliberately self-scoped even for staff; never accept an arbitrary user ID,
// line identifier, brand, credentials, or raw callback in diagnostics.
autoReloadRouter.get("/diagnostics", requireAdmin, async (req, res) => {
  try {
    const result = await applicationPool.query(
      `SELECT id,status,reason,attempts,created_at FROM auto_reload_inbox
       WHERE user_id=$1 ORDER BY created_at DESC LIMIT 30`, [req.user!.id],
    );
    res.json({ providerContract: "unverified", mode: "simulated", receiver: usageReceiverReadiness(), events: result.rows });
  } catch (error) { failure(error, res); }
});