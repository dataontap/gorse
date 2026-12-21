// Task #246 — Storage layer for the Exclusion Zones feature.
//
// Lives in its own module (not server/storage.ts) so the new tables, MCP
// flows, and rejection-event aggregation don't bloat the already-massive
// canonical storage file. server/storage.ts re-exports these functions
// through its `storage` namespace so route handlers continue to use
// `storage.foo()` without caring where the implementation lives.

import { db } from "@shared/db";
import {
  coverageHexagons,
  coverageUpdateLog,
  cellNodeBs,
  ranExclusions,
  exclusionRejectionEvents,
  brandExclusionMcpConfigs,
  type CoverageHexagon,
  type CellNodeB,
  type InsertCellNodeB,
  type RanExclusion,
  type InsertRanExclusion,
  type RanExclusionRow,
  type BulkExclusionUpload,
  type SingleExclusionInput,
  type ExclusionCategory,
  type InsertExclusionRejectionEvent,
  type BrandExclusionMcpConfig,
  type BrandExclusionMcpConfigInput,
  type McpExclusionUpsert,
  EXCLUSION_CATEGORIES,
} from "@shared/schema";
import { and, desc, eq, gte, sql, isNull, isNotNull, or, gt, count, inArray, ne } from "drizzle-orm";
import { encryptSecret, decryptSecret } from "./secret-crypto";

// ---------------------------------------------------------------------------
// Per-row summary shape used by every bulk path (JSON, CSV, MCP).
// ---------------------------------------------------------------------------
export interface BulkRowResult {
  index: number;
  status: "created" | "updated" | "skipped" | "error";
  id?: string;
  message?: string;
}
export interface BulkSummary {
  success: boolean;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  results: BulkRowResult[];
}
function summarise(results: BulkRowResult[]): BulkSummary {
  const created = results.filter((r) => r.status === "created").length;
  const updated = results.filter((r) => r.status === "updated").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const errors = results.filter((r) => r.status === "error").length;
  return { success: errors === 0, total: results.length, created, updated, skipped, errors, results };
}

// ---------------------------------------------------------------------------
// Category derivation for legacy rows that pre-date the structured column.
// ---------------------------------------------------------------------------
export function deriveCategoryFromStatus(
  status: string | null | undefined,
): ExclusionCategory | null {
  if (!status) return null;
  if (status === "covered") return null;
  if (status === "dead_zone") return "no_coverage";
  if (status === "partial") return "no_coverage";
  if (status === "unverified") return "no_coverage";
  return null;
}

// Materialise the effective category — explicit column wins, falls back to
// the legacy derivation. Returned alongside the raw row so the UI can show
// either value without re-deriving.
export function withDerivedCategory<T extends Pick<CoverageHexagon, "exclusionCategory" | "coverageStatus">>(
  row: T,
): T & { effectiveCategory: ExclusionCategory | null } {
  const explicit = (row.exclusionCategory ?? null) as ExclusionCategory | null;
  return {
    ...row,
    effectiveCategory: explicit ?? deriveCategoryFromStatus(row.coverageStatus),
  };
}

// ---------------------------------------------------------------------------
// Manual brand-scoped upsert helper.
//
// The original schema put a single-column UNIQUE on h3_index, but with brand
// scoping the same hex may legitimately exist once per brand (and once
// globally). We can't rely on ON CONFLICT here because Postgres treats NULL
// as distinct in unique indexes by default, so we do an explicit
// select-then-insert/update keyed on (h3_index, brand_id IS NULL ? IS NULL : =).
// The DDL in `ensureExclusionTables` drops the legacy global unique constraint.
// ---------------------------------------------------------------------------
async function _findHexByBrand(
  h3Index: string,
  brandId: string | null,
): Promise<CoverageHexagon | undefined> {
  const where = brandId
    ? and(eq(coverageHexagons.h3Index, h3Index), eq(coverageHexagons.brandId, brandId))
    : and(eq(coverageHexagons.h3Index, h3Index), isNull(coverageHexagons.brandId));
  const [row] = await db.select().from(coverageHexagons).where(where).limit(1);
  return row;
}

// ---------------------------------------------------------------------------
// Hexagon-side bulk import (extends the original implementation with
// category + time-context fields and optional brand scoping).
// ---------------------------------------------------------------------------
export async function bulkImportExclusions(
  data: BulkExclusionUpload,
  userId?: string,
): Promise<BulkSummary & { hexagonsCreated: number }> {
  const { latLngToCell } = await import("h3-js");
  const H3_RESOLUTION = 15;

  const results: BulkRowResult[] = [];

  for (let i = 0; i < data.zones.length; i++) {
    const zone = data.zones[i];
    try {
      const h3Index = latLngToCell(zone.latitude, zone.longitude, H3_RESOLUTION);
      const category = (zone.category ?? data.category ?? deriveCategoryFromStatus(zone.status)) as
        | ExclusionCategory
        | null;
      const isPermanent =
        zone.isPermanent !== undefined
          ? zone.isPermanent
          : category === "temporary_outage"
          ? false
          : true;
      const expiresAt = zone.endsAt ? new Date(zone.endsAt) : null;
      const startsAt = zone.startsAt ? new Date(zone.startsAt) : null;
      const brandId = data.brandId ?? null;

      const existing = await _findHexByBrand(h3Index, brandId);
      const baseValues = {
        coverageStatus: zone.status,
        exclusionCategory: category ?? null,
        outageStartsAt: startsAt,
        isPermanent,
        expiresAt,
        metadata: {
          reason: zone.reason ?? null,
          latitude: zone.latitude,
          longitude: zone.longitude,
        },
      };

      if (existing) {
        const [updated] = await db
          .update(coverageHexagons)
          .set({ ...baseValues, updatedAt: new Date() })
          .where(eq(coverageHexagons.id, existing.id))
          .returning();
        results.push({ index: i, status: "updated", id: updated.id });
      } else {
        const [created] = await db
          .insert(coverageHexagons)
          .values({
            h3Index,
            countryCode: data.countryCode,
            brandId,
            dataSource: (data.dataSource ?? "manual") as CoverageHexagon["dataSource"],
            verificationStatus: "unverified",
            ...baseValues,
          })
          .returning();
        results.push({ index: i, status: "created", id: created.id });
      }
    } catch (err: any) {
      results.push({ index: i, status: "error", message: err.message });
    }
  }

  const summary = summarise(results);
  await db.insert(coverageUpdateLog).values({
    action: "exclusion_upload",
    hexagonsAffected: summary.created + summary.updated,
    importedBy: userId || null,
    summary: {
      zonesProcessed: data.zones.length,
      brandId: data.brandId ?? null,
      created: summary.created,
      updated: summary.updated,
      errors: summary.errors,
    },
  });

  return { ...summary, hexagonsCreated: summary.created + summary.updated };
}

