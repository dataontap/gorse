import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import multer from "multer";
import path from "path";
import fs from "fs";
import { requireAdmin } from "./middleware/auth";
import {
  insertInvestigationSchema,
  INVESTIGATION_STATUSES,
  INVESTIGATION_SEVERITIES,
  INVESTIGATION_RESOLUTIONS,
  type InsertInvestigation,
  type InsertInvestigationActivity,
  type InsertInvestigationSnapshot,
  type User,
} from "@shared/schema";
import * as storage from "./storage";
import {
  captureSubscriberSnapshot,
  diffSnapshots,
  summarizeSnapshot,
  type SubscriberSnapshotPayload,
} from "./investigations-snapshot";
import {
  computeSlaStatus,
  evaluateInvestigationSlaBreaches,
  getSlaConfigsBySeverity,
  upsertInvestigationSlaConfig,
} from "./investigations-sla";
import { INVESTIGATION_SEVERITIES as SEV_LIST } from "@shared/schema";

const investigationsUploadDir = path.join(process.cwd(), "uploads", "investigations");
if (!fs.existsSync(investigationsUploadDir)) {
  fs.mkdirSync(investigationsUploadDir, { recursive: true });
}

// Inert / download-safe MIME allow-list. Active content (text/html, SVG,
// JS) is intentionally excluded because attachments are served same-origin
// to admin sessions, where a stored-XSS payload would inherit admin
// privileges.
const ALLOWED_ATTACHMENT_PREFIXES = ["image/", "video/", "audio/"];
const DISALLOWED_IMAGE_SUBTYPES = new Set(["svg+xml", "svg"]);
const ALLOWED_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "application/json",
  "application/zip",
  "application/x-pcap",
  "application/vnd.tcpdump.pcap",
  "application/octet-stream",
  "application/x-gzip",
  "application/gzip",
  "text/plain",
  "text/csv",
  "text/log",
]);

function isAttachmentMimeAllowed(mime: string): boolean {
  if (mime.startsWith("image/")) {
    const sub = mime.slice("image/".length).toLowerCase();
    return !DISALLOWED_IMAGE_SUBTYPES.has(sub);
  }
  if (ALLOWED_ATTACHMENT_PREFIXES.some((p) => mime.startsWith(p))) return true;
  return ALLOWED_ATTACHMENT_MIMES.has(mime);
}

const attachmentUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, investigationsUploadDir),
    filename: (_req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "");
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${safeExt}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (isAttachmentMimeAllowed(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
  },
});

function safeUnlinkAttachment(filename: string): void {
  try {
    const resolved = path.resolve(investigationsUploadDir, filename);
    if (!resolved.startsWith(investigationsUploadDir + path.sep)) return;
    if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
  } catch (err) {
    console.error("Failed to remove attachment file", filename, err);
  }
}

function actor(req: Request): User | undefined {
  return (req as Request & { user?: User }).user;
}

async function logActivity(
  investigationId: string,
  kind: string,
  message: string | null,
  actorUserId: string | null,
  payload?: Record<string, unknown>,
): Promise<void> {
  const data: InsertInvestigationActivity = {
    investigationId,
    kind,
    message: message ?? null,
    actorUserId: actorUserId ?? null,
    payload: payload ?? null,
  };
  await storage.createInvestigationActivity(data);
  await storage.touchInvestigationActivity(investigationId);
}

function handleError(error: unknown, res: Response, next: NextFunction, badRequestLabel: string): void {
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: badRequestLabel, details: error.errors });
    return;
  }
  next(error);
}

export const investigationsRouter = Router();
investigationsRouter.use(requireAdmin);

