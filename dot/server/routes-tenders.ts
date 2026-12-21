import {optionalClient} from "./optional-client";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto, { randomUUID } from "crypto";
import { GoogleGenAI } from "@google/genai";
import { and, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import { db } from "@shared/db";
import {
  tenders,
  tenderDocuments,
  tenderDocumentBlobs,
  tenderQuestions,
  tenderAnswerVersions,
  tenderArtifacts,
  tenderChatMessages,
  tenderApprovals,
  tenderAuditLog,
  tenderLinks,
  tenderSurveys,
  tenderCustomerDefaults,
  tenderKnowledgeSources,
  cmsArticles,
  TENDER_STATUSES,
  TENDER_QUESTION_STATUSES,
  TENDER_ARTIFACT_KINDS,
  TENDER_TONES,
  TENDER_OPTIMIZATION_OBJECTIVES,
  TENDER_LINK_KINDS,
  TENDER_KNOWLEDGE_SOURCE_KINDS,
  insertTenderSchema,
  type Tender,
  type User,
  type TenderArtifactKind,
  type GitInstruction,
  type TenderLink,
  type TenderSurvey,
  type TenderCustomerDefaults,
  type TenderKnowledgeSource,
} from "@shared/schema";
import {
  getActiveKnowledgeDocNames,
  listAttachedAssetFiles,
  readAttachedAssetText,
  isAssetExtractable,
} from "./routes-help-articles";
import { isPrivateKnowledgeFilename } from "./boss-knowledge";
import dns from "node:dns/promises";
import net from "node:net";
import {
  computeCoverage,
  mapToCategory,
  RFI_RFQ_CATEGORY_SLUGS,
  isCanonicalCategory,
} from "@shared/rfi-rfq-categories";
import { requireAdmin, requireOwner, getEffectiveRole } from "./middleware/auth";
import { logUserActivity } from "./middleware/activity-logger";
import { getActiveRfiRfqSkill } from "./storage";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
    // Never let a model call hang forever. Without this, a slow/stalled
    // generateContent leaves long-running jobs (e.g. tender extraction) stuck
    // in a "running" state with no error and no recovery.
    timeout: 120_000,
  },
}));
const TEXT_MODEL = "gemini-2.5-flash";

// ---------- Upload setup ----------
const tendersUploadDir = path.join(process.cwd(), "uploads", "tenders");
if (!fs.existsSync(tendersUploadDir)) fs.mkdirSync(tendersUploadDir, { recursive: true });

const ALLOWED_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/plain",
  "text/csv",
  "text/markdown",
]);

// Browsers/OS sometimes label .docx / .pdf as application/octet-stream. We
// still want to accept those, but ONLY when the file extension is in the
// allowlist below — otherwise an octet-stream MIME would let arbitrary
// files (e.g. .exe) through.
const FALLBACK_MIMES = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "",
]);

const ALLOWED_EXTS = new Set([
  ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".txt", ".csv", ".md",
]);

