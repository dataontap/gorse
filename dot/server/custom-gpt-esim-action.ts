import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { db } from "@shared/db";
import { sql } from "drizzle-orm";
import {
  deliverExistingEsimToStoredEmail,
  recordCustomGptEsimAudit,
  targetDigest,
  type GptEsimDeliveryResult,
} from "./custom-gpt-esim-service";

const PATH = "/api/external/v1/custom-gpt/esim/resend";
const DELIVERED = { status: "delivery_requested", message: "eSIM delivery was requested to the subscriber's stored account email." };
const INVITE = { status: "invitation_required", message: "No eligible active line was found. Visit https://gorse.dotmobile.app/signup to join Dot." };

function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(
    crypto.createHash("sha256").update(a).digest(),
    crypto.createHash("sha256").update(b).digest(),
  );
}

function authorize(req: Request): string | null {
  const secret = process.env.CUSTOM_GPT_ESIM_BEARER_SECRET?.trim();
  const header = req.headers.authorization;
  if (!secret || typeof header !== "string" || !/^Bearer\s+\S+$/i.test(header)) return null;
  return safeEqual(header.replace(/^Bearer\s+/i, ""), secret) ? secret : null;
}

async function quotaAllowed(scope: "source" | "target", value: string, secret: string): Promise<boolean> {
  const key = `${scope}:${targetDigest(value, secret)}`;
  const windowMs = scope === "source" ? 15 * 60_000 : 60 * 60_000;
  const max = scope === "source" ? 30 : 3;
  try {
    const result = await db.execute(sql`
      INSERT INTO custom_gpt_esim_rate_limits (key_digest, scope, request_count, window_ends_at)
      VALUES (${key}, ${scope}, 1, NOW() + (${windowMs}::int * INTERVAL '1 millisecond'))
      ON CONFLICT (key_digest) DO UPDATE SET
        request_count = CASE
          WHEN custom_gpt_esim_rate_limits.window_ends_at <= NOW() THEN 1
          ELSE custom_gpt_esim_rate_limits.request_count + 1
        END,
        window_ends_at = CASE
          WHEN custom_gpt_esim_rate_limits.window_ends_at <= NOW()
            THEN NOW() + (${windowMs}::int * INTERVAL '1 millisecond')
          ELSE custom_gpt_esim_rate_limits.window_ends_at
        END
      RETURNING request_count::int AS request_count
    `);
    let rows = (result as unknown as { rows?: Array<{ request_count?: number | string }> }).rows
      ?? (result as unknown as Array<{ request_count?: number | string }>);
    // neon-http can return an empty DML RETURNING result even though the write
    // committed. Re-fetch by the unique digest rather than treating it as open.
    if (!rows?.[0]) {
      const reread = await db.execute(sql`
        SELECT request_count::int AS request_count
        FROM custom_gpt_esim_rate_limits
        WHERE key_digest = ${key}
      `);
      rows = reread.rows as Array<{ request_count?: number | string }>;
    }
    const count = Number(rows[0]?.request_count);
    return Number.isFinite(count) && count <= max;
  } catch (error) {
    const err = error as { code?: string; message?: string };
    console.error("[custom-gpt-esim] rate-limit store unavailable; failing closed", {
      code: err.code || "unknown",
      message: err.message || "database error",
    });
    return false;
  }
}

export function setupCustomGptEsimAction(
  app: Express,
  deliver: (email: string) => Promise<GptEsimDeliveryResult> = deliverExistingEsimToStoredEmail,
): void {
  app.post(PATH, async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store, private");
    res.set("Pragma", "no-cache");
    const secret = authorize(req);
    if (!secret) {
      res.set("WWW-Authenticate", 'Bearer realm="custom-gpt-esim"');
      return void res.status(401).json({ error: "Unauthorized" });
    }
    const parsed = z.object({ email: z.string().trim().email().max(320) }).safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "Invalid request" });
    const email = parsed.data.email.toLowerCase();
    const source = req.ip || req.socket.remoteAddress || "unknown";
    const started = Date.now();
    if (!await quotaAllowed("source", source, secret) || !await quotaAllowed("target", email, secret)) {
      // Keep the Custom GPT response contract indistinguishable from an
      // ineligible request, but retain a credential-free operational event so
      // staff can monitor throttle activity.
      await recordCustomGptEsimAudit("ineligible", Date.now() - started, true);
      return void res.status(429).json(INVITE);
    }
    const result = await deliver(email);
    return void res.status(result.outcome === "delivery_requested" ? 200 : 404)
      .json(result.outcome === "delivery_requested" ? DELIVERED : INVITE);
  });
}