export async function createSinglePointExclusion(
  input: SingleExclusionInput,
  userId?: string,
): Promise<{ id: string; h3Index: string; created: boolean }> {
  const { latLngToCell } = await import("h3-js");
  const H3_RESOLUTION = 15;
  const h3Index = latLngToCell(input.latitude, input.longitude, H3_RESOLUTION);
  const category = (input.category ?? deriveCategoryFromStatus(input.status)) as ExclusionCategory | null;
  const isPermanent =
    input.isPermanent !== undefined
      ? input.isPermanent
      : category === "temporary_outage"
      ? false
      : true;
  const brandId = input.brandId ?? null;

  const existing = await _findHexByBrand(h3Index, brandId);
  const baseValues = {
    coverageStatus: input.status,
    exclusionCategory: category ?? null,
    outageStartsAt: input.startsAt ? new Date(input.startsAt) : null,
    expiresAt: input.endsAt ? new Date(input.endsAt) : null,
    isPermanent,
    metadata: {
      reason: input.reason ?? null,
      latitude: input.latitude,
      longitude: input.longitude,
      createdBy: userId ?? null,
    },
  };

  if (existing) {
    const [row] = await db
      .update(coverageHexagons)
      .set({ ...baseValues, updatedAt: new Date() })
      .where(eq(coverageHexagons.id, existing.id))
      .returning();
    return { id: row.id, h3Index: row.h3Index, created: false };
  }
  const [row] = await db
    .insert(coverageHexagons)
    .values({
      h3Index,
      countryCode: input.countryCode,
      brandId,
      dataSource: (input.dataSource ?? "manual") as CoverageHexagon["dataSource"],
      verificationStatus: "unverified",
      ...baseValues,
    })
    .returning();
  return { id: row.id, h3Index: row.h3Index, created: true };
}

// ---------------------------------------------------------------------------
// H3 geofence match used by the WNOC telemetry hook. Picks the brand-scoped
// row first, falls back to a global row, and only matches rows that actually
// represent an exclusion (category set OR derivable from coverage_status).
// ---------------------------------------------------------------------------
export async function findCoverageHexExclusionMatch(
  brandId: string,
  latitude: number,
  longitude: number,
): Promise<CoverageHexagon | undefined> {
  const { latLngToCell } = await import("h3-js");
  const H3_RESOLUTION = 15;
  const h3Index = latLngToCell(latitude, longitude, H3_RESOLUTION);
  const rows = await db
    .select()
    .from(coverageHexagons)
    .where(
      and(
        eq(coverageHexagons.h3Index, h3Index),
        or(
          eq(coverageHexagons.brandId, brandId),
          isNull(coverageHexagons.brandId),
        ),
      ),
    );
  // Prefer the brand-specific row; only accept rows that actually exclude
  // AND whose temporary-outage window is currently open. Permanent /
  // brand_excluded / no_coverage rows have no time window so always pass.
  const now = new Date();
  const isExclusion = (r: CoverageHexagon) =>
    !!(r.exclusionCategory || deriveCategoryFromStatus(r.coverageStatus));
  const isActive = (r: CoverageHexagon) =>
    _isExclusionActiveNow(
      {
        isPermanent: r.exclusionCategory !== "temporary_outage",
        outageStartsAt: r.outageStartsAt ?? null,
        expiresAt: (r as { expiresAt?: Date | string | null }).expiresAt ?? null,
      },
      now,
    );
  const branded = rows.find((r) => r.brandId === brandId && isExclusion(r) && isActive(r));
  if (branded) return branded;
  return rows.find((r) => r.brandId === null && isExclusion(r) && isActive(r));
}

export async function getCoverageHexagonById(id: string): Promise<CoverageHexagon | undefined> {
  const [row] = await db.select().from(coverageHexagons).where(eq(coverageHexagons.id, id));
  return row;
}

// ---------------------------------------------------------------------------
// Cell Node B registry CRUD
// ---------------------------------------------------------------------------
export async function listCellNodeBs(brandId?: string | null): Promise<CellNodeB[]> {
  const where = brandId
    ? or(eq(cellNodeBs.brandId, brandId), isNull(cellNodeBs.brandId))
    : undefined;
  const q = db.select().from(cellNodeBs).orderBy(desc(cellNodeBs.createdAt)).limit(500);
  return where ? await q.where(where) : await q;
}

export async function createCellNodeB(data: InsertCellNodeB): Promise<CellNodeB> {
  const [row] = await db.insert(cellNodeBs).values(data).returning();
  return row;
}