function extFromName(name: string): string {
  return path.extname(name || "").toLowerCase();
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, tendersUploadDir),
    filename: (_req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "");
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${safeExt}`);
    },
  }),
  // fileSize caps each part at 25MB. files/parts/fields cap the overall
  // multipart structure so an admin (or a misbehaving client) can't blow
  // out disk/CPU by submitting unbounded parts when we use upload.any()
  // below — see uploadFiles().
  limits: {
    fileSize: 25 * 1024 * 1024,
    files: 10,
    parts: 25,
    fields: 15,
  },
  fileFilter: (_req, file, cb) => {
    const ext = extFromName(file.originalname);
    const mime = (file.mimetype || "").toLowerCase();
    const extOk = ALLOWED_EXTS.has(ext);
    // Accept when MIME is in the strict allowlist, OR the MIME is a
    // generic/unknown fallback AND the extension is allowed. Never accept
    // an unknown MIME without an allowed extension.
    const ok = ALLOWED_MIMES.has(mime) || (FALLBACK_MIMES.has(mime) && extOk);
    if (ok) {
      cb(null, true);
    } else {
      console.warn(`[tenders] upload rejected: mime=${mime} name=${file.originalname}`);
      cb(new Error(`Unsupported file type: ${file.originalname} (${mime})`));
    }
  },
});

function actor(req: Request): User | undefined {
  return (req as Request & { user?: User }).user;
}

// Tenant scope of the calling user. Null = platform/internal (no partner
// organization). Every cross-tender query in this file must scope by this
// value to prevent leaking another organization's tender data into chat
// context, priors, reuse, or history search results.
function actorOrgScope(req: Request): string | null {
  return actor(req)?.organizationId ?? null;
}

// SQL fragment expressing "this tenders row belongs to the same org scope
// as the caller". Uses `IS NOT DISTINCT FROM` so NULL == NULL is true; a
// caller in the platform/internal scope only sees platform/internal
// tenders, and a partner-org caller only sees tenders flagged with their
// org id.
function sameOrgClause(orgScope: string | null) {
  return orgScope === null
    ? sql`${tenders.organizationId} IS NULL`
    : sql`${tenders.organizationId} = ${orgScope}`;
}

// Fetch a tender by id, scoped to the caller's organization. Returns
// undefined when the tender does not exist OR belongs to a different
// organization — every `/:id/*` route must use this instead of a raw
// `SELECT ... WHERE id = ?` to avoid cross-tenant access.
async function loadScopedTender(req: Request, id: string): Promise<Tender | undefined> {
  const orgScope = actorOrgScope(req);
  return await safeFirst<Tender>(
    db.select().from(tenders).where(and(eq(tenders.id, id), sameOrgClause(orgScope))),
  );
}

function safeUnlink(filename: string): void {
  try {
    const resolved = path.resolve(tendersUploadDir, filename);
    if (!resolved.startsWith(tendersUploadDir + path.sep)) return;
    if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
  } catch (err) {
    console.error("[tenders] failed to remove file", filename, err);
  }
}

function promptHash(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}

// Workaround for @neondatabase/serverless 0.10.4: empty SELECT result sets
// return `fields: null`, which makes drizzle's processQueryResult throw
// "Cannot read properties of null (reading 'map')". Treat that specific
// failure as an empty list — every caller in this file expects an array.
async function safeList<T>(p: Promise<T[]>): Promise<T[]> {
  try {
    return await p;
  } catch (e: any) {
    const msg = String(e?.message || "");
    if (msg.includes("Cannot read properties of null") && msg.includes("'map'")) return [];
    throw e;
  }
}
async function safeFirst<T>(p: Promise<T[]>): Promise<T | undefined> {
  const rows = await safeList(p);
  return rows[0];
}

// Workaround for @neondatabase/serverless 0.10.4: INSERT/UPDATE ... RETURNING
// returns rowCount:1 but rows:[], so drizzle's `.returning()` resolves to `[]`.
// We insert with an explicit id, then re-select by id so callers still get
// the persisted row.
async function insertReturning<T extends { id: string }>(
  table: any,
  values: Record<string, any>,
): Promise<T> {
  const id: string = values.id ?? randomUUID();
  await db.insert(table).values({ ...values, id });
  const row = await safeFirst<T>(db.select().from(table).where(eq(table.id, id)));
  if (!row) throw new Error("insertReturning: row not found after insert");
  return row;
}

async function updateReturning<T extends { id: string }>(
  table: any,
  id: string,
  patch: Record<string, any>,
  extraWhere?: any,
): Promise<T | undefined> {
  const where = extraWhere ? and(eq(table.id, id), extraWhere) : eq(table.id, id);
  await db.update(table).set(patch).where(where);
  return await safeFirst<T>(db.select().from(table).where(eq(table.id, id)));
}

// Resolve a question scoped to its parent tender. Returns undefined if the
// question does not exist OR belongs to a different tender — every nested
// `/:id/questions/:qid/*` route must use this to avoid IDOR-style cross-
// tender access within admin scope.
async function findScopedQuestion(req: Request, tenderId: string, questionId: string) {
  // Tenant scope check: the parent tender must belong to the caller's org.
  // Without this an admin in org A could pass an arbitrary /:id from org B
  // along with a real question id and bypass tenant isolation.
  const t = await loadScopedTender(req, tenderId);
  if (!t) return undefined;
  return await safeFirst<typeof tenderQuestions.$inferSelect>(
    db
      .select()
      .from(tenderQuestions)
      .where(and(eq(tenderQuestions.id, questionId), eq(tenderQuestions.tenderId, tenderId))),
  );
}

// ---------- Tender document blob persistence ----------
// Mirrors the investigation_attachment_blobs pattern in server/storage.ts:
// raw SQL INSERT ... ON CONFLICT (because neon-http's `.returning()` is
// flaky on BYTEA), an EXISTS pre-check before SELECT (because the driver
// crashes on empty result sets — see safeList comment), and a hex `\x`
// fallback when bytea comes back as text. Kept in this file because the
// blob table is feature-local and not exposed via IStorage.
async function persistTenderDocumentBlob(
  documentId: string,
  mimeType: string,
  content: Buffer,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO tender_document_blobs (document_id, mime_type, size_bytes, content)
    VALUES (${documentId}, ${mimeType}, ${content.length}, ${content})
    ON CONFLICT (document_id) DO UPDATE
      SET content = EXCLUDED.content,
          size_bytes = EXCLUDED.size_bytes,
          mime_type = EXCLUDED.mime_type
  `);
}

async function getTenderDocumentBlob(
  documentId: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  // EXISTS pre-check — neon-http 0.10.4 crashes when SELECT returns zero
  // rows on a query with BYTEA columns (fields: null → processQueryResult
  // throws). Same defence used by investigation_attachment_blobs.
  const probe: any = await db.execute(
    sql`SELECT 1 AS hit FROM tender_document_blobs WHERE document_id = ${documentId} LIMIT 1`,
  );
  const probeRows: any[] = Array.isArray(probe) ? probe : (probe?.rows ?? []);
  if (probeRows.length === 0) return null;

  const result: any = await db.execute(
    sql`SELECT mime_type, content FROM tender_document_blobs WHERE document_id = ${documentId} LIMIT 1`,
  );
  const rows: any[] = Array.isArray(result) ? result : (result?.rows ?? []);
  const row = rows[0];
  if (!row?.content) return null;
  const raw = row.content;
  const buffer = Buffer.isBuffer(raw)
    ? raw
    : typeof raw === "string" && raw.startsWith("\\x")
      ? Buffer.from(raw.slice(2), "hex")
      : Buffer.from(raw, "hex");
  return { buffer, mimeType: String(row.mime_type || "application/octet-stream") };
}

// Pull curated knowledge corpus (published CMS articles) to inject into AI
// prompts as the certified source-of-truth. The whole corpus is admin-
// authored, so it is safe to surface to admin-only tender chat/generate
// flows. Returned text is bounded to keep prompt size predictable.
async function loadCertifiedKnowledge(maxChars = 20_000): Promise<string> {
  const rows = await safeList(
    db
      .select({ id: cmsArticles.id, title: cmsArticles.title, summary: cmsArticles.summary, content: cmsArticles.content, category: cmsArticles.category })
      .from(cmsArticles)
      .where(eq(cmsArticles.status, "published"))
      .orderBy(desc(cmsArticles.publishedAt))
      .limit(40),
  );
  const blocks: string[] = [];
  let used = 0;
  for (const r of rows) {
    const body = `[KB ${r.category}/${r.title}]\n${r.summary || ""}\n${r.content || ""}`.slice(0, 4000);
    if (used + body.length > maxChars) break;
    blocks.push(body);
    used += body.length;
  }
  return blocks.join("\n\n");
}

// Task #304: resolve all the "first-class skill + per-tender context" the
// RFI/RFQ doctrine demands the AI sees before it answers anything. The
// result is composed into [SKILL]/[CONTEXT]/[BC] blocks injected at the
// top of every AI prompt fired from this file (extract, generate, chat,
// artifacts). Returning a structured object lets callers also stamp
// "Guided by: <skillName> v<n>" into audit payloads.
//
// Security note (threat I5 in threat_model.md): every piece of injected
// text is server-controlled — the skill body is admin-edited on Ethos,
// per-tender context is admin-edited on the tender, and link summaries
// are admin-authored. We never echo unfiltered user input back into the
// AI as guidance.
const SKILL_BODY_CAP = 8000;
const LINK_SUMMARY_CAP = 1500;

export interface TenderGuidance {
  skill: GitInstruction | undefined;
  block: string;
  meta: { skillName: string | null; skillVersion: number | null };
}

async function resolveTenderGuidance(t: Tender): Promise<TenderGuidance> {
  const skill = await getActiveRfiRfqSkill();
  const links = await safeList(
    db.select().from(tenderLinks).where(eq(tenderLinks.tenderId, t.id)).orderBy(tenderLinks.createdAt),
  );

  let defaults: TenderCustomerDefaults | undefined;
  try {
    const orgClause = t.organizationId
      ? sql`${tenderCustomerDefaults.organizationId} = ${t.organizationId}`
      : sql`${tenderCustomerDefaults.organizationId} IS NULL`;
    defaults = await safeFirst<TenderCustomerDefaults>(
      db
        .select()
        .from(tenderCustomerDefaults)
        .where(and(sql`lower(${tenderCustomerDefaults.customer}) = lower(${t.customer})`, orgClause)),
    );
  } catch (err) {
    console.error("[tenders] customer defaults lookup failed:", err);
  }

  const tone = t.tone || defaults?.tone || null;
  const objective = t.optimizationObjective || defaults?.optimizationObjective || null;
  const differentiators = (t.differentiators && t.differentiators.length)
    ? t.differentiators
    : (defaults?.differentiators ?? []);

  const blocks: string[] = [];
  if (skill?.body && skill.body.trim().length > 0) {
    blocks.push(
      `[SKILL ${skill.name} v${skill.version}]\n${skill.body.slice(0, SKILL_BODY_CAP)}`,
    );
  }

  const ctxLines: string[] = [];
  ctxLines.push(`Customer: ${t.customer}`);
  if (t.strategicGoal) ctxLines.push(`Strategic goal: ${t.strategicGoal}`);
  if (t.dealSize) ctxLines.push(`Deal size: ${t.dealSize}`);
  if (t.buyerPersona) ctxLines.push(`Buyer persona: ${t.buyerPersona}`);
  if (t.competitors && t.competitors.length) ctxLines.push(`Likely competitors: ${t.competitors.join(", ")}`);
  if (differentiators.length) ctxLines.push(`Top differentiators: ${differentiators.join(", ")}`);
  if (t.constraints && t.constraints.length) ctxLines.push(`Constraints (must be honoured): ${t.constraints.join("; ")}`);
  if (tone) ctxLines.push(`Required tone: ${tone}`);
  if (objective) ctxLines.push(`Optimisation objective: ${objective}`);
  if (t.successCriteria) ctxLines.push(`Success criteria: ${t.successCriteria}`);
  if (defaults?.preferredNarrative) ctxLines.push(`Customer preferred narrative: ${defaults.preferredNarrative}`);
  blocks.push(`[TENDER CONTEXT]\n${ctxLines.join("\n")}`);

  for (const link of links) {
    const tag = link.kind === "business_case" ? "BC"
      : link.kind === "opportunity" ? "OPP"
      : link.kind === "brand" ? "BRAND"
      : link.kind === "market_research" ? "RESEARCH"
      : "LINK";
    const lines = [`[${tag} ${link.label || link.refId}]`];
    if (link.summary) lines.push(link.summary.slice(0, LINK_SUMMARY_CAP));
    blocks.push(lines.join("\n"));
  }

  return {
    skill,
    block: blocks.join("\n\n"),
    meta: {
      skillName: skill?.name ?? null,
      skillVersion: skill?.version ?? null,
    },
  };
}

async function audit(
  tenderId: string,
  event: string,
  message: string | null,
  actorUserId: string | null,
  payload?: Record<string, unknown>,
  req?: Request,
): Promise<void> {
  // neon-http + drizzle-orm rejects a literal `null` for a `jsonb` column
  // with "invalid input syntax for type json". Omit the field instead so
  // the driver sends NULL (column default).
  const values: Record<string, unknown> = {
    tenderId,
    event,
    message: message ?? null,
    actorUserId,
  };
  if (payload !== undefined && payload !== null) values.payload = payload;
  await db.insert(tenderAuditLog).values(values as any);
  if (actorUserId) {
    try {
      await logUserActivity(
        actorUserId,
        event,
        "tender",
        message ?? event,
        req,
        "tender",
        tenderId,
        payload ?? null,
      );
    } catch (err) {
      console.error("[tenders] activity log failed:", err);
    }
  }
}

// ---------- Text extraction (best-effort) ----------
// PDFs are still passed inline to Gemini for the heaviest lifting, but
// DOCX/XLSX are parsed locally so the extracted text is persisted on
// tender_documents.extracted_text and reused by every downstream prompt
// (extraction, generate, chat, artifacts) without re-uploading binaries.
const DOCX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
]);
const XLSX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
]);

// Normalize a file's effective MIME using its filename extension when the
// browser/OS sent a generic `application/octet-stream` (common for drag-drop
// of .docx/.xlsx/.pdf on some platforms). This is used by the upload route
// to persist a useful mimeType and by extractText to route to the right
// parser.
export function normalizeTenderMime(mime: string, filename: string): string {
  const m = (mime || "").toLowerCase();
  // Treat any generic/unknown MIME the same as octet-stream so we resolve
  // the real type from the file extension. Keeps behavior in lockstep with
  // the multer fileFilter's FALLBACK_MIMES set.
  if (m && m !== "application/octet-stream" && m !== "binary/octet-stream") return m;
  const ext = path.extname(filename || "").toLowerCase();
  switch (ext) {
    case ".pdf": return "application/pdf";
    case ".docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".doc": return "application/msword";
    case ".xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".xls": return "application/vnd.ms-excel";
    case ".csv": return "text/csv";
    case ".md": return "text/markdown";
    case ".txt": return "text/plain";
    default: return m || "application/octet-stream";
  }
}

export async function extractText(absPath: string, mimeRaw: string): Promise<string> {
  const mime = normalizeTenderMime(mimeRaw, absPath);
  try {
    if (mime.startsWith("text/") || mime === "text/csv" || mime === "text/markdown") {
      return fs.readFileSync(absPath, "utf-8").slice(0, 200_000);
    }
    if (mime === "application/pdf") {
      // Gemini accepts inline PDF; question extraction passes the PDF
      // inline. We still return "" so the prompt doesn't double-feed text.
      return "";
    }
    if (DOCX_MIMES.has(mime)) {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ path: absPath });
      return (result.value || "").slice(0, 200_000);
    }
    if (XLSX_MIMES.has(mime)) {
      const XLSX = await import("xlsx");
      const wb = XLSX.readFile(absPath, { cellText: true, cellDates: true });
      const out: string[] = [];
      for (const name of wb.SheetNames) {
        const sheet = wb.Sheets[name];
        if (!sheet) continue;
        const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
        if (csv && csv.trim()) out.push(`[SHEET ${name}]\n${csv}`);
        if (out.join("\n\n").length > 200_000) break;
      }
      return out.join("\n\n").slice(0, 200_000);
    }
    return "";
  } catch (err) {
    console.error("[tenders] extractText failed:", (err as Error)?.message);
    return "";
  }
}

// ---------- Status machine ----------
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  draft: ["in_review"],
  in_review: ["approved", "rejected", "draft"],
  approved: ["submitted", "in_review"],
  rejected: ["draft"],
  submitted: [], // terminal
};

function canTransition(from: string, to: string): boolean {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}

// ---------- LLM helpers ----------
async function callGemini(
  prompt: string,
  parts?: Array<{ inlineData: { mimeType: string; data: string } }>,
  config?: Record<string, any>,
): Promise<string> {
  const userParts: any[] = [{ text: prompt }];
  if (parts) userParts.push(...parts);
  const result = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: [{ role: "user", parts: userParts }],
    ...(config ? { config } : {}),
  });
  return result.text || "";
}

function tryParseJson(text: string): any {
  if (!text) return null;
  const cleaned = text.trim().replace(/```json\n?/gi, "").replace(/```\n?/g, "").trim();
  // Try the whole cleaned string first (handles plain JSON), then fall back to
  // the first {...} / [...] span if the model wrapped JSON in prose.
  const candidates: string[] = [];
  candidates.push(cleaned);
  const match = cleaned.match(/[\[{][\s\S]*[\]}]/);
  if (match) candidates.push(match[0]);
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      // keep trying
    }
  }
  return null;
}

// Task #325: never surface raw JSON / code-fenced blobs to the user. Given any
// model output, return a clean answer string plus citations. Order of attempts:
//   1. Parse JSON and use its "answer"/"text" field.
//   2. Regex-extract an "answer":"..." value from malformed-but-recognisable JSON.
//   3. Strip code fences / leading "json" labels and return the prose as-is.
// This guarantees the saved/displayed answer is human-readable even when the
// model ignores the "return ONLY JSON" instruction.
function extractAnswerFromModelOutput(text: string): { answer: string; citations: any[] } {
  const raw = (text || "").trim();
  const parsed = tryParseJson(raw);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const field = typeof parsed.answer === "string" ? parsed.answer
      : typeof parsed.text === "string" ? parsed.text
      : null;
    if (field && field.trim()) {
      const citations = Array.isArray(parsed.citations) ? parsed.citations.slice(0, 20) : [];
      return { answer: field.trim().slice(0, 8000), citations };
    }
  }
  // Malformed JSON but an "answer" key is still recognisable.
  const m = raw.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (m) {
    try {
      const decoded = JSON.parse(`"${m[1]}"`);
      if (decoded && decoded.trim()) return { answer: decoded.trim().slice(0, 8000), citations: [] };
    } catch {
      // fall through
    }
  }
  // Last resort: strip fences/labels and return the prose. Never dump a JSON blob.
  let cleaned = raw
    .replace(/```json\n?/gi, "")
    .replace(/```\n?/g, "")
    .replace(/^\s*json\s*\n/i, "")
    .trim();
  // If what remains still looks like a JSON object literal, blank it so we don't
  // show braces to the user.
  if (/^[\[{][\s\S]*[\]}]$/.test(cleaned)) cleaned = "";
  return { answer: cleaned.slice(0, 8000), citations: [] };
}

interface ExtractedQuestion { section: string | null; question: string; sourceHint: string | null; answer: string | null }

// Task #325: robustly pull the question list out of model output even when the
// response isn't clean JSON. Order of attempts:
//   1. Parse JSON and read `.questions` (or a bare top-level array).
//   2. Regex-scan for individual {... "question": "..." ...} objects, recovering
//      an optional "section"/"sourceHint" alongside each.
//   3. Regex-scan for bare "question":"..." values.
// Always returns a (possibly empty) array — callers can then decide to retry.
function extractQuestionsFromModelOutput(text: string): ExtractedQuestion[] {
  const raw = (text || "").trim();
  if (!raw) return [];

  const norm = (q: any): ExtractedQuestion | null => {
    const question = String(q?.question ?? "").trim();
    if (!question) return null;
    // Task #336: capture an embedded answer when the source document already
    // contains one. Treat empty/whitespace as "no answer".
    const answerRaw = q?.answer != null ? String(q.answer).trim() : "";
    return {
      section: q?.section != null && String(q.section).trim() ? String(q.section).trim().slice(0, 200) : null,
      question: question.slice(0, 4000),
      sourceHint: q?.sourceHint != null && String(q.sourceHint).trim() ? String(q.sourceHint).trim().slice(0, 500) : null,
      answer: answerRaw ? answerRaw.slice(0, 8000) : null,
    };
  };

  // 1. Clean JSON.
  const parsed = tryParseJson(raw);
  let arr: any[] | null = null;
  if (Array.isArray(parsed)) arr = parsed;
  else if (Array.isArray(parsed?.questions)) arr = parsed.questions;
  if (arr) {
    const out = arr.map(norm).filter((x): x is ExtractedQuestion => x !== null);
    if (out.length) return dedupeQuestions(out);
  }

  // 2. Recover individual question objects from imperfect/partial JSON.
  const objs: ExtractedQuestion[] = [];
  const objRe = /\{[^{}]*"question"\s*:\s*"((?:[^"\\]|\\.)*)"[^{}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(raw)) !== null) {
    const block = m[0];
    const decode = (s: string | undefined): string | null => {
      if (s == null) return null;
      try { return JSON.parse(`"${s}"`); } catch { return s; }
    };
    const question = decode(m[1]);
    const sec = block.match(/"section"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const hint = block.match(/"sourceHint"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const ans = block.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const norml = norm({ question, section: sec ? decode(sec[1]) : null, sourceHint: hint ? decode(hint[1]) : null, answer: ans ? decode(ans[1]) : null });
    if (norml) objs.push(norml);
  }
  if (objs.length) return dedupeQuestions(objs);

  // 3. Bare "question":"..." values anywhere in the text.
  const bare: ExtractedQuestion[] = [];
  const bareRe = /"question"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  while ((m = bareRe.exec(raw)) !== null) {
    let q = m[1];
    try { q = JSON.parse(`"${m[1]}"`); } catch { /* keep raw */ }
    const norml = norm({ question: q });
    if (norml) bare.push(norml);
  }
  return dedupeQuestions(bare);
}

function dedupeQuestions(list: ExtractedQuestion[]): ExtractedQuestion[] {
  const seen = new Set<string>();
  const out: ExtractedQuestion[] = [];
  for (const q of list) {
    const key = q.question.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  return out.slice(0, 100);
}

// ============================================================
// Task #325: per-tender knowledge sources + relevance-ranked assembly
// ============================================================

export interface ResolvedKnowledgeSource {
  rowId: string | null; // null = implicit active-doc default (no DB row yet)
  kind: "active_doc" | "asset_doc" | "url";
  ref: string;
  label: string;
  included: boolean;
  textReadable: boolean; // plain-text readable doc
  extractable: boolean; // text derivable (plain text OR pdf/docx/xls(x)) or a URL
}

// Resolve the effective list of knowledge sources for a tender. The default
// set is every doc currently flagged "Active (Feeding AI)" on the CMS Docs
// panel; rows in tender_knowledge_sources only record deviations from that
// default (a deselected active doc) plus any added asset/url sources.
async function resolveTenderKnowledgeSources(tenderId: string): Promise<ResolvedKnowledgeSource[]> {
  const rows = await safeList<TenderKnowledgeSource>(
    db.select().from(tenderKnowledgeSources).where(eq(tenderKnowledgeSources.tenderId, tenderId)),
  );
  const rowByKey = new Map<string, TenderKnowledgeSource>();
  for (const r of rows) rowByKey.set(`${r.kind}:${r.ref}`, r);

  const assets = listAttachedAssetFiles();
  const assetByName = new Map(assets.map((a) => [a.filename, a]));
  const activeNames = getActiveKnowledgeDocNames();

  const out: ResolvedKnowledgeSource[] = [];

  // 1. Active (Feeding AI) docs — included unless explicitly toggled off.
  for (const name of activeNames) {
    const row = rowByKey.get(`active_doc:${name}`);
    const meta = assetByName.get(name);
    out.push({
      rowId: row?.id ?? null,
      kind: "active_doc",
      ref: name,
      label: name,
      included: row ? row.included : true,
      textReadable: meta ? meta.textReadable : false,
      extractable: meta ? meta.extractable : false,
    });
  }

  // 2. Added asset docs (extra attached_assets the tender opted into).
  for (const r of rows) {
    if (r.kind !== "asset_doc") continue;
    if (isPrivateKnowledgeFilename(r.ref)) continue;
    const meta = assetByName.get(r.ref);
    out.push({
      rowId: r.id,
      kind: "asset_doc",
      ref: r.ref,
      label: r.label || r.ref,
      included: r.included,
      textReadable: meta ? meta.textReadable : false,
      extractable: meta ? meta.extractable : false,
    });
  }

  // 3. Added URLs.
  for (const r of rows) {
    if (r.kind !== "url") continue;
    out.push({
      rowId: r.id,
      kind: "url",
      ref: r.ref,
      label: r.label || r.ref,
      included: r.included,
      textReadable: true,
      extractable: true,
    });
  }

  return out;
}

// Fetch and clean an external URL into plain text. Bounded + best-effort: a
// failed fetch returns null so generation degrades gracefully instead of
// throwing. Strips scripts/styles/tags and collapses whitespace.
const urlTextCache = new Map<string, { text: string; at: number }>();
const URL_CACHE_TTL_MS = 10 * 60 * 1000;

// SSRF guard: reject any IP that targets the host's own network or other
// non-public ranges (loopback, private, link-local, CGNAT, multicast,
// reserved). Handles IPv4, IPv6, and IPv4-mapped IPv6.
function isBlockedIp(ip: string): boolean {
  const fam = net.isIP(ip);
  if (fam === 0) return true; // not a literal IP — treat as unsafe
  let v4 = ip;
  if (fam === 6) {
    const low = ip.toLowerCase();
    if (low === "::1" || low === "::") return true; // loopback / unspecified
    if (low.startsWith("fc") || low.startsWith("fd")) return true; // unique-local fc00::/7
    if (low.startsWith("fe8") || low.startsWith("fe9") || low.startsWith("fea") || low.startsWith("feb")) return true; // link-local fe80::/10
    if (low.startsWith("ff")) return true; // multicast
    const mapped = low.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) v4 = mapped[1];
    else return false; // other global IPv6
  }
  const parts = v4.split(".").map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // this-network / private / loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 + 192.0.2.0/24 test
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51) return true; // 198.51.100.0/24 test
  if (a === 203 && b === 0) return true; // 203.0.113.0/24 test
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

