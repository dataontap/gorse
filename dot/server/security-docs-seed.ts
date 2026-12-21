import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { db } from "@shared/db";
import { mediaAssets } from "@shared/schema";
import { sql } from "drizzle-orm";
import { writeAssetFileAsync, assetFileAvailable, backfillBlobIfMissing } from "./media-storage";

const SEED_KEY = "security-docs-v1";

type MediaAssetInsert = typeof mediaAssets.$inferInsert;

interface DocSpec {
  seedKey: string;
  title: string;
  description: string;
  sourcePath: string;
  fileName: string;
}

const DOCS: DocSpec[] = [
  {
    seedKey: `${SEED_KEY}-audit`,
    title: "Dot — Security Audit (Owner only)",
    description:
      "Dependency, SAST, and secrets-scan findings with remediation status for the Dot platform. Restricted to platform owners.",
    sourcePath: path.join(process.cwd(), "SECURITY_AUDIT.md"),
    fileName: "SECURITY_AUDIT.md",
  },
  {
    seedKey: `${SEED_KEY}-threat-model`,
    title: "Dot — STRIDE Threat Model (Owner only)",
    description:
      "STRIDE-based threat model covering authentication, RBAC, billing, SSO, sensor ingest, and admin surfaces. Restricted to platform owners.",
    sourcePath: path.join(process.cwd(), "threat_model.md"),
    fileName: "threat_model.md",
  },
];

async function findSeededKeys(): Promise<Set<string>> {
  try {
    const result = await db.execute(
      sql`SELECT (generation_params->>'seedKey') AS seed_key FROM media_assets WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}`,
    );
    const rawRows: unknown = Array.isArray(result)
      ? result
      : (result as { rows?: unknown }).rows;
    const rows: unknown[] = Array.isArray(rawRows) ? rawRows : [];
    const seedKeys = rows
      .map((r) => (r as { seed_key?: unknown }).seed_key)
      .filter((k): k is string => typeof k === "string");
    return new Set(seedKeys);
  } catch (err) {
    console.error("[security-docs-seed] failed to read existing seed markers:", err);
    return new Set();
  }
}

async function rehydrateMissingFilesAsync(): Promise<void> {
  try {
    const result: any = await db.execute(sql`
      SELECT id, storage_key, generation_params
      FROM media_assets
      WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}
    `);
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];
    for (const row of rows) {
      const id = row.id as string;
      const storageKey = row.storage_key as string | null;
      if (!storageKey) continue;
      const seedKey = (row.generation_params as Record<string, any> | null)?.seedKey as string | undefined;
      if (!seedKey) continue;
      if (await assetFileAvailable(storageKey)) continue;
      const spec = DOCS.find((s) => s.seedKey === seedKey);
      if (!spec) continue;
      try {
        if (!fs.existsSync(spec.sourcePath)) continue;
        const buffer = fs.readFileSync(spec.sourcePath);
        const filename = storageKey.split("/").pop() || spec.fileName;
        await writeAssetFileAsync(id, filename, buffer);
        console.log(`[security-docs-seed] rehydrated ${id} (${spec.fileName})`);
      } catch (err) {
        console.error(`[security-docs-seed] failed to rehydrate ${id}:`, err);
      }
    }
  } catch (err) {
    console.error("[security-docs-seed] rehydration pass failed:", err);
  }
}

async function backfillBlobsAsync(): Promise<void> {
  try {
    const result: any = await db.execute(sql`
      SELECT storage_key
      FROM media_assets
      WHERE (generation_params->>'seedKey') LIKE ${`${SEED_KEY}-%`}
    `);
    const rawRows: unknown = Array.isArray(result) ? result : (result?.rows ?? []);
    const rows: any[] = Array.isArray(rawRows) ? rawRows : [];
    for (const row of rows) {
      const storageKey = row.storage_key as string | null;
      await backfillBlobIfMissing(storageKey);
    }
  } catch (err) {
    console.error("[security-docs-seed] blob backfill failed:", err);
  }
}

export async function seedSecurityDocsMedia(): Promise<void> {
  let existing: Set<string>;
  try {
    existing = await findSeededKeys();
  } catch (err) {
    console.error("[security-docs-seed] lookup failed, skipping:", err);
    return;
  }

  let inserted = 0;
  let skipped = 0;
  for (const spec of DOCS) {
    if (existing.has(spec.seedKey)) {
      skipped += 1;
      continue;
    }
    if (!fs.existsSync(spec.sourcePath)) {
      console.warn(
        `[security-docs-seed] skipping ${spec.seedKey}: source file missing at ${spec.sourcePath}`,
      );
      continue;
    }
    try {
      const buffer = fs.readFileSync(spec.sourcePath);
      const newId = randomUUID();
      const storageKey = await writeAssetFileAsync(newId, spec.fileName, buffer);

      const values: MediaAssetInsert = {
        id: newId,
        title: spec.title,
        description: spec.description,
        prompt: `Owner-only security document: ${spec.fileName}`,
        // The Library lists assets by mediaType; "presentation" gives the docs
        // a stable bucket without inventing a new type. The text/markdown mime
        // drives the .md filename for downloads via extensionForAsset().
        mediaType: "presentation",
        provider: "security-docs-seed",
        status: "ready",
        storageKey,
        mimeType: "text/markdown",
        sizeBytes: buffer.length,
        generationParams: {
          seedKey: spec.seedKey,
          source: spec.fileName,
          ownerOnly: true,
        },
        isPublished: true,
        publishedAt: new Date(),
      };

      await db.insert(mediaAssets).values(values);
      inserted += 1;
    } catch (err) {
      console.error(`[security-docs-seed] failed to insert ${spec.seedKey}:`, err);
    }
  }

  console.log(
    `[security-docs-seed] seeded ${inserted} owner-only doc(s), skipped ${skipped} existing.`,
  );

  void rehydrateMissingFilesAsync();
  void backfillBlobsAsync();
}