export async function updateCellNodeB(
  id: string,
  data: Partial<InsertCellNodeB>,
): Promise<CellNodeB | undefined> {
  const [row] = await db
    .update(cellNodeBs)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(cellNodeBs.id, id))
    .returning();
  return row;
}

export async function deleteCellNodeB(id: string): Promise<void> {
  await db.delete(cellNodeBs).where(eq(cellNodeBs.id, id));
}

export async function getCellNodeB(id: string): Promise<CellNodeB | undefined> {
  const [row] = await db.select().from(cellNodeBs).where(eq(cellNodeBs.id, id));
  return row;
}

// ---------------------------------------------------------------------------
// RAN exclusions CRUD + lookups
// ---------------------------------------------------------------------------
export interface RanExclusionFilters {
  brandId: string;
  type?: "lac" | "cell_id";
  status?: "active" | "inactive";
  category?: ExclusionCategory;
  search?: string;
  limit?: number;
}

export async function listRanExclusions(
  filters: RanExclusionFilters,
): Promise<RanExclusion[]> {
  const conds = [eq(ranExclusions.brandId, filters.brandId)];
  if (filters.type) conds.push(eq(ranExclusions.type, filters.type));
  if (filters.status) conds.push(eq(ranExclusions.status, filters.status));
  if (filters.category)
    conds.push(eq(ranExclusions.exclusionCategory, filters.category));
  if (filters.search) {
    conds.push(
      sql`(${ranExclusions.identifier} ILIKE ${"%" + filters.search + "%"} OR ${ranExclusions.reason} ILIKE ${"%" + filters.search + "%"})`,
    );
  }
  return db
    .select()
    .from(ranExclusions)
    .where(and(...conds))
    .orderBy(desc(ranExclusions.createdAt))
    .limit(filters.limit ?? 500);
}

export async function getRanExclusion(id: string): Promise<RanExclusion | undefined> {
  const [row] = await db.select().from(ranExclusions).where(eq(ranExclusions.id, id));
  return row;
}

// Drawer-friendly view: returns the RAN row + its joined Node B (if any) so
// the UI can render vendor / model / technologies without a second round-trip.
export async function getRanExclusionWithNodeB(
  id: string,
): Promise<(RanExclusion & { nodeB?: CellNodeB | null }) | undefined> {
  const row = await getRanExclusion(id);
  if (!row) return undefined;
  if (!row.nodeBId) return { ...row, nodeB: null };
  const nodeB = await getCellNodeB(row.nodeBId);
  return { ...row, nodeB: nodeB ?? null };
}

export async function createRanExclusion(
  data: InsertRanExclusion,
): Promise<RanExclusion> {
  const [row] = await db.insert(ranExclusions).values(data).returning();
  invalidateBrandIndex(data.brandId);
  return row;
}

async function _assertNotMcpManaged(id: string): Promise<void> {
  const [check] = await db.select().from(ranExclusions).where(eq(ranExclusions.id, id)).limit(1);
  if (check?.source === "mcp") throw new McpManagedRowError(id);
}

export async function updateRanExclusion(
  id: string,
  data: Partial<InsertRanExclusion>,
): Promise<RanExclusion | undefined> {
  await _assertNotMcpManaged(id);
  const [row] = await db
    .update(ranExclusions)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(ranExclusions.id, id))
    .returning();
  if (row) invalidateBrandIndex(row.brandId);
  return row;
}

// Task #246 — MCP-managed rows are owned by the brand's upstream feed and
// must not be hand-edited from the WNOC console; only the MCP push or pull
// cycle may modify/delete them. The route handler converts this into a 409.
export class McpManagedRowError extends Error {
  constructor(public readonly id: string) {
    super(`Row ${id} is MCP-managed and cannot be modified manually`);
    this.name = "McpManagedRowError";
  }
}

export async function deleteRanExclusion(id: string): Promise<void> {
  // Guard: refuse to delete MCP-managed rows from the manual surface — only
  // the brand's own MCP feed (push or pull) may modify them. Without this
  // guard a console operator could delete a row that the next pull cycle
  // would just re-create, leading to confusing churn.
  const [check] = await db.select().from(ranExclusions).where(eq(ranExclusions.id, id)).limit(1);
  if (check?.source === "mcp") throw new McpManagedRowError(id);
  const [row] = await db
    .delete(ranExclusions)
    .where(eq(ranExclusions.id, id))
    .returning();
  if (row) invalidateBrandIndex(row.brandId);
}