// Validate that a URL targets a public host (after DNS resolution) over an
// allowed protocol/port. Returns the parsed URL or null when unsafe.
async function assertPublicUrl(url: string): Promise<URL | null> {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const port = u.port ? parseInt(u.port, 10) : (u.protocol === "https:" ? 443 : 80);
  if (port !== 80 && port !== 443) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  // Literal IPs are checked directly; hostnames are resolved (all records) and
  // every resolved address must be public to defeat DNS-rebinding splits.
  if (net.isIP(host) !== 0) {
    return isBlockedIp(host) ? null : u;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) return null;
    if (records.some((r) => isBlockedIp(r.address))) return null;
    return u;
  } catch {
    return null;
  }
}

async function fetchUrlText(url: string, maxChars = 12_000): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  const cached = urlTextCache.get(url);
  if (cached && Date.now() - cached.at < URL_CACHE_TTL_MS) return cached.text;
  try {
    // Manual redirect handling so every hop is re-validated against the SSRF
    // guard (a 30x to an internal address would otherwise bypass the check).
    let current = url;
    let resp: Awaited<ReturnType<typeof fetch>> | null = null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      for (let hop = 0; hop < 4; hop++) {
        const safe = await assertPublicUrl(current);
        if (!safe) { clearTimeout(timer); return null; }
        const r = await fetch(current, { signal: ctrl.signal, redirect: "manual" });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get("location");
          if (!loc) { resp = r; break; }
          current = new URL(loc, current).toString();
          continue;
        }
        resp = r;
        break;
      }
    } finally {
      clearTimeout(timer);
    }
    if (!resp || !resp.ok) return null;
    const html = (await resp.text()).slice(0, 400_000);
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxChars);
    urlTextCache.set(url, { text, at: Date.now() });
    return text;
  } catch (err) {
    console.error("[tenders] fetchUrlText failed", url, (err as any)?.message);
    return null;
  }
}

const KNOWLEDGE_STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "your", "our", "with", "this", "that",
  "from", "have", "has", "will", "can", "any", "all", "how", "what", "when", "which", "who",
  "does", "did", "their", "they", "them", "its", "into", "over", "per", "via", "use", "used",
]);

function tokenizeForRanking(text: string): string[] {
  return Array.from(
    new Set(
      (text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !KNOWLEDGE_STOPWORDS.has(w)),
    ),
  );
}

function chunkText(text: string, size = 1500): string[] {
  const chunks: string[] = [];
  const clean = text.replace(/\s+\n/g, "\n");
  for (let i = 0; i < clean.length; i += size) {
    chunks.push(clean.slice(i, i + size));
  }
  return chunks;
}

// Read the text of an attached-asset knowledge doc. Plain-text formats are read
// directly; docx/xls(x) go through the shared `extractText` extractor; PDFs are
// extracted inline via Gemini (same path the tender intake uses). Results are
// cached so repeated question generations don't re-extract the same file.
const assetTextCache = new Map<string, { text: string; at: number }>();
const ASSET_CACHE_TTL_MS = 30 * 60 * 1000;
async function readAssetKnowledgeText(filename: string, maxChars = 200_000): Promise<string | null> {
  // Guard against path traversal: only a bare filename inside attached_assets.
  if (!filename || filename.includes("/") || filename.includes("\\") || filename.includes("..")) return null;
  if (isPrivateKnowledgeFilename(filename)) return null;
  if (!isAssetExtractable(filename)) return null;
  const cached = assetTextCache.get(filename);
  if (cached && Date.now() - cached.at < ASSET_CACHE_TTL_MS) return cached.text;

  const ext = path.extname(filename).toLowerCase();
  const abs = path.join(process.cwd(), "attached_assets", filename);
  if (!fs.existsSync(abs)) return null;

  let text: string | null = null;
  try {
    if (ext === ".pdf") {
      const data = fs.readFileSync(abs).toString("base64");
      const out = await callGemini(
        "Return the full plain-text content of this document verbatim. Preserve headings and lists as markdown. Do not summarise.",
        [{ inlineData: { mimeType: "application/pdf", data } }],
      );
      text = (out || "").slice(0, maxChars);
    } else {
      // Plain-text formats fall back to the sync reader; docx/xls(x) use the
      // shared extractor (mammoth / xlsx).
      const direct = readAttachedAssetText(filename, maxChars);
      text = direct && direct.trim() ? direct : (await extractText(abs, normalizeTenderMime("", abs))).slice(0, maxChars);
    }
  } catch (err) {
    console.error("[tenders] readAssetKnowledgeText failed", filename, (err as any)?.message);
    return null;
  }
  if (text && text.trim()) assetTextCache.set(filename, { text, at: Date.now() });
  return text && text.trim() ? text : null;
}

// Assemble a relevance-ranked knowledge block from the tender's *selected*
// sources for a specific question. Reads active/asset doc text and fetched URL
// text, splits into chunks, scores each chunk by keyword overlap with the
// question + section, and fills a character budget highest-score-first.
// Returns the prompt block plus the list of source labels that contributed.
async function assembleSelectedKnowledge(
  tenderId: string,
  question: string,
  section: string | null,
  maxChars = 20_000,
): Promise<{ block: string; contributingSources: string[] }> {
  const sources = (await resolveTenderKnowledgeSources(tenderId)).filter((s) => s.included);
  const keywords = tokenizeForRanking(`${question} ${section || ""}`);
  const kwSet = new Set(keywords);

  type Scored = { tag: string; label: string; text: string; score: number; order: number };
  const scored: Scored[] = [];
  let order = 0;

  for (const s of sources) {
    let raw: string | null = null;
    let tag = "KB";
    if (s.kind === "url") {
      raw = await fetchUrlText(s.ref);
      tag = "URL";
    } else if (s.extractable) {
      raw = await readAssetKnowledgeText(s.ref);
      tag = s.kind === "asset_doc" ? "ASSET" : "KB";
    }
    if (!raw || !raw.trim()) continue;
    for (const chunk of chunkText(raw, 1500)) {
      const lc = chunk.toLowerCase();
      let score = 0;
      for (const kw of kwSet) {
        if (lc.includes(kw)) score += 1;
      }
      scored.push({ tag, label: s.label, text: chunk, score, order: order++ });
    }
  }

  // Highest relevance first; stable on insertion order so each source still
  // gets a fair shot when scores tie (e.g. no keyword overlap at all).
  scored.sort((a, b) => (b.score - a.score) || (a.order - b.order));

  const blocks: string[] = [];
  const contributing = new Set<string>();
  let used = 0;
  for (const s of scored) {
    const body = `[${s.tag} ${s.label}]\n${s.text}`;
    if (used + body.length > maxChars) {
      if (used === 0) {
        blocks.push(body.slice(0, maxChars));
        contributing.add(s.label);
      }
      break;
    }
    blocks.push(body);
    contributing.add(s.label);
    used += body.length;
  }

  return { block: blocks.join("\n\n"), contributingSources: Array.from(contributing) };
}

async function extractQuestionsFromTender(tenderId: string, actorUserId: string | null): Promise<void> {
  try {
    await db.update(tenders).set({ extractionStatus: "running", extractionError: null, updatedAt: new Date() }).where(eq(tenders.id, tenderId));
    const [parentTender] = await db.select().from(tenders).where(eq(tenders.id, tenderId));
    const docs = await db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, tenderId));
    if (docs.length === 0) {
      await db.update(tenders).set({ extractionStatus: "done", updatedAt: new Date() }).where(eq(tenders.id, tenderId));
      return;
    }
    const guidance = parentTender
      ? await resolveTenderGuidance(parentTender)
      : { skill: undefined, block: "", meta: { skillName: null, skillVersion: null } } as TenderGuidance;

    // Build prompt with text + inline PDFs (Gemini multimodal)
    const inlineParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
    const textBlocks: string[] = [];
    for (const d of docs) {
      if (d.extractedText && d.extractedText.trim().length > 0) {
        textBlocks.push(`--- ${d.originalName} ---\n${d.extractedText}`);
      } else if (d.mimeType === "application/pdf") {
        try {
          const abs = path.join(process.cwd(), d.storageKey);
          if (fs.existsSync(abs)) {
            const data = fs.readFileSync(abs).toString("base64");
            inlineParts.push({ inlineData: { mimeType: "application/pdf", data } });
          }
        } catch (err) {
          console.error("[tenders] failed to inline PDF", d.id, err);
        }
      } else {
        textBlocks.push(`--- ${d.originalName} (${d.mimeType}, ${d.size} bytes; binary not parsed) ---`);
      }
    }

    const prompt = `You are an RFI/RFQ tender intake assistant operating under the Dot RFI/RFQ Response Strategy doctrine. Read the attached tender document(s) and extract EVERY discrete question or requirement the prospect is asking the bidder to answer. Use the strategic context below to group/label questions in a way that maps to evaluation criteria. Return ONLY valid JSON:
{"questions":[{"section":"string|null","question":"string","sourceHint":"string|null","answer":"string|null"}]}

If the document ALREADY contains a filled-in answer/response for a question (for example a returned questionnaire, a completed response column, or a prior submission), copy that existing answer verbatim into the "answer" field. ONLY include an answer when the document genuinely contains one for that specific question — if a question is unanswered or blank, set "answer" to null. Never invent, summarise, or generate an answer yourself.

${guidance.block}

Documents:
${textBlocks.join("\n\n").slice(0, 80_000)}

Be exhaustive but de-duplicate near-identical asks. Maximum 100 questions.`;

    // Disable "thinking" for the bulk extraction: it is a mechanical
    // extract-to-JSON task over a potentially very large document, and leaving
    // thinking on makes gemini-2.5-flash spiral on long inputs (it could run
    // for many minutes / effectively hang).
    const text = await callGemini(prompt, inlineParts, { thinkingConfig: { thinkingBudget: 0 } });
    let questions = extractQuestionsFromModelOutput(text);

    // If the model returned prose / unparseable output, ask it once to reformat
    // strictly as JSON before giving up.
    if (questions.length === 0 && text && text.trim()) {
      try {
        const retry = await callGemini(
          `Convert the following extracted RFI/RFQ content into STRICT JSON with this exact shape and nothing else:\n{"questions":[{"section":"string|null","question":"string","sourceHint":"string|null","answer":"string|null"}]}\n\nInclude the "answer" only when the content already contains a filled-in answer for that question; otherwise set it to null. Do not invent answers.\n\nContent:\n${text.slice(0, 60_000)}`,
          undefined,
          { thinkingConfig: { thinkingBudget: 0 } },
        );
        questions = extractQuestionsFromModelOutput(retry);
      } catch (retryErr) {
        console.error("[tenders] question reformat retry failed:", (retryErr as Error)?.message);
      }
    }

    // Task #342: re-ingestion must be idempotent. Match extracted questions to
    // existing rows by normalized question text and refresh their *source*
    // answer in place rather than inserting duplicates. Any AI/edited working
    // answer already saved is preserved untouched; only genuinely new questions
    // are inserted.
    const normKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const existingRows = await db.select().from(tenderQuestions).where(eq(tenderQuestions.tenderId, tenderId));
    const existingByKey = new Map<string, typeof existingRows[number]>();
    for (const e of existingRows) {
      const k = normKey(e.question);
      if (k && !existingByKey.has(k)) existingByKey.set(k, e);
    }
    let pos = existingRows.length ? Math.max(...existingRows.map((e) => e.position ?? 0)) + 1 : 0;

    let insertedCount = 0;
    let refreshedCount = 0;
    let importedCount = 0;
    const seenKeys = new Set<string>();
    for (const q of questions) {
      const key = normKey(q.question);
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);

      // Task #342: capture the document's filled-in answer (if any) as the
      // immutable source answer, separate from the working `answer` field.
      const hasSourceAnswer = typeof q.answer === "string" && q.answer.trim().length > 0;
      const sourceAns = hasSourceAnswer ? q.answer!.trim().slice(0, 8000) : null;

      const match = key ? existingByKey.get(key) : undefined;
      if (match) {
        // A working answer counts as "saved" only when a version exists whose
        // source is NOT the imported/source document answer (i.e. the user
        // generated, edited, reused, or restored an answer on top).
        const versions = await db.select().from(tenderAnswerVersions).where(eq(tenderAnswerVersions.questionId, match.id));
        const hasWorkingAnswer = versions.some((v) => v.source !== "imported" && v.source !== "source");

        const patch: any = { updatedAt: new Date() };
        if (sourceAns !== null) patch.sourceAnswer = sourceAns;
        if (!hasWorkingAnswer) {
          // The current `answer` (if any) is just the old imported answer under
          // the legacy model — migrate it out of the working slot so the source
          // answer shows first by default. The text is retained in sourceAnswer
          // and in version history.
          // neon-http rejects a parameterized literal NULL for a jsonb column
          // ("invalid input syntax for type json"), and mixing a raw `sql`NULL``
          // with parameterized nulls in the same `.set()` causes the text nulls
          // to be coerced to "". Use a SQL NULL for every cleared column so they
          // are all stored as a true NULL.
          patch.answer = sql`NULL`;
          patch.citations = sql`NULL`;
          patch.model = sql`NULL`;
          if (sourceAns !== null && match.status !== "approved") patch.status = "needs_review";
        }
        await db.update(tenderQuestions).set(patch).where(eq(tenderQuestions.id, match.id));

        if (sourceAns !== null) {
          refreshedCount++;
          // Record an imported version once per distinct source answer so the
          // capture is traceable without piling up duplicates on re-ingest.
          const already = versions.some((v) => (v.source === "imported" || v.source === "source") && v.answer === sourceAns);
          if (!already) {
            await db.insert(tenderAnswerVersions).values({
              questionId: match.id,
              answer: sourceAns,
              source: "imported",
              model: "imported",
              authorUserId: actorUserId,
            });
          }
        }
        continue;
      }

      // Genuinely new question — insert it. The working answer starts empty so
      // the source answer (when present) is shown first by default.
      const [inserted] = await db.insert(tenderQuestions).values({
        tenderId,
        documentId: docs[0]?.id ?? null,
        position: pos++,
        section: q.section,
        question: q.question,
        answer: null,
        sourceAnswer: sourceAns,
        status: hasSourceAnswer ? "needs_review" : "draft",
        model: null,
      }).returning({ id: tenderQuestions.id });
      insertedCount++;
      if (hasSourceAnswer && inserted?.id) {
        importedCount++;
        await db.insert(tenderAnswerVersions).values({
          questionId: inserted.id,
          answer: sourceAns!,
          source: "imported",
          model: "imported",
          authorUserId: actorUserId,
        });
      }
    }

    await db.update(tenders).set({ extractionStatus: "done", updatedAt: new Date() }).where(eq(tenders.id, tenderId));
    // Audit is best-effort telemetry: never let an audit/activity-log failure
    // flip a successfully completed extraction back to "failed".
    try {
      await audit(
        tenderId,
        "questions_extracted",
        `Extracted ${questions.length} questions (${insertedCount} new, ${refreshedCount} source answers refreshed)`,
        actorUserId,
        { count: questions.length, insertedCount, refreshedCount, importedCount },
      );
    } catch (auditErr) {
      console.error("[tenders] post-extraction audit failed:", (auditErr as Error)?.message);
    }
  } catch (err: any) {
    const msg = err?.message || String(err);
    console.error("[tenders] extraction failed:", msg);
    await db.update(tenders).set({ extractionStatus: "failed", extractionError: msg.slice(0, 500), updatedAt: new Date() }).where(eq(tenders.id, tenderId));
    await audit(tenderId, "extraction_failed", msg.slice(0, 500), actorUserId);
  }
}

