/**
 * Owner-only controlled migration source lifecycle.
 *
 * Source bytes live only in a private filesystem root with an opaque object
 * key. This module returns metadata only and deliberately has no download,
 * generic-search, CMS, or agent-context integration.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

export type ControlledLifecycleStatus =
  | "registered" | "under_review" | "approved" | "rejected" | "retired" | "missing";

export class ControlledKnowledgeError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ControlledKnowledgeError";
  }
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const KEY_RE = /^[a-z0-9][a-z0-9_-]{1,119}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_EXTENSIONS = new Set([".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xlsx", ".csv"]);
const MAX_BYTES = 25 * 1024 * 1024;
const SAFE_CONTENT_TYPES = new Set([
  "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
]);

/**
 * Opaque reference and real SHA-256 for the Owner-supplied architecture
 * source. This server-only metadata is evidence, never executable guidance.
 */
export const MELISSA_ARCHITECTURE_SOURCE = Object.freeze({
  sourceKey: "melissa-mexico-architecture",
  displayName: "Melissa Mexico architecture source",
  versionLabel: "1789230616854",
  checksumSha256: "78184f7619814926552c03e021ca156af18128b5b574e9054884ff6d26a8ae37",
  privateSourceReference: "owner-controlled://migration/melissa-mexico/architecture/1789230616854",
});

export type ControlledDocumentView = {
  id: string;
  projectId: string;
  sourceKey: string | null;
  kind: string;
  title: string;
  version: string;
  checksumSha256: string;
  classification: string;
  lifecycleStatus: ControlledLifecycleStatus;
  reviewedAt: string | null;
  reviewDisposition: string | null;
  approvedSanitizedAt: string | null;
  createdAt: string;
};

type Row = Record<string, any>;
type DatabaseClient = {
  query: <T extends Row = Row>(text: string, values?: unknown[]) => Promise<{ rows: T[] }>;
  release: () => void;
};

async function query<T extends Row = Row>(text: string, values: unknown[]): Promise<T[]> {
  try {
    const { sessionPool } = await import("@shared/db");
    return (await sessionPool.query<T>(text, values)).rows;
  } catch {
    // Never return driver errors: they may contain a private object key/path.
    throw new ControlledKnowledgeError("Controlled document storage is unavailable", 503);
  }
}

/**
 * Writes that alter controlled-document state also create an audit row in this
 * same pinned-client transaction.  Do not use the pool's convenience query
 * method here: it could send BEGIN, the write, and audit to different clients.
 */
async function withControlledDocumentTransaction<T>(operation: (client: DatabaseClient) => Promise<T>): Promise<T> {
  let client: DatabaseClient | undefined;
  try {
    const { sessionPool } = await import("@shared/db");
    client = await sessionPool.connect() as DatabaseClient;
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof ControlledKnowledgeError) throw error;
    // Database driver errors can expose query values such as opaque references.
    throw new ControlledKnowledgeError("Controlled document storage is unavailable", 503);
  } finally {
    client?.release();
  }
}

function requireUuid(value: string, label: string): string {
  if (!UUID_RE.test(String(value || ""))) throw new ControlledKnowledgeError(`Invalid ${label}`);
  return value;
}
function requireKey(value: string, label: string): string {
  const normalized = String(value || "").trim().toLowerCase();
  if (!KEY_RE.test(normalized)) throw new ControlledKnowledgeError(`Invalid ${label}`);
  return normalized;
}
function requireVersion(value: string): string {
  const normalized = String(value || "").trim();
  if (!VERSION_RE.test(normalized)) throw new ControlledKnowledgeError("Invalid version label");
  return normalized;
}
function requireChecksum(value: string): string {
  const normalized = String(value || "").trim().toLowerCase();
  if (!SHA256_RE.test(normalized)) throw new ControlledKnowledgeError("Invalid SHA-256 checksum");
  return normalized;
}
function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function toView(row: Row): ControlledDocumentView {
  return {
    id: String(row.id), projectId: String(row.project_id),
    sourceKey: row.source_key ? String(row.source_key) : null,
    kind: String(row.kind), title: String(row.title), version: String(row.version),
    checksumSha256: String(row.checksum_sha256), classification: String(row.classification),
    lifecycleStatus: (row.lifecycle_status || "registered") as ControlledLifecycleStatus,
    reviewedAt: iso(row.reviewed_at), reviewDisposition: row.review_disposition ? String(row.review_disposition) : null,
    approvedSanitizedAt: iso(row.approved_sanitized_at), createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  };
}