export async function bulkUpsertRanExclusions(
  brandId: string,
  rows: RanExclusionRow[],
  source: RanExclusion["source"],
  userId?: string,
): Promise<BulkSummary> {
  const out: BulkRowResult[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      // Look up existing match by (brand, type, identifier, mcc, mnc) OR external_ref.
      let existing: RanExclusion | undefined;
      if (row.externalRef) {
        const [r] = await db
          .select()
          .from(ranExclusions)
          .where(
            and(
              eq(ranExclusions.brandId, brandId),
              eq(ranExclusions.externalRef, row.externalRef),
            ),
          )
          .limit(1);
        existing = r;
      }
      if (!existing) {
        const [r] = await db
          .select()
          .from(ranExclusions)
          .where(
            and(
              eq(ranExclusions.brandId, brandId),
              eq(ranExclusions.type, row.type),
              eq(ranExclusions.identifier, row.identifier),
              eq(ranExclusions.mcc, row.mcc),
              eq(ranExclusions.mnc, row.mnc),
            ),
          )
          .limit(1);
        existing = r;
      }

      const isPermanent =
        row.isPermanent !== undefined
          ? row.isPermanent
          : row.exclusionCategory === "temporary_outage"
          ? false
          : true;

      const payload: InsertRanExclusion = {
        brandId,
        type: row.type,
        identifier: row.identifier,
        mcc: row.mcc,
        mnc: row.mnc,
        nodeBId: row.nodeBId ?? null,
        technologies: row.technologies ?? null,
        exclusionCategory: row.exclusionCategory,
        outageStartsAt: row.outageStartsAt ? new Date(row.outageStartsAt) : null,
        expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
        isPermanent,
        status: row.status,
        reason: row.reason ?? null,
        source,
        externalRef: row.externalRef ?? null,
        createdBy: userId ?? null,
        metadata:
          row.latitude != null && row.longitude != null
            ? { latitude: row.latitude, longitude: row.longitude }
            : null,
      };

      if (existing) {
        await db
          .update(ranExclusions)
          .set({ ...payload, updatedAt: new Date() })
          .where(eq(ranExclusions.id, existing.id));
        out.push({ index: i, status: "updated", id: existing.id });
      } else {
        const [created] = await db.insert(ranExclusions).values(payload).returning();
        out.push({ index: i, status: "created", id: created.id });
      }
    } catch (err: any) {
      out.push({ index: i, status: "error", message: err.message });
    }
  }
  invalidateBrandIndex(brandId);
  return summarise(out);
}

// MCP path: scoped upsert/delete keyed by (brandId, externalRef).
export async function mcpUpsertExclusion(
  brandId: string,
  payload: McpExclusionUpsert,
  defaultMcc?: string | null,
  defaultMnc?: string | null,
): Promise<{ id: string; created: boolean }> {
  const mcc = payload.mcc ?? defaultMcc ?? "000";
  const mnc = payload.mnc ?? defaultMnc ?? "00";

  let nodeBId: string | null = null;
  if (payload.nodeB && payload.nodeB.name) {
    // Coords are optional on the MCP payload — the cell_node_bs table
    // also allows NULL lat/lng. Only stringify when present, otherwise
    // pass null so we don't write the literal "undefined" into PG decimal
    // columns (which would either fail or store junk).
    const lat = payload.nodeB.latitude;
    const lng = payload.nodeB.longitude;
    const created = await createCellNodeB({
      brandId,
      name: payload.nodeB.name,
      mcc,
      mnc,
      latitude: typeof lat === "number" && Number.isFinite(lat) ? String(lat) : null,
      longitude: typeof lng === "number" && Number.isFinite(lng) ? String(lng) : null,
      vendor: payload.nodeB.vendor ?? null,
      model: payload.nodeB.model ?? null,
      technologies: payload.nodeB.technologies ?? null,
      metadata: payload.nodeB.metadata,
    });
    nodeBId = created.id;
  }

  const [existing] = await db
    .select()
    .from(ranExclusions)
    .where(
      and(
        eq(ranExclusions.brandId, brandId),
        eq(ranExclusions.externalRef, payload.externalRef),
      ),
    )
    .limit(1);

  const isPermanent =
    payload.isPermanent !== undefined
      ? payload.isPermanent
      : payload.category === "temporary_outage"
      ? false
      : true;

  const data: InsertRanExclusion = {
    brandId,
    type: payload.type,
    identifier: payload.identifier,
    mcc,
    mnc,
    nodeBId,
    technologies: payload.technologies ?? null,
    exclusionCategory: payload.category,
    outageStartsAt: payload.outageStartsAt ? new Date(payload.outageStartsAt) : null,
    expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
    isPermanent,
    status: payload.status,
    reason: payload.reason ?? null,
    source: "mcp",
    externalRef: payload.externalRef,
    metadata: null,
  };

  if (existing) {
    await db
      .update(ranExclusions)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(ranExclusions.id, existing.id));
    invalidateBrandIndex(brandId);
    return { id: existing.id, created: false };
  }
  const [created] = await db.insert(ranExclusions).values(data).returning();
  invalidateBrandIndex(brandId);
  return { id: created.id, created: true };
}

export async function mcpDeleteExclusion(
  brandId: string,
  externalRef: string,
): Promise<boolean> {
  const result = await db
    .delete(ranExclusions)
    .where(
      and(
        eq(ranExclusions.brandId, brandId),
        eq(ranExclusions.externalRef, externalRef),
      ),
    )
    .returning();
  invalidateBrandIndex(brandId);
  return result.length > 0;
}

export async function countMcpManagedExclusions(brandId: string): Promise<number> {
  const [row] = await db
    .select({ c: count() })
    .from(ranExclusions)
    .where(and(eq(ranExclusions.brandId, brandId), eq(ranExclusions.source, "mcp")));
  return Number(row?.c ?? 0);
}

// MCP reconciliation: every brand-MCP pull cycle calls this with the set of
// external_refs present in the brand's snapshot. Any MCP-managed RAN exclusion
// for the brand whose external_ref is NOT in that set is deleted, so a brand
// dropping a row from their feed reliably removes it from us.
export async function getMcpManagedExternalRefs(brandId: string): Promise<string[]> {
  const rows = await db
    .select({ externalRef: ranExclusions.externalRef })
    .from(ranExclusions)
    .where(
      and(
        eq(ranExclusions.brandId, brandId),
        eq(ranExclusions.source, "mcp"),
        isNotNull(ranExclusions.externalRef),
      ),
    );
  return rows.map((r) => r.externalRef!).filter(Boolean);
}

