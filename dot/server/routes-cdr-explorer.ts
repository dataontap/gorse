import { Router } from "express";
import { db } from "@shared/db";
import {
  cdrs,
  revenueAssuranceFindings,
  revenueAssuranceFindingComments,
  insertCdrSchema,
  insertRevenueAssuranceFindingCommentSchema,
} from "@shared/schema";
import { and, desc, eq, gte, lte, ilike, sql, or } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { requireAdmin } from "./middleware/auth";
import { runLeakageDetection } from "./revenue-assurance";

const router = Router();

// All routes require admin (CPNI gating piggy-backs on admin role —
// CPNI-sensitive columns msisdn/imsi/imei/bPartyMsisdn are masked unless
// the caller asserts ?cpni=ack which is recorded in the activity log.)
router.use(requireAdmin);

const MASK = "•••";
function maskCpniRow(row: any, cpniAck: boolean) {
  if (cpniAck) return row;
  const masked = { ...row };
  for (const k of ["msisdn", "imsi", "imei", "iccid", "bPartyMsisdn"]) {
    if (masked[k]) masked[k] = MASK + String(masked[k]).slice(-3);
  }
  return masked;
}

function cpniAcked(req: any): boolean {
  return req.query.cpni === "ack" || req.body?.cpniAck === true;
}

// ---------- CDR Search ----------
const searchSchema = z.object({
  msisdn: z.string().optional(),
  imsi: z.string().optional(),
  iccid: z.string().optional(),
  imei: z.string().optional(),
  cdrType: z.enum(["voice", "sms", "data"]).optional(),
  status: z.string().optional(),
  brandId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get("/search", async (req, res) => {
  try {
    const params = searchSchema.parse(req.query);
    const cpni = cpniAcked(req);
    const conds: any[] = [];
    if (params.msisdn) conds.push(ilike(cdrs.msisdn, `%${params.msisdn}%`));
    if (params.imsi) conds.push(eq(cdrs.imsi, params.imsi));
    if (params.iccid) conds.push(eq(cdrs.iccid, params.iccid));
    if (params.imei) conds.push(eq(cdrs.imei, params.imei));
    if (params.cdrType) conds.push(eq(cdrs.cdrType, params.cdrType));
    if (params.status) conds.push(eq(cdrs.status, params.status));
    if (params.brandId) conds.push(eq(cdrs.brandId, params.brandId));
    if (params.from) conds.push(gte(cdrs.occurredAt, new Date(params.from)));
    if (params.to) conds.push(lte(cdrs.occurredAt, new Date(params.to)));

    const rows = await db
      .select()
      .from(cdrs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(cdrs.occurredAt))
      .limit(params.limit)
      .offset(params.offset);

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(cdrs)
      .where(conds.length ? and(...conds) : undefined);

    res.json({
      total: Number(total) || 0,
      limit: params.limit,
      offset: params.offset,
      cpniAck: cpni,
      records: rows.map((r) => maskCpniRow(r, cpni)),
    });
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "search failed" });
  }
});