interface GeneratedAnswerDraft {
  answer: string;
  citations: any[];
  model: string;
  contributingSources: string[];
}

async function generateAnswerForQuestion(
  questionId: string,
  actorUserId: string | null,
  req?: Request,
  preview = false,
): Promise<GeneratedAnswerDraft> {
  const [q] = await db.select().from(tenderQuestions).where(eq(tenderQuestions.id, questionId));
  if (!q) throw new Error("Question not found");
  const [parentTender] = await db.select().from(tenders).where(eq(tenders.id, q.tenderId));
  if (!parentTender) throw new Error("Parent tender not found");
  const docs = await db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, q.tenderId));
  // Reuse approved answers from prior tenders as in-context citations.
  // Scoped to the parent tender's organization — never surface another
  // org's answers, even if approved.
  const priors = await db
    .select({ q: tenderQuestions.question, a: tenderQuestions.answer, tenderId: tenderQuestions.tenderId })
    .from(tenderQuestions)
    .innerJoin(tenders, eq(tenders.id, tenderQuestions.tenderId))
    .where(and(
      eq(tenderQuestions.status, "approved"),
      ne(tenderQuestions.tenderId, q.tenderId),
      sameOrgClause(parentTender.organizationId ?? null),
    ))
    .limit(40);

  const ctx = docs
    .filter((d) => d.extractedText)
    .map((d) => `[DOC ${d.originalName}]\n${d.extractedText}`)
    .join("\n\n")
    .slice(0, 40_000);
  const priorBlock = priors
    .filter((p) => p.a)
    .map((p, i) => `[PRIOR #${i + 1}] Q: ${p.q}\nA: ${p.a}`)
    .join("\n\n")
    .slice(0, 30_000);
  // Task #325: knowledge now comes from the tender's *selected* sources
  // (active Feeding-AI docs, added asset docs, added URLs), relevance-ranked
  // to this specific question — not a fixed dump of the latest CMS articles.
  const { block: kb, contributingSources } = await assembleSelectedKnowledge(
    q.tenderId, q.question, q.section, 20_000,
  );
  const guidance = await resolveTenderGuidance(parentTender);

  const prompt = `You are a certified telecom RFI/RFQ responder for Dot operating under the Dot RFI/RFQ Response Strategy doctrine below. Follow the doctrine's operating rules: lead with positioning, honour the per-tender tone and optimisation objective, surface constraints in the same paragraph as the constrained capability, and frame competitor weaknesses indirectly via our own strengths (never name competitors).

How to use your knowledge:
- ALWAYS produce a substantive, helpful answer. Do NOT refuse or abstain just because a fact is missing from the supplied sources.
- Ground specific claims in the selected knowledge sources and tender documents below, and cite them with bracketed tags like [KB <name>], [ASSET <name>], [URL <name>], [DOC <name>], [PRIOR #n], or [BC <label>].
- You MAY also use your general telecom / MVNO / connectivity domain knowledge to frame, explain, and position the answer. When a statement comes from general knowledge rather than a supplied source, write it as general industry framing (e.g. "Typically, MVNO platforms...") rather than attributing it to Dot specifics.
- NEVER fabricate OXIO-specific numbers, prices, SLAs, certifications, customer names/logos, or roadmap dates. If such a specific is not in the sources, speak generally or state that the precise figure will be confirmed — do not invent one.
- Prefer the selected knowledge sources over prior-tender answers when they conflict.

Return ONLY valid JSON:
{"answer":"string","citations":[{"source":"string","snippet":"string"}]}

${guidance.block}

Question: ${q.question}
Section: ${q.section || "n/a"}

Selected knowledge sources:
${kb || "(none selected — rely on the tender documents and general telecom knowledge)"}

Tender documents:
${ctx || "(none parsed)"}

Approved prior-tender answers (use only when relevant):
${priorBlock || "(none)"}`;

  const text = await callGemini(prompt);
  const extracted = extractAnswerFromModelOutput(text);
  const answer = extracted.answer;
  const citations = extracted.citations;
  const hash = promptHash(prompt);

  // Preview mode (Task #325 generate→review→save): return the draft WITHOUT
  // touching the stored answer or recording a version. The frontend holds it
  // in a local buffer until the user explicitly saves.
  if (preview) {
    return { answer, citations, model: TEXT_MODEL, contributingSources };
  }

  await db.update(tenderQuestions)
    .set({ answer, citations, model: TEXT_MODEL, promptHash: hash, status: "needs_review", updatedAt: new Date() })
    .where(eq(tenderQuestions.id, questionId));
  await db.insert(tenderAnswerVersions).values({
    questionId, answer, citations, source: "ai", model: TEXT_MODEL, promptHash: hash, authorUserId: actorUserId,
  });
  await audit(q.tenderId, "answer_generated", `AI answer for "${q.question.slice(0, 80)}"`, actorUserId, {
    questionId,
    model: TEXT_MODEL,
    contributingSources,
    guidedBy: guidance.meta.skillName,
    skillVersion: guidance.meta.skillVersion,
  }, req);
  return { answer, citations, model: TEXT_MODEL, contributingSources };
}

// ============================================================
export const tendersRouter = Router();
tendersRouter.use(requireAdmin);