export async function reconcileExclusionsByExternalRefs(
  brandId: string,
  presentRefs: string[],
): Promise<number> {
  // We always restrict to MCP-managed rows so a manual entry is never
  // collateral-damaged by a partial brand snapshot.
  const baseConds = and(
    eq(ranExclusions.brandId, brandId),
    eq(ranExclusions.source, "mcp"),
    isNotNull(ranExclusions.externalRef),
  );
  const where = presentRefs.length === 0
    ? baseConds
    : and(baseConds, sql`${ranExclusions.externalRef} NOT IN (${sql.join(presentRefs.map((r) => sql`${r}`), sql`, `)})`);
  const result = await db.delete(ranExclusions).where(where).returning({ id: ranExclusions.id });
  if (result.length > 0) invalidateBrandIndex(brandId);
  return result.length;
}

// ---------------------------------------------------------------------------
// Per-brand RAN-exclusion lookup index (in-memory cache).
// Used by the WNOC telemetry hook and the rejection-event side effect.
// ---------------------------------------------------------------------------
interface BrandIndex {
  byKey: Map<string, RanExclusion>; // key: `${mcc}|${mnc}|${type}|${identifier}`
  fetchedAt: number;
}
const brandIndexCache = new Map<string, BrandIndex>();
const INDEX_TTL_MS = 5 * 60 * 1000;

export function invalidateBrandIndex(brandId: string): void {
  brandIndexCache.delete(brandId);
}

export async function getBrandRanExclusionIndex(brandId: string): Promise<BrandIndex> {
  const cached = brandIndexCache.get(brandId);
  if (cached && Date.now() - cached.fetchedAt < INDEX_TTL_MS) return cached;
  const rows = await db
    .select()
    .from(ranExclusions)
    .where(
      and(
        eq(ranExclusions.brandId, brandId),
        eq(ranExclusions.status, "active"),
      ),
    )
    .limit(5000);
  const byKey = new Map<string, RanExclusion>();
  for (const r of rows) {
    byKey.set(`${r.mcc}|${r.mnc}|${r.type}|${r.identifier}`, r);
  }
  const idx = { byKey, fetchedAt: Date.now() };
  brandIndexCache.set(brandId, idx);
  return idx;
}

// Time-window guard shared by both matchers. Permanent exclusions match
// unconditionally; temporary outages only match while
// `outageStartsAt <= now < expiresAt`. This is what makes a `temporary_outage`
// row auto-expire instead of indefinitely rejecting telemetry once the
// outage window has passed.
function _isExclusionActiveNow(r: {
  isPermanent: boolean | null;
  outageStartsAt: Date | string | null;
  expiresAt: Date | string | null;
}, now: Date = new Date()): boolean {
  if (r.isPermanent) return true;
  if (r.outageStartsAt) {
    const startsAt = r.outageStartsAt instanceof Date ? r.outageStartsAt : new Date(r.outageStartsAt);
    if (now < startsAt) return false;
  }
  if (r.expiresAt) {
    const expiresAt = r.expiresAt instanceof Date ? r.expiresAt : new Date(r.expiresAt);
    if (now >= expiresAt) return false;
  }
  return true;
}

