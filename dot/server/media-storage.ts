import fs from "fs";
import path from "path";
import { db } from "@shared/db";
import { mediaBlobs } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { withDbRetry, isTransientDbError } from "./db-retry";

const MEDIA_ROOT = path.join(process.cwd(), "uploads", "media");

export type MediaBlobKind = "file" | "thumbnail";

export function ensureMediaDir(assetId: string): string {
  const dir = path.join(MEDIA_ROOT, assetId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function storageKeyToParts(storageKey: string): { assetId: string; filename: string } | null {
  // Storage keys look like: media/<assetId>/<filename>
  const norm = storageKey.replace(/^\/+/, "");
  const parts = norm.split("/");
  if (parts.length < 3 || parts[0] !== "media") return null;
  const assetId = parts[1];
  const filename = parts.slice(2).join("/");
  if (!assetId || !filename) return null;
  return { assetId, filename };
}

function inferMimeType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "wav": return "audio/wav";
    case "mp3": return "audio/mpeg";
    case "mp4": return "video/mp4";
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "svg": return "image/svg+xml";
    case "json": return "application/json";
    default: return "application/octet-stream";
  }
}

function inferKindFromFilename(filename: string): MediaBlobKind {
  return filename.toLowerCase().includes("thumbnail") ? "thumbnail" : "file";
}

async function persistBlob(
  assetId: string,
  kind: MediaBlobKind,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  try {
    // Use raw SQL with parameter binding so the bytea round-trips reliably
    // through neon-http (the drizzle insert+onConflict path can mis-bind
    // bytea on the http driver in some versions).
    await db.execute(sql`
      INSERT INTO media_blobs (asset_id, kind, mime_type, size_bytes, content)
      VALUES (${assetId}, ${kind}, ${mimeType}, ${buffer.length}, ${buffer})
      ON CONFLICT (asset_id, kind) DO UPDATE
        SET mime_type = EXCLUDED.mime_type,
            size_bytes = EXCLUDED.size_bytes,
            content = EXCLUDED.content,
            created_at = now()
    `);
  } catch (err: any) {
    // FK violation (23503) is the only error we silently tolerate. It happens
    // legitimately in the seed initial-insert path, where the asset bytes are
    // written to disk *before* the parent media_assets row exists; the
    // subsequent backfill picks the blob up from disk after the parent is
    // inserted. Any other error means the DB blob was NOT persisted, and
    // callers that need durability (writeAssetFileAsync used by generators)
    // must see it so they can mark the asset 'failed' instead of 'ready'.
    if (err?.code === "23503") return;
    console.error(`[media-storage] failed to persist blob ${assetId}/${kind}:`, err);
    throw err;
  }
}

/**
 * Synchronous variant: writes to disk and queues blob persistence in the
 * background. Use only for paths where losing the DB blob copy on a crash
 * is acceptable (e.g. ad-hoc uploads, intermediate thumbnails written
 * inside an awaited generator that ends with `writeAssetFileAsync`).
 */
export function writeAssetFile(assetId: string, filename: string, buffer: Buffer): string {
  const dir = ensureMediaDir(assetId);
  const fullPath = path.join(dir, filename);
  fs.writeFileSync(fullPath, buffer);
  const storageKey = path.join("media", assetId, filename);
  const kind = inferKindFromFilename(filename);
  const mimeType = inferMimeType(filename);
  // Persist to DB asynchronously so callers don't block on it. Errors are
  // already logged inside persistBlob; we additionally catch the rethrow here
  // so this fire-and-forget path never produces an unhandled rejection.
  void persistBlob(assetId, kind, mimeType, buffer).catch(() => {});
  return storageKey;
}

/**
 * Crash-safe variant: writes to disk AND awaits the DB blob persistence
 * before returning. Generator paths must use this for the *primary* asset
 * file so that completing the generation (i.e. the caller marking the
 * media_asset row 'ready') guarantees the bytes survive an ephemeral
 * filesystem reset on the next deploy.
 */
export async function writeAssetFileAsync(
  assetId: string,
  filename: string,
  buffer: Buffer,
): Promise<string> {
  const dir = ensureMediaDir(assetId);
  const fullPath = path.join(dir, filename);
  fs.writeFileSync(fullPath, buffer);
  const storageKey = path.join("media", assetId, filename);
  const kind = inferKindFromFilename(filename);
  const mimeType = inferMimeType(filename);
  await persistBlob(assetId, kind, mimeType, buffer);
  return storageKey;
}

export function getAssetAbsolutePath(storageKey: string): string {
  return path.join(process.cwd(), "uploads", storageKey);
}

