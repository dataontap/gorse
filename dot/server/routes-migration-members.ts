import { Router } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { requireOwner } from "./middleware/auth";
import { testerVerificationEvidenceBoundary } from "./migration/fulfillment-evidence";

/**
 * Read-only Owner projection of immutable cohort membership and independently
 * verified, canonical fulfillment/tester observations. Mount beneath
 * /api/admin/migration/projects/:projectId/members.
 *
 * A migration member's ingestion id or unverified identity JSON is never an
 * authority to query subscriber tables. Evidence is read only after a
 * canonical identity explicitly asserts verification, is brand-scoped, and
 * its subscription is independently confirmed as belonging to that user.
 */
export const migrationMembersRouter = Router({ mergeParams: true });
migrationMembersRouter.use(requireOwner);

const memberStages = [
  "unknown", "frozen", "eligible", "blocked", "identity_reconciled",
  "provisioning_pending", "provisioning_unknown", "provisioned",
  "verification_pending", "verified", "exception", "deferred",
] as const;

const querySchema = z.object({
  snapshotId: z.string().uuid().optional(),
  after: z.string().trim().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  stage: z.enum(memberStages).optional(),
}).strict();

type Identity = Record<string, unknown>;
type CanonicalLink = { userId: string; subscriptionId: number; brandId: string };
type MemberRow = {
  snapshot_id: string;
  snapshot_brand_id: string | null;
  snapshot_version: number;
  snapshot_created_at: Date | string;
  cohort_id: string;
  cohort_name: string;
  ingestion_record_id: string;
  source_identity: unknown;
  canonical_identity: unknown;
  target_identity: unknown;
  eligibility_state: string;
  eligibility_reasons: unknown;
  current_state: string | null;
  current_source_identity: unknown;
  current_canonical_identity: unknown;
  current_target_identity: unknown;
  exception_code: string | null;
  current_updated_at: Date | string | null;
  project_brand_id: string | null;
  environment: string;
};

function object(value: unknown): Identity {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Identity : {};
}

function stringAt(identity: Identity, key: string): string | null {
  const value = identity[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function positiveIntegerAt(identity: Identity, key: string): number | null {
  const value = identity[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function publicIdentity(identity: unknown, kind: "source" | "canonical" | "target") {
  const value = object(identity);
  const allowed = kind === "source"
    ? ["sourceKey", "sourceId", "accountId", "lineId"]
    : kind === "canonical"
      ? ["userId", "subscriptionId", "brandId", "accountId", "lineId"]
      : ["userId", "subscriptionId", "targetUserId", "targetSubscriptionId", "accountId", "lineId"];
  return Object.fromEntries(allowed.flatMap((key) => {
    const candidate = value[key];
    return typeof candidate === "string" || typeof candidate === "number" ? [[key, candidate]] : [];
  }));
}

/**
 * This is deliberately stricter than finding an id-shaped value in a
 * membership record. Frozen membership captures an observation; only a
 * canonical identity carrying an explicit verification marker may link a
 * read-only projection to operational records.
 */
function verifiedCanonicalLink(identityInput: unknown, projectBrandId: string | null, snapshotBrandId: string | null): CanonicalLink | null {
  const identity = object(identityInput);
  const explicitlyVerified = identity.verified === true || identity.verificationState === "verified";
  const userId = stringAt(identity, "userId");
  const subscriptionId = positiveIntegerAt(identity, "subscriptionId");
  const brandId = stringAt(identity, "brandId");
  if (!explicitlyVerified || !userId || !subscriptionId || !brandId) return null;
  // A null project/snapshot brand is not an implicit global scope.
  if (!projectBrandId || snapshotBrandId !== projectBrandId || brandId !== projectBrandId) return null;
  return { userId, subscriptionId, brandId };
}

function encodeCursor(row: Pick<MemberRow, "snapshot_id" | "ingestion_record_id">) {
  return Buffer.from(JSON.stringify({ snapshotId: row.snapshot_id, ingestionRecordId: row.ingestion_record_id })).toString("base64url");
}

function decodeCursor(cursor: string | undefined) {
  if (!cursor) return null;
  try {
    const parsed = z.object({
      snapshotId: z.string().uuid(),
      ingestionRecordId: z.string().uuid(),
    }).strict().parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    return parsed;
  } catch {
    throw new MemberEvidenceError("Member cursor is invalid", 400, "MEMBER_CURSOR_INVALID");
  }
}

function date(value: Date | string | null | undefined) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function ageSeconds(value: Date | string | null | undefined) {
  const observedAt = date(value);
  if (!observedAt) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(observedAt).getTime()) / 1_000));
}

function sameIdentity(left: unknown, right: unknown) {
  return JSON.stringify(publicIdentity(left, "canonical")) === JSON.stringify(publicIdentity(right, "canonical"));
}

class MemberEvidenceError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = "MemberEvidenceError";
  }
}