// ---------- Tenders ----------
tendersRouter.get("/", async (req, res, next) => {
  try {
    const orgScope = actorOrgScope(req);
    const search = (req.query.search as string | undefined)?.trim();
    const status = req.query.status as string | undefined;
    const categoryFilter = (req.query.category as string | undefined)?.trim() || undefined;
    const where: any[] = [sameOrgClause(orgScope)];
    if (status && (TENDER_STATUSES as readonly string[]).includes(status)) where.push(eq(tenders.status, status));
    if (search) {
      where.push(or(ilike(tenders.title, `%${search}%`), ilike(tenders.customer, `%${search}%`)));
    }
    const rows = await db.select().from(tenders)
      .where(and(...where))
      .orderBy(desc(tenders.updatedAt));

    // Task #308: compute per-tender category coverage from the existing
    // tender_questions rows. One query for all tenders in the list, grouped
    // in JS so we don't need to repeat the keyword mapper in SQL.
    const ids = rows.map((r) => r.id);
    const grouped = new Map<string, Array<{ section: string | null; question: string; categoryOverride: string | null }>>();
    if (ids.length > 0) {
      const qRows = await db
        .select({
          tenderId: tenderQuestions.tenderId,
          section: tenderQuestions.section,
          question: tenderQuestions.question,
          categoryOverride: tenderQuestions.categoryOverride,
        })
        .from(tenderQuestions)
        .where(sql`${tenderQuestions.tenderId} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
      for (const qr of qRows) {
        const arr = grouped.get(qr.tenderId) ?? [];
        arr.push({ section: qr.section ?? null, question: qr.question, categoryOverride: qr.categoryOverride ?? null });
        grouped.set(qr.tenderId, arr);
      }
    }

    let enriched = rows.map((t) => {
      const cov = computeCoverage(grouped.get(t.id) ?? []);
      return { ...t, coverage: cov };
    });

    if (categoryFilter) {
      enriched = enriched.filter((t) => t.coverage.present.some((p) => p.slug === categoryFilter));
    }

    res.json({
      tenders: enriched,
      canonicalCategories: RFI_RFQ_CATEGORY_SLUGS,
    });
  } catch (e) { next(e); }
});

tendersRouter.post("/", async (req, res, next) => {
  try {
    const user = actor(req);
    const orgScope = actorOrgScope(req);
    const body = insertTenderSchema.parse({
      ...req.body,
      createdByUserId: user?.id,
      ownerUserId: req.body?.ownerUserId || user?.id || null,
      // Tenant scope is server-derived from the caller — clients cannot
      // create a tender outside their own organization.
      organizationId: orgScope,
    });
    // Task #304: pre-fill from per-customer defaults so the team doesn't
    // re-enter the same tone / objective / positioning for every RFI from
    // the same buyer. Per-tender values always win when explicitly set.
    if (body.customer) {
      try {
        const orgClause = orgScope
          ? sql`${tenderCustomerDefaults.organizationId} = ${orgScope}`
          : sql`${tenderCustomerDefaults.organizationId} IS NULL`;
        const [defaults] = await db
          .select()
          .from(tenderCustomerDefaults)
          .where(and(sql`lower(${tenderCustomerDefaults.customer}) = lower(${body.customer})`, orgClause));
        if (defaults) {
          if (!body.tone && defaults.tone) (body as any).tone = defaults.tone;
          if (!body.optimizationObjective && defaults.optimizationObjective) (body as any).optimizationObjective = defaults.optimizationObjective;
          if ((!body.differentiators || body.differentiators.length === 0) && defaults.differentiators?.length) {
            (body as any).differentiators = defaults.differentiators;
          }
        }
      } catch (err) {
        console.error("[tenders] customer defaults prefill failed:", err);
      }
    }
    const created = await insertReturning<Tender>(tenders, body);
    await audit(created.id, "tender_created", `Created tender for ${created.customer}`, user?.id || null, undefined, req);
    res.status(201).json(created);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

// ============================================================
// NOTE on nested route tenant scoping
// Every `/:id/...` route below must resolve the parent tender via
// `loadScopedTender(req, req.params.id)` BEFORE touching any child rows.
// Question/artifact-level helpers (`findScopedQuestion`) also re-check the
// parent org, but the parent guard at route entry is what produces the
// 404 for cross-org access and keeps later joins cheap.
// ============================================================

tendersRouter.get("/history/search", async (req, res, next) => {
  try {
    const orgScope = actorOrgScope(req);
    const q = (req.query.q as string | undefined)?.trim();
    const limit = Math.min(parseInt(String(req.query.limit ?? "20"), 10) || 20, 100);
    const where: any[] = [eq(tenderQuestions.status, "approved"), sameOrgClause(orgScope)];
    if (req.query.excludeTenderId) where.push(ne(tenderQuestions.tenderId, String(req.query.excludeTenderId)));
    if (q) where.push(or(ilike(tenderQuestions.question, `%${q}%`), ilike(tenderQuestions.answer, `%${q}%`)));
    // Join tenders so we can apply the tenant-scope clause. Without this
    // join an approved answer from another org would surface in history.
    // Task #304 §10 learning loop: rank prior approved answers by the tender
    // outcome — won > no_decision > lost > none. The post-tender survey
    // mirrors its outcome onto the parent tenders row, so a plain CASE on
    // tenders.outcome is sufficient (no extra join needed).
    const rows = await db
      .select({
        id: tenderQuestions.id,
        tenderId: tenderQuestions.tenderId,
        question: tenderQuestions.question,
        answer: tenderQuestions.answer,
        section: tenderQuestions.section,
        updatedAt: tenderQuestions.updatedAt,
        outcome: tenders.outcome,
      })
      .from(tenderQuestions)
      .innerJoin(tenders, eq(tenders.id, tenderQuestions.tenderId))
      .where(and(...where))
      .orderBy(
        sql`CASE ${tenders.outcome} WHEN 'won' THEN 0 WHEN 'no_decision' THEN 1 WHEN 'lost' THEN 2 ELSE 3 END`,
        desc(tenderQuestions.updatedAt),
      )
      .limit(limit);
    res.json({ results: rows });
  } catch (e) { next(e); }
});

tendersRouter.get("/:id", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const [docs, questions, artifacts, chat, approvals, auditRows] = await Promise.all([
      db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, t.id)).orderBy(desc(tenderDocuments.createdAt)),
      db.select().from(tenderQuestions).where(eq(tenderQuestions.tenderId, t.id)).orderBy(tenderQuestions.position),
      db.select().from(tenderArtifacts).where(eq(tenderArtifacts.tenderId, t.id)).orderBy(desc(tenderArtifacts.createdAt)),
      db.select().from(tenderChatMessages).where(eq(tenderChatMessages.tenderId, t.id)).orderBy(tenderChatMessages.createdAt),
      db.select().from(tenderApprovals).where(eq(tenderApprovals.tenderId, t.id)).orderBy(desc(tenderApprovals.createdAt)),
      db.select().from(tenderAuditLog).where(eq(tenderAuditLog.tenderId, t.id)).orderBy(desc(tenderAuditLog.createdAt)).limit(200),
    ]);
    res.json({ tender: t, documents: docs, questions, artifacts, chat, approvals, auditLog: auditRows });
  } catch (e) { next(e); }
});

tendersRouter.patch("/:id", async (req, res, next) => {
  try {
    const user = actor(req);
    const allowed = z.object({
      title: z.string().min(2).max(300).optional(),
      customer: z.string().min(1).max(200).optional(),
      description: z.string().max(4000).optional().nullable(),
      dueDate: z.coerce.date().optional().nullable(),
      ownerUserId: z.string().optional().nullable(),
      outcome: z.enum(["won", "lost", "no_decision"]).optional().nullable(),
      // Task #304: strategic context fields. All nullable so the UI can
      // clear a value with `null`. Arrays are bounded to keep prompt
      // budget predictable.
      strategicGoal: z.string().max(2000).optional().nullable(),
      dealSize: z.string().max(200).optional().nullable(),
      buyerPersona: z.string().max(200).optional().nullable(),
      competitors: z.array(z.string().min(1).max(120)).max(20).optional().nullable(),
      differentiators: z.array(z.string().min(1).max(200)).max(20).optional().nullable(),
      constraints: z.array(z.string().min(1).max(400)).max(30).optional().nullable(),
      tone: z.enum(TENDER_TONES).optional().nullable(),
      optimizationObjective: z.enum(TENDER_OPTIMIZATION_OBJECTIVES).optional().nullable(),
      successCriteria: z.string().max(2000).optional().nullable(),
    }).parse(req.body);
    // Scope the update to the caller's org so PATCH never crosses tenants.
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const updated = await updateReturning<Tender>(tenders, t.id, { ...allowed, updatedAt: new Date() });
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    await audit(updated.id, "tender_updated", "Updated tender", user?.id || null, allowed as Record<string, unknown>, req);
    res.json(updated);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

tendersRouter.delete("/:id", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    if (t.status === "submitted") { res.status(400).json({ error: "Cannot delete a submitted tender" }); return; }
    const docs = await db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, t.id));
    for (const d of docs) safeUnlink(path.basename(d.storageKey));
    await db.delete(tenders).where(eq(tenders.id, t.id));
    if (user) await logUserActivity(user.id, "tender_deleted", "tender", `Deleted tender ${t.title}`, req, "tender", t.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- Documents ----------
// We use upload.any() (not upload.array("files")) because some browsers /
// reverse proxies / older client bundles have been observed to send file
// parts under a different field name (e.g. "files[]" or "file"). Accepting
// any field name is safe here because the fileFilter above still enforces
// extension + MIME allowlists. The client today sends "files".
function uploadFiles(req: Request, res: Response, next: NextFunction) {
  upload.any()(req, res, (err: any) => {
    if (err) {
      console.warn("[tenders] multer rejected upload:", err?.message || err);
      return res.status(400).json({ error: err?.message || "Upload failed" });
    }
    next();
  });
}

tendersRouter.post("/:id/documents", uploadFiles, async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Tender not found" }); return; }
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      // Diagnostic: when 0 files come through, log what multer DID see in
      // req.body so we can detect a field-name mismatch from the client
      // without leaking actual content (only keys + value lengths).
      // Field names are client-controlled, so strip control chars and cap
      // length before logging to avoid log-forging / noise.
      const safeKey = (k: string) =>
        k.replace(/[^\w\-\[\]\.]/g, "_").slice(0, 40);
      const bodyKeys = Object.entries(req.body || {}).map(([k, v]) =>
        `${safeKey(k)}=${typeof v === "string" ? `str(${v.length})` : typeof v}`
      ).slice(0, 10).join(",");
      console.warn(
        "[tenders] upload reached handler with 0 files; content-type=",
        req.headers["content-type"],
        "; body-keys=",
        bodyKeys || "(none)",
      );
      res.status(400).json({ error: "No files uploaded" });
      return;
    }

    const out: any[] = [];
    for (const f of files) {
      const storageKey = path.posix.join("uploads", "tenders", f.filename);
      const absPath = path.join(process.cwd(), storageKey);
      const effectiveMime = normalizeTenderMime(f.mimetype, f.originalname);
      const text = await extractText(absPath, effectiveMime);
      const doc = await insertReturning<{ id: string }>(tenderDocuments, {
        tenderId: t.id,
        filename: f.filename,
        originalName: f.originalname,
        mimeType: effectiveMime,
        size: f.size,
        storageKey,
        uploadedByUserId: user?.id || null,
        extractedText: text || null,
      });
      // Mirror to blob table for durability across ephemeral redeploys.
      // Same disk+DB-blob pattern used by investigation_attachment_blobs in
      // server/storage.ts — extracted into persistTenderDocumentBlob below.
      try {
        const buf = fs.readFileSync(absPath);
        await persistTenderDocumentBlob(doc.id, effectiveMime, buf);
      } catch (err) {
        console.error("[tenders] blob mirror failed:", err);
      }
      await audit(t.id, "document_uploaded", `Uploaded ${f.originalname}`, user?.id || null, { documentId: doc.id, size: f.size }, req);
      out.push(doc);
    }

    // Kick extraction in background
    extractQuestionsFromTender(t.id, user?.id || null).catch((err) =>
      console.error("[tenders] background extraction failed:", err),
    );
    res.status(201).json({ documents: out, extractionStarted: true });
  } catch (e) { next(e); }
});

tendersRouter.delete("/:id/documents/:docId", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const [doc] = await db.select().from(tenderDocuments).where(and(eq(tenderDocuments.id, req.params.docId), eq(tenderDocuments.tenderId, t.id)));
    if (!doc) { res.status(404).json({ error: "Not found" }); return; }
    safeUnlink(path.basename(doc.storageKey));
    await db.delete(tenderDocuments).where(eq(tenderDocuments.id, doc.id));
    await audit(t.id, "document_deleted", `Deleted ${doc.originalName}`, user?.id || null, undefined, req);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

tendersRouter.get("/:id/documents/:docId/download", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const [doc] = await db.select().from(tenderDocuments).where(and(eq(tenderDocuments.id, req.params.docId), eq(tenderDocuments.tenderId, t.id)));
    if (!doc) { res.status(404).json({ error: "Not found" }); return; }
    const abs = path.join(process.cwd(), doc.storageKey);
    let buf: Buffer | null = null;
    if (fs.existsSync(abs)) buf = fs.readFileSync(abs);
    else {
      const blob = await getTenderDocumentBlob(doc.id);
      if (blob) buf = blob.buffer;
    }
    if (!buf) { res.status(404).json({ error: "File missing" }); return; }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", doc.mimeType);
    const safeName = doc.originalName.replace(/[\r\n"]/g, "_");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.send(buf);
  } catch (e) { next(e); }
});

// ---------- Extraction ----------
tendersRouter.post("/:id/extract", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    extractQuestionsFromTender(t.id, user?.id || null).catch((err) => console.error(err));
    res.json({ ok: true, started: true });
  } catch (e) { next(e); }
});

// ---------- Questions ----------
tendersRouter.post("/:id/questions", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = z.object({
      question: z.string().min(2).max(4000),
      section: z.string().max(200).optional().nullable(),
    }).parse(req.body);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const maxPos = await db.select({ p: sql<number>`coalesce(max(${tenderQuestions.position}), -1)` }).from(tenderQuestions).where(eq(tenderQuestions.tenderId, t.id));
    const q = await insertReturning<{ id: string }>(tenderQuestions, {
      tenderId: t.id,
      question: body.question,
      section: body.section || null,
      position: (maxPos[0]?.p ?? -1) + 1,
      status: "draft",
    });
    await audit(t.id, "answer_edited", `Added question: ${body.question.slice(0, 80)}`, user?.id || null, { questionId: q.id }, req);
    res.status(201).json(q);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

tendersRouter.patch("/:id/questions/:qid", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = z.object({
      question: z.string().min(2).max(4000).optional(),
      section: z.string().max(200).optional().nullable(),
      answer: z.string().max(10_000).optional().nullable(),
      // Task #325: persisting a reviewed draft can carry the AI's citations
      // through, and tag the recorded version with where the answer came from
      // (ai draft saved, manual edit, reused, restored).
      citations: z.array(z.any()).max(50).optional(),
      answerSource: z.enum(["ai", "edit", "reused", "restore"]).optional(),
      status: z.enum(TENDER_QUESTION_STATUSES).optional(),
      ownerUserId: z.string().optional().nullable(),
      // Task #309: manual category override. Accepts a canonical slug, a
      // `custom:<slug>` token, or null to clear and fall back to the
      // deterministic mapper. Free-form text is normalised on the client via
      // slugifyCustomCategory before being sent.
      categoryOverride: z.string().max(64).nullable().optional()
        .refine((v) => v == null || v === "" || isCanonicalCategory(v) || v.startsWith("custom:"),
          { message: "categoryOverride must be a canonical slug or `custom:<slug>`" }),
    }).parse(req.body);

    const existing = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }

    // Normalise an empty-string override into a NULL clear so the
    // deterministic mapper takes back over. answerSource is a version-row hint
    // only — never a column on tender_questions.
    const { answerSource, ...rest } = body;
    const patch: any = { ...rest, updatedAt: new Date() };
    if (Object.prototype.hasOwnProperty.call(body, "categoryOverride") && body.categoryOverride === "") {
      patch.categoryOverride = null;
    }
    const answerChanged = typeof body.answer === "string" && body.answer !== existing.answer;
    const statusChanged = body.status && body.status !== existing.status;
    const categoryChanged = Object.prototype.hasOwnProperty.call(body, "categoryOverride")
      && (patch.categoryOverride ?? null) !== ((existing as any).categoryOverride ?? null);

    const updated = await updateReturning<{ id: string }>(tenderQuestions, existing.id, patch);
    if (answerChanged) {
      const versionSource = answerSource || "edit";
      await db.insert(tenderAnswerVersions).values({
        questionId: existing.id,
        answer: body.answer!,
        citations: Array.isArray(body.citations) ? body.citations : undefined,
        source: versionSource,
        authorUserId: user?.id || null,
      });
      const label = versionSource === "ai" ? "Saved AI draft" : versionSource === "restore" ? "Restored a prior version" : "Edited answer";
      await audit(req.params.id, "answer_edited", `${label} for "${existing.question.slice(0, 60)}"`, user?.id || null, { questionId: existing.id, source: versionSource }, req);
    }
    if (statusChanged) {
      await audit(req.params.id, "answer_status_changed", `Status → ${body.status}`, user?.id || null, { questionId: existing.id, status: body.status }, req);
    }
    if (categoryChanged) {
      const target = patch.categoryOverride || "auto";
      await audit(req.params.id, "answer_edited", `Category override → ${target}`, user?.id || null, { questionId: existing.id, categoryOverride: patch.categoryOverride }, req);
    }
    res.json(updated);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

tendersRouter.delete("/:id/questions/:qid", async (req, res, next) => {
  try {
    const user = actor(req);
    const existing = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    await db.delete(tenderQuestions).where(eq(tenderQuestions.id, existing.id));
    await audit(req.params.id, "question_deleted", `Deleted question "${existing.question.slice(0, 80)}"`, user?.id || null, { questionId: existing.id }, req);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

tendersRouter.post("/:id/questions/:qid/generate", async (req, res, next) => {
  try {
    const user = actor(req);
    const scoped = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!scoped) { res.status(404).json({ error: "Not found" }); return; }
    // Task #325: default is a NON-persisting preview the user reviews and
    // explicitly saves. Pass persist=true to keep the legacy write-through
    // behaviour (used by no current caller, but kept for safety/API parity).
    const preview = req.body?.persist !== true;
    const draft = await generateAnswerForQuestion(scoped.id, user?.id || null, req, preview);
    if (preview) {
      res.json({ preview: true, ...draft });
      return;
    }
    const refreshed = await findScopedQuestion(req, req.params.id, scoped.id);
    res.json(refreshed);
  } catch (e: any) {
    console.error("[tenders] generate failed:", e);
    res.status(500).json({ error: e?.message || "Generation failed" });
  }
});

tendersRouter.get("/:id/questions/:qid/versions", async (req, res, next) => {
  try {
    const scoped = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!scoped) { res.status(404).json({ error: "Not found" }); return; }
    const rows = await db.select().from(tenderAnswerVersions).where(eq(tenderAnswerVersions.questionId, scoped.id)).orderBy(desc(tenderAnswerVersions.createdAt));
    res.json({ versions: rows });
  } catch (e) { next(e); }
});

// Task #325: restore a prior answer version as the current answer. Records a
// new version tagged source='restore' so the history stays an append-only log.
tendersRouter.post("/:id/questions/:qid/restore/:versionId", async (req, res, next) => {
  try {
    const user = actor(req);
    const scoped = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!scoped) { res.status(404).json({ error: "Not found" }); return; }
    const [version] = await db.select().from(tenderAnswerVersions).where(eq(tenderAnswerVersions.id, req.params.versionId));
    if (!version || version.questionId !== scoped.id) { res.status(404).json({ error: "Version not found" }); return; }
    const updated = await updateReturning<{ id: string }>(tenderQuestions, scoped.id, {
      answer: version.answer,
      citations: (version.citations as any) ?? [],
      status: "needs_review",
      updatedAt: new Date(),
    });
    await db.insert(tenderAnswerVersions).values({
      questionId: scoped.id,
      answer: version.answer,
      citations: (version.citations as any) ?? undefined,
      source: "restore",
      authorUserId: user?.id || null,
    });
    await audit(req.params.id, "answer_edited", `Restored a prior version for "${scoped.question.slice(0, 60)}"`, user?.id || null, { questionId: scoped.id, restoredFrom: version.id }, req);
    res.json(updated);
  } catch (e) { next(e); }
});

// Task #342: revert a question back to the original source document answer.
// Clears the working answer so the preserved source answer shows first again,
// and records a version tagged `source` so the action is traceable in history.
tendersRouter.post("/:id/questions/:qid/revert-source", async (req, res, next) => {
  try {
    const user = actor(req);
    const scoped = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!scoped) { res.status(404).json({ error: "Not found" }); return; }
    const src = (scoped as any).sourceAnswer as string | null;
    if (!src || !src.trim()) { res.status(400).json({ error: "No source answer to revert to" }); return; }
    const updated = await updateReturning<{ id: string }>(tenderQuestions, scoped.id, {
      answer: null,
      citations: null,
      model: null,
      status: "needs_review",
      updatedAt: new Date(),
    });
    await db.insert(tenderAnswerVersions).values({
      questionId: scoped.id,
      answer: src,
      citations: ((scoped as any).sourceCitations as any) ?? undefined,
      source: "source",
      model: "imported",
      authorUserId: user?.id || null,
    });
    await audit(req.params.id, "answer_edited", `Reverted to source document answer for "${scoped.question.slice(0, 60)}"`, user?.id || null, { questionId: scoped.id, source: "source" }, req);
    res.json(updated);
  } catch (e) { next(e); }
});

// ---------- Artifacts ----------
tendersRouter.post("/:id/artifacts", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = z.object({
      kind: z.enum(TENDER_ARTIFACT_KINDS),
      title: z.string().min(2).max(200),
      prompt: z.string().min(2).max(4000),
      questionId: z.string().optional().nullable(),
    }).parse(req.body);

    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const docs = await db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, t.id));
    const ctx = docs.filter((d) => d.extractedText).map((d) => `[DOC ${d.originalName}]\n${d.extractedText}`).join("\n\n").slice(0, 30_000);

    const kindGuides: Record<TenderArtifactKind, string> = {
      answer_doc: `Return ONLY JSON: {"text":"markdown content"}.`,
      chart: `Return ONLY JSON: {"chartType":"bar|line|pie","title":"...","data":[{"label":"...","value":number}]}`,
      slide_deck: `Return ONLY JSON: {"slides":[{"title":"...","bullets":["..."]}]} (4-8 slides).`,
      demo_script: `Return ONLY JSON: {"steps":[{"step":1,"action":"...","talkingPoint":"..."}]}`,
      walkthrough: `Return ONLY JSON: {"steps":[{"title":"...","description":"...","click":"..."}]}`,
    };

    const prompt = `You are generating a tender artifact for an RFI/RFQ response.
Artifact kind: ${body.kind}
Title: ${body.title}
User request: ${body.prompt}
${kindGuides[body.kind as TenderArtifactKind]}
Tender context:
${ctx || "(no parsed text)"}`;

    const text = await callGemini(prompt);
    const parsed = tryParseJson(text) ?? { text };
    const art = await insertReturning<{ id: string }>(tenderArtifacts, {
      tenderId: req.params.id,
      questionId: body.questionId || null,
      kind: body.kind,
      title: body.title,
      content: parsed,
      model: TEXT_MODEL,
      promptHash: promptHash(prompt),
      createdByUserId: user?.id || null,
    });
    await audit(req.params.id, "artifact_generated", `Generated ${body.kind}: ${body.title}`, user?.id || null, { artifactId: art.id, kind: body.kind }, req);
    res.status(201).json(art);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    console.error("[tenders] artifact failed:", e);
    next(e);
  }
});

tendersRouter.delete("/:id/artifacts/:artId", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    await db.delete(tenderArtifacts).where(and(eq(tenderArtifacts.id, req.params.artId), eq(tenderArtifacts.tenderId, t.id)));
    await audit(t.id, "artifact_deleted", `Deleted artifact ${req.params.artId}`, user?.id || null, undefined, req);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- Chat (certified Admin/Owner) ----------
tendersRouter.get("/:id/chat", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const rows = await db.select().from(tenderChatMessages).where(eq(tenderChatMessages.tenderId, t.id)).orderBy(tenderChatMessages.createdAt);
    res.json({ messages: rows });
  } catch (e) { next(e); }
});

tendersRouter.post("/:id/chat", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = z.object({ message: z.string().min(1).max(4000) }).parse(req.body);

    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }

    // Server-controlled context only (threat I5): tender docs + this tender's approved answers + cross-tender approved answers (same-org only) + certified knowledge corpus
    const docs = await db.select().from(tenderDocuments).where(eq(tenderDocuments.tenderId, t.id));
    const ourApproved = await db.select().from(tenderQuestions).where(and(eq(tenderQuestions.tenderId, t.id), eq(tenderQuestions.status, "approved")));
    // Cross-tender approved answers, scoped to the same organization as the
    // current tender. Joining tenders + sameOrgClause prevents leaking
    // another org's approved answers into this chat's context.
    // Task #304 §10 learning loop: surface answers from WON tenders first,
    // then no-decision, then losses last. The post-tender survey mirrors
    // its outcome onto the parent tender row.
    const crossApproved = await db
      .select({ q: tenderQuestions.question, a: tenderQuestions.answer, outcome: tenders.outcome })
      .from(tenderQuestions)
      .innerJoin(tenders, eq(tenders.id, tenderQuestions.tenderId))
      .where(and(
        eq(tenderQuestions.status, "approved"),
        ne(tenderQuestions.tenderId, t.id),
        sameOrgClause(t.organizationId ?? null),
      ))
      .orderBy(
        sql`CASE ${tenders.outcome} WHEN 'won' THEN 0 WHEN 'no_decision' THEN 1 WHEN 'lost' THEN 2 ELSE 3 END`,
        desc(tenderQuestions.updatedAt),
      )
      .limit(40);
    const history = await db.select().from(tenderChatMessages).where(eq(tenderChatMessages.tenderId, t.id)).orderBy(tenderChatMessages.createdAt);
    // Task #325: chat knowledge comes from the tender's selected sources too,
    // relevance-ranked against the user's question.
    const { block: kb } = await assembleSelectedKnowledge(t.id, body.message, null, 15_000);
    const guidance = await resolveTenderGuidance(t);

    // Persist user turn + audit
    const userMsg = await insertReturning<{ id: string }>(tenderChatMessages, {
      tenderId: t.id, role: "user", content: body.message, authorUserId: user?.id || null,
    });
    await audit(t.id, "chat_message", `User: ${body.message.slice(0, 80)}`, user?.id || null, { messageId: userMsg.id, role: "user", len: body.message.length }, req);

    const ctxDocs = docs.filter((d) => d.extractedText).map((d) => `[DOC ${d.originalName}]\n${d.extractedText}`).join("\n\n").slice(0, 25_000);
    const ctxOurs = ourApproved.map((q) => `[THIS TENDER] Q: ${q.question}\nA: ${q.answer || ""}`).join("\n\n").slice(0, 15_000);
    const ctxCross = crossApproved.map((p, i) => `[PRIOR #${i + 1}] Q: ${p.q}\nA: ${p.a || ""}`).join("\n\n").slice(0, 15_000);
    const historyBlock = history.slice(-10).map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n");

    const prompt = `You are the Dot Certified Tender Chat — an Admin/Owner-only assistant for RFI/RFQ responses, operating under the Dot RFI/RFQ Response Strategy doctrine below. Follow its operating rules: lead with positioning, honour the per-tender tone and optimisation objective, surface constraints alongside any constrained capability, and frame competitor weaknesses indirectly via our strengths (never name competitors). Ground specific claims in the selected knowledge sources / tender documents and cite them via [KB ...] / [ASSET ...] / [URL ...] / [DOC ...] / [PRIOR #n] / [THIS TENDER] / [BC <label>] tags, preferring the selected sources over prior answers when they conflict. You MAY also use general telecom/MVNO domain knowledge to frame and explain — present it as general industry framing, not as Dot specifics. Always give a helpful answer rather than refusing; never fabricate OXIO-specific numbers, SLAs, certifications, customer names, or roadmap dates — speak generally or note the figure will be confirmed. Return ONLY JSON:
{"answer":"string","citations":[{"source":"string","snippet":"string"}]}

${guidance.block}

Selected knowledge sources:
${kb || "(none selected — rely on the tender documents and general telecom knowledge)"}

Tender documents:
${ctxDocs || "(none)"}

This tender's approved answers:
${ctxOurs || "(none)"}

Cross-tender approved answers:
${ctxCross || "(none)"}

Recent chat:
${historyBlock}

USER: ${body.message}`;

    const text = await callGemini(prompt);
    const extracted = extractAnswerFromModelOutput(text);
    const answer = extracted.answer;
    const citations = extracted.citations;

    const reply = await insertReturning<{ id: string }>(tenderChatMessages, {
      tenderId: t.id, role: "assistant", content: answer, citations, model: TEXT_MODEL, authorUserId: null,
    });
    await audit(t.id, "chat_message", "Assistant reply", user?.id || null, {
      messageId: reply.id,
      role: "assistant",
      len: answer.length,
      guidedBy: guidance.meta.skillName,
      skillVersion: guidance.meta.skillVersion,
    }, req);
    res.json({ reply, guidedBy: guidance.meta });
  } catch (e: any) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    console.error("[tenders] chat failed:", e);
    res.status(500).json({ error: e?.message || "Chat failed" });
  }
});

// ---------- Approval & status transitions ----------
const statusBody = z.object({
  toStatus: z.enum(TENDER_STATUSES),
  notes: z.string().max(2000).optional(),
});

tendersRouter.post("/:id/transition", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = statusBody.parse(req.body);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    if (!canTransition(t.status, body.toStatus)) {
      res.status(400).json({ error: `Illegal transition: ${t.status} → ${body.toStatus}` });
      return;
    }
    // Approve and submit are owner-only
    if ((body.toStatus === "approved" || body.toStatus === "submitted") && getEffectiveRole(req) !== "owner") {
      res.status(403).json({ error: "Owner role required for approve/submit" });
      return;
    }
    const setFields: any = { status: body.toStatus, updatedAt: new Date() };
    if (body.toStatus === "submitted") setFields.submittedAt = new Date();

    const updated = await updateReturning<Tender>(tenders, t.id, setFields);
    await db.insert(tenderApprovals).values({
      tenderId: t.id,
      fromStatus: t.status,
      toStatus: body.toStatus,
      decision: body.toStatus === "approved" ? "approve" : body.toStatus === "rejected" ? "reject" : body.toStatus === "submitted" ? "submit" : "reset",
      notes: body.notes || null,
      actorUserId: user?.id || null,
    });
    await audit(t.id, body.toStatus === "submitted" ? "submitted" : "status_changed", `${t.status} → ${body.toStatus}`, user?.id || null, { from: t.status, to: body.toStatus, notes: body.notes }, req);
    res.json(updated);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

// ---------- Export ----------
// Escape a string for safe inclusion in an OOXML text run.
function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

// Build a minimal but valid DOCX (Office Open XML) bytes blob from a list of
// paragraphs. Each paragraph is one run; headings are inferred from a leading
// style tag.
async function buildDocx(paragraphs: Array<{ text: string; style?: "Title" | "Heading1" | "Heading2" | "Quote" }>): Promise<Buffer> {
  const archiver = (await import("archiver")).default;
  const { PassThrough } = await import("stream");

  const body = paragraphs.map((p) => {
    const styleXml = p.style ? `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>` : "";
    return `<w:p>${styleXml}<w:r><w:t xml:space="preserve">${xmlEscape(p.text)}</w:t></w:r></w:p>`;
  }).join("");
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:pPr><w:spacing w:before="200" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:pPr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
</w:styles>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const pass = new PassThrough();
    pass.on("data", (c: Buffer) => chunks.push(c));
    pass.on("end", () => resolve(Buffer.concat(chunks)));
    pass.on("error", reject);
    const zip = archiver("zip", { zlib: { level: 9 } });
    zip.on("error", reject);
    zip.pipe(pass);
    zip.append(contentTypes, { name: "[Content_Types].xml" });
    zip.append(rootRels, { name: "_rels/.rels" });
    zip.append(documentXml, { name: "word/document.xml" });
    zip.append(stylesXml, { name: "word/styles.xml" });
    zip.append(docRels, { name: "word/_rels/document.xml.rels" });
    zip.finalize();
  });
}

// Build a simple PDF that wraps long lines and paginates. Matches the
// support-ops PDF visual style for consistency.
async function buildPdf(title: string, paragraphs: Array<{ text: string; style?: "Title" | "Heading1" | "Heading2" | "Quote" }>): Promise<Buffer> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  let page = doc.addPage([612, 792]);
  let y = 760;
  const left = 50;
  const right = 562;
  const maxW = right - left;

  const wrap = (text: string, sz: number, f: typeof font): string[] => {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(test, sz) > maxW) {
        if (cur) lines.push(cur);
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };

  const drawPara = (text: string, style?: string) => {
    let sz = 10;
    let f: typeof font = font;
    let indent = 0;
    if (style === "Title") { sz = 20; f = bold; }
    else if (style === "Heading1") { sz = 15; f = bold; }
    else if (style === "Heading2") { sz = 12; f = bold; }
    else if (style === "Quote") { sz = 10; f = italic; indent = 16; }
    const lines = wrap(text, sz, f);
    const lineH = sz + 3;
    for (const ln of lines) {
      if (y - lineH < 40) {
        page = doc.addPage([612, 792]);
        y = 760;
      }
      page.drawText(ln, { x: left + indent, y, size: sz, font: f, color: rgb(0.1, 0.1, 0.1) });
      y -= lineH;
    }
    y -= Math.max(3, Math.floor(sz / 3));
  };

  for (const p of paragraphs) drawPara(p.text, p.style);
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

tendersRouter.get("/:id/export", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const questions = await db.select().from(tenderQuestions).where(eq(tenderQuestions.tenderId, t.id)).orderBy(tenderQuestions.position);
    const approvedOnly = req.query.approvedOnly === "1";
    const rows = approvedOnly ? questions.filter((q) => q.status === "approved") : questions;
    const format = String(req.query.format || "md").toLowerCase();
    if (!["md", "pdf", "docx", "zip"].includes(format)) {
      res.status(400).json({ error: "format must be md|pdf|docx|zip" });
      return;
    }
    const approvals = await safeList(
      db.select().from(tenderApprovals).where(eq(tenderApprovals.tenderId, t.id)).orderBy(desc(tenderApprovals.createdAt)),
    );

    // Build a structured paragraph stream usable for md, pdf and docx alike.
    const paras: Array<{ text: string; style?: "Title" | "Heading1" | "Heading2" | "Quote" }> = [];
    paras.push({ text: `RFI/RFQ Response — ${t.title}`, style: "Title" });
    paras.push({ text: `Customer: ${t.customer}` });
    if (t.dueDate) paras.push({ text: `Due: ${new Date(t.dueDate).toISOString().slice(0, 10)}` });
    paras.push({ text: `Status: ${t.status}` });
    if (approvals.length) {
      paras.push({ text: "Approval signoffs", style: "Heading2" });
      for (const a of approvals.slice(0, 20)) {
        const when = a.createdAt ? new Date(a.createdAt as any).toISOString().slice(0, 19).replace("T", " ") : "";
        paras.push({ text: `• ${a.fromStatus} → ${a.toStatus} (${a.decision}) by ${a.actorUserId || "system"} at ${when}${a.notes ? ` — ${a.notes}` : ""}` });
      }
    }
    let curSection = "";
    for (const q of rows) {
      const sec = q.section || "General";
      if (sec !== curSection) { curSection = sec; paras.push({ text: sec, style: "Heading1" }); }
      paras.push({ text: q.question, style: "Heading2" });
      paras.push({ text: q.answer || "(No answer provided.)" });
      if (Array.isArray(q.citations) && q.citations.length) {
        paras.push({ text: `Citations: ${(q.citations as any[]).map((c: any) => c.source).filter(Boolean).join("; ")}`, style: "Quote" });
      }
    }

    const baseName = `tender-${t.id}`;
    const sendAudit = async (fmt: string, bytes: number) => {
      await audit(t.id, "exported", `Exported tender as ${fmt}`, user?.id || null, { format: fmt, approvedOnly, bytes, questionCount: rows.length }, req);
    };

    if (format === "md") {
      const md: string[] = [];
      for (const p of paras) {
        if (p.style === "Title") md.push(`# ${p.text}`);
        else if (p.style === "Heading1") md.push(`\n## ${p.text}\n`);
        else if (p.style === "Heading2") md.push(`\n### ${p.text}\n`);
        else if (p.style === "Quote") md.push(`> ${p.text}`);
        else md.push(p.text);
        md.push("");
      }
      const body = md.join("\n");
      await sendAudit("md", Buffer.byteLength(body, "utf-8"));
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${baseName}.md"`);
      res.send(body);
      return;
    }

    if (format === "pdf") {
      const buf = await buildPdf(`RFI/RFQ — ${t.title}`, paras);
      await sendAudit("pdf", buf.length);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${baseName}.pdf"`);
      res.send(buf);
      return;
    }

    if (format === "docx") {
      const buf = await buildDocx(paras);
      await sendAudit("docx", buf.length);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="${baseName}.docx"`);
      res.send(buf);
      return;
    }

    // zip: bundle md + pdf + docx + raw questions JSON
    const archiver = (await import("archiver")).default;
    const { PassThrough } = await import("stream");
    const mdLines: string[] = [];
    for (const p of paras) {
      if (p.style === "Title") mdLines.push(`# ${p.text}`);
      else if (p.style === "Heading1") mdLines.push(`\n## ${p.text}\n`);
      else if (p.style === "Heading2") mdLines.push(`\n### ${p.text}\n`);
      else if (p.style === "Quote") mdLines.push(`> ${p.text}`);
      else mdLines.push(p.text);
      mdLines.push("");
    }
    const mdBuf = Buffer.from(mdLines.join("\n"), "utf-8");
    const [pdfBuf, docxBuf] = await Promise.all([
      buildPdf(`RFI/RFQ — ${t.title}`, paras),
      buildDocx(paras),
    ]);
    const jsonBuf = Buffer.from(JSON.stringify({ tender: t, approvals, questions: rows }, null, 2), "utf-8");

    const chunks: Buffer[] = [];
    const pass = new PassThrough();
    pass.on("data", (c: Buffer) => chunks.push(c));
    await new Promise<void>((resolve, reject) => {
      pass.on("end", () => resolve());
      pass.on("error", reject);
      const zip = archiver("zip", { zlib: { level: 9 } });
      zip.on("error", reject);
      zip.pipe(pass);
      zip.append(mdBuf, { name: `${baseName}.md` });
      zip.append(pdfBuf, { name: `${baseName}.pdf` });
      zip.append(docxBuf, { name: `${baseName}.docx` });
      zip.append(jsonBuf, { name: `${baseName}.json` });
      zip.finalize();
    });
    const out = Buffer.concat(chunks);
    await sendAudit("zip", out.length);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${baseName}.zip"`);
    res.send(out);
  } catch (e) { next(e); }
});

