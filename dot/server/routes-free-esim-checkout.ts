// Task #780: additive, versioned external API facade for the internal free
// eSIM pilot. Authentication is session-based and every lookup derives its
// owner from req.user; callers cannot nominate another user.
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "./middleware/auth";
import {
  cancelFreeEsimCheckout,
  createFreeEsimCheckout,
  failFreeEsimCheckout,
  FreeEsimCheckoutError,
  getFreeEsimCheckout,
  listFreeEsimCheckouts,
  progressFreeEsimCheckout,
  retryFreeEsimCheckout,
  resumeFreeEsimCheckout,
  serializeFreeEsimCheckout,
  transitionFreeEsimCheckout,
} from "./free-esim-checkout";

export const freeEsimCheckoutRouter = Router();
freeEsimCheckoutRouter.use(requireAuth);
freeEsimCheckoutRouter.use((req: any, res, next) => {
  const pilotUserId = process.env.INTERNAL_TEST_MCP_USER_ID?.trim();
  if (!pilotUserId || String(req.user?.id) !== pilotUserId) {
    return void res.status(404).json({
      error: { code: "pilot_unavailable", message: "Internal eSIM pilot is unavailable" },
    });
  }
  next();
});
freeEsimCheckoutRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const createSchema = z.object({
  planId: z.string().trim().min(1).max(100).optional(),
  countryCode: z.string().trim().regex(/^[A-Za-z]{2,4}$/).optional(),
  preferredAreaCode: z.string().trim().regex(/^\d{3}$/).optional(),
}).strict();
const resumeSchema = z.object({ resumeToken: z.string().min(32).max(200) }).strict();
const actionSchema = z.object({
  action: z.enum(["quote", "submit_identity", "verify_current_identity", "confirm"]),
}).strict();
const progressSchema = z.object({ mode: z.enum(["simulate", "canonical"]).default("simulate") }).strict();
const failureSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_-]{1,80}$/i).default("pilot_simulation_failed"),
}).strict();

function userId(req: any): string {
  return String(req.user.id);
}

function idempotencyKey(req: any): string {
  const value = String(req.get("Idempotency-Key") || "").trim();
  if (!value || value.length > 200) {
    throw new FreeEsimCheckoutError(
      400,
      "A non-empty Idempotency-Key header (maximum 200 characters) is required",
      "idempotency_key_required",
    );
  }
  return value;
}

function sendError(res: any, error: any) {
  if (error instanceof FreeEsimCheckoutError) {
    return res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
  }
  if (error instanceof z.ZodError) {
    return res.status(400).json({
      error: { code: "validation_error", message: error.errors[0]?.message || "Invalid request" },
    });
  }
  console.error("[free-esim-checkout] request failed:", error?.message || error);
  return res.status(500).json({ error: { code: "internal_error", message: "Free eSIM checkout failed" } });
}

freeEsimCheckoutRouter.post("/checkouts", async (req, res) => {
  try {
    const input = createSchema.parse(req.body ?? {});
    const result = await createFreeEsimCheckout({
      ...input,
      userId: userId(req),
      idempotencyKey: idempotencyKey(req),
    });
    const body: Record<string, unknown> = { checkout: serializeFreeEsimCheckout(result.checkout) };
    // The opaque secret is returned only once and only embedded in a URL. It
    // is not a property of the checkout model and is never persisted raw.
    if (result.resumeToken) {
      body.resumeUrl = `/free-esim/checkout?resume=${encodeURIComponent(result.resumeToken)}`;
    }
    res.status(result.created ? 201 : 200).json(body);
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.get("/checkouts", async (req, res) => {
  try {
    const rows = await listFreeEsimCheckouts(userId(req));
    res.json({ checkouts: rows.map(serializeFreeEsimCheckout) });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.get("/checkouts/:id", async (req, res) => {
  try {
    res.json({ checkout: serializeFreeEsimCheckout(await getFreeEsimCheckout(userId(req), req.params.id)) });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/resume", async (req, res) => {
  try {
    const { resumeToken } = resumeSchema.parse(req.body);
    const row = await resumeFreeEsimCheckout(userId(req), resumeToken);
    res.json({ checkout: serializeFreeEsimCheckout(row) });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/checkouts/:id/actions", async (req, res) => {
  try {
    const { action } = actionSchema.parse(req.body);
    const row = await transitionFreeEsimCheckout(
      userId(req), req.params.id, action, idempotencyKey(req),
    );
    res.json({ checkout: serializeFreeEsimCheckout(row) });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/checkouts/:id/progress", async (req, res) => {
  try {
    const { mode } = progressSchema.parse(req.body ?? {});
    const row = await progressFreeEsimCheckout(
      userId(req), req.params.id, idempotencyKey(req), mode,
    );
    res.json({ checkout: serializeFreeEsimCheckout(row), simulated: mode === "simulate" });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/checkouts/:id/cancel", async (req, res) => {
  try {
    const row = await cancelFreeEsimCheckout(userId(req), req.params.id, idempotencyKey(req));
    res.json({ checkout: serializeFreeEsimCheckout(row) });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/checkouts/:id/fail", async (req, res) => {
  try {
    const { code } = failureSchema.parse(req.body ?? {});
    const row = await failFreeEsimCheckout(
      userId(req), req.params.id, idempotencyKey(req), code,
    );
    res.json({ checkout: serializeFreeEsimCheckout(row), simulated: true });
  } catch (error) {
    sendError(res, error);
  }
});

freeEsimCheckoutRouter.post("/checkouts/:id/retry", async (req, res) => {
  try {
    const row = await retryFreeEsimCheckout(
      userId(req), req.params.id, idempotencyKey(req),
    );
    res.json({ checkout: serializeFreeEsimCheckout(row), simulated: true });
  } catch (error) {
    sendError(res, error);
  }
});

// Installation credentials remain on the existing subscriber reveal page.
// This authenticated, ownership-scoped POST is the only checkout-to-reveal
// handoff; no caller-provided redirect is accepted.
freeEsimCheckoutRouter.post("/checkouts/:id/installation", async (req, res) => {
  try {
    const row = await getFreeEsimCheckout(userId(req), req.params.id);
    if (row.status !== "completed") {
      throw new FreeEsimCheckoutError(
        409,
        "Checkout must be completed before installation",
        "checkout_not_completed",
      );
    }
    res.set("Cache-Control", "no-store");
    if (!row.subscriptionId || !row.lineId) {
      const role = String((req as any).user?.role || "");
      const destination = role === "owner" || role === "admin"
        ? "/admin?freeEsimSimulation=complete"
        : "/me/plans?freeEsimSimulation=complete";
      return void res.json({
        destination,
        installationAvailable: false,
        simulated: true,
      });
    }
    res.json({ destination: "/me/plans#esim-installation" });
  } catch (error) {
    sendError(res, error);
  }
});