export async function findRanExclusionMatch(
  brandId: string,
  mcc: string,
  mnc: string,
  cellId?: string,
  lac?: string,
): Promise<RanExclusion | undefined> {
  const idx = await getBrandRanExclusionIndex(brandId);
  const now = new Date();
  if (cellId) {
    const hit = idx.byKey.get(`${mcc}|${mnc}|cell_id|${cellId}`);
    if (hit && _isExclusionActiveNow(hit, now)) return hit;
  }
  if (lac) {
    const hit = idx.byKey.get(`${mcc}|${mnc}|lac|${lac}`);
    if (hit && _isExclusionActiveNow(hit, now)) return hit;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Rejection events + aggregations
// ---------------------------------------------------------------------------
export async function recordRejectionEvent(
  data: InsertExclusionRejectionEvent,
): Promise<void> {
  try {
    await db.insert(exclusionRejectionEvents).values(data);
  } catch (err) {
    console.error("[exclusion-events] insert failed", err);
  }
}

export interface RejectionStatsRange {
  totalAllTime: number;
  last24h: number;
  last7d: number;
  last30d: number;
  uniqueSubscribers: number;
  topReasons: Array<{ reasonCode: string; count: number }>;
  sparkline: Array<{ ts: string; count: number }>; // 24 hourly buckets
}

export async function getRejectionStats(opts: {
  ranExclusionId?: string;
  coverageHexagonId?: string;
}): Promise<RejectionStatsRange> {
  const where = opts.ranExclusionId
    ? eq(exclusionRejectionEvents.ranExclusionId, opts.ranExclusionId)
    : opts.coverageHexagonId
    ? eq(exclusionRejectionEvents.coverageHexagonId, opts.coverageHexagonId)
    : sql`false`;

  const now = new Date();
  const d24 = new Date(now.getTime() - 24 * 3600 * 1000);
  const d7 = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const d30 = new Date(now.getTime() - 30 * 24 * 3600 * 1000);

  const [tot] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(where);
  const [t24] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(and(where, gte(exclusionRejectionEvents.occurredAt, d24)));
  const [t7] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(and(where, gte(exclusionRejectionEvents.occurredAt, d7)));
  const [t30] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(and(where, gte(exclusionRejectionEvents.occurredAt, d30)));

  const [uniq] = await db
    .select({ c: sql<number>`count(distinct ${exclusionRejectionEvents.subscriberId})` })
    .from(exclusionRejectionEvents)
    .where(where);

  const reasons = await db
    .select({
      reasonCode: exclusionRejectionEvents.reasonCode,
      c: count(),
    })
    .from(exclusionRejectionEvents)
    .where(where)
    .groupBy(exclusionRejectionEvents.reasonCode)
    .orderBy(desc(count()))
    .limit(5);

  // 24-hourly sparkline
  const sparklineRows = await db
    .select({
      bucket: sql<string>`date_trunc('hour', ${exclusionRejectionEvents.occurredAt})`,
      c: count(),
    })
    .from(exclusionRejectionEvents)
    .where(and(where, gte(exclusionRejectionEvents.occurredAt, d24)))
    .groupBy(sql`date_trunc('hour', ${exclusionRejectionEvents.occurredAt})`)
    .orderBy(sql`date_trunc('hour', ${exclusionRejectionEvents.occurredAt})`);

  return {
    totalAllTime: Number(tot?.c ?? 0),
    last24h: Number(t24?.c ?? 0),
    last7d: Number(t7?.c ?? 0),
    last30d: Number(t30?.c ?? 0),
    uniqueSubscribers: Number(uniq?.c ?? 0),
    topReasons: reasons.map((r) => ({
      reasonCode: r.reasonCode || "unknown",
      count: Number(r.c),
    })),
    sparkline: sparklineRows.map((r) => ({
      ts: typeof r.bucket === "string" ? r.bucket : new Date(r.bucket as unknown as string).toISOString(),
      count: Number(r.c),
    })),
  };
}

// Canonical reporting payload — matches the ReportingTab UI exactly.
export interface BrandReporting {
  range: "24h" | "7d" | "30d";
  windowFrom: string;
  windowTo: string;
  totals: {
    activeExclusions: number;
    mcpManagedExclusions: number;
    rejectionsInRange: number;
    rejectionsLast24h: number;
    subscribersSteered: number;
  };
  byCategory: Record<string, { ranActive: number; hexActive: number }>;
  series: Array<{ bucket: string; rejections: number }>;
  topRejected: Array<{
    ranExclusionId: string | null;
    coverageHexagonId: string | null;
    identifier: string | null;
    type: string | null;
    category: string | null;
    rejections: number;
  }>;
  // Granular breakdowns kept for back-compat / drill-down.
  topLacs: Array<{ identifier: string; mcc: string; mnc: string; count: number }>;
  topCellIds: Array<{ identifier: string; mcc: string; mnc: string; count: number }>;
}

export async function getBrandExclusionReporting(
  brandId: string,
  range: "24h" | "7d" | "30d" = "7d",
): Promise<BrandReporting> {
  const now = new Date();
  const ms = range === "24h" ? 24 * 3600 * 1000 : range === "7d" ? 7 * 24 * 3600 * 1000 : 30 * 24 * 3600 * 1000;
  const from = new Date(now.getTime() - ms);
  const last24From = new Date(now.getTime() - 24 * 3600 * 1000);

  const ranRows = await db
    .select()
    .from(ranExclusions)
    .where(eq(ranExclusions.brandId, brandId));
  const hexRows = await db
    .select()
    .from(coverageHexagons)
    .where(eq(coverageHexagons.brandId, brandId));

  const byCategory: BrandReporting["byCategory"] = {};
  for (const c of EXCLUSION_CATEGORIES) byCategory[c] = { ranActive: 0, hexActive: 0 };
  let activeExclusions = 0;
  let mcpManagedExclusions = 0;
  for (const r of ranRows) {
    if (r.status === "active") {
      activeExclusions++;
      if (r.source === "mcp") mcpManagedExclusions++;
      if (r.exclusionCategory) {
        byCategory[r.exclusionCategory] ??= { ranActive: 0, hexActive: 0 };
        byCategory[r.exclusionCategory].ranActive++;
      }
    }
  }
  for (const h of hexRows) {
    const cat = h.exclusionCategory ?? deriveCategoryFromStatus(h.coverageStatus);
    if (!cat) continue;
    activeExclusions++;
    byCategory[cat] ??= { ranActive: 0, hexActive: 0 };
    byCategory[cat].hexActive++;
  }

  const [tot] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(
      and(
        eq(exclusionRejectionEvents.brandId, brandId),
        gte(exclusionRejectionEvents.occurredAt, from),
      ),
    );
  const [tot24] = await db
    .select({ c: count() })
    .from(exclusionRejectionEvents)
    .where(
      and(
        eq(exclusionRejectionEvents.brandId, brandId),
        gte(exclusionRejectionEvents.occurredAt, last24From),
      ),
    );
  const [uniq] = await db
    .select({
      c: sql<number>`count(distinct ${exclusionRejectionEvents.subscriberId})`,
    })
    .from(exclusionRejectionEvents)
    .where(
      and(
        eq(exclusionRejectionEvents.brandId, brandId),
        gte(exclusionRejectionEvents.occurredAt, from),
      ),
    );

  const bucket =
    range === "24h"
      ? sql`date_trunc('hour', ${exclusionRejectionEvents.occurredAt})`
      : sql`date_trunc('day', ${exclusionRejectionEvents.occurredAt})`;
  const seriesRows = await db
    .select({
      ts: sql<string>`${bucket}`,
      c: count(),
    })
    .from(exclusionRejectionEvents)
    .where(
      and(
        eq(exclusionRejectionEvents.brandId, brandId),
        gte(exclusionRejectionEvents.occurredAt, from),
      ),
    )
    .groupBy(bucket)
    .orderBy(bucket);

  // Combined top-rejected list — RAN exclusions ranked by rejection count
  // in the active window, then (separately) the same for hex exclusions.
  const topRanRows = await db
    .select({
      id: ranExclusions.id,
      identifier: ranExclusions.identifier,
      type: ranExclusions.type,
      category: ranExclusions.exclusionCategory,
      mcc: ranExclusions.mcc,
      mnc: ranExclusions.mnc,
      c: count(exclusionRejectionEvents.id),
    })
    .from(ranExclusions)
    .innerJoin(
      exclusionRejectionEvents,
      and(
        eq(exclusionRejectionEvents.ranExclusionId, ranExclusions.id),
        gte(exclusionRejectionEvents.occurredAt, from),
      ),
    )
    .where(eq(ranExclusions.brandId, brandId))
    .groupBy(
      ranExclusions.id,
      ranExclusions.identifier,
      ranExclusions.type,
      ranExclusions.exclusionCategory,
      ranExclusions.mcc,
      ranExclusions.mnc,
    )
    .orderBy(desc(count(exclusionRejectionEvents.id)))
    .limit(10);

  const topHexRows = await db
    .select({
      id: coverageHexagons.id,
      identifier: coverageHexagons.h3Index,
      category: coverageHexagons.exclusionCategory,
      coverageStatus: coverageHexagons.coverageStatus,
      c: count(exclusionRejectionEvents.id),
    })
    .from(coverageHexagons)
    .innerJoin(
      exclusionRejectionEvents,
      and(
        eq(exclusionRejectionEvents.coverageHexagonId, coverageHexagons.id),
        gte(exclusionRejectionEvents.occurredAt, from),
      ),
    )
    .where(eq(coverageHexagons.brandId, brandId))
    .groupBy(
      coverageHexagons.id,
      coverageHexagons.h3Index,
      coverageHexagons.exclusionCategory,
      coverageHexagons.coverageStatus,
    )
    .orderBy(desc(count(exclusionRejectionEvents.id)))
    .limit(5);

  const topRejected: BrandReporting["topRejected"] = [
    ...topRanRows.map((r) => ({
      ranExclusionId: r.id,
      coverageHexagonId: null,
      identifier: r.identifier,
      type: r.type,
      category: r.category ?? null,
      rejections: Number(r.c),
    })),
    ...topHexRows.map((r) => ({
      ranExclusionId: null,
      coverageHexagonId: r.id,
      identifier: r.identifier,
      type: "geo",
      category: r.category ?? deriveCategoryFromStatus(r.coverageStatus) ?? null,
      rejections: Number(r.c),
    })),
  ]
    .sort((a, b) => b.rejections - a.rejections)
    .slice(0, 15);

  // Granular per-RAN-type breakdowns kept for back-compat.
  const topLacs = topRanRows
    .filter((r) => r.type === "lac")
    .map((r) => ({
      identifier: r.identifier,
      mcc: r.mcc,
      mnc: r.mnc,
      count: Number(r.c),
    }));
  const topCellIds = topRanRows
    .filter((r) => r.type === "cell_id")
    .map((r) => ({
      identifier: r.identifier,
      mcc: r.mcc,
      mnc: r.mnc,
      count: Number(r.c),
    }));

  return {
    range,
    windowFrom: from.toISOString(),
    windowTo: now.toISOString(),
    totals: {
      activeExclusions,
      mcpManagedExclusions,
      rejectionsInRange: Number(tot?.c ?? 0),
      rejectionsLast24h: Number(tot24?.c ?? 0),
      subscribersSteered: Number(uniq?.c ?? 0),
    },
    byCategory,
    series: seriesRows.map((s) => ({
      bucket: typeof s.ts === "string" ? s.ts : new Date(s.ts as unknown as string).toISOString(),
      rejections: Number(s.c),
    })),
    topRejected,
    topLacs,
    topCellIds,
  };
}

// ---------------------------------------------------------------------------
// Brand MCP config
// ---------------------------------------------------------------------------
export async function getBrandMcpConfig(
  brandId: string,
): Promise<BrandExclusionMcpConfig | undefined> {
  const [row] = await db
    .select()
    .from(brandExclusionMcpConfigs)
    .where(eq(brandExclusionMcpConfigs.brandId, brandId));
  return row;
}

export async function upsertBrandMcpConfig(
  brandId: string,
  input: BrandExclusionMcpConfigInput,
): Promise<BrandExclusionMcpConfig> {
  const existing = await getBrandMcpConfig(brandId);
  const apiKey =
    input.apiKey === undefined
      ? existing?.apiKey ?? null
      : input.apiKey === null || input.apiKey === ""
      ? null
      : encryptSecret(input.apiKey);
  const apiSecret =
    input.apiSecret === undefined
      ? existing?.apiSecret ?? null
      : input.apiSecret === null || input.apiSecret === ""
      ? null
      : encryptSecret(input.apiSecret);

  if (existing) {
    const [row] = await db
      .update(brandExclusionMcpConfigs)
      .set({
        isEnabled: input.isEnabled,
        endpointUrl: input.endpointUrl ?? null,
        apiKey,
        apiSecret,
        syncIntervalSeconds: input.syncIntervalSeconds ?? null,
        defaultMcc: input.defaultMcc ?? null,
        defaultMnc: input.defaultMnc ?? null,
        dryRun: input.dryRun,
        updatedAt: new Date(),
      })
      .where(eq(brandExclusionMcpConfigs.id, existing.id))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(brandExclusionMcpConfigs)
    .values({
      brandId,
      isEnabled: input.isEnabled,
      endpointUrl: input.endpointUrl ?? null,
      apiKey,
      apiSecret,
      syncIntervalSeconds: input.syncIntervalSeconds ?? null,
      defaultMcc: input.defaultMcc ?? null,
      defaultMnc: input.defaultMnc ?? null,
      dryRun: input.dryRun,
    })
    .returning();
  return row;
}

export async function findBrandByMcpApiKey(
  apiKey: string,
): Promise<BrandExclusionMcpConfig | undefined> {
  // Linear scan — fine at expected fleet size, avoids leaking encrypted blobs.
  const rows = await db
    .select()
    .from(brandExclusionMcpConfigs)
    .where(eq(brandExclusionMcpConfigs.isEnabled, true));
  for (const row of rows) {
    if (decryptSecret(row.apiKey) === apiKey) return row;
  }
  return undefined;
}

export async function listEnabledMcpConfigsForPull(): Promise<BrandExclusionMcpConfig[]> {
  const rows = await db
    .select()
    .from(brandExclusionMcpConfigs)
    .where(eq(brandExclusionMcpConfigs.isEnabled, true));
  return rows.filter((r) => r.endpointUrl && r.syncIntervalSeconds);
}

export async function recordMcpSyncResult(
  id: string,
  result: { lastError?: string | null; recordsUnderMcpControl: number },
): Promise<void> {
  await db
    .update(brandExclusionMcpConfigs)
    .set({
      lastSyncAt: new Date(),
      lastError: result.lastError ?? null,
      recordsUnderMcpControl: result.recordsUnderMcpControl,
      updatedAt: new Date(),
    })
    .where(eq(brandExclusionMcpConfigs.id, id));
}

export function decryptedMcpCredentials(
  cfg: BrandExclusionMcpConfig,
): { apiKey: string | null; apiSecret: string | null } {
  return {
    apiKey: decryptSecret(cfg.apiKey),
    apiSecret: decryptSecret(cfg.apiSecret),
  };
}

// ---------------------------------------------------------------------------
// DDL — best-effort idempotent table/column creation. Called at boot from
// server/index.ts in the same style as the other tables there. Drizzle
// migrations are not auto-run in this project; the boot script applies
// CREATE TABLE IF NOT EXISTS / ALTER TABLE … IF NOT EXISTS the same way.
// ---------------------------------------------------------------------------
export async function ensureExclusionTables(
  exec: (sqlText: string) => Promise<unknown>,
): Promise<void> {
  await exec(`
    ALTER TABLE coverage_hexagons
      ADD COLUMN IF NOT EXISTS exclusion_category TEXT,
      ADD COLUMN IF NOT EXISTS brand_id VARCHAR,
      ADD COLUMN IF NOT EXISTS outage_starts_at TIMESTAMP
  `);
  // Drop the legacy single-column UNIQUE on h3_index so the same hex can
  // exist once per brand. We probe both Drizzle's auto-name and the PG
  // default-name to be robust across environments. Replaced by a non-unique
  // composite index — uniqueness is enforced at the application layer.
  await exec(`ALTER TABLE coverage_hexagons DROP CONSTRAINT IF EXISTS coverage_hexagons_h3_index_unique`);
  await exec(`ALTER TABLE coverage_hexagons DROP CONSTRAINT IF EXISTS coverage_hexagons_h3_index_key`);
  await exec(`DROP INDEX IF EXISTS coverage_hexagons_h3_index_unique`);
  await exec(`DROP INDEX IF EXISTS coverage_hexagons_h3_index_key`);
  await exec(`
    CREATE INDEX IF NOT EXISTS coverage_hexagons_h3_brand_idx
      ON coverage_hexagons (h3_index, brand_id)
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS cell_node_bs (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id VARCHAR,
      name TEXT NOT NULL,
      mcc VARCHAR(4) NOT NULL,
      mnc VARCHAR(4) NOT NULL,
      latitude DECIMAL(10, 7),
      longitude DECIMAL(10, 7),
      vendor TEXT,
      model TEXT,
      technologies TEXT[],
      metadata JSONB,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS ran_exclusions (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id VARCHAR NOT NULL,
      type TEXT NOT NULL,
      identifier TEXT NOT NULL,
      mcc VARCHAR(4) NOT NULL,
      mnc VARCHAR(4) NOT NULL,
      node_b_id VARCHAR,
      technologies TEXT[],
      exclusion_category TEXT NOT NULL,
      outage_starts_at TIMESTAMP,
      expires_at TIMESTAMP,
      is_permanent BOOLEAN DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'active',
      reason TEXT,
      source TEXT NOT NULL DEFAULT 'manual_single',
      external_ref TEXT,
      created_by VARCHAR,
      metadata JSONB,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ran_exclusions_brand_natural_uk
      ON ran_exclusions (brand_id, type, identifier, mcc, mnc)
  `);
  await exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ran_exclusions_brand_external_ref_uk
      ON ran_exclusions (brand_id, external_ref) WHERE external_ref IS NOT NULL
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS exclusion_rejection_events (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      ran_exclusion_id VARCHAR,
      coverage_hexagon_id VARCHAR,
      brand_id VARCHAR NOT NULL,
      subscriber_id VARCHAR,
      cell_id TEXT,
      lac TEXT,
      reason_code TEXT,
      occurred_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await exec(`
    CREATE INDEX IF NOT EXISTS exclusion_rejection_events_occurred_at_idx
      ON exclusion_rejection_events (occurred_at)
  `);
  await exec(`
    CREATE INDEX IF NOT EXISTS exclusion_rejection_events_brand_idx
      ON exclusion_rejection_events (brand_id, occurred_at)
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS brand_exclusion_mcp_configs (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id VARCHAR NOT NULL UNIQUE,
      is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      endpoint_url TEXT,
      api_key TEXT,
      api_secret TEXT,
      sync_interval_seconds INTEGER,
      default_mcc VARCHAR(4),
      default_mnc VARCHAR(4),
      dry_run BOOLEAN NOT NULL DEFAULT FALSE,
      last_sync_at TIMESTAMP,
      last_error TEXT,
      records_under_mcp_control INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
}