tendersRouter.post("/:id/questions/:qid/reuse", async (req, res, next) => {
  try {
    const user = actor(req);
    const body = z.object({ sourceQuestionId: z.string() }).parse(req.body);
    // Target must belong to this tender; source must be approved, from a
    // different tender (learning history contract), AND in the same
    // organization scope — reusing another org's approved answer would
    // leak their content across the tenant boundary.
    const targetTender = await loadScopedTender(req, req.params.id);
    if (!targetTender) { res.status(404).json({ error: "Question not found" }); return; }
    const target = await findScopedQuestion(req, req.params.id, req.params.qid);
    if (!target) { res.status(404).json({ error: "Question not found" }); return; }
    const [src] = await db.select().from(tenderQuestions).where(eq(tenderQuestions.id, body.sourceQuestionId));
    if (!src || !src.answer) { res.status(404).json({ error: "Source not found" }); return; }
    if (src.status !== "approved") { res.status(400).json({ error: "Source answer must be approved before it can be reused" }); return; }
    if (src.tenderId === req.params.id) { res.status(400).json({ error: "Source must come from a different tender" }); return; }
    const [srcTender] = await db.select().from(tenders).where(eq(tenders.id, src.tenderId));
    if (!srcTender || (srcTender.organizationId ?? null) !== (targetTender.organizationId ?? null)) {
      res.status(404).json({ error: "Source not found" }); return;
    }
    const updated = await updateReturning<{ id: string }>(
      tenderQuestions,
      target.id,
      { answer: src.answer, citations: src.citations as any, status: "needs_review", updatedAt: new Date() },
    );
    if (!updated) { res.status(404).json({ error: "Question not found" }); return; }
    await db.insert(tenderAnswerVersions).values({
      questionId: updated.id, answer: src.answer, citations: src.citations as any, source: "reused", authorUserId: user?.id || null,
    });
    await audit(req.params.id, "answer_edited", `Reused approved answer from prior tender`, user?.id || null, { questionId: updated.id, sourceQuestionId: src.id, sourceTenderId: src.tenderId }, req);
    res.json(updated);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

// ============================================================
// Task #304: Guidance, links, survey, customer-defaults
// ============================================================

// Read-only "what guidance is the AI seeing right now?" — used by the
// workspace "Guided by" badge and the Strategy panel preview.
tendersRouter.get("/:id/guidance", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const guidance = await resolveTenderGuidance(t);
    res.json({
      skill: guidance.skill
        ? {
            id: guidance.skill.id,
            name: guidance.skill.name,
            version: guidance.skill.version,
            kind: guidance.skill.kind,
            updatedAt: guidance.skill.updatedAt,
          }
        : null,
      preview: guidance.block.slice(0, 6000),
    });
  } catch (e) { next(e); }
});

// ---- Links (business cases / opportunities / brands / research) ----
// ---- Task #325: per-tender knowledge sources ----
// The effective list = every "Active (Feeding AI)" doc (included by default)
// plus any extra asset docs / URLs the tender opted into. Toggling an active
// doc off persists a deviation row; toggling it back removes the row.
tendersRouter.get("/:id/knowledge-sources", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const sources = await resolveTenderKnowledgeSources(t.id);
    const availableAssets = listAttachedAssetFiles()
      .filter((a) => a.extractable)
      .map((a) => ({ filename: a.filename, type: a.type }));
    res.json({ sources, availableAssets });
  } catch (e) { next(e); }
});

