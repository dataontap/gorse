/**
 * Owner-only, read-only Task 858 cohort study route.
 *
 * Mount this router at /api/admin/migration.  It reads a deliberately bounded
 * sample of accepted synthetic ingestion rows and returns an in-memory study;
 * it never persists a report because migration_evidence_snapshots is reserved
 * for approval-gate evidence, not exploratory cohort analysis.
 */
import { Router } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { requireOwner } from "./middleware/auth";
import {
  COHORT_SELECTION_CONTEXT_VERSION,
  evaluateCohortStudy,
  type CohortStudyRecord,
} from "./migration/studies";

export const migrationStudiesRouter = Router();
migrationStudiesRouter.use(requireOwner);

const projectIdSchema = z.string().uuid();
const querySchema = z.object({
  // The limit is a display/sample bound, never a recommended cohort or pilot size.
  limit: z.coerce.number().int().min(1).max(250).default(100),
  maxAgeSeconds: z.coerce.number().int().positive().max(604800).optional(),
  nearRenewalWindowSeconds: z.coerce.number().int().nonnegative().max(31536000).optional(),
}).strict();

type RawRecord = {
  attributes: unknown;
  observed_at: Date | string | null;
  schema_mapping: unknown;
};

type MappedValue =
  | { status: "available"; value: unknown }
  | { status: "missing" | "unknown" | "unsupported" };
