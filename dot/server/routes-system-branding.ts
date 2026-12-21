import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { PoolClient } from "pg";
import type { Express, Request, Response } from "express";
import multer from "multer";
import { applicationPool } from "@shared/db";
import { SYSTEM_BRANDING_SLOTS, type SystemBrandingSlot } from "@shared/schema";
import { requireOwner } from "./middleware/auth";

export const MAX_SYSTEM_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB

const VALID_SLOT_SET = new Set<string>(SYSTEM_BRANDING_SLOTS);

export interface SystemLogoAssetMeta {
  url: string;
  mimeType: string;
  originalFilename: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface SystemBrandingPayload {
  logos: {
    fullLight: SystemLogoAssetMeta | null;
    fullDark: SystemLogoAssetMeta | null;
    iconLight: SystemLogoAssetMeta | null;
    iconDark: SystemLogoAssetMeta | null;
  };
}

let tableEnsuredPromise: Promise<void> | null = null;

// This is an import for the existing site, not a logo fallback. New projects
// (including copies with a different project ID) start with empty slots.
export async function importExistingSiteLogos(
  db: Pick<PoolClient, "query">,
  projectId: string | undefined,
  targetId: string | undefined,
  publicDir: string,
) {
  if (!targetId || projectId !== targetId) return;
  await db.query(`CREATE TABLE IF NOT EXISTS system_branding_imports (
    name text PRIMARY KEY, imported_at timestamptz NOT NULL DEFAULT now()
  )`);
  const name = "dot-originals";
  const done = await db.query("SELECT 1 FROM system_branding_imports WHERE name = $1", [name]);
  if (done.rows.length) return;

  const files = await Promise.all(["logo.svg", "favicon.png"].map(async filename => {
    const content = await readFile(resolve(publicDir, filename));
    const image = detectAndValidateLogoImage(content);
    if (!image.ok || image.mimeType !== (filename.endsWith(".svg") ? "image/svg+xml" : "image/png")) throw new Error(`Invalid site asset: ${filename}`);
    return [filename, content, crypto.createHash("sha256").update(content).digest("hex")];
  }));
  // Claim and insert in one statement. A concurrent boot cannot import twice,
  // and removing even the last logo never resets the import record.
  await db.query(`
    WITH claimed AS (
      INSERT INTO system_branding_imports (name) VALUES ($1)
      ON CONFLICT DO NOTHING RETURNING name
    )
    INSERT INTO system_branding_logos (slot, mime_type, original_filename, size_bytes, content, sha256)
    SELECT slot, CASE WHEN slot='full_light' THEN 'image/svg+xml' ELSE 'image/png' END, filename, octet_length(bytes), bytes, digest
    FROM claimed CROSS JOIN (VALUES
      ('full_light', $2::text, $3::bytea, $4::text),
      ('icon_light', $5::text, $6::bytea, $7::text)
    ) AS assets(slot, filename, bytes, digest)
    WHERE NOT EXISTS (SELECT 1 FROM system_branding_logos)
    ON CONFLICT (slot) DO NOTHING`, [name, ...files.flat()]);
}

async function ensureSystemBrandingTable(): Promise<void> {
  if (!tableEnsuredPromise) {
    tableEnsuredPromise = applicationPool
      .query(`
        CREATE TABLE IF NOT EXISTS system_branding_logos (
          slot text PRIMARY KEY CHECK (slot IN ('full_light', 'full_dark', 'icon_light', 'icon_dark')),
          mime_type text NOT NULL,
          original_filename text NOT NULL,
          size_bytes integer NOT NULL CHECK (size_bytes > 0),
          content bytea NOT NULL,
          sha256 text NOT NULL,
          updated_by varchar REFERENCES users(id) ON DELETE SET NULL,
          updated_at timestamp with time zone NOT NULL DEFAULT now()
        )
      `)
      .then(() => importExistingSiteLogos(
        applicationPool, process.env.REPL_ID, process.env.SYSTEM_BRANDING_IMPORT_FOR_REPL,
        process.env.NODE_ENV === "production" ? "dist/public" : "client/public",
      ))
      .catch((err) => {
        tableEnsuredPromise = null;
        throw err;
      });
  }
  await tableEnsuredPromise;
}

function isValidSlot(slot: string): slot is SystemBrandingSlot {
  return VALID_SLOT_SET.has(slot);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UNSAFE_SVG_PATTERNS = [
  /<script\b/i,
  /\bon[a-z]+\s*=/i,
  /javascript\s*:/i,
  /<foreignObject\b/i,
  /<iframe\b/i,
  /<object\b/i,
  /<embed\b/i,
];

export function detectAndValidateLogoImage(
  buffer: Buffer,
  declaredMime?: string,
): { ok: true; mimeType: string } | { ok: false; message: string } {
  if (!buffer || buffer.length === 0) {
    return { ok: false, message: "Uploaded file is empty." };
  }
  if (buffer.length > MAX_SYSTEM_LOGO_BYTES) {
    return { ok: false, message: "Logo file must be 2 MB or smaller." };
  }

  // PNG magic bytes
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIG)) {
    return { ok: true, mimeType: "image/png" };
  }

