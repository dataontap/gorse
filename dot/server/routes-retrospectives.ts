import { Router, type Request } from "express";
import { requireAdmin, requireStaff } from "./middleware/auth";
import { z } from "zod";
import {
  insertRetrospectiveSchema,
  RETROSPECTIVE_SOURCE_TYPES,
  type Retrospective,
  type User,
} from "@shared/schema";
import * as storage from "./storage";

function actor(req: Request): User | undefined {
  return (req as Request & { user?: User }).user;
}

function escapeCsv(v: any): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (s.includes(",") || s.includes("\n") || s.includes('"')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toMarkdown(retros: Retrospective[]): string {
  const out: string[] = ["# Operations Retrospectives & Eureka Log\n"];
  for (const r of retros) {
    out.push(`## ${r.title}`);
    const meta: string[] = [];
    if (r.sourceLabel) meta.push(`**Source:** ${r.sourceLabel}`);
    meta.push(`**Type:** ${r.sourceType}`);
    if (r.occurredAt) meta.push(`**Occurred:** ${new Date(r.occurredAt).toISOString()}`);
    if (r.tags?.length) meta.push(`**Tags:** ${r.tags.join(", ")}`);
    out.push(meta.join(" · "));
    if (r.eureka) out.push(`\n> 💡 **Eureka:** ${r.eureka}`);
    out.push(`\n### What happened\n${r.whatHappened}`);
    if (r.rootCause) out.push(`\n### Root cause\n${r.rootCause}`);
    if (r.fix) out.push(`\n### Fix\n${r.fix}`);
    if (r.eli10) out.push(`\n### ELI10\n${r.eli10}`);
    out.push("\n---\n");
  }
  return out.join("\n");
}

function toCsv(retros: Retrospective[]): string {
  const headers = [
    "id",
    "createdAt",
    "occurredAt",
    "sourceType",
    "sourceLabel",
    "brandId",
    "title",
    "tags",
    "whatHappened",
    "rootCause",
    "fix",
    "eli10",
    "eureka",
  ];
  const lines = [headers.join(",")];
  for (const r of retros) {
    lines.push(
      [
        r.id,
        r.createdAt ? new Date(r.createdAt).toISOString() : "",
        r.occurredAt ? new Date(r.occurredAt).toISOString() : "",
        r.sourceType,
        r.sourceLabel ?? "",
        r.brandId ?? "",
        r.title,
        (r.tags ?? []).join("|"),
        r.whatHappened,
        r.rootCause ?? "",
        r.fix ?? "",
        r.eli10 ?? "",
        r.eureka ?? "",
      ]
        .map(escapeCsv)
        .join(","),
    );
  }
  return lines.join("\n");
}

export const retrospectivesRouter = Router();
// Reads are open to all staff so agents can see linked retrospectives on the
// WNOC Alerts tab (Task #606); create/edit/delete stay admin/owner-only.
retrospectivesRouter.use(requireStaff);
retrospectivesRouter.use((req, res, next) => {
  if (req.method === "GET") return next();
  return requireAdmin(req, res, next);
});

const listFiltersSchema = z.object({
  sourceType: z.enum(RETROSPECTIVE_SOURCE_TYPES).optional(),
  sourceId: z.string().optional(),
  brandId: z.string().optional(),
  tag: z.string().optional(),
  search: z.string().optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

function parseListFilters(query: any) {
  const parsed = listFiltersSchema.parse(query);
  return {
    ...parsed,
    dateFrom: parsed.dateFrom ? new Date(parsed.dateFrom) : undefined,
    dateTo: parsed.dateTo ? new Date(parsed.dateTo) : undefined,
  };
}

retrospectivesRouter.get("/", async (req, res) => {
  try {
    const filters = parseListFilters(req.query);
    const retros = await storage.getRetrospectives(filters);
    res.json({ retrospectives: retros, total: retros.length });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid filters", details: error.errors });
    }
    console.error("[retrospectives] list error", error);
    res.status(500).json({ error: "Failed to list retrospectives" });
  }
});

retrospectivesRouter.get("/related", async (req, res) => {
  try {
    const brandId = (req.query.brandId as string) || undefined;
    const tagParam = req.query.tags as string | string[] | undefined;
    const tags = Array.isArray(tagParam)
      ? tagParam
      : typeof tagParam === "string" && tagParam.length > 0
      ? tagParam.split(",").map((t) => t.trim()).filter(Boolean)
      : [];
    const kwParam = req.query.keywords as string | string[] | undefined;
    const keywords = Array.isArray(kwParam)
      ? kwParam
      : typeof kwParam === "string" && kwParam.length > 0
      ? kwParam.split(",").map((t) => t.trim()).filter(Boolean)
      : [];
    const excludeSourceType = (req.query.excludeSourceType as string) || undefined;
    const excludeSourceId = (req.query.excludeSourceId as string) || undefined;
    const limit = req.query.limit ? Math.min(20, parseInt(String(req.query.limit), 10) || 5) : 5;
    const retros = await storage.getRelatedRetrospectives({
      brandId,
      tags,
      keywords,
      excludeSourceType,
      excludeSourceId,
      limit,
    });
    res.json({ retrospectives: retros });
  } catch (error) {
    console.error("[retrospectives] related error", error);
    res.status(500).json({ error: "Failed to fetch related retrospectives" });
  }
});

retrospectivesRouter.get("/needed", async (req, res) => {
  try {
    const limit = req.query.limit ? Math.min(50, parseInt(String(req.query.limit), 10) || 25) : 25;
    const items = await storage.getMissingRetrospectives({ limit });
    res.json({ items, total: items.length });
  } catch (error) {
    console.error("[retrospectives] needed error", error);
    res.status(500).json({ error: "Failed to fetch missing retrospectives" });
  }
});

retrospectivesRouter.get("/export.md", async (req, res) => {
  try {
    const filters = parseListFilters(req.query);
    const retros = await storage.getRetrospectives({ ...filters, limit: 500 });
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="retrospectives-${Date.now()}.md"`);
    res.send(toMarkdown(retros));
  } catch (error) {
    console.error("[retrospectives] markdown export error", error);
    res.status(500).json({ error: "Failed to export markdown" });
  }
});

retrospectivesRouter.get("/export.csv", async (req, res) => {
  try {
    const filters = parseListFilters(req.query);
    const retros = await storage.getRetrospectives({ ...filters, limit: 500 });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="retrospectives-${Date.now()}.csv"`);
    res.send(toCsv(retros));
  } catch (error) {
    console.error("[retrospectives] csv export error", error);
    res.status(500).json({ error: "Failed to export csv" });
  }
});

retrospectivesRouter.get("/:id", async (req, res) => {
  try {
    const retro = await storage.getRetrospective(req.params.id);
    if (!retro) return res.status(404).json({ error: "Retrospective not found" });
    res.json(retro);
  } catch (error) {
    console.error("[retrospectives] get error", error);
    res.status(500).json({ error: "Failed to fetch retrospective" });
  }
});

retrospectivesRouter.post("/", async (req, res) => {
  try {
    const user = actor(req);
    const parsed = insertRetrospectiveSchema.parse({
      ...req.body,
      authorUserId: req.body?.authorUserId ?? user?.id ?? null,
      occurredAt: req.body?.occurredAt ? new Date(req.body.occurredAt) : undefined,
    });
    const created = await storage.createRetrospective(parsed);
    res.status(201).json(created);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid retrospective", details: error.errors });
    }
    console.error("[retrospectives] create error", error);
    res.status(500).json({ error: "Failed to create retrospective" });
  }
});

retrospectivesRouter.patch("/:id", async (req, res) => {
  try {
    const partial = insertRetrospectiveSchema.partial().parse({
      ...req.body,
      occurredAt: req.body?.occurredAt ? new Date(req.body.occurredAt) : undefined,
    });
    const updated = await storage.updateRetrospective(req.params.id, partial);
    if (!updated) return res.status(404).json({ error: "Retrospective not found" });
    res.json(updated);
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid update", details: error.errors });
    }
    console.error("[retrospectives] update error", error);
    res.status(500).json({ error: "Failed to update retrospective" });
  }
});

retrospectivesRouter.delete("/:id", async (req, res) => {
  try {
    const ok = await storage.deleteRetrospective(req.params.id);
    if (!ok) return res.status(404).json({ error: "Retrospective not found" });
    res.json({ success: true });
  } catch (error) {
    console.error("[retrospectives] delete error", error);
    res.status(500).json({ error: "Failed to delete retrospective" });
  }
});