async function verifiedSubscriptionPairs(links: CanonicalLink[]) {
  if (!links.length) return new Set<string>();
  // This is the identity/ownership verification boundary. It precedes every
  // fulfillment and tester read and returns only exact user/subscription pairs
  // the canonical identity requested.
  const result = await sessionPool.query<{ subscription_id: number; user_id: string }>(
    `SELECT s.id AS subscription_id,s.user_id
       FROM user_subscriptions s
       JOIN jsonb_to_recordset($1::jsonb) AS requested(subscription_id integer,user_id varchar)
         ON requested.subscription_id=s.id AND requested.user_id=s.user_id`,
    [JSON.stringify(links.map((link) => ({ subscription_id: link.subscriptionId, user_id: link.userId })))],
  );
  return new Set(result.rows.map((row) => `${row.user_id}:${row.subscription_id}`));
}

async function existingEvidence(links: CanonicalLink[], environment: string) {
  const verified = await verifiedSubscriptionPairs(links);
  const scoped = links.filter((link) => verified.has(`${link.userId}:${link.subscriptionId}`));
  if (!scoped.length) {
    return {
      verified,
      fulfillmentByPair: new Map<string, any>(),
      operationsByOrder: new Map<string, any[]>(),
      testerByPair: new Map<string, any>(),
      casesByRun: new Map<string, any[]>(),
    };
  }
  const requested = JSON.stringify(scoped.map((link) => ({
    subscription_id: link.subscriptionId, user_id: link.userId,
  })));
  // Brand and environment are predicates here, rather than display-only
  // metadata. This keeps a valid subscription in another brand from becoming
  // evidence for this migration project.
  const fulfillment = await sessionPool.query<any>(
    `SELECT DISTINCT ON (f.subscription_id,f.user_id)
        f.id,f.subscription_id,f.user_id,f.status,f.updated_at,f.completed_at,
        f.acknowledged_at,f.remediation_code
       FROM service_fulfillment_orders f
       JOIN jsonb_to_recordset($1::jsonb) AS requested(subscription_id integer,user_id varchar)
         ON requested.subscription_id=f.subscription_id AND requested.user_id=f.user_id
      WHERE f.brand_id=$2 AND f.environment=$3
      ORDER BY f.subscription_id,f.user_id,f.created_at DESC`,
    [requested, scoped[0].brandId, environment],
  );
  const fulfillmentByPair = new Map(fulfillment.rows.map((row) => [`${row.user_id}:${row.subscription_id}`, row]));
  const orderIds = fulfillment.rows.map((row) => row.id);
  const operationResult = orderIds.length
    ? await sessionPool.query<any>(
      `SELECT fulfillment_order_id,target,status,failure_code,updated_at
         FROM service_fulfillment_operations
        WHERE fulfillment_order_id = ANY($1::varchar[])
        ORDER BY fulfillment_order_id,operation_key`,
      [orderIds],
    )
    : { rows: [] };
  const operationsByOrder = new Map<string, any[]>();
  for (const operation of operationResult.rows) {
    const values = operationsByOrder.get(operation.fulfillment_order_id) ?? [];
    values.push(operation);
    operationsByOrder.set(operation.fulfillment_order_id, values);
  }
  // Tester reports are read only through the already brand-scoped fulfillment
  // relation. Notes and free-text evidence are intentionally never projected.
  const runs = await sessionPool.query<any>(
    `SELECT DISTINCT ON (r.subscription_id,r.tester_id)
        r.id,r.subscription_id,r.tester_id,r.status,r.completed_at,r.updated_at
       FROM service_verification_runs r
       JOIN jsonb_to_recordset($1::jsonb) AS requested(subscription_id integer,user_id varchar)
         ON requested.subscription_id=r.subscription_id AND requested.user_id=r.tester_id
      WHERE EXISTS (
        SELECT 1 FROM service_fulfillment_orders f
         WHERE f.subscription_id=r.subscription_id AND f.user_id=r.tester_id
           AND f.brand_id=$2 AND f.environment=$3
      )
      ORDER BY r.subscription_id,r.tester_id,r.updated_at DESC`,
    [requested, scoped[0].brandId, environment],
  );
  const testerByPair = new Map(runs.rows.map((row) => [`${row.tester_id}:${row.subscription_id}`, row]));
  const runIds = runs.rows.map((row) => row.id);
  const cases = runIds.length
    ? await sessionPool.query<any>(
      `SELECT run_id,case_key,status,tested_at,updated_at
         FROM service_verification_case_results
        WHERE run_id = ANY($1::varchar[]) AND case_key IN ('voicemail','wifi_calling')
        ORDER BY run_id,case_key`,
      [runIds],
    )
    : { rows: [] };
  const casesByRun = new Map<string, any[]>();
  for (const result of cases.rows) {
    const values = casesByRun.get(result.run_id) ?? [];
    values.push(result);
    casesByRun.set(result.run_id, values);
  }
  return { verified, fulfillmentByPair, operationsByOrder, testerByPair, casesByRun };
}