// ---------- CSV Export (sync up to 50k, async beyond) ----------
router.get("/export.csv", async (req, res) => {
  try {
    const params = searchSchema.parse({ ...req.query, limit: req.query.limit || "50000" });
    const cpni = cpniAcked(req);
    const conds: any[] = [];
    if (params.msisdn) conds.push(ilike(cdrs.msisdn, `%${params.msisdn}%`));
    if (params.cdrType) conds.push(eq(cdrs.cdrType, params.cdrType));
    if (params.status) conds.push(eq(cdrs.status, params.status));
    if (params.brandId) conds.push(eq(cdrs.brandId, params.brandId));
    if (params.from) conds.push(gte(cdrs.occurredAt, new Date(params.from)));
    if (params.to) conds.push(lte(cdrs.occurredAt, new Date(params.to)));

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(cdrs)
      .where(conds.length ? and(...conds) : undefined);

    if (Number(total) > 50000) {
      const jobId = crypto.randomUUID();
      // Async job — in a production deployment this would enqueue a worker.
      // We record an accepted response so the UI can poll/download later.
      asyncExportJobs.set(jobId, {
        id: jobId,
        status: "queued",
        total: Number(total),
        createdAt: new Date().toISOString(),
      });
      runAsyncExport(jobId, conds, cpni).catch((e) =>
        console.error("[cdr-export] job failed", e),
      );
      res.status(202).json({
        async: true,
        jobId,
        total: Number(total),
        message: "Export exceeds 50k rows; queued asynchronously.",
        statusUrl: `/api/cdr-explorer/export-jobs/${jobId}`,
      });
      return;
    }

    const rows = await db
      .select()
      .from(cdrs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(cdrs.occurredAt))
      .limit(50000);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="cdrs-${Date.now()}.csv"`);
    res.write(toCsv(rows.map((r) => maskCpniRow(r, cpni))));
    res.end();
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "export failed" });
  }
});

const asyncExportJobs = new Map<string, any>();

async function runAsyncExport(jobId: string, conds: any[], cpni: boolean) {
  const job = asyncExportJobs.get(jobId);
  if (!job) return;
  job.status = "running";
  try {
    const rows = await db
      .select()
      .from(cdrs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(cdrs.occurredAt));
    job.csv = toCsv(rows.map((r) => maskCpniRow(r, cpni)));
    job.status = "completed";
    job.completedAt = new Date().toISOString();
  } catch (e: any) {
    job.status = "failed";
    job.error = e?.message;
  }
}

router.get("/export-jobs/:id", (req, res) => {
  const job = asyncExportJobs.get(req.params.id);
  if (!job) return res.status(404).json({ message: "job not found" });
  if (req.query.download === "1" && job.status === "completed") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="cdrs-${job.id}.csv"`);
    return res.end(job.csv);
  }
  const { csv, ...meta } = job;
  res.json(meta);
});

function toCsv(rows: any[]): string {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]).filter((k) => k !== "rawPayload");
  const escape = (v: any) => {
    if (v == null) return "";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(headers.map((h) => escape(row[h])).join(","));
  return lines.join("\n");
}

// ---------- Reconciliation ----------
// Compare rated CDR totals to invoiced totals over a window, grouped by brand.
router.get("/reconciliation", async (req, res) => {
  try {
    const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const to = req.query.to ? new Date(String(req.query.to)) : new Date();
    const rows = await db.execute(sql`
      SELECT
        COALESCE(brand_id, 'unknown') AS brand_id,
        cdr_type,
        COUNT(*)::int AS cdr_count,
        COALESCE(SUM(CASE WHEN status = 'rated' THEN rated_amount END), 0) AS rated_total,
        COALESCE(SUM(invoiced_amount), 0) AS invoiced_total,
        COALESCE(SUM(CASE WHEN status = 'unrated' THEN 1 ELSE 0 END), 0)::int AS unrated_count,
        COALESCE(SUM(CASE WHEN status = 'suspect' THEN 1 ELSE 0 END), 0)::int AS suspect_count
      FROM cdrs
      WHERE occurred_at >= ${from} AND occurred_at <= ${to}
      GROUP BY brand_id, cdr_type
      ORDER BY brand_id, cdr_type
    `);
    const buckets = (rows as any).rows ?? rows;
    const summary = {
      windowStart: from.toISOString(),
      windowEnd: to.toISOString(),
      buckets: buckets.map((r: any) => ({
        brandId: r.brand_id,
        cdrType: r.cdr_type,
        cdrCount: Number(r.cdr_count) || 0,
        ratedTotal: Number(r.rated_total) || 0,
        invoicedTotal: Number(r.invoiced_total) || 0,
        unratedCount: Number(r.unrated_count) || 0,
        suspectCount: Number(r.suspect_count) || 0,
        deltaAmount: (Number(r.rated_total) || 0) - (Number(r.invoiced_total) || 0),
      })),
    };
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "reconciliation failed" });
  }
});

// ---------- Findings ----------
router.get("/findings", async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const brandId = req.query.brandId ? String(req.query.brandId) : undefined;
    const conds: any[] = [];
    if (status) conds.push(eq(revenueAssuranceFindings.status, status));
    if (brandId) conds.push(eq(revenueAssuranceFindings.brandId, brandId));
    const rows = await db
      .select()
      .from(revenueAssuranceFindings)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(revenueAssuranceFindings.detectedAt))
      .limit(200);
    res.json(rows);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "findings failed" });
  }
});