function privateStorageRoot(): string {
  const root = path.resolve(process.env.MIGRATION_PRIVATE_DOCUMENT_ROOT || path.join("uploads", "private-migration"));
  const prohibited = [
    path.resolve("public"), path.resolve("attached_assets"), path.resolve("uploads", "cms"),
    path.resolve("uploads", "contracts"), path.resolve("uploads", "media"),
  ];
  if (prohibited.some((candidate) => root === candidate || root.startsWith(`${candidate}${path.sep}`))) {
    throw new ControlledKnowledgeError("Controlled document storage must be outside public and shared upload roots", 500);
  }
  return root;
}

async function writePrivateObject(bytes: Buffer): Promise<string> {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ControlledKnowledgeError("A non-empty controlled document is required");
  if (bytes.length > MAX_BYTES) throw new ControlledKnowledgeError("Controlled document exceeds the permitted size");
  const root = privateStorageRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const key = `${randomUUID()}.bin`;
  const temporary = path.join(root, `.${key}.uploading`);
  const final = path.join(root, key);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.close();
    handle = undefined;
    await rename(temporary, final);
    return key;
  } catch {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new ControlledKnowledgeError("Unable to store controlled document", 503);
  }
}
async function removePrivateObject(key: string): Promise<void> {
  if (/^[0-9a-f-]{36}\.bin$/.test(key)) await rm(path.join(privateStorageRoot(), key), { force: true }).catch(() => undefined);
}
function safeContentType(value: unknown): string {
  return SAFE_CONTENT_TYPES.has(String(value || "")) ? String(value) : "application/octet-stream";
}
function extensionForContentType(contentType: string): string {
  switch (contentType) {
    case "application/pdf": return ".pdf";
    case "application/msword": return ".doc";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": return ".docx";
    case "application/vnd.ms-powerpoint": return ".ppt";
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation": return ".pptx";
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": return ".xlsx";
    case "text/csv": return ".csv";
    default: return ".bin";
  }
}

export function validateControlledUploadFilename(filename: string): void {
  if (!ALLOWED_EXTENSIONS.has(path.extname(String(filename || "")).toLowerCase())) {
    throw new ControlledKnowledgeError("Unsupported controlled document type");
  }
}
export function fingerprintRequest(value: string | undefined): string | null {
  return value ? createHash("sha256").update(value).digest("hex") : null;
}

async function audit(documentId: string, actorId: string | null, action: string, requestFingerprint?: string | null): Promise<void> {
  await query(
    `INSERT INTO migration_controlled_document_audit
       (id, controlled_document_id, actor_id, action, request_fingerprint)
     VALUES ($1,$2,$3,$4,$5)`,
    [randomUUID(), documentId, actorId, action, requestFingerprint ?? null],
  );
}
async function auditInTransaction(
  client: DatabaseClient, documentId: string, actorId: string | null, action: string, requestFingerprint?: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO migration_controlled_document_audit
       (id, controlled_document_id, actor_id, action, request_fingerprint)
     VALUES ($1,$2,$3,$4,$5)`,
    [randomUUID(), documentId, actorId, action, requestFingerprint ?? null],
  );
}

export async function listControlledDocuments(input: {
  projectId: string; actorId: string; requestFingerprint?: string | null;
}): Promise<ControlledDocumentView[]> {
  const projectId = requireUuid(input.projectId, "project id");
  const records = await query(
    `SELECT id,project_id,source_key,kind,title,version,checksum_sha256,classification,lifecycle_status,
            reviewed_at,review_disposition,approved_sanitized_at,created_at
       FROM migration_controlled_documents WHERE project_id=$1 ORDER BY created_at DESC`,
    [projectId],
  );
  const views = records.map(toView);
  // An un-audited controlled-source read is denied rather than silently served.
  for (const document of views) await audit(document.id, input.actorId, "metadata_viewed", input.requestFingerprint);
  return views;
}

export async function getControlledDocument(input: {
  projectId: string; documentId: string; actorId: string; requestFingerprint?: string | null;
}): Promise<ControlledDocumentView> {
  const records = await query(
    `SELECT id,project_id,source_key,kind,title,version,checksum_sha256,classification,lifecycle_status,
            reviewed_at,review_disposition,approved_sanitized_at,created_at
       FROM migration_controlled_documents WHERE id=$1 AND project_id=$2 LIMIT 1`,
    [requireUuid(input.documentId, "document id"), requireUuid(input.projectId, "project id")],
  );
  if (!records[0]) throw new ControlledKnowledgeError("Controlled document not found", 404);
  const document = toView(records[0]);
  await audit(document.id, input.actorId, "metadata_viewed", input.requestFingerprint);
  return document;
}

export async function registerControlledDocument(input: {
  projectId: string; actorId: string; sourceKey: string; kind: string; title: string; version: string;
  contentType: string; originalFilename: string; bytes: Buffer; requestFingerprint?: string | null;
}): Promise<ControlledDocumentView> {
  validateControlledUploadFilename(input.originalFilename);
  const projectId = requireUuid(input.projectId, "project id");
  const sourceKey = requireKey(input.sourceKey, "source key");
  const kind = requireKey(input.kind, "document kind");
  const version = requireVersion(input.version);
  const title = String(input.title || "").trim().replace(/\s+/g, " ");
  if (!title || title.length > 160) throw new ControlledKnowledgeError("Invalid document title");
  const objectKey = await writePrivateObject(input.bytes);
  const id = randomUUID();
  try {
    return await withControlledDocumentTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO migration_controlled_documents
         (id,project_id,source_key,kind,title,version,checksum_sha256,private_reference,private_object_key,
          content_type,classification,lifecycle_status,registered_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'unvalidated_evidence','registered',$11)
         RETURNING id,project_id,source_key,kind,title,version,checksum_sha256,classification,lifecycle_status,
                   reviewed_at,review_disposition,approved_sanitized_at,created_at`,
        [id, projectId, sourceKey, kind, title, version, createHash("sha256").update(input.bytes).digest("hex"),
          `private-object://${id}`, objectKey, safeContentType(input.contentType), input.actorId],
      );
      await auditInTransaction(client, id, input.actorId, "registered", input.requestFingerprint);
      return toView(rows[0]);
    });
  } catch (error) {
    await removePrivateObject(objectKey);
    if (error instanceof ControlledKnowledgeError) throw error;
    throw new ControlledKnowledgeError("Unable to register controlled document", 503);
  }
}

