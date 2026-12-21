import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireOwner } from "./middleware/auth";
import {
  ControlledKnowledgeError, approveSanitizedKnowledge, fingerprintRequest, getControlledDocument,
  listControlledDocuments, openControlledDocumentForOwner, registerControlledDocument,
  reviewControlledDocument, validateControlledUploadFilename,
} from "./migration-knowledge";

/**
 * Mount at /api/admin/migration/projects/:projectId/controlled-documents.
 * It exposes owner-scoped metadata, review, and a controlled attachment-review
 * stream. It is never mounted under public/static, CMS, search, or AI routes.
 */
export const migrationKnowledgeRouter = Router({ mergeParams: true });
migrationKnowledgeRouter.use(requireOwner);

const upload = multer({
  storage: multer.memoryStorage(), limits: { files: 1, fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    try { validateControlledUploadFilename(file.originalname); callback(null, true); }
    catch { callback(new Error("Unsupported controlled document type")); }
  },
});
const registerSchema = z.object({
  sourceKey: z.string().trim().min(2).max(120), kind: z.string().trim().min(2).max(120),
  title: z.string().trim().min(1).max(160), version: z.string().trim().min(1).max(64),
}).strict();
const reviewSchema = z.object({
  status: z.enum(["under_review", "approved", "rejected", "retired"]), disposition: z.string().trim().min(2).max(120),
}).strict();
const sanitizedSchema = z.object({
  sanitizedArtifactReference: z.string().trim().min(10).max(130), sanitizedChecksumSha256: z.string().trim().length(64),
}).strict();
function actorId(req: any): string {
  if (!req.user?.id) throw new ControlledKnowledgeError("Owner identity is required", 403);
  return String(req.user.id);
}
function projectId(req: any): string {
  return String(req.params?.projectId || "");
}
function fingerprint(req: any): string | null {
  const value = Array.isArray(req.headers?.["x-forwarded-for"]) ? req.headers["x-forwarded-for"][0]
    : String(req.headers?.["x-forwarded-for"] || req.ip || "");
  return fingerprintRequest(value);
}
function fail(res: any, error: unknown) {
  if (error instanceof ControlledKnowledgeError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ error: "Invalid controlled document request" });
  return res.status(500).json({ error: "Controlled document operation failed" });
}

migrationKnowledgeRouter.get("/", async (req, res) => {
  try {
    const data = await listControlledDocuments({ projectId: projectId(req), actorId: actorId(req), requestFingerprint: fingerprint(req) });
    res.json({ data, meta: { sensitivity: "owner-only", content: "never-returned" } });
  } catch (error) { fail(res, error); }
});
migrationKnowledgeRouter.get("/:documentId", async (req, res) => {
  try {
    const data = await getControlledDocument({
      projectId: projectId(req), documentId: req.params.documentId, actorId: actorId(req), requestFingerprint: fingerprint(req),
    });
    res.json({ data, meta: { sensitivity: "owner-only", content: "never-returned" } });
  } catch (error) { fail(res, error); }
});
migrationKnowledgeRouter.get("/:documentId/attachment", async (req, res) => {
  try {
    const document = await openControlledDocumentForOwner({
      projectId: projectId(req), documentId: req.params.documentId, actorId: actorId(req), requestFingerprint: fingerprint(req),
    });
    res.status(200);
    res.setHeader("Content-Type", document.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${document.downloadName}"`);
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox");
    document.stream.once("error", () => res.destroy());
    document.stream.pipe(res);
  } catch (error) { fail(res, error); }
});
migrationKnowledgeRouter.post("/", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new ControlledKnowledgeError("A controlled document file is required");
    const body = registerSchema.parse(req.body);
    const data = await registerControlledDocument({
      ...body, projectId: projectId(req), actorId: actorId(req), contentType: req.file.mimetype,
      originalFilename: req.file.originalname, bytes: req.file.buffer, requestFingerprint: fingerprint(req),
    });
    res.status(201).json({ data });
  } catch (error) { fail(res, error); }
});
migrationKnowledgeRouter.post("/:documentId/review", async (req, res) => {
  try {
    const body = reviewSchema.parse(req.body);
    const data = await reviewControlledDocument({
      ...body, projectId: projectId(req), documentId: req.params.documentId, actorId: actorId(req), requestFingerprint: fingerprint(req),
    });
    res.json({ data });
  } catch (error) { fail(res, error); }
});
migrationKnowledgeRouter.post("/:documentId/sanitized-approvals", async (req, res) => {
  try {
    const body = sanitizedSchema.parse(req.body);
    await approveSanitizedKnowledge({
      ...body, projectId: projectId(req), documentId: req.params.documentId, actorId: actorId(req), requestFingerprint: fingerprint(req),
    });
    res.status(201).json({ data: { approved: true } });
  } catch (error) { fail(res, error); }
});