router.get("/findings/:id", async (req, res) => {
  try {
    const [finding] = await db
      .select()
      .from(revenueAssuranceFindings)
      .where(eq(revenueAssuranceFindings.id, req.params.id));
    if (!finding) return res.status(404).json({ message: "not found" });
    const comments = await db
      .select()
      .from(revenueAssuranceFindingComments)
      .where(eq(revenueAssuranceFindingComments.findingId, finding.id))
      .orderBy(desc(revenueAssuranceFindingComments.createdAt));
    res.json({ finding, comments });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "load finding failed" });
  }
});

router.post("/findings/:id/assign", async (req, res) => {
  try {
    const assignee = req.body?.assignedTo as string | null;
    const [updated] = await db
      .update(revenueAssuranceFindings)
      .set({ assignedTo: assignee, updatedAt: new Date(), status: "investigating" })
      .where(eq(revenueAssuranceFindings.id, req.params.id))
      .returning();
    if (!updated) return res.status(404).json({ message: "not found" });
    await db.insert(revenueAssuranceFindingComments).values({
      findingId: updated.id,
      authorId: (req.user as any)?.id,
      action: "assign",
      body: assignee ? `Assigned to ${assignee}` : "Unassigned",
    });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "assign failed" });
  }
});

router.post("/findings/:id/comment", async (req, res) => {
  try {
    const body = insertRevenueAssuranceFindingCommentSchema.parse({
      findingId: req.params.id,
      authorId: (req.user as any)?.id,
      action: "comment",
      body: req.body?.body,
    });
    const [comment] = await db.insert(revenueAssuranceFindingComments).values(body).returning();
    res.json(comment);
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "comment failed" });
  }
});

router.post("/findings/:id/resolve", async (req, res) => {
  try {
    const notes = req.body?.notes as string | undefined;
    const [updated] = await db
      .update(revenueAssuranceFindings)
      .set({
        status: "resolved",
        resolvedAt: new Date(),
        resolvedBy: (req.user as any)?.id,
        resolutionNotes: notes,
        updatedAt: new Date(),
      })
      .where(eq(revenueAssuranceFindings.id, req.params.id))
      .returning();
    if (!updated) return res.status(404).json({ message: "not found" });
    await db.insert(revenueAssuranceFindingComments).values({
      findingId: updated.id,
      authorId: (req.user as any)?.id,
      action: "resolve",
      body: notes || "Resolved",
    });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "resolve failed" });
  }
});

router.post("/findings/:id/dismiss", async (req, res) => {
  try {
    const [updated] = await db
      .update(revenueAssuranceFindings)
      .set({ status: "dismissed", updatedAt: new Date() })
      .where(eq(revenueAssuranceFindings.id, req.params.id))
      .returning();
    if (!updated) return res.status(404).json({ message: "not found" });
    await db.insert(revenueAssuranceFindingComments).values({
      findingId: updated.id,
      authorId: (req.user as any)?.id,
      action: "status_change",
      body: req.body?.reason || "Dismissed",
    });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "dismiss failed" });
  }
});

// ---------- Ingestion (MCP / Matrixx adapter stub) ----------
const ingestSchema = z.object({
  sourceChannel: z.enum(["matrixx", "mcp", "manual"]).default("matrixx"),
  records: z.array(insertCdrSchema.partial({ sourceChannel: true, cdrType: true, occurredAt: true })),
});

router.post("/ingest", async (req, res) => {
  try {
    const body = ingestSchema.parse({
      sourceChannel: req.body?.sourceChannel || "matrixx",
      records: req.body?.records || [],
    });
    let inserted = 0;
    for (const r of body.records) {
      const occurredAt = r.occurredAt ? new Date(r.occurredAt as any) : new Date();
      await db.insert(cdrs).values({
        ...r,
        sourceChannel: body.sourceChannel,
        cdrType: r.cdrType || "data",
        occurredAt,
      } as any);
      inserted++;
    }
    res.json({ inserted, sourceChannel: body.sourceChannel });
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "ingest failed" });
  }
});

// ---------- Manual leakage detection trigger ----------
router.post("/run-leakage-detection", async (_req, res) => {
  try {
    const summary = await runLeakageDetection();
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "detection failed" });
  }
});

export default router;