  // JPEG magic bytes
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ok: true, mimeType: "image/jpeg" };
  }

  // WebP magic bytes: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ok: true, mimeType: "image/webp" };
  }

  // SVG validation
  const textSample = buffer.toString("utf8").trim();
  const looksLikeSvg =
    declaredMime === "image/svg+xml" ||
    textSample.startsWith("<svg") ||
    (textSample.startsWith("<?xml") && /<svg\b/i.test(textSample));

  if (looksLikeSvg) {
    if (!/<svg\b/i.test(textSample) || !/<\/svg>/i.test(textSample)) {
      return { ok: false, message: "Invalid SVG file." };
    }
    for (const pattern of UNSAFE_SVG_PATTERNS) {
      if (pattern.test(textSample)) {
        return {
          ok: false,
          message: "SVG files containing scripts or embedded active content are not allowed.",
        };
      }
    }
    return { ok: true, mimeType: "image/svg+xml" };
  }

  return {
    ok: false,
    message: "Unsupported image format. Please upload a PNG, JPEG, WebP, or SVG image.",
  };
}

function sanitizeFilename(name: string | undefined, mimeType: string): string {
  const fallbackExt =
    mimeType === "image/png"
      ? "png"
      : mimeType === "image/jpeg"
        ? "jpg"
        : mimeType === "image/webp"
          ? "webp"
          : "svg";
  const cleaned = (name || `logo.${fallbackExt}`)
    .replace(/[/\\]/g, "_")
    .replace(/[^\w.\- ]+/g, "")
    .trim()
    .slice(0, 120);
  return cleaned || `logo.${fallbackExt}`;
}

async function fetchSystemBrandingPayload(): Promise<SystemBrandingPayload> {
  await ensureSystemBrandingTable();
  const { rows } = await applicationPool.query<{
    slot: SystemBrandingSlot;
    mime_type: string;
    original_filename: string;
    size_bytes: number;
    sha256: string;
    updated_at: Date | string;
  }>(
    `SELECT slot, mime_type, original_filename, size_bytes, sha256, updated_at
     FROM system_branding_logos`,
  );

  const bySlot = new Map<SystemBrandingSlot, SystemLogoAssetMeta>();
  for (const row of rows) {
    const version = row.sha256.slice(0, 12);
    const updatedAt =
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : new Date(row.updated_at).toISOString();
    bySlot.set(row.slot, {
      url: `/api/system-branding/logo/${row.slot}?v=${version}`,
      mimeType: row.mime_type,
      originalFilename: row.original_filename,
      sizeBytes: Number(row.size_bytes),
      updatedAt,
    });
  }

  return {
    logos: {
      fullLight: bySlot.get("full_light") ?? null,
      fullDark: bySlot.get("full_dark") ?? null,
      iconLight: bySlot.get("icon_light") ?? null,
      iconDark: bySlot.get("icon_dark") ?? null,
    },
  };
}

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SYSTEM_LOGO_BYTES,
    files: 1,
  },
}).single("file");