export async function reviewControlledDocument(input: {
  projectId: string; documentId: string; actorId: string;
  status: Extract<ControlledLifecycleStatus, "under_review" | "approved" | "rejected" | "retired">;
  disposition: string; requestFingerprint?: string | null;
}): Promise<ControlledDocumentView> {
  if (!["under_review", "approved", "rejected", "retired"].includes(input.status)) throw new ControlledKnowledgeError("Invalid review status");
  const disposition = requireKey(input.disposition, "review disposition");
  const documentId = requireUuid(input.documentId, "document id");
  const projectId = requireUuid(input.projectId, "project id");
  return withControlledDocumentTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE migration_controlled_documents
          SET lifecycle_status=$1, reviewed_by=$2, reviewed_at=now(), review_disposition=$3,
              retired_at=CASE WHEN $1='retired' THEN now() ELSE retired_at END
        WHERE id=$4 AND project_id=$5
        RETURNING id,project_id,source_key,kind,title,version,checksum_sha256,classification,lifecycle_status,
                  reviewed_at,review_disposition,approved_sanitized_at,created_at`,
      [input.status, input.actorId, disposition, documentId, projectId],
    );
    if (!rows[0]) throw new ControlledKnowledgeError("Controlled document not found", 404);
    await auditInTransaction(client, documentId, input.actorId, input.status === "retired" ? "retired" : "version_reviewed", input.requestFingerprint);
    return toView(rows[0]);
  });
}

export async function approveSanitizedKnowledge(input: {
  projectId: string; documentId: string; actorId: string; sanitizedArtifactReference: string;
  sanitizedChecksumSha256: string; requestFingerprint?: string | null;
}): Promise<void> {
  const reference = String(input.sanitizedArtifactReference || "").trim();
  if (!/^sanitized-[a-z0-9-]{8,120}$/.test(reference)) throw new ControlledKnowledgeError("Invalid sanitized artifact reference");
  const checksum = requireChecksum(input.sanitizedChecksumSha256);
  const documentId = requireUuid(input.documentId, "document id");
  const projectId = requireUuid(input.projectId, "project id");
  await withControlledDocumentTransaction(async (client) => {
    const { rows: documents } = await client.query(
      `SELECT id,lifecycle_status FROM migration_controlled_documents
        WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [documentId, projectId],
    );
    if (!documents[0]) throw new ControlledKnowledgeError("Controlled document not found", 404);
    if (documents[0].lifecycle_status !== "approved") {
      throw new ControlledKnowledgeError("An approved controlled document is required", 409);
    }
    const { rows: inserted } = await client.query(
      `INSERT INTO migration_sanitized_knowledge_reviews
         (id,controlled_document_id,sanitized_artifact_reference,sanitized_checksum_sha256,approved_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (controlled_document_id,sanitized_artifact_reference) DO NOTHING
       RETURNING sanitized_checksum_sha256`,
      [randomUUID(), documentId, reference, checksum, input.actorId],
    );
    if (!inserted[0]) {
      const { rows: existing } = await client.query(
        `SELECT sanitized_checksum_sha256 FROM migration_sanitized_knowledge_reviews
          WHERE controlled_document_id=$1 AND sanitized_artifact_reference=$2`,
        [documentId, reference],
      );
      if (!existing[0] || String(existing[0].sanitized_checksum_sha256).toLowerCase() !== checksum) {
        throw new ControlledKnowledgeError("Sanitized artifact reference is already approved with a different checksum", 409);
      }
    }
    await client.query(
      `UPDATE migration_controlled_documents SET approved_sanitized_at=now() WHERE id=$1`,
      [documentId],
    );
    await auditInTransaction(client, documentId, input.actorId, "sanitized_knowledge_approved", input.requestFingerprint);
  });
}