tendersRouter.post("/:id/knowledge-sources", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const body = z.object({
      kind: z.enum(["asset_doc", "url"]),
      ref: z.string().min(1).max(2000),
      label: z.string().max(300).optional().nullable(),
    }).parse(req.body);

    if (body.kind === "asset_doc") {
      const exists = listAttachedAssetFiles().some((a) => a.filename === body.ref && a.extractable);
      if (!exists) { res.status(400).json({ error: `No readable asset found named ${body.ref}` }); return; }
    } else if (body.kind === "url") {
      if (!/^https?:\/\//i.test(body.ref)) { res.status(400).json({ error: "URL must start with http(s)://" }); return; }
      // SSRF guard: refuse URLs that resolve to non-public addresses.
      const safe = await assertPublicUrl(body.ref);
      if (!safe) { res.status(400).json({ error: "URL must be a public http(s) address (port 80/443)" }); return; }
    }

    const existing = await safeFirst<TenderKnowledgeSource>(
      db.select().from(tenderKnowledgeSources).where(and(
        eq(tenderKnowledgeSources.tenderId, t.id),
        eq(tenderKnowledgeSources.kind, body.kind),
        eq(tenderKnowledgeSources.ref, body.ref),
      )),
    );
    if (existing) {
      const updated = await updateReturning<TenderKnowledgeSource>(tenderKnowledgeSources, existing.id, {
        included: true,
        label: body.label ?? existing.label,
        updatedAt: new Date(),
      });
      res.status(200).json(updated);
      return;
    }
    const row = await insertReturning<TenderKnowledgeSource>(tenderKnowledgeSources, {
      tenderId: t.id,
      kind: body.kind,
      ref: body.ref,
      label: body.label || body.ref,
      included: true,
      createdByUserId: user?.id || null,
    });
    await audit(t.id, "tender_updated", `Added knowledge source (${body.kind}): ${body.label || body.ref}`, user?.id || null, { kind: body.kind, ref: body.ref }, req);
    res.status(201).json(row);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

// Toggle a source on/off. For active docs (which have no row by default) this
// upserts a deviation row; turning an active doc back on deletes the row so it
// reverts to the implicit default. Asset/url rows just flip `included`.
tendersRouter.post("/:id/knowledge-sources/toggle", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const body = z.object({
      kind: z.enum(TENDER_KNOWLEDGE_SOURCE_KINDS),
      ref: z.string().min(1).max(2000),
      included: z.boolean(),
    }).parse(req.body);

    const existing = await safeFirst<TenderKnowledgeSource>(
      db.select().from(tenderKnowledgeSources).where(and(
        eq(tenderKnowledgeSources.tenderId, t.id),
        eq(tenderKnowledgeSources.kind, body.kind),
        eq(tenderKnowledgeSources.ref, body.ref),
      )),
    );

    if (body.kind === "active_doc") {
      // Default for active docs is included. A row exists only to record a
      // deselection. Re-including an active doc means deleting the row.
      if (body.included) {
        if (existing) await db.delete(tenderKnowledgeSources).where(eq(tenderKnowledgeSources.id, existing.id));
      } else if (existing) {
        await updateReturning<TenderKnowledgeSource>(tenderKnowledgeSources, existing.id, { included: false, updatedAt: new Date() });
      } else {
        await insertReturning<TenderKnowledgeSource>(tenderKnowledgeSources, {
          tenderId: t.id, kind: "active_doc", ref: body.ref, label: body.ref, included: false, createdByUserId: user?.id || null,
        });
      }
    } else {
      if (!existing) { res.status(404).json({ error: "Source not found" }); return; }
      await updateReturning<TenderKnowledgeSource>(tenderKnowledgeSources, existing.id, { included: body.included, updatedAt: new Date() });
    }

    const sources = await resolveTenderKnowledgeSources(t.id);
    res.json({ sources });
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

tendersRouter.delete("/:id/knowledge-sources/:srcId", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    await db.delete(tenderKnowledgeSources).where(and(
      eq(tenderKnowledgeSources.id, req.params.srcId),
      eq(tenderKnowledgeSources.tenderId, t.id),
    ));
    await audit(t.id, "tender_updated", "Removed knowledge source", user?.id || null, { srcId: req.params.srcId }, req);
    const sources = await resolveTenderKnowledgeSources(t.id);
    res.json({ sources });
  } catch (e) { next(e); }
});

tendersRouter.get("/:id/links", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const rows = await safeList(
      db.select().from(tenderLinks).where(eq(tenderLinks.tenderId, t.id)).orderBy(tenderLinks.createdAt),
    );
    res.json({ links: rows });
  } catch (e) { next(e); }
});

