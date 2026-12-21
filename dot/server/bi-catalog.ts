// Business Intelligence catalog persistence (Task #505).
//
// Single reader/writer for admin/owner-created semantic layers and dashboard
// entries. Uses `db.execute` with parameterised SQL (matching the existing
// business-intelligence.ts style) and JSON-encoded text for the list/config
// columns to sidestep known neon-http array/timestamp value-parsing quirks.

import crypto from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@shared/db";

export interface CustomSemanticLayer {
  id: string;
  title: string;
  description: string;
  points: string[];
  createdBy: string | null;
  createdAt: string | null;
}

export interface CustomDashboard {
  id: string;
  name: string;
  description: string;
  poweredBy: string[];
  kind: string;
  route: string | null;
  createdBy: string | null;
  createdAt: string | null;
}

function rowsOf(result: any): any[] {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result.rows)) return result.rows;
  return [];
}

function parseJsonArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x) => typeof x === "string");
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === "string");
    } catch {
      /* fall through */
    }
  }
  return [];
}

function cleanPoints(input: unknown): string[] {
  let arr: string[] = [];
  if (Array.isArray(input)) {
    arr = input.map((x) => String(x));
  } else if (typeof input === "string") {
    arr = input.split(/\r?\n|;/);
  }
  return arr
    .map((s) => s.trim().replace(/^[-•*]\s*/, "").trim())
    .filter((s) => s.length > 0)
    .slice(0, 12);
}

export async function getCustomSemanticLayers(): Promise<CustomSemanticLayer[]> {
  const res = await db.execute(sql`
    SELECT id, title, description, points, created_by, created_at::text AS created_at
    FROM bi_semantic_layers
    ORDER BY created_at DESC NULLS LAST
  `);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    title: String(r.title ?? ""),
    description: String(r.description ?? ""),
    points: parseJsonArray(r.points),
    createdBy: r.created_by ?? null,
    createdAt: r.created_at ?? null,
  }));
}

export async function getCustomDashboards(): Promise<CustomDashboard[]> {
  const res = await db.execute(sql`
    SELECT id, name, description, powered_by, kind, route, created_by, created_at::text AS created_at
    FROM bi_dashboards
    ORDER BY created_at DESC NULLS LAST
  `);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ""),
    description: String(r.description ?? ""),
    poweredBy: parseJsonArray(r.powered_by),
    kind: String(r.kind ?? "catalog"),
    route: r.route ?? null,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at ?? null,
  }));
}

export async function createSemanticLayer(input: {
  title: string;
  description: string;
  points: unknown;
  createdBy: string | null;
}): Promise<CustomSemanticLayer> {
  const id = crypto.randomUUID();
  const title = String(input.title ?? "").trim().slice(0, 160);
  const description = String(input.description ?? "").trim().slice(0, 800);
  const points = cleanPoints(input.points);
  await db.execute(sql`
    INSERT INTO bi_semantic_layers (id, title, description, points, created_by)
    VALUES (${id}, ${title}, ${description}, ${JSON.stringify(points)}, ${input.createdBy})
  `);
  return { id, title, description, points, createdBy: input.createdBy, createdAt: null };
}

export async function createDashboardEntry(input: {
  name: string;
  description: string;
  poweredBy: unknown;
  kind?: string;
  route?: string | null;
  config?: unknown;
  createdBy: string | null;
}): Promise<CustomDashboard> {
  const id = crypto.randomUUID();
  const name = String(input.name ?? "").trim().slice(0, 160);
  const description = String(input.description ?? "").trim().slice(0, 800);
  const poweredBy = cleanPoints(input.poweredBy);
  const kind = input.kind === "functional" ? "functional" : "catalog";
  const route = input.route ? String(input.route).trim().slice(0, 200) : null;
  const config =
    input.config === undefined || input.config === null
      ? null
      : JSON.stringify(input.config);
  await db.execute(sql`
    INSERT INTO bi_dashboards (id, name, description, powered_by, kind, route, config, created_by)
    VALUES (${id}, ${name}, ${description}, ${JSON.stringify(poweredBy)}, ${kind}, ${route}, ${config}, ${input.createdBy})
  `);
  return { id, name, description, poweredBy, kind, route, createdBy: input.createdBy, createdAt: null };
}