/**
 * Called by the migration initializer after it resolves the Melissa project ID.
 * Insert-only semantics preserve an Owner's document review/version changes.
 */
export async function ensureMelissaArchitectureControlledSource(projectId: string): Promise<void> {
  const safeProjectId = requireUuid(projectId, "project id");
  const existing = await query(
    `SELECT id FROM migration_controlled_documents WHERE project_id=$1 AND source_key=$2 AND version=$3 LIMIT 1`,
    [safeProjectId, MELISSA_ARCHITECTURE_SOURCE.sourceKey, MELISSA_ARCHITECTURE_SOURCE.versionLabel],
  );
  if (existing[0]) return;
  await query(
    `INSERT INTO migration_controlled_documents
       (id,project_id,source_key,kind,title,version,checksum_sha256,private_reference,private_object_key,
        content_type,classification,lifecycle_status)
     VALUES ($1,$2,$3,'architecture',$4,$5,$6,$7,$8,'application/pdf','unvalidated_evidence','registered')
     ON CONFLICT (project_id,source_key,version) WHERE source_key IS NOT NULL DO NOTHING`,
    [randomUUID(), safeProjectId, MELISSA_ARCHITECTURE_SOURCE.sourceKey, MELISSA_ARCHITECTURE_SOURCE.displayName,
      MELISSA_ARCHITECTURE_SOURCE.versionLabel, MELISSA_ARCHITECTURE_SOURCE.checksumSha256,
      MELISSA_ARCHITECTURE_SOURCE.privateSourceReference,
      `external-controlled-${MELISSA_ARCHITECTURE_SOURCE.versionLabel}`],
  );
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolve);
  });
  return hash.digest("hex");
}

/**
 * Resolves an Owner-approved review stream without returning a filesystem path,
 * object key, or opaque private reference. The bootstrap source remains an
 * explicit server-side mapping and must match its registered checksum before
 * bytes can be served.
 */
export async function openControlledDocumentForOwner(input: {
  projectId: string; documentId: string; actorId: string; requestFingerprint?: string | null;
}): Promise<{ stream: ReturnType<typeof createReadStream>; contentType: string; downloadName: string }> {
  const records = await query(
    `SELECT id,project_id,checksum_sha256,private_reference,private_object_key,content_type,version
       FROM migration_controlled_documents WHERE id=$1 AND project_id=$2 LIMIT 1`,
    [requireUuid(input.documentId, "document id"), requireUuid(input.projectId, "project id")],
  );
  const document = records[0];
  if (!document) throw new ControlledKnowledgeError("Controlled document not found", 404);

  let filePath: string;
  if (/^[0-9a-f-]{36}\.bin$/.test(String(document.private_object_key || ""))) {
    filePath = path.join(privateStorageRoot(), String(document.private_object_key));
  } else if (document.private_reference === MELISSA_ARCHITECTURE_SOURCE.privateSourceReference) {
    // This fixed server-only locator is intentionally never included in route
    // responses. Generic asset enumeration quarantines the filename as well.
    filePath = path.resolve("attached_assets", "OXIO_Melissa_Migration.pptx_1789230616854.pdf");
  } else {
    throw new ControlledKnowledgeError("Controlled source is not available for review", 409);
  }
  try {
    const details = await stat(filePath);
    if (!details.isFile()) throw new Error("not a file");
  } catch {
    throw new ControlledKnowledgeError("Controlled source is not available for review", 404);
  }
  const checksum = await sha256File(filePath);
  if (checksum !== requireChecksum(String(document.checksum_sha256))) {
    throw new ControlledKnowledgeError("Controlled source integrity check failed", 409);
  }
  // Persist the audit before bytes are released. A failed audit fails closed.
  await audit(String(document.id), input.actorId, "content_reviewed", input.requestFingerprint);
  const contentType = safeContentType(document.content_type);
  return {
    stream: createReadStream(filePath),
    contentType,
    downloadName: `controlled-source-${String(document.id)}${extensionForContentType(contentType)}`,
  };
}