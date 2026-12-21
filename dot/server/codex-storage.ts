import { db } from "@shared/db";
import { codexIndex, type CodexIndexEntry, type InsertCodexIndexEntry, type CodexKind, CODEX_KINDS } from "@shared/schema";
import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { generateCodexIndex, type CodexEntry } from "./codex-indexer";

/**
 * Storage helpers for the Codex Index (Task #170).
 * Kept in a dedicated file so the giant server/storage.ts stays untouched.
 */

let lastRunAt: Date | null = null;
let lastRunStats: Record<string, number> | null = null;
let inFlight: Promise<RegenerateResult> | null = null;

export interface RegenerateResult {
  generatedAt: string;
  stats: Record<string, number>;
  durationMs: number;
}

export async function regenerateCodex(): Promise<RegenerateResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const started = Date.now();
    const result = await generateCodexIndex();
    const generatedAt = new Date(result.generatedAt);

    // Replace-all strategy: simpler than diff and still cheap (~few hundred rows).
    await db.delete(codexIndex);

    if (result.entries.length > 0) {
      const rows: InsertCodexIndexEntry[] = result.entries.map((e: CodexEntry) => ({
        kind: e.kind,
        name: e.name,
        path: e.path,
        payload: e.payload,
      }));
      // Chunk to avoid hitting parameter limits on large repos.
      const CHUNK = 200;
      for (let i = 0; i < rows.length; i += CHUNK) {
        await db.insert(codexIndex).values(rows.slice(i, i + CHUNK));
      }
    }

    lastRunAt = generatedAt;
    lastRunStats = result.stats;
    return {
      generatedAt: result.generatedAt,
      stats: result.stats,
      durationMs: Date.now() - started,
    };
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export interface ListCodexOptions {
  kind?: CodexKind;
  search?: string;
  limit?: number;
  offset?: number;
}

function buildListConditions(options: ListCodexOptions): SQL | undefined {
  const conditions: SQL[] = [];
  if (options.kind && CODEX_KINDS.includes(options.kind)) {
    conditions.push(eq(codexIndex.kind, options.kind));
  }
  if (options.search && options.search.trim()) {
    const term = `%${options.search.trim()}%`;
    const orClause = or(ilike(codexIndex.name, term), ilike(codexIndex.path, term));
    if (orClause) conditions.push(orClause);
  }
  if (conditions.length === 0) return undefined;
  if (conditions.length === 1) return conditions[0];
  return and(...conditions);
}

export async function listCodexEntries(options: ListCodexOptions = {}): Promise<{
  entries: CodexIndexEntry[];
  total: number;
}> {
  const limit = Math.min(options.limit ?? 100, 500);
  const offset = Math.max(options.offset ?? 0, 0);
  const where = buildListConditions(options);

  // Drizzle's .where() accepts undefined to mean "no filter" but the chained
  // builder type doesn't expose that overload, so split the two query shapes
  // explicitly to keep everything strongly typed.
  const totalRows = where
    ? await db.select({ c: sql<number>`count(*)::int` }).from(codexIndex).where(where)
    : await db.select({ c: sql<number>`count(*)::int` }).from(codexIndex);
  const total = Number(totalRows[0]?.c || 0);

  const rows = where
    ? await db
        .select()
        .from(codexIndex)
        .where(where)
        .orderBy(codexIndex.kind, codexIndex.name)
        .limit(limit)
        .offset(offset)
    : await db
        .select()
        .from(codexIndex)
        .orderBy(codexIndex.kind, codexIndex.name)
        .limit(limit)
        .offset(offset);

  return { entries: rows, total };
}

export async function getCodexEntry(kind: CodexKind, name: string): Promise<CodexIndexEntry | null> {
  const rows = await db
    .select()
    .from(codexIndex)
    .where(and(eq(codexIndex.kind, kind), eq(codexIndex.name, name)))
    .limit(1);
  return rows[0] || null;
}

export async function searchCodex(query: string, kind?: CodexKind, limit = 10): Promise<CodexIndexEntry[]> {
  const term = `%${query.trim()}%`;
  const conditions: SQL[] = [];
  const orClause = or(ilike(codexIndex.name, term), ilike(codexIndex.path, term));
  if (orClause) conditions.push(orClause);
  if (kind && CODEX_KINDS.includes(kind)) conditions.push(eq(codexIndex.kind, kind));
  const where = conditions.length === 1 ? conditions[0] : and(...conditions);
  const cappedLimit = Math.min(Math.max(limit, 1), 50);
  return where
    ? db
        .select()
        .from(codexIndex)
        .where(where)
        .orderBy(desc(codexIndex.generatedAt), codexIndex.name)
        .limit(cappedLimit)
    : db
        .select()
        .from(codexIndex)
        .orderBy(desc(codexIndex.generatedAt), codexIndex.name)
        .limit(cappedLimit);
}

export async function getCodexCounts(): Promise<Record<string, number>> {
  const rows = await db
    .select({ kind: codexIndex.kind, c: sql<number>`count(*)::int` })
    .from(codexIndex)
    .groupBy(codexIndex.kind);
  const result: Record<string, number> = { component: 0, schema: 0, api: 0, mcp: 0, integration: 0, env: 0, total: 0 };
  for (const r of rows) {
    result[r.kind] = Number(r.c);
    result.total += Number(r.c);
  }
  return result;
}

export function getCodexStatus(): { lastRunAt: string | null; stats: Record<string, number> | null } {
  return {
    lastRunAt: lastRunAt ? lastRunAt.toISOString() : null,
    stats: lastRunStats,
  };
}

/**
 * Initialize lastRunAt from the DB on startup so the UI shows a sensible
 * timestamp even before the first nightly job runs in this process.
 */
export async function hydrateCodexStatus(): Promise<void> {
  try {
    const rows = await db
      .select({ generatedAt: codexIndex.generatedAt })
      .from(codexIndex)
      .orderBy(desc(codexIndex.generatedAt))
      .limit(1);
    const generatedAt = rows[0]?.generatedAt;
    if (generatedAt) {
      lastRunAt = generatedAt instanceof Date ? generatedAt : new Date(generatedAt);
      lastRunStats = await getCodexCounts();
    }
  } catch (err) {
    console.error("[codex] hydrateCodexStatus failed:", err);
  }
}