export function deleteAssetDir(assetId: string): void {
  const dir = path.join(MEDIA_ROOT, assetId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Best-effort blob cleanup; FK ON DELETE CASCADE will also handle it
  // when the parent media_assets row is removed.
  void db
    .delete(mediaBlobs)
    .where(eq(mediaBlobs.assetId, assetId))
    .catch((err: any) => {
      // Quiet when the table itself isn't visible to this connection yet
      // (e.g. test harness racing a fresh CREATE TABLE).
      if (err?.code === "42P01") return;
      console.error(`[media-storage] failed to delete blobs for ${assetId}:`, err);
    });
}

export function readAssetFile(storageKey: string): Buffer {
  return fs.readFileSync(getAssetAbsolutePath(storageKey));
}

export function assetFileExists(storageKey: string | null | undefined): boolean {
  if (!storageKey) return false;
  return fs.existsSync(getAssetAbsolutePath(storageKey));
}

/**
 * Read a media file from disk, falling back to the DB blob and rehydrating
 * the on-disk cache. Returns null if neither source has it.
 */
export async function readAssetFileWithFallback(
  storageKey: string | null | undefined,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  if (!storageKey) return null;

  const absPath = getAssetAbsolutePath(storageKey);
  if (fs.existsSync(absPath)) {
    try {
      return { buffer: fs.readFileSync(absPath), mimeType: inferMimeType(absPath) };
    } catch (err) {
      console.error(`[media-storage] failed to read on-disk ${storageKey}:`, err);
    }
  }

  const parts = storageKeyToParts(storageKey);
  if (!parts) return null;
  const kind = inferKindFromFilename(parts.filename);

  // Pre-check existence with EXISTS() because the neon-http driver crashes
  // on empty result sets when SELECT-ing real columns from media_blobs.
  if (!(await blobExists(parts.assetId, kind))) return null;

  let row: any;
  try {
    const result: any = await withDbRetry("media-storage", () =>
      db.execute(sql`
        SELECT content, mime_type FROM media_blobs
        WHERE asset_id = ${parts.assetId} AND kind = ${kind}
        LIMIT 1
      `),
    );
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];
    row = rows[0];
    if (!row) return null;
  } catch (err) {
    if (!isTransientDbError(err)) {
      console.error(`[media-storage] DB blob read failed for ${storageKey}:`, err);
    }
    return null;
  }

  try {
    const rawContent = row.content;
    const buffer = Buffer.isBuffer(rawContent)
      ? rawContent
      : typeof rawContent === "string"
        // neon-http returns bytea as a `\x...` hex string
        ? Buffer.from(rawContent.startsWith("\\x") ? rawContent.slice(2) : rawContent, "hex")
        : Buffer.from(rawContent);

    // Best-effort rehydrate the on-disk cache so subsequent requests are fast.
    try {
      ensureMediaDir(parts.assetId);
      fs.writeFileSync(absPath, buffer);
    } catch (err) {
      console.error(`[media-storage] failed to rehydrate disk for ${storageKey}:`, err);
    }

    return { buffer, mimeType: (row.mime_type as string) || inferMimeType(parts.filename) };
  } catch (err) {
    console.error(`[media-storage] DB blob read failed for ${storageKey}:`, err);
    return null;
  }
}

/**
 * If the asset's bytes exist on disk but not in media_blobs, copy them in.
 * Used as a one-time backfill so deployments that share the same DB but
 * have a fresh ephemeral filesystem can recover the file from the blob.
 */
export async function backfillBlobIfMissing(
  storageKey: string | null | undefined,
): Promise<boolean> {
  if (!storageKey) return false;
  if (!assetFileExists(storageKey)) return false;
  const parts = storageKeyToParts(storageKey);
  if (!parts) return false;
  const kind = inferKindFromFilename(parts.filename);

  try {
    if (await blobExists(parts.assetId, kind)) return false; // already backed up
    const buffer = readAssetFile(storageKey);
    await persistBlob(parts.assetId, kind, inferMimeType(parts.filename), buffer);
    return true;
  } catch (err) {
    console.error(`[media-storage] backfill failed for ${storageKey}:`, err);
    return false;
  }
}

/**
 * Existence check that is safe under neon-http. We can't `SELECT col FROM
 * media_blobs ... LIMIT 1` because the driver crashes with
 * "Cannot read properties of null (reading 'map')" on empty result sets,
 * and we can't `SELECT EXISTS(...) AS present` because the driver also
 * decodes pg `bool` values as `false`. So we return one constant integer
 * row only when the row exists — no boolean columns, no zero-row select on
 * a real table.
 */
async function blobExists(assetId: string, kind: MediaBlobKind): Promise<boolean> {
  try {
    const result: any = await withDbRetry("media-storage", () =>
      db.execute(sql`
        SELECT 1 AS hit
        WHERE EXISTS (
          SELECT 1 FROM media_blobs
          WHERE asset_id = ${assetId} AND kind = ${kind}
        )
      `),
    );
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];
    return rows.length > 0;
  } catch (err) {
    if (!isTransientDbError(err)) {
      console.error(`[media-storage] blob existence check failed for ${assetId}/${kind}:`, err);
    }
    return false;
  }
}

/**
 * Returns true if the media file is available either on disk OR in the DB blob.
 */
export async function assetFileAvailable(storageKey: string | null | undefined): Promise<boolean> {
  if (!storageKey) return false;
  if (assetFileExists(storageKey)) return true;
  const parts = storageKeyToParts(storageKey);
  if (!parts) return false;
  return blobExists(parts.assetId, inferKindFromFilename(parts.filename));
}