type StudyField<T> =
  | { status: "available"; value: T }
  | { status: "missing" | "unknown" | "unsupported" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Schema mapping is a source-side key reference only.  The route recognizes a
 * compact common shape (`{ canonicalField: "sourceField" }` or a mapping object
 * with sourceKey/sourceField/key); it never interprets arbitrary expressions.
 */
function mappedValue(attributesInput: unknown, mappingInput: unknown, canonical: string, aliases: string[]): MappedValue {
  const attributes = isObject(attributesInput) ? attributesInput : {};
  const mapping = isObject(mappingInput) ? mappingInput : {};
  const definition = mapping[canonical];
  if (isObject(definition) && (definition.status === "unsupported" || definition.availability === "unsupported")) {
    return { status: "unsupported" };
  }
  const sourceKey = typeof definition === "string"
    ? definition
    : isObject(definition)
      ? [definition.sourceKey, definition.sourceField, definition.key].find((candidate): candidate is string =>
        typeof candidate === "string" && candidate.trim().length > 0,
      )
      : undefined;
  const keys = sourceKey ? [sourceKey] : [canonical, ...aliases];
  const key = keys.find((candidate) => Object.prototype.hasOwnProperty.call(attributes, candidate));
  if (!key) return { status: "missing" };
  const value = attributes[key];
  if (value === "unknown" || value === "unavailable" || value === null || value === undefined || value === "") {
    return { status: value === "unknown" || value === "unavailable" ? "unknown" : "missing" };
  }
  return { status: "available", value };
}

function textField(value: MappedValue): StudyField<string> {
  if (value.status !== "available") return { status: value.status };
  return typeof value.value === "string" && value.value.trim()
    ? { status: "available" as const, value: value.value.trim().slice(0, 200) }
    : { status: "unknown" as const };
}

function enumField<T extends string>(value: MappedValue, allowed: readonly T[]): StudyField<T> {
  if (value.status !== "available") return { status: value.status };
  const normalized = typeof value.value === "string" ? value.value.trim().toLowerCase() : "";
  return (allowed as readonly string[]).includes(normalized)
    ? { status: "available" as const, value: normalized as T }
    : { status: "unknown" as const };
}

function renewalField(value: MappedValue): StudyField<string> {
  if (value.status !== "available") return { status: value.status };
  const date = new Date(String(value.value));
  return Number.isNaN(date.getTime())
    ? { status: "unknown" as const }
    : { status: "available" as const, value: date.toISOString() };
}

function exceptionField(value: MappedValue): StudyField<Array<{ code: string; state: "open" | "remediated" | "waived" }>> {
  if (value.status !== "available") return { status: value.status };
  if (!Array.isArray(value.value)) return { status: "unknown" as const };
  const parsed = value.value.map((item) => {
    if (!isObject(item) || typeof item.code !== "string" || !item.code.trim() ||
      !["open", "remediated", "waived"].includes(String(item.state))) return null;
    return { code: item.code.trim().slice(0, 100), state: item.state as "open" | "remediated" | "waived" };
  });
  return parsed.some((item) => !item)
    ? { status: "unknown" as const }
    : { status: "available" as const, value: parsed as Array<{ code: string; state: "open" | "remediated" | "waived" }> };
}

function studyRecord(row: RawRecord, index: number): CohortStudyRecord {
  const map = (canonical: string, aliases: string[] = []) => mappedValue(row.attributes, row.schema_mapping, canonical, aliases);
  return {
    // Never return source_key, account values, raw attributes, provenance, or
    // schema mapping. The study module only returns this opaque row ordinal.
    subjectReference: `synthetic-study-record-${index + 1}`,
    accountId: textField(map("canonicalAccountId", ["accountId"])),
    region: textField(map("region")),
    product: textField(map("product", ["productId", "planCode"])),
    accountType: textField(map("accountType")),
    billingType: enumField(map("billingType", ["billing"]), ["prepaid", "postpaid", "hybrid"] as const),
    accountStatus: enumField(map("accountStatus"), ["active", "suspended", "terminated", "inactive", "fraud_hold"] as const),
    renewal: renewalField(map("renewalAt", ["expiryAt"])),
    incident: enumField(map("incident", ["incidentStatus"]), ["none", "open", "resolved"] as const),
    quality: enumField(map("quality", ["qualityStatus"]), ["good", "degraded", "unknown_assessment"] as const),
    headroom: enumField(map("headroom", ["capacityHeadroom"]), ["sufficient", "constrained", "unknown_assessment"] as const),
    exceptions: exceptionField(map("exceptions")),
    riskLevel: enumField(map("riskLevel", ["risk"]), ["low", "medium", "high"]),
    eventTrigger: textField(map("eventTrigger", ["trigger"])),
    externalFlows: {
      pendingOrders: enumField(map("pendingOrders"), ["present", "absent"] as const),
      pendingPorts: enumField(map("pendingPorts"), ["present", "absent"] as const),
      inFlightChanges: enumField(map("inFlightChanges"), ["present", "absent"] as const),
    },
    observedAt: iso(row.observed_at),
  };
}

export async function collectMigrationStudiesReport(projectId: string, options: z.infer<typeof querySchema>) {
  const [projectResult, totalResult, recordsResult] = await Promise.all([
    sessionPool.query<{ id: string }>(`SELECT id FROM migration_projects WHERE id=$1`, [projectId]),
    sessionPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM migration_ingestion_records r
         JOIN migration_ingestion_jobs j ON j.id=r.ingestion_job_id
        WHERE r.project_id=$1
          AND r.state='accepted'
          AND j.checkpoint->>'synthetic'='true'`,
      [projectId],
    ),
    sessionPool.query<RawRecord>(
      `SELECT r.attributes,r.observed_at,j.schema_mapping
         FROM migration_ingestion_records r
         JOIN migration_ingestion_jobs j ON j.id=r.ingestion_job_id
        WHERE r.project_id=$1
          AND r.state='accepted'
          AND j.checkpoint->>'synthetic'='true'
        ORDER BY r.created_at,r.id
        LIMIT $2`,
      [projectId, options.limit],
    ),
  ]);
  if (!projectResult.rows[0]) {
    const error = new Error("Migration project not found") as Error & { status: number; code: string };
    error.status = 404;
    error.code = "PROJECT_NOT_FOUND";
    throw error;
  }

  const records = recordsResult.rows.map(studyRecord);
  const report = evaluateCohortStudy({
    contextVersion: COHORT_SELECTION_CONTEXT_VERSION,
    contextType: "cohort_selection",
    policy: {
      version: "task858-db-synthetic-study-options/v1",
      requiredDimensions: ["region", "product", "accountType", "billingType", "renewal", "incident", "quality", "headroom", "exceptions"],
      ...(options.maxAgeSeconds === undefined ? {} : { maxAgeSeconds: options.maxAgeSeconds }),
      ...(options.nearRenewalWindowSeconds === undefined ? {} : { nearRenewalWindowSeconds: options.nearRenewalWindowSeconds }),
      // No stored, approved whole-account rule is available in the current
      // schema. This is intentionally a line-boundary study, not a claim about
      // account joins or account-level migration eligibility.
      grouping: { boundary: "line", ruleVersion: null, approval: "unknown" },
    },
    records,
  });
  const acceptedSyntheticCount = Number(totalResult.rows[0]?.count ?? 0);
  return {
    projectId,
    report,
    sample: {
      source: "accepted_synthetic_ingestion_records",
      sourceRecordState: "accepted",
      syntheticMarker: "ingestion_job.checkpoint.synthetic=true",
      totalAcceptedSyntheticRecords: Number.isFinite(acceptedSyntheticCount) ? acceptedSyntheticCount : 0,
      returnedRecords: records.length,
      limit: options.limit,
      truncated: acceptedSyntheticCount > records.length,
      sourceApproval: "not_recorded",
      coverageStatement: "This is a bounded sample from accepted synthetic ingestion only. Accepted state is not Owner approval, source-contract certification, health evidence, or migration authorization.",
    },
    unavailableEvidence: {
      sourceHealth: "unknown",
      priorMigrationOutcomes: "unknown",
      providerRead: "not_queried",
      reason: "The ingestion schema and this endpoint do not contain certified health or prior-outcome evidence.",
    },
    persistence: {
      status: "not_persisted",
      reason: "No existing table is suitable: approval evidence snapshots must not be repurposed for exploratory cohort studies.",
    },
    authority: {
      ownerOnly: true,
      readOnly: true,
      canApprove: false,
      canDispatch: false,
      canMutate: false,
      liveWritesEnabled: false,
    },
  };
}

migrationStudiesRouter.get("/projects/:projectId/studies", async (req, res) => {
  try {
    const projectId = projectIdSchema.parse(req.params.projectId);
    const options = querySchema.parse(req.query);
    return res.json(await collectMigrationStudiesReport(projectId, options));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid migration study request", code: "MIGRATION_STUDY_INVALID" });
    }
    const status = (error as { status?: unknown }).status;
    if (status === 404) return res.status(404).json({ error: "Migration project not found", code: "PROJECT_NOT_FOUND" });
    // Raw source attributes and driver diagnostics are intentionally never logged.
    return res.status(503).json({ error: "Migration study is unavailable because the synthetic source sample could not be read.", code: "MIGRATION_STUDY_UNAVAILABLE" });
  }
});