export function registerSystemBrandingRoutes(app: Express): void {
  // Public read: active custom system logo URLs (no PII / no auth required)
  app.get("/api/system-branding", async (_req: Request, res: Response) => {
    try {
      const payload = await fetchSystemBrandingPayload();
      res.setHeader("Cache-Control", "no-cache");
      res.json(payload);
    } catch (err) {
      console.error("[system-branding] failed to read branding config:", err);
      res.status(500).json({ message: "Failed to load system branding configuration" });
    }
  });

  // Public read: binary image asset for a custom system logo slot
  app.get("/api/system-branding/logo/:slot", async (req: Request, res: Response) => {
    try {
      const { slot } = req.params;
      if (!isValidSlot(slot)) {
        return res.status(400).json({ message: "Invalid logo slot" });
      }

      await ensureSystemBrandingTable();
      const { rows } = await applicationPool.query<{
        mime_type: string;
        size_bytes: number;
        content: Buffer;
        sha256: string;
      }>(
        `SELECT mime_type, size_bytes, content, sha256
         FROM system_branding_logos
         WHERE slot = $1`,
        [slot],
      );

      if (rows.length === 0) {
        return res.status(404).json({ message: "No custom logo configured for this slot" });
      }

      const row = rows[0];
      const etag = `"${row.sha256}"`;
      if (req.headers["if-none-match"] === etag) {
        return res.status(304).end();
      }

      const versionParam = typeof req.query.v === "string" ? req.query.v : "";
      const isImmutable = versionParam.length > 0 && versionParam === row.sha256.slice(0, 12);

      res.setHeader("Content-Type", row.mime_type);
      res.setHeader("Content-Length", String(row.content.length));
      res.setHeader("ETag", etag);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      res.setHeader(
        "Cache-Control",
        isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
      );
      return res.send(row.content);
    } catch (err) {
      console.error("[system-branding] failed to serve logo asset:", err);
      res.status(500).json({ message: "Failed to load system logo" });
    }
  });

  // Owner-only read for System Configurations management page
  app.get("/api/admin/system-branding", requireOwner, async (_req: Request, res: Response) => {
    try {
      const payload = await fetchSystemBrandingPayload();
      res.setHeader("Cache-Control", "no-cache");
      res.json(payload);
    } catch (err) {
      console.error("[system-branding] failed to read admin branding config:", err);
      res.status(500).json({ message: "Failed to load system branding configuration" });
    }
  });

  // Owner-only upload / replace logo slot
  app.put("/api/admin/system-branding/logo/:slot", requireOwner, (req: Request, res: Response) => {
    const { slot } = req.params;
    if (!isValidSlot(slot)) {
      return res.status(400).json({ message: "Invalid logo slot" });
    }

    uploadMiddleware(req, res, async (multerErr: any) => {
      if (multerErr) {
        if (multerErr.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({ message: "Logo file must be 2 MB or smaller." });
        }
        return res.status(400).json({ message: multerErr.message || "File upload failed." });
      }

      const file = req.file;
      if (!file || !file.buffer) {
        return res.status(400).json({ message: "Please attach an image file in the 'file' field." });
      }

      const check = detectAndValidateLogoImage(file.buffer, file.mimetype);
      if (!check.ok) {
        return res.status(400).json({ message: check.message });
      }

      try {
        await ensureSystemBrandingTable();
        const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
        const filename = sanitizeFilename(file.originalname, check.mimeType);
        const actorId = (req.user as any)?.id ?? null;

        await applicationPool.query(
          `INSERT INTO system_branding_logos (slot, mime_type, original_filename, size_bytes, content, sha256, updated_by, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (slot) DO UPDATE SET
             mime_type = EXCLUDED.mime_type,
             original_filename = EXCLUDED.original_filename,
             size_bytes = EXCLUDED.size_bytes,
             content = EXCLUDED.content,
             sha256 = EXCLUDED.sha256,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [slot, check.mimeType, filename, file.buffer.length, file.buffer, sha256, actorId],
        );

        const payload = await fetchSystemBrandingPayload();
        return res.json(payload);
      } catch (err) {
        console.error("[system-branding] failed to save logo:", err);
        return res.status(500).json({ message: "Failed to save system logo" });
      }
    });
  });

  // Owner-only delete / reset logo slot
  app.delete(
    "/api/admin/system-branding/logo/:slot",
    requireOwner,
    async (req: Request, res: Response) => {
      try {
        const { slot } = req.params;
        if (!isValidSlot(slot)) {
          return res.status(400).json({ message: "Invalid logo slot" });
        }

        await ensureSystemBrandingTable();
        await applicationPool.query(`DELETE FROM system_branding_logos WHERE slot = $1`, [slot]);
        const payload = await fetchSystemBrandingPayload();
        return res.json(payload);
      } catch (err) {
        console.error("[system-branding] failed to delete logo:", err);
        return res.status(500).json({ message: "Failed to remove system logo" });
      }
    },
  );
}
