import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { db } from "@shared/db";
import { mediaAssets } from "@shared/schema";
import { sql } from "drizzle-orm";
import { writeAssetFileAsync, assetFileAvailable, backfillBlobIfMissing } from "./media-storage";

const SEED_KEY = "oxio-features-infographic-v1";
const SEED_TAG = "Dot Features";

type MediaAssetInsert = typeof mediaAssets.$inferInsert;

interface InfographicSpec {
  seedKey: string;
  title: string;
  description: string;
  prompt: string;
  sourcePath: string;
  fileName: string;
  language: "en" | "es";
}

const INFOGRAPHICS: InfographicSpec[] = [
  {
    seedKey: `${SEED_KEY}-en`,
    title: "Dot — Platform Features Infographic (EN)",
    description: `${SEED_TAG}: One-page poster covering the 8 Dot pillars (Plan & Catalog, Subscriber & CRM, Billing & Orders, Brands & Suppliers, WNOC, Network Intelligence, AI-First & LLM Agents, Admin & Governance), the Humans ⇄ LLM Agents shared-surface bridge, the 12 named telecom AI agents, and the major integrations.`,
    prompt: "One-page visual overview of OXIOnetwork.com (Dot) covering the 8 capability pillars, the AI-first humans+agents shared-surface bridge, the 12 named telecom AI agents, and the major integrations.",
    sourcePath: path.join(process.cwd(), "client", "public", "oxio-features-infographic.jpg"),
    fileName: "oxio-features-infographic.jpg",
    language: "en",
  },
  {
    seedKey: `${SEED_KEY}-es`,
    title: "Dot — Infografía de Funciones de la Plataforma (ES)",
    description: `${SEED_TAG}: Póster de una página que cubre los 8 pilares de Dot, el puente compartido Humanos ⇄ Agentes LLM, los 12 agentes IA de telecomunicaciones nombrados y las integraciones principales.`,
    prompt: "Resumen visual de una página de OXIOnetwork.com (Dot) que cubre los 8 pilares de capacidades, el puente humanos+agentes con superficie compartida diseñada AI-first, los 12 agentes IA de telecomunicaciones nombrados y las integraciones principales.",
    sourcePath: path.join(process.cwd(), "client", "public", "oxio-features-infographic-es.jpg"),
    fileName: "oxio-features-infographic-es.jpg",
    language: "es",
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
    console.error("[oxio-infographic-seed] failed to read existing seed markers:", err);
    return new Set();
  }
}

async function rehydrateMissingFilesAsync(): Promise<void> {
  // If the on-disk JPG was wiped (ephemeral filesystem reset between deploys)
  // and the DB blob is also missing, re-write the bytes from the source JPG
  // shipped under client/public/ so the Library preview keeps working.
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

      const spec = INFOGRAPHICS.find((s) => s.seedKey === seedKey);
      if (!spec) continue;

      try {
        if (!fs.existsSync(spec.sourcePath)) {
          console.warn(
            `[oxio-infographic-seed] cannot rehydrate ${id}: source missing at ${spec.sourcePath}`,
          );
          continue;
        }
        const buffer = fs.readFileSync(spec.sourcePath);
        const filename = storageKey.split("/").pop() || spec.fileName;
        await writeAssetFileAsync(id, filename, buffer);
        console.log(`[oxio-infographic-seed] rehydrated ${id} (${spec.language})`);
      } catch (err) {
        console.error(`[oxio-infographic-seed] failed to rehydrate ${id}:`, err);
      }
    }
  } catch (err) {
    console.error("[oxio-infographic-seed] rehydration pass failed:", err);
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
    let backfilled = 0;
    for (const row of rows) {
      const storageKey = row.storage_key as string | null;
      if (await backfillBlobIfMissing(storageKey)) backfilled += 1;
    }
    if (backfilled > 0) {
      console.log(`[oxio-infographic-seed] backfilled ${backfilled} blob(s) into media_blobs`);
    }
  } catch (err) {
    console.error("[oxio-infographic-seed] blob backfill failed:", err);
  }
}

export async function seedOxioInfographicMedia(): Promise<void> {
  let existing: Set<string>;
  try {
    existing = await findSeededKeys();
  } catch (err) {
    console.error("[oxio-infographic-seed] lookup failed, skipping:", err);
    return;
  }

  let inserted = 0;
  let skipped = 0;
  for (const spec of INFOGRAPHICS) {
    if (existing.has(spec.seedKey)) {
      skipped += 1;
      continue;
    }
    if (!fs.existsSync(spec.sourcePath)) {
      console.warn(
        `[oxio-infographic-seed] skipping ${spec.seedKey}: source file missing at ${spec.sourcePath}`,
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
        prompt: spec.prompt,
        mediaType: "image",
        provider: "oxio-infographic-seed",
        status: "ready",
        storageKey,
        mimeType: "image/jpeg",
        sizeBytes: buffer.length,
        generationParams: {
          seedKey: spec.seedKey,
          language: spec.language,
          source: "client/public/" + spec.fileName,
        },
        isPublished: true,
        publishedAt: new Date(),
      };

      await db.insert(mediaAssets).values(values);
      inserted += 1;
    } catch (err) {
      console.error(`[oxio-infographic-seed] failed to insert ${spec.seedKey}:`, err);
    }
  }

  console.log(
    `[oxio-infographic-seed] seeded ${inserted} new asset(s), skipped ${skipped} existing.`,
  );

  void rehydrateMissingFilesAsync();
  void backfillBlobsAsync();
}