const linkBodySchema = z.object({
  kind: z.enum(TENDER_LINK_KINDS),
  refId: z.string().min(1).max(200),
  label: z.string().min(1).max(200).optional().nullable(),
  summary: z.string().max(4000).optional().nullable(),
});

// Task #304 follow-up: validate that the refId actually resolves to an
// existing entity for the kinds that have a backing table in this app
// (brands, market_research_articles). For business_case/opportunity we
// don't yet have a dedicated table, so we only enforce a UUID-shaped id
// and capture the admin-authored summary verbatim. When the linked
// entity has a canonical title/summary on file, we backfill those into
// the link so the AI guidance block carries citations the admin didn't
// have to re-type.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function resolveLinkEntity(kind: string, refId: string, parentOrgId: string | null): Promise<{ label?: string | null; summary?: string | null } | null> {
  try {
    if (kind === "brand") {
      const { brands } = await import("@shared/schema");
      const [b] = await db.select().from(brands).where(eq(brands.id, refId));
      if (!b) return null;
      const brandOrg = (b as any).organizationId ?? null;
      if (brandOrg && brandOrg !== parentOrgId) return null;
      return { label: (b as any).name, summary: (b as any).description ?? null };
    }
    if (kind === "market_research") {
      const { marketResearchArticles } = await import("@shared/schema");
      const [a] = await db.select().from(marketResearchArticles).where(eq(marketResearchArticles.id, refId));
      if (!a) return null;
      if ((a as any).status !== "published") return null;
      return { label: (a as any).title, summary: (a as any).snippet ?? null };
    }
    // business_case / opportunity: no table yet — accept UUID-shaped refIds.
    if (!UUID_RE.test(refId)) return null;
    return {};
  } catch (err) {
    console.error("[tenders] link entity lookup failed:", err);
    return null;
  }
}

tendersRouter.post("/:id/links", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const body = linkBodySchema.parse(req.body);
    const resolved = await resolveLinkEntity(body.kind, body.refId, t.organizationId ?? null);
    if (!resolved) {
      res.status(400).json({ error: `No ${body.kind} found for refId ${body.refId}` });
      return;
    }
    const row = await insertReturning<TenderLink>(tenderLinks, {
      tenderId: t.id,
      kind: body.kind,
      refId: body.refId,
      // Prefer admin-authored label/summary; fall back to the canonical
      // values pulled from the linked entity so citations are populated.
      label: body.label || resolved.label || null,
      summary: body.summary || resolved.summary || null,
      createdByUserId: user?.id || null,
    });
    await audit(t.id, "tender_updated", `Linked ${body.kind}: ${body.label || body.refId}`, user?.id || null, { linkId: row.id, kind: body.kind }, req);
    res.status(201).json(row);
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

tendersRouter.delete("/:id/links/:linkId", async (req, res, next) => {
  try {
    const user = actor(req);
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    await db.delete(tenderLinks).where(and(eq(tenderLinks.id, req.params.linkId), eq(tenderLinks.tenderId, t.id)));
    await audit(t.id, "tender_updated", "Removed link", user?.id || null, { linkId: req.params.linkId }, req);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---- Post-tender win/loss survey ----
tendersRouter.get("/:id/survey", async (req, res, next) => {
  try {
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    const [row] = await db.select().from(tenderSurveys).where(eq(tenderSurveys.tenderId, t.id));
    res.json({ survey: row ?? null });
  } catch (e) { next(e); }
});

const surveyBodySchema = z.object({
  outcome: z.enum(["won", "lost", "no_decision"]).optional().nullable(),
  winLossReason: z.string().max(2000).optional().nullable(),
  whatWorked: z.string().max(4000).optional().nullable(),
  whatDidnt: z.string().max(4000).optional().nullable(),
  evaluatorFeedback: z.string().max(4000).optional().nullable(),
  lessonsLearned: z.string().max(4000).optional().nullable(),
  scoreReceived: z.string().max(200).optional().nullable(),
  dealSizeReported: z.string().max(200).optional().nullable(),
  lostToCompetitor: z.string().max(200).optional().nullable(),
  attachments: z.array(z.object({
    name: z.string().max(255),
    url: z.string().max(2048),
    mimeType: z.string().max(120).optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
  })).max(20).optional().nullable(),
});

tendersRouter.put("/:id/survey", async (req, res, next) => {
  try {
    const user = actor(req);
    // Owner-only write — doctrine §10 loop is a leadership commitment, not
    // a per-PM edit. Reads are admin-visible above.
    if (getEffectiveRole(req) !== "owner") {
      res.status(403).json({ error: "Owner role required to record the win/loss survey" });
      return;
    }
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    // Lifecycle: the §10 retrospective only makes sense once a tender has
    // been submitted to the prospect. Block earlier writes.
    if (t.status !== "submitted") {
      res.status(409).json({ error: "Survey can only be recorded after the tender is submitted" });
      return;
    }
    const body = surveyBodySchema.parse(req.body);
    const now = new Date();
    // Upsert. We can't rely on neon-http RETURNING here, so check-then-update.
    const [existing] = await db.select().from(tenderSurveys).where(eq(tenderSurveys.tenderId, t.id));
    if (existing) {
      await db.update(tenderSurveys)
        .set({ ...body, completedAt: now, completedByUserId: user?.id || null, updatedAt: now })
        .where(eq(tenderSurveys.tenderId, t.id));
    } else {
      await db.insert(tenderSurveys).values({
        tenderId: t.id,
        ...body,
        completedAt: now,
        completedByUserId: user?.id || null,
      });
    }
    // Mirror the outcome onto the tender for list-view filtering parity.
    if (body.outcome) {
      await db.update(tenders).set({ outcome: body.outcome, updatedAt: now }).where(eq(tenders.id, t.id));
    }
    await audit(t.id, "tender_updated", "Recorded post-tender survey", user?.id || null, { outcome: body.outcome ?? null }, req);
    const [row] = await db.select().from(tenderSurveys).where(eq(tenderSurveys.tenderId, t.id));
    res.json({ survey: row });
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});

// Task #304 follow-up: survey supporting-document upload. Owner-only,
// gated on tender.status==='submitted'. Bytes are written through the
// same disk + media_blobs mirror that the rest of the platform uses so
// debrief decks and evaluator PDFs survive an ephemeral filesystem
// reset. The resulting attachment metadata is appended to
// tender_surveys.attachments.
tendersRouter.post("/:id/survey/attachments", upload.single("file"), async (req, res, next) => {
  try {
    if (getEffectiveRole(req) !== "owner") {
      res.status(403).json({ error: "Owner role required" });
      return;
    }
    const t = await loadScopedTender(req, req.params.id);
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    if (t.status !== "submitted") {
      res.status(409).json({ error: "Survey attachments only allowed after submission" });
      return;
    }
    const file = req.file;
    if (!file) { res.status(400).json({ error: "No file" }); return; }
    const user = actor(req);
    const buf = fs.readFileSync(file.path);
    const safeName = (file.originalname || "attachment").replace(/[\r\n"'\\/]/g, "_").slice(0, 200);
    let publicUrl: string | null = null;
    try {
      const { mediaAssets } = await import("@shared/schema");
      const { writeAssetFileAsync } = await import("./media-storage");
      const [asset] = await db.insert(mediaAssets).values({
        title: `Tender survey: ${t.customer}`,
        description: `Survey attachment for tender ${t.id}`,
        prompt: safeName,
        mediaType: "document",
        provider: "tender-survey",
        mimeType: file.mimetype,
        sizeBytes: buf.length,
        status: "ready",
        isPublished: false,
        createdByUserId: user?.id || null,
      }).returning();
      if (asset?.id) {
        const storageKey = await writeAssetFileAsync(asset.id, safeName, buf);
        await db.update(mediaAssets).set({ storageKey }).where(eq(mediaAssets.id, asset.id));
        publicUrl = `/api/media/${asset.id}/file`;
      }
    } catch (err) {
      console.error("[tenders] survey attachment mirror failed:", err);
    } finally {
      try { fs.unlinkSync(file.path); } catch {}
    }
    const [existing] = await db.select().from(tenderSurveys).where(eq(tenderSurveys.tenderId, t.id));
    const attachment = { name: safeName, url: publicUrl || "", mimeType: file.mimetype, sizeBytes: buf.length };
    const next_ = [...((existing?.attachments as any[]) || []), attachment].slice(0, 20);
    if (existing) {
      await db.update(tenderSurveys).set({ attachments: next_ as any, updatedAt: new Date() }).where(eq(tenderSurveys.tenderId, t.id));
    } else {
      await db.insert(tenderSurveys).values({ tenderId: t.id, attachments: next_ as any, completedByUserId: user?.id || null });
    }
    await audit(t.id, "tender_updated", `Added survey attachment "${safeName}"`, user?.id || null, { name: safeName, sizeBytes: buf.length }, req);
    res.status(201).json({ attachment, attachments: next_ });
  } catch (e) { next(e); }
});

// ---- Per-customer defaults (used to pre-fill new tenders) ----
tendersRouter.get("/customer-defaults/:customer", async (req, res, next) => {
  try {
    const orgScope = actorOrgScope(req);
    const customer = req.params.customer.trim();
    if (!customer) { res.json({ defaults: null }); return; }
    const orgClause = orgScope
      ? sql`${tenderCustomerDefaults.organizationId} = ${orgScope}`
      : sql`${tenderCustomerDefaults.organizationId} IS NULL`;
    const [row] = await db
      .select()
      .from(tenderCustomerDefaults)
      .where(and(sql`lower(${tenderCustomerDefaults.customer}) = lower(${customer})`, orgClause));
    res.json({ defaults: row ?? null });
  } catch (e) { next(e); }
});

const customerDefaultsBodySchema = z.object({
  tone: z.enum(TENDER_TONES).optional().nullable(),
  optimizationObjective: z.enum(TENDER_OPTIMIZATION_OBJECTIVES).optional().nullable(),
  differentiators: z.array(z.string().min(1).max(200)).max(20).optional().nullable(),
  preferredNarrative: z.string().max(4000).optional().nullable(),
});

tendersRouter.put("/customer-defaults/:customer", async (req, res, next) => {
  try {
    // Owner-only — customer defaults shape the doctrine baseline for every
    // future tender under that customer, so this is a leadership setting,
    // not a per-admin edit.
    if (getEffectiveRole(req) !== "owner") {
      res.status(403).json({ error: "Owner role required to edit customer defaults" });
      return;
    }
    const user = actor(req);
    const orgScope = actorOrgScope(req);
    const customer = req.params.customer.trim();
    if (!customer) { res.status(400).json({ error: "Customer required" }); return; }
    const body = customerDefaultsBodySchema.parse(req.body);
    const orgClause = orgScope
      ? sql`${tenderCustomerDefaults.organizationId} = ${orgScope}`
      : sql`${tenderCustomerDefaults.organizationId} IS NULL`;
    const [existing] = await db
      .select()
      .from(tenderCustomerDefaults)
      .where(and(sql`lower(${tenderCustomerDefaults.customer}) = lower(${customer})`, orgClause));
    const now = new Date();
    if (existing) {
      await db.update(tenderCustomerDefaults)
        .set({ ...body, updatedByUserId: user?.id || null, updatedAt: now })
        .where(eq(tenderCustomerDefaults.id, existing.id));
    } else {
      await db.insert(tenderCustomerDefaults).values({
        organizationId: orgScope,
        customer,
        ...body,
        updatedByUserId: user?.id || null,
      });
    }
    const [row] = await db
      .select()
      .from(tenderCustomerDefaults)
      .where(and(sql`lower(${tenderCustomerDefaults.customer}) = lower(${customer})`, orgClause));
    // §10 audit: record who edited the customer-level doctrine baseline.
    if (user) {
      await logUserActivity(
        user.id,
        "tender_customer_defaults_updated",
        "tender",
        `Updated RFI/RFQ defaults for customer "${customer}"`,
        req,
        "tender_customer_defaults",
        row?.id || null,
        { customer, fields: Object.keys(body) },
      );
    }
    res.json({ defaults: row });
  } catch (e) {
    if (e instanceof z.ZodError) { res.status(400).json({ error: "Invalid body", details: e.errors }); return; }
    next(e);
  }
});