function projectMember(row: MemberRow, evidence: Awaited<ReturnType<typeof existingEvidence>>) {
  const link = verifiedCanonicalLink(row.canonical_identity, row.project_brand_id, row.snapshot_brand_id);
  const pair = link ? `${link.userId}:${link.subscriptionId}` : null;
  const subscriptionVerified = Boolean(pair && evidence.verified.has(pair));
  const fulfillment = pair && subscriptionVerified ? evidence.fulfillmentByPair.get(pair) : null;
  const operations = fulfillment ? evidence.operationsByOrder.get(fulfillment.id) ?? [] : [];
  const tester = fulfillment && pair ? evidence.testerByPair.get(pair) : null;
  const testerCases = tester ? evidence.casesByRun.get(tester.id) ?? [] : [];
  const conflicts: Array<{ code: string; message: string }> = [];
  const exceptions: Array<{ code: string; source: string }> = [];
  if (!link) conflicts.push({ code: "CANONICAL_IDENTITY_UNVERIFIED", message: "Frozen membership does not contain a verified canonical user, subscription, and brand link." });
  else if (!subscriptionVerified) conflicts.push({ code: "CANONICAL_OWNERSHIP_UNVERIFIED", message: "The canonical subscription is not independently associated with the canonical user." });
  if (row.current_canonical_identity && !sameIdentity(row.canonical_identity, row.current_canonical_identity)) {
    conflicts.push({ code: "CANONICAL_IDENTITY_CHANGED", message: "Current member canonical identity differs from the immutable snapshot." });
  }
  if (row.current_state && JSON.stringify(publicIdentity(row.target_identity, "target")) !== JSON.stringify(publicIdentity(row.current_target_identity, "target"))) {
    conflicts.push({ code: "TARGET_IDENTITY_CHANGED", message: "Current target identity differs from the immutable snapshot." });
  }
  if (row.exception_code) exceptions.push({ code: row.exception_code, source: "migration_wave_member" });
  if (fulfillment?.remediation_code) exceptions.push({ code: fulfillment.remediation_code, source: "service_fulfillment_orders" });
  for (const operation of operations) {
    if (operation.failure_code) exceptions.push({ code: operation.failure_code, source: `service_fulfillment_operations:${operation.target}` });
  }
  if (testerCases.some((result) => ["failed", "blocked"].includes(result.status))) {
    exceptions.push({ code: "TESTER_REPORT_NONPASSING", source: "service_verification_case_results" });
  }
  const fulfillmentObservedAt = fulfillment?.updated_at ?? fulfillment?.completed_at ?? fulfillment?.acknowledged_at ?? null;
  const proofConfirmed = fulfillment?.status === "confirmed";
  return {
    memberCursor: encodeCursor(row),
    snapshot: {
      id: row.snapshot_id,
      version: row.snapshot_version,
      cohort: { id: row.cohort_id, name: row.cohort_name },
      createdAt: date(row.snapshot_created_at),
      eligibilityState: row.eligibility_state,
      eligibilityReasons: Array.isArray(row.eligibility_reasons) ? row.eligibility_reasons.filter((reason) => typeof reason === "string") : [],
      // Immutable identities are displayed separately from current state.
      identities: {
        source: publicIdentity(row.source_identity, "source"),
        canonical: publicIdentity(row.canonical_identity, "canonical"),
        target: publicIdentity(row.target_identity, "target"),
      },
    },
    current: {
      stage: row.current_state ?? "unknown",
      updatedAt: date(row.current_updated_at),
      identities: {
        source: publicIdentity(row.current_source_identity, "source"),
        canonical: publicIdentity(row.current_canonical_identity, "canonical"),
        target: publicIdentity(row.current_target_identity, "target"),
      },
    },
    provisioningProof: proofConfirmed ? {
      state: "confirmed",
      source: "service_fulfillment_orders",
      observedAt: date(fulfillmentObservedAt),
      ageSeconds: ageSeconds(fulfillmentObservedAt),
      operations: operations.map((operation) => ({
        target: operation.target,
        state: operation.status,
        observedAt: date(operation.updated_at),
      })),
    } : {
      // A local subscription, fulfillment acknowledgement, plan, or migration
      // member is not provisioning proof. Absence/non-confirmation stays unknown.
      state: "unknown",
      source: "service_fulfillment_orders",
      observedAt: date(fulfillmentObservedAt),
      ageSeconds: ageSeconds(fulfillmentObservedAt),
      reason: fulfillment ? "Existing fulfillment is not confirmed." : "No verified canonical fulfillment proof is available.",
    },
    testerEvidence: tester ? {
      state: "reported",
      source: testerVerificationEvidenceBoundary.source,
      certification: testerVerificationEvidenceBoundary.certification,
      reason: testerVerificationEvidenceBoundary.reason,
      run: {
        status: tester.status,
        completedAt: date(tester.completed_at),
        updatedAt: date(tester.updated_at),
        cases: testerCases.map((result) => ({
          caseKey: result.case_key,
          status: result.status,
          testedAt: date(result.tested_at),
          updatedAt: date(result.updated_at),
        })),
      },
    } : {
      state: "unknown",
      source: testerVerificationEvidenceBoundary.source,
      certification: testerVerificationEvidenceBoundary.certification,
      reason: "No tester report is linked through a verified canonical identity and brand-scoped fulfillment relation.",
    },
    reconciliation: {
      state: conflicts.length || exceptions.length ? "attention_required" : "no_conflict_observed",
      conflicts,
      exceptions,
    },
  };
}