const listFiltersSchema = z.object({
  status: z.enum(INVESTIGATION_STATUSES).optional(),
  severity: z.enum(INVESTIGATION_SEVERITIES).optional(),
  subscriberId: z.string().optional(),
  ticketId: z.coerce.number().int().optional(),
  brandId: z.string().optional(),
  ownerUserId: z.string().optional(),
  tag: z.string().optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

investigationsRouter.get("/", async (req, res, next) => {
  try {
    const filters = listFiltersSchema.parse(req.query);
    const [items, slaCfgs] = await Promise.all([
      storage.getInvestigations(filters),
      getSlaConfigsBySeverity(),
    ]);
    const now = new Date();
    const enriched = items.map((inv) => ({
      ...inv,
      sla: computeSlaStatus(inv, slaCfgs, now),
    }));
    res.json({ investigations: enriched, total: enriched.length });
  } catch (error) {
    handleError(error, res, next, "Invalid filters");
  }
});

investigationsRouter.get("/sla-configs", async (_req, res, next) => {
  try {
    // Route through getSlaConfigsBySeverity so callers always get a fully
    // seeded set even if the post-listen seeder hasn't run yet.
    const map = await getSlaConfigsBySeverity();
    const configs = Array.from(map.values()).sort((a, b) => a.severity.localeCompare(b.severity));
    res.json({ configs });
  } catch (error) {
    next(error);
  }
});

const slaUpsertSchema = z.object({
  budgetMinutes: z.number().int().min(1).max(60 * 24 * 90).optional(),
  enabled: z.boolean().optional(),
});

investigationsRouter.put("/sla-configs/:severity", async (req, res, next) => {
  try {
    const sev = req.params.severity;
    if (!(SEV_LIST as readonly string[]).includes(sev)) {
      res.status(400).json({ error: "Invalid severity" });
      return;
    }
    const body = slaUpsertSchema.parse(req.body);
    const updated = await upsertInvestigationSlaConfig(sev as typeof SEV_LIST[number], body);
    res.json(updated);
  } catch (error) {
    handleError(error, res, next, "Invalid SLA config");
  }
});

investigationsRouter.post("/sla-configs/run-check", async (_req, res, next) => {
  try {
    const result = await evaluateInvestigationSlaBreaches();
    res.json(result);
  } catch (error) {
    next(error);
  }
});

investigationsRouter.get("/:id", async (req, res, next) => {
  try {
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    const [snapshots, repro, activity, attachments, slaCfgs] = await Promise.all([
      storage.getInvestigationSnapshots(inv.id),
      storage.getInvestigationReproSteps(inv.id),
      storage.getInvestigationActivity(inv.id),
      storage.getInvestigationAttachments(inv.id),
      getSlaConfigsBySeverity(),
    ]);
    res.json({
      investigation: { ...inv, sla: computeSlaStatus(inv, slaCfgs) },
      snapshots,
      reproSteps: repro,
      activity,
      attachments,
    });
  } catch (error) {
    next(error);
  }
});

const reproStepShape = z.object({
  description: z.string().min(1).max(2000),
  expectedResult: z.string().max(2000).optional().nullable(),
  actualResult: z.string().max(2000).optional().nullable(),
});

const createBodyExtras = z.object({
  reproSteps: z.array(reproStepShape).optional(),
  initialSnapshot: z.unknown().optional(),
});

investigationsRouter.post("/", async (req, res, next) => {
  try {
    const user = actor(req);
    const extras = createBodyExtras.parse({
      reproSteps: req.body?.reproSteps,
      initialSnapshot: req.body?.initialSnapshot,
    });
    const parsed: InsertInvestigation = insertInvestigationSchema.parse({
      ...req.body,
      createdByUserId: req.body?.createdByUserId ?? user?.id ?? null,
    });

    if (parsed.subscriberId && !parsed.subscriberLabel) {
      const u = await storage.getUser(parsed.subscriberId);
      if (u) parsed.subscriberLabel = u.name || u.email || u.id;
      if (u && !parsed.brandId) {
        // Fall back to subscriber's organizationId for brand attribution.
        const orgId = u.organizationId;
        if (orgId) parsed.brandId = orgId;
      }
    }
    if (typeof parsed.ticketId === "number" && !parsed.ticketLabel) {
      const t = await storage.getSupportTicket(parsed.ticketId);
      if (t) parsed.ticketLabel = t.ticketNumber || `TKT-${t.id}`;
    }
    const created = await storage.createInvestigation(parsed);

    if (parsed.subscriberId) {
      let payload: SubscriberSnapshotPayload;
      if (extras.initialSnapshot && typeof extras.initialSnapshot === "object") {
        // Caller (e.g. subscriber network panel) supplied the live snapshot
        // they were viewing — freeze that exact view.
        payload = extras.initialSnapshot as SubscriberSnapshotPayload;
      } else {
        payload = await captureSubscriberSnapshot(parsed.subscriberId);
      }
      const snapshotData: InsertInvestigationSnapshot = {
        investigationId: created.id,
        kind: "initial",
        capturedByUserId: user?.id ?? null,
        payload,
        summary: summarizeSnapshot(payload),
      };
      await storage.createInvestigationSnapshot(snapshotData);
    }

    if (extras.reproSteps && extras.reproSteps.length > 0) {
      await storage.replaceInvestigationReproSteps(created.id, extras.reproSteps);
    }

    await logActivity(created.id, "created", "Investigation created", user?.id ?? null, {
      subscriberId: parsed.subscriberId ?? null,
      ticketId: parsed.ticketId ?? null,
      brandId: parsed.brandId ?? null,
    });

    res.status(201).json(created);
  } catch (error) {
    handleError(error, res, next, "Invalid investigation");
  }
});

investigationsRouter.patch("/:id", async (req, res, next) => {
  try {
    const user = actor(req);
    const existing = await storage.getInvestigation(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    if (existing.status === "closed") {
      res.status(409).json({ error: "Investigation is closed. Reopen it first to make changes." });
      return;
    }
    const partial = insertInvestigationSchema.partial().parse(req.body);
    const updated = await storage.updateInvestigation(req.params.id, partial);
    if (partial.status && partial.status !== existing.status) {
      await logActivity(
        req.params.id,
        "status_change",
        `Status: ${existing.status} → ${partial.status}`,
        user?.id ?? null,
      );
    } else {
      await storage.touchInvestigationActivity(req.params.id);
    }
    res.json(updated);
  } catch (error) {
    handleError(error, res, next, "Invalid update");
  }
});

investigationsRouter.delete("/:id", async (req, res, next) => {
  try {
    const ok = await storage.deleteInvestigation(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

const reproStepsBodySchema = z.object({
  steps: z.array(reproStepShape),
});

investigationsRouter.put("/:id/repro-steps", async (req, res, next) => {
  try {
    const user = actor(req);
    const existing = await storage.getInvestigation(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    const { steps } = reproStepsBodySchema.parse(req.body);
    const saved = await storage.replaceInvestigationReproSteps(req.params.id, steps);
    await logActivity(
      req.params.id,
      "repro_added",
      `Reproduction steps updated (${saved.length})`,
      user?.id ?? null,
      { count: saved.length },
    );
    res.json({ steps: saved });
  } catch (error) {
    handleError(error, res, next, "Invalid steps");
  }
});

investigationsRouter.post("/:id/recheck", async (req, res, next) => {
  try {
    const user = actor(req);
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    const previous = await storage.getInvestigationSnapshots(inv.id);
    const baseline = previous[previous.length - 1];
    const latest = previous[0];
    const payload = await captureSubscriberSnapshot(inv.subscriberId);
    const summary = summarizeSnapshot(payload);
    const snap = await storage.createInvestigationSnapshot({
      investigationId: inv.id,
      kind: "recheck",
      capturedByUserId: user?.id ?? null,
      payload,
      summary,
    });
    const diffVsLatest = latest ? diffSnapshots(latest.payload, payload) : [];
    const diffVsInitial = baseline ? diffSnapshots(baseline.payload, payload) : [];
    await logActivity(
      inv.id,
      "recheck",
      `Re-check captured (${diffVsLatest.length} diffs vs latest)`,
      user?.id ?? null,
      {
        snapshotId: snap.id,
        diffsVsLatest: diffVsLatest.length,
        diffsVsInitial: diffVsInitial.length,
      },
    );
    if (inv.status === "open") {
      await storage.updateInvestigation(inv.id, { status: "investigating" });
    }
    res.json({ snapshot: snap, diffVsLatest, diffVsInitial });
  } catch (error) {
    next(error);
  }
});

investigationsRouter.get("/:id/diff", async (req, res, next) => {
  try {
    const aId = typeof req.query.before === "string" ? req.query.before : undefined;
    const bId = typeof req.query.after === "string" ? req.query.after : undefined;
    if (!aId || !bId) {
      res.status(400).json({ error: "before and after snapshot IDs required" });
      return;
    }
    const snaps = await storage.getInvestigationSnapshots(req.params.id);
    const a = snaps.find((s) => s.id === aId);
    const b = snaps.find((s) => s.id === bId);
    if (!a || !b) {
      res.status(404).json({ error: "Snapshot not found" });
      return;
    }
    res.json({ diff: diffSnapshots(a.payload, b.payload) });
  } catch (error) {
    next(error);
  }
});

const noteBodySchema = z
  .object({
    message: z.string().max(5000).optional().default(""),
    attachmentIds: z.array(z.string()).optional(),
  })
  .refine(
    (body) => (body.message && body.message.trim().length > 0) || (body.attachmentIds && body.attachmentIds.length > 0),
    { message: "A note must have text, attachments, or both." },
  );

investigationsRouter.post("/:id/notes", async (req, res, next) => {
  try {
    const user = actor(req);
    const { message, attachmentIds } = noteBodySchema.parse(req.body);
    const trimmed = (message ?? "").trim();
    const data: InsertInvestigationActivity = {
      investigationId: req.params.id,
      kind: "note",
      message: trimmed.length > 0 ? trimmed : null,
      actorUserId: user?.id ?? null,
      payload: attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : null,
    };
    const created = await storage.createInvestigationActivity(data);
    await storage.touchInvestigationActivity(req.params.id);
    if (attachmentIds && attachmentIds.length > 0) {
      for (const aid of attachmentIds) {
        const att = await storage.getInvestigationAttachment(aid);
        if (att && att.investigationId === req.params.id) {
          await storage.updateInvestigationAttachmentActivity(aid, created.id);
        }
      }
    }
    res.status(201).json({ success: true, activityId: created.id });
  } catch (error) {
    handleError(error, res, next, "Invalid note");
  }
});

// ===== Attachments =====
investigationsRouter.get("/:id/attachments", async (req, res, next) => {
  try {
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    const attachments = await storage.getInvestigationAttachments(inv.id);
    res.json({ attachments });
  } catch (error) {
    next(error);
  }
});

investigationsRouter.post(
  "/:id/attachments",
  attachmentUpload.single("file"),
  async (req, res, next) => {
    try {
      const user = actor(req);
      const inv = await storage.getInvestigation(req.params.id);
      if (!inv) {
        if (req.file) safeUnlinkAttachment(req.file.filename);
        res.status(404).json({ error: "Investigation not found" });
        return;
      }
      if (inv.status === "closed") {
        if (req.file) safeUnlinkAttachment(req.file.filename);
        res.status(409).json({ error: "Investigation is closed. Reopen it first to attach files." });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "No file uploaded" });
        return;
      }
      const description =
        typeof req.body?.description === "string" && req.body.description.trim().length > 0
          ? String(req.body.description).slice(0, 1000)
          : null;
      const activityIdRaw = typeof req.body?.activityId === "string" ? req.body.activityId : null;
      const activityIdValid =
        activityIdRaw && (await storage.getInvestigationActivity(inv.id)).some((a) => a.id === activityIdRaw)
          ? activityIdRaw
          : null;

      const created = await storage.createInvestigationAttachment({
        investigationId: inv.id,
        activityId: activityIdValid,
        filename: req.file.filename,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        size: req.file.size,
        url: `/api/investigations/${inv.id}/attachments/__pending__/download`,
        description,
        uploadedByUserId: user?.id ?? null,
      });
      // Bind the URL to the actual attachment id, then persist the bytes
      // to the DB blob table so the file survives an ephemeral-filesystem
      // redeploy (mirrors the media_blobs durability pattern).
      const downloadUrl = `/api/investigations/${inv.id}/attachments/${created.id}/download`;
      try {
        const buffer = fs.readFileSync(path.join(investigationsUploadDir, req.file.filename));
        await storage.persistInvestigationAttachmentBlob(created.id, req.file.mimetype, buffer);
      } catch (err) {
        console.error("[investigations] failed to persist attachment blob:", err);
      }
      const updatedAttachment = { ...created, url: downloadUrl };
      // Update the row's url column so subsequent list/detail responses
      // return the bound URL.
      try {
        await storage.updateInvestigationAttachmentUrl(created.id, downloadUrl);
      } catch (err) {
        console.error("[investigations] failed to update attachment url:", err);
      }
      await logActivity(
        inv.id,
        "attachment_added",
        `Attachment added: ${req.file.originalname}`,
        user?.id ?? null,
        {
          attachmentId: created.id,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          size: req.file.size,
          url: created.url,
        },
      );
      res.status(201).json(updatedAttachment);
    } catch (error) {
      if (req.file) safeUnlinkAttachment(req.file.filename);
      next(error);
    }
  },
);

investigationsRouter.get("/:id/attachments/:attachmentId/download", async (req, res, next) => {
  try {
    const att = await storage.getInvestigationAttachment(req.params.attachmentId);
    if (!att || att.investigationId !== req.params.id) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }
    let buffer: Buffer | null = null;
    let mimeType = att.mimeType;
    const onDisk = path.resolve(investigationsUploadDir, att.filename);
    if (
      onDisk.startsWith(investigationsUploadDir + path.sep) &&
      fs.existsSync(onDisk)
    ) {
      try {
        buffer = fs.readFileSync(onDisk);
      } catch (err) {
        console.error("[investigations] disk read failed, will try DB blob:", err);
      }
    }
    if (!buffer) {
      const blob = await storage.getInvestigationAttachmentBlob(att.id);
      if (blob) {
        buffer = blob.buffer;
        mimeType = blob.mimeType || att.mimeType;
        // Best-effort rehydrate disk cache.
        try {
          fs.writeFileSync(onDisk, buffer);
        } catch (err) {
          console.error("[investigations] failed to rehydrate disk cache:", err);
        }
      }
    }
    if (!buffer) {
      res.status(410).json({ error: "Attachment bytes are no longer available" });
      return;
    }
    // Force download semantics so even allow-listed image bytes can never
    // be interpreted as active content by the browser tab.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", mimeType || "application/octet-stream");
    res.setHeader("Content-Length", String(buffer.length));
    const safeName = att.originalName.replace(/[\r\n"]/g, "_");
    const disposition = req.query.inline === "1" && mimeType.startsWith("image/")
      ? `inline; filename="${safeName}"`
      : `attachment; filename="${safeName}"`;
    res.setHeader("Content-Disposition", disposition);
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

investigationsRouter.delete("/:id/attachments/:attachmentId", async (req, res, next) => {
  try {
    const user = actor(req);
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    if (inv.status === "closed") {
      res.status(409).json({ error: "Investigation is closed. Reopen it first to remove attachments." });
      return;
    }
    const att = await storage.getInvestigationAttachment(req.params.attachmentId);
    if (!att || att.investigationId !== inv.id) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }
    await storage.deleteInvestigationAttachment(att.id);
    safeUnlinkAttachment(att.filename);
    await logActivity(
      inv.id,
      "attachment_removed",
      `Attachment removed: ${att.originalName}`,
      user?.id ?? null,
      { attachmentId: att.id, originalName: att.originalName },
    );
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

const closeBodySchema = z.object({
  resolution: z.enum(INVESTIGATION_RESOLUTIONS),
  resolutionNotes: z.string().optional(),
  createRetrospective: z.boolean().optional(),
  retrospective: z
    .object({
      title: z.string().min(3).max(300).optional(),
      whatHappened: z.string().min(5).optional(),
      rootCause: z.string().optional(),
      fix: z.string().optional(),
      eli10: z.string().optional(),
      eureka: z.string().optional(),
      tags: z.array(z.string()).optional(),
    })
    .optional(),
});

investigationsRouter.post("/:id/close", async (req, res, next) => {
  try {
    const user = actor(req);
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    if (inv.status === "closed") {
      res.status(409).json({ error: "Already closed" });
      return;
    }
    const body = closeBodySchema.parse(req.body);

    let retrospectiveId: string | null = inv.retrospectiveId ?? null;
    if (body.createRetrospective) {
      const attachments = await storage.getInvestigationAttachments(inv.id);
      const attachmentBlock =
        attachments.length > 0
          ? "\n\nAttachments:\n" +
            attachments
              .map((a) => `- ${a.originalName} (${a.mimeType}, ${a.size} bytes) — ${a.url}`)
              .join("\n")
          : "";
      const baseWhatHappened =
        body.retrospective?.whatHappened || inv.actualBehavior || inv.summary || inv.title;
      const r = await storage.createRetrospective({
        sourceType: inv.ticketId ? "ticket" : "manual",
        sourceId: inv.ticketId ? String(inv.ticketId) : inv.id,
        sourceLabel: inv.ticketLabel || inv.subscriberLabel || `INV-${inv.id.slice(0, 8)}`,
        title: body.retrospective?.title || inv.title,
        whatHappened: `${baseWhatHappened}${attachmentBlock}`,
        rootCause: body.retrospective?.rootCause,
        fix: body.retrospective?.fix || body.resolutionNotes,
        eli10: body.retrospective?.eli10,
        eureka: body.retrospective?.eureka,
        tags: body.retrospective?.tags || inv.tags || [],
        authorUserId: user?.id ?? null,
        occurredAt: new Date(),
      });
      retrospectiveId = r.id;
      await logActivity(
        inv.id,
        "retrospective_linked",
        `Retrospective created: ${r.title}`,
        user?.id ?? null,
        { retrospectiveId: r.id },
      );
    }

    const updated = await storage.updateInvestigation(inv.id, {
      status: "closed",
      resolution: body.resolution,
      resolutionNotes: body.resolutionNotes,
      retrospectiveId,
      closedAt: new Date(),
      closedByUserId: user?.id ?? null,
    });
    await logActivity(
      inv.id,
      "closed",
      `Closed as ${body.resolution}${body.resolutionNotes ? `: ${body.resolutionNotes}` : ""}`,
      user?.id ?? null,
      { resolution: body.resolution },
    );
    res.json(updated);
  } catch (error) {
    handleError(error, res, next, "Invalid close payload");
  }
});

investigationsRouter.post("/:id/reopen", async (req, res, next) => {
  try {
    const user = actor(req);
    const inv = await storage.getInvestigation(req.params.id);
    if (!inv) {
      res.status(404).json({ error: "Investigation not found" });
      return;
    }
    if (inv.status !== "closed") {
      res.status(409).json({ error: "Investigation is not closed" });
      return;
    }
    const updated = await storage.updateInvestigation(inv.id, {
      status: "investigating",
      resolution: null,
      closedAt: null,
      closedByUserId: null,
    });
    await logActivity(inv.id, "reopened", "Investigation reopened", user?.id ?? null);
    res.json(updated);
  } catch (error) {
    next(error);
  }
});