migrationMembersRouter.get("/", async (req, res) => {
  try {
    const projectId = z.string().uuid().parse((req.params as { projectId?: string }).projectId);
    const input = querySchema.parse(req.query);
    const after = decodeCursor(input.after);
    const values: unknown[] = [projectId, input.snapshotId ?? null, input.stage ?? null, after?.snapshotId ?? null, after?.ingestionRecordId ?? null, input.limit + 1];
    const scopedFrom = `
      FROM migration_cohort_members cm
      JOIN migration_cohort_snapshots s ON s.id=cm.snapshot_id
      JOIN migration_cohorts c ON c.id=s.cohort_id AND c.project_id=$1
      JOIN migration_projects p ON p.id=c.project_id
      LEFT JOIN LATERAL (
        SELECT wm.state,wm.source_identity,wm.canonical_identity,wm.target_oxio_user_id,
               wm.exception_code,wm.updated_at
          FROM migration_wave_members wm
          JOIN migration_waves w ON w.id=wm.wave_id
         WHERE w.project_id=p.id AND w.snapshot_id=s.id
           AND wm.ingestion_record_id=cm.ingestion_record_id
         ORDER BY wm.updated_at DESC,wm.id DESC LIMIT 1
      ) current ON true
      WHERE p.id=$1
        AND ($2::varchar IS NULL OR s.id=$2)
        AND ($3::text IS NULL OR COALESCE(current.state,'unknown')=$3)`;
    const pageFrom = `${scopedFrom}
        AND ($4::varchar IS NULL OR (s.id,cm.ingestion_record_id) > ($4,$5))`;
    const [rows, count] = await Promise.all([
      sessionPool.query<MemberRow>(
        `SELECT s.id AS snapshot_id,s.brand_id AS snapshot_brand_id,s.version AS snapshot_version,
                s.created_at AS snapshot_created_at,c.id AS cohort_id,c.name AS cohort_name,
                cm.ingestion_record_id,cm.source_identity,cm.canonical_identity,cm.target_identity,
                cm.eligibility_state,cm.eligibility_reasons,
                current.state AS current_state,current.source_identity AS current_source_identity,
                current.canonical_identity AS current_canonical_identity,
                jsonb_build_object('targetUserId',current.target_oxio_user_id) AS current_target_identity,
                current.exception_code,current.updated_at AS current_updated_at,
                p.brand_id AS project_brand_id,p.environment
         ${pageFrom}
         ORDER BY s.id,cm.ingestion_record_id LIMIT $6`,
        values,
      ),
      sessionPool.query<{ total: string }>(
        `SELECT count(*)::text AS total ${scopedFrom}`,
        values.slice(0, 3),
      ),
    ]);
    const page = rows.rows.slice(0, input.limit);
    const links = page.map((row) => verifiedCanonicalLink(row.canonical_identity, row.project_brand_id, row.snapshot_brand_id)).filter((link): link is CanonicalLink => Boolean(link));
    const evidence = await existingEvidence(links, page[0]?.environment ?? "staging");
    res.json({
      data: page.map((row) => projectMember(row, evidence)),
      nextCursor: rows.rows.length > input.limit ? encodeCursor(page[page.length - 1]) : null,
      meta: {
        limit: input.limit,
        stage: input.stage ?? null,
        snapshotId: input.snapshotId ?? null,
        totalCount: Number(count.rows[0]?.total ?? 0),
        countAsOf: new Date().toISOString(),
        countAgeSeconds: 0,
        authority: "owner_read_only_verified_canonical_identity",
        writes: false,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: "Invalid migration member request", code: "MEMBER_REQUEST_INVALID" });
    if (error instanceof MemberEvidenceError) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error("[migration-members] projection failed: unexpected");
    return res.status(500).json({ error: "Migration member evidence is unavailable", code: "MEMBER_EVIDENCE_UNAVAILABLE" });
  }
});
