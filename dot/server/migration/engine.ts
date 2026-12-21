/**
 * Isolated migration control-plane repository.  No function in this module
 * calls a carrier, BOSS, OXIO, observability producer, or fulfillment writer.
 * Provider actions stay unavailable until separately certified adapters exist.
 */
import { createHash, randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  migrationEvidenceSnapshotSchema,
  migrationGatePolicySchema,
  canonicalMigrationJson,
  type MigrationEligibility,
  type MigrationEvidenceSnapshot,
  type MigrationGateOutcome,
  type MigrationGatePolicy,
} from "@shared/migration";
import { ensureMelissaArchitectureControlledSource, listControlledDocuments } from "../migration-knowledge";

export class MigrationError extends Error {
  constructor(message: string, readonly status = 409, readonly code = "MIGRATION_BLOCKED") {
    super(message);
    this.name = "MigrationError";
  }
}

const nowIso = () => new Date().toISOString();
const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function migrationWorkspaceEnabled() {
  return process.env.MIGRATION_WORKSPACE_ENABLED !== "false";
}

/** Production mutations are purposefully unavailable in this release. */
export function assertLiveWritesDisabled(mode: "dry_run" | "live") {
  if (mode === "live") {
    throw new MigrationError(
      "Live migration writes are disabled pending source-contract, adapter, fulfillment, and evidence certification",
      409,
      "LIVE_WRITES_DISABLED",
    );
  }
}

export function evaluateEvidenceGate(
  policyInput: MigrationGatePolicy,
  evidenceInput: MigrationEvidenceSnapshot | null,
  at = new Date(),
): { outcome: MigrationGateOutcome; reasons: string[] } {
  const policy = migrationGatePolicySchema.parse(policyInput);
  if (!evidenceInput) return { outcome: "unknown", reasons: ["Required evidence provider is unavailable"] };
  const evidence = migrationEvidenceSnapshotSchema.parse(evidenceInput);
  const metrics = new Map(evidence.metrics.map((metric) => [metric.metricId, metric]));
  const reasons: string[] = [];
  let unknown = false;
  let failed = false;
  if (policy.provider && evidence.provider !== policy.provider) {
    unknown = true; reasons.push("Evidence provider does not match the approved policy");
  }
  if (policy.scopeReference && evidence.scopeReference !== policy.scopeReference) {
    unknown = true; reasons.push("Evidence scope does not match the approved policy");
  }
  if (policy.baselineReference !== undefined && evidence.baselineReference !== policy.baselineReference) {
    unknown = true; reasons.push("Evidence baseline does not match the approved policy");
  }
  if (policy.evaluationWindow) {
    const observed = evidence.observedAt ? new Date(evidence.observedAt).getTime() : NaN;
    const start = new Date(policy.evaluationWindow.start).getTime();
    const end = new Date(policy.evaluationWindow.end).getTime();
    if (!Number.isFinite(observed) || observed < start || observed > end || start > end) {
      unknown = true; reasons.push("Evidence observation is outside the approved evaluation window");
    }
  }
  for (const requirement of policy.requiredMetrics) {
    const metric = metrics.get(requirement.metricId);
    if (!metric || metric.availability !== "available" || metric.completeness !== "complete" ||
      metric.value === null || !metric.measuredAt || metric.freshnessSeconds === null) {
      unknown = true;
      reasons.push(`${requirement.metricId}: missing, unavailable, incomplete, or unknown`);
      continue;
    }
    const age = Math.max(0, at.getTime() - new Date(metric.measuredAt).getTime()) / 1000;
    if (!Number.isFinite(age) || new Date(metric.measuredAt).getTime() > at.getTime() ||
      age > requirement.maxAgeSeconds || metric.freshnessSeconds > requirement.maxAgeSeconds) {
      unknown = true;
      reasons.push(`${requirement.metricId}: stale evidence`);
      continue;
    }
    if ((requirement.min !== undefined && metric.value < requirement.min) ||
      (requirement.max !== undefined && metric.value > requirement.max)) {
      failed = true;
      reasons.push(`${requirement.metricId}: outside approved threshold`);
    }
  }
  return { outcome: unknown ? "unknown" : failed ? "fail" : "pass", reasons };
}

/**
 * Deterministic cohort eligibility.  This is the constraint beneath any
 * selection explanation: AI can summarize this outcome but never alter it.
 */
export function determineEligibility(input: {
  attributes: unknown;
  observedAt: Date | string | null;
  recordState: string;
  requiredAttributes?: string[];
  maxAgeSeconds?: number;
  filters?: Array<{ attribute: string; type: "string" | "number" | "boolean" | "date"; operator: string; value?: unknown }>;
  provenance?: unknown;
  at?: Date;
}): MigrationEligibility {
  const attributes = asObject(input.attributes);
  const at = input.at ?? new Date();
  const parsedObserved = input.observedAt ? new Date(input.observedAt) : null;
  const observed = parsedObserved && !Number.isNaN(parsedObserved.getTime()) ? parsedObserved : null;
  const reasons: string[] = [];
  if (input.recordState !== "accepted") return { state: "blocked", reasons: ["Source record is quarantined"], observedAt: null };
  if (!observed) reasons.push("Observation time is unknown");
  else if (input.maxAgeSeconds && at.getTime() - observed.getTime() > input.maxAgeSeconds * 1000) reasons.push("Required attributes are stale");
  for (const key of input.requiredAttributes ?? []) {
    const value = attributes[key];
    if (value === null || value === undefined || value === "") reasons.push(`${key} is unknown`);
  }
  const accountStatus = typeof attributes.accountStatus === "string" ? attributes.accountStatus.toLowerCase() : "";
  if (!accountStatus) reasons.push("Account status is unknown");
  if (["suspended", "terminated", "fraud_hold"].includes(accountStatus)) {
    return { state: "blocked", reasons: ["Account status blocks migration"], observedAt: observed?.toISOString() ?? null };
  }
  // Unknown expiry deliberately does not become expired or eligible.
  const expiryText = typeof attributes.expiryAt === "string" ? attributes.expiryAt : null;
  const expiryDate = expiryText ? new Date(expiryText) : null;
  const expiryIsCalendarValid = !!expiryText && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(expiryText) &&
    !!expiryDate && !Number.isNaN(expiryDate.getTime()) && expiryDate.toISOString().slice(0, 10) === expiryText.slice(0, 10);
  if (attributes.expiryAt === null || attributes.expiryAt === undefined || attributes.expiryAt === "") {
    reasons.push("Expiry/validity is unknown");
  } else if (!expiryIsCalendarValid) {
    reasons.push("Expiry/validity is invalid");
  } else if (expiryDate!.getTime() <= at.getTime()) {
    return { state: "blocked", reasons: ["Service is expired; no activation is implied"], observedAt: observed?.toISOString() ?? null };
  }
  for (const filter of input.filters ?? []) {
    if (/^(?:osVersion|deviceOS|deviceVersion|verifiedDevice)/i.test(filter.attribute) &&
      asObject(input.provenance).deviceVerified !== true) {
      reasons.push(`${filter.attribute} has no verified device provenance`);
      continue;
    }
    const value = attributes[filter.attribute];
    if (value === null || value === undefined || value === "") {
      reasons.push(`${filter.attribute} is unknown`);
      continue;
    }
    if (filter.operator === "exists") continue;
    const targets = Array.isArray(filter.value) ? filter.value : [filter.value];
    let comparable: string | number | boolean | null = null;
    if (filter.type === "number") comparable = typeof value === "number" && Number.isFinite(value) ? value : null;
    else if (filter.type === "boolean") comparable = typeof value === "boolean" ? value : null;
    else if (filter.type === "date") {
      const parsed = typeof value === "string" ? new Date(value) : null;
      comparable = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === String(value).slice(0, 10) ? parsed.getTime() : null;
    } else comparable = typeof value === "string" ? value : null;
    if (comparable === null) { reasons.push(`${filter.attribute} is invalid`); continue; }
    const typedTargets = filter.type === "date" ? targets.map((target) => new Date(String(target)).getTime()) : targets;
    if (typedTargets.some((target) => target === undefined || (typeof target === "number" && Number.isNaN(target)))) {
      return { state: "blocked", reasons: ["Cohort filter configuration is invalid"], observedAt: observed?.toISOString() ?? null };
    }
    const target = typedTargets[0] as string | number | boolean;
    const matches = typedTargets.some((candidate) => comparable === candidate);
    const blocked = filter.operator === "equals" || filter.operator === "eq" ? !matches
      : filter.operator === "not_equals" || filter.operator === "neq" ? matches
        : filter.operator === "in" ? !matches
          : filter.operator === "not_in" || filter.operator === "nin" ? matches
            : filter.operator === "greater_than" || filter.operator === "gt" ? !(typeof comparable === "number" && comparable > Number(target))
              : filter.operator === "greater_than_or_equal" || filter.operator === "gte" ? !(typeof comparable === "number" && comparable >= Number(target))
                : filter.operator === "less_than" || filter.operator === "lt" ? !(typeof comparable === "number" && comparable < Number(target))
                  : filter.operator === "less_than_or_equal" || filter.operator === "lte" ? !(typeof comparable === "number" && comparable <= Number(target))
                    : filter.operator === "exists" ? false : true;
    if (blocked) return { state: "blocked", reasons: [`${filter.attribute} does not satisfy cohort filter`], observedAt: observed?.toISOString() ?? null };
  }
  return reasons.length
    ? { state: "unknown", reasons, observedAt: observed?.toISOString() ?? null }
    : { state: "eligible", reasons: [], observedAt: observed?.toISOString() ?? null };
}

async function audit(projectId: string, actorId: string | null, eventType: string, details: unknown, queryable: Pick<typeof sessionPool, "query"> = sessionPool) {
  await queryable.query(
    `INSERT INTO migration_audit_events (id, project_id, actor_id, event_type, details)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [randomUUID(), projectId, actorId, eventType, JSON.stringify(details ?? {})],
  );
}

const initialProjects = [
  {
    key: "task-858-legacy-brandvno-boss-kv",
    order: 1,
    name: "Legacy BrandVNO → BOSS + KV",
    source: { system: "Legacy BrandVNO", status: "vendor_unverified", population: "unconfigured" },
    target: { system: "BOSS/Kloudville", status: "disconnected", adapter: "unavailable" },
  },
  {
    key: "task-858-melissa-mexico-boss-kv",
    order: 2,
    name: "Melissa Mexico → BOSS + KV",
    source: { system: "Melissa Mexico", status: "vendor_unverified", population: "unconfigured" },
    target: { system: "BOSS/Kloudville", status: "disconnected", adapter: "unavailable" },
  },
] as const;

/** Insert-only seed: it never updates Owner-edited projects or documents. */
export async function ensureMigrationInitialProjects() {
  if (!migrationWorkspaceEnabled()) return { enabled: false, inserted: 0 };
  let inserted = 0;
  for (const seed of initialProjects) {
    const result = await sessionPool.query(
      `INSERT INTO migration_projects
       (id,seed_key,display_order,name,source_contract,target_contract,membership_policy,stages,environment,live_writes_enabled)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,'{"cohortsConfigured":false}'::jsonb,
               '["profiling","simulation","staging","canary","wave"]'::jsonb,'staging',false)
       ON CONFLICT (seed_key) DO NOTHING RETURNING id`,
      [randomUUID(), seed.key, seed.order, seed.name, JSON.stringify(seed.source), JSON.stringify(seed.target)],
    );
    if (result.rowCount) inserted++;
    await sessionPool.query(
      `INSERT INTO migration_sources(id,project_id,name,source_type,contract_status,identity_joinability,metadata)
       SELECT $1,p.id,$2,'architecture_or_operational_source','vendor_unverified','unresolved',$3::jsonb
       FROM migration_projects p
       WHERE p.seed_key=$4 AND NOT EXISTS (
         SELECT 1 FROM migration_sources s WHERE s.project_id=p.id AND s.name=$2
       )`,
      [randomUUID(), seed.name.replace(" → BOSS + KV", " source inventory"),
        JSON.stringify({
          dependencyRegister: ["connectivity/IAM", "extraction mechanism", "identity joinability", "account boundaries", "vendor-supported recovery"],
          openDecisionRegister: ["population sizing", "cohort definition", "routing sequencing", "target adapter certification"],
          sourceContractStatus: seed.source.status,
        }), seed.key],
    );
  }
  const melissa = await sessionPool.query<{ id: string }>(
    `SELECT id FROM migration_projects WHERE seed_key = $1`, [initialProjects[1].key],
  );
  const projectId = melissa.rows[0]?.id;
  if (projectId) await ensureMelissaArchitectureControlledSource(projectId);
  return { enabled: true, inserted };
}

export async function listProjects() {
  const { rows } = await sessionPool.query(
    `SELECT p.id,p.seed_key,p.display_order,p.name,p.status,p.source_contract,p.target_contract,p.membership_policy,
       p.stages,p.brand_id,p.environment,p.live_writes_enabled,p.created_at,p.updated_at,
       count(c.id)::int AS cohort_count
     FROM migration_projects p LEFT JOIN migration_cohorts c ON c.project_id=p.id
     GROUP BY p.id ORDER BY p.display_order NULLS LAST,p.created_at`,
  );
  return rows.map((row) => ({
    id: row.id, seedKey: row.seed_key, displayOrder: row.display_order, name: row.name, status: row.status,
    sourceContract: row.source_contract, targetContract: row.target_contract,
    membershipPolicy: row.membership_policy, stages: row.stages, brandId: row.brand_id,
    environment: row.environment, liveWritesEnabled: false, cohortCount: row.cohort_count,
    cohortsConfigured: Number(row.cohort_count) > 0, createdAt: row.created_at, updatedAt: row.updated_at,
  }));
}

export async function getProject(projectId: string, actorId?: string) {
  const project = await sessionPool.query(`SELECT * FROM migration_projects WHERE id=$1`, [projectId]);
  if (!project.rows[0]) throw new MigrationError("Migration project not found", 404, "PROJECT_NOT_FOUND");
  const [sources, cohorts, waves, approvals, snapshots] = await Promise.all([
    sessionPool.query(`SELECT id,name,source_type,contract_status,identity_joinability,metadata,created_at,updated_at FROM migration_sources WHERE project_id=$1 ORDER BY created_at`, [projectId]),
    sessionPool.query(
      `SELECT c.id,c.name,c.status,c.rules,c.grouping_policy,c.created_at,c.updated_at,
              ss.source_watermark AS simulation_source_watermark,
              ss.eligible_count AS simulation_eligible_count,
              ss.blocked_count AS simulation_blocked_count,
              ss.unknown_count AS simulation_unknown_count,
              ss.total_count AS simulation_total_count,
              ss.calculated_at AS simulation_calculated_at
         FROM migration_cohorts c
         LEFT JOIN migration_simulation_cohort_summaries ss ON ss.cohort_id=c.id
        WHERE c.project_id=$1
        ORDER BY c.created_at`,
      [projectId],
    ),
    sessionPool.query(`SELECT id,snapshot_id,mode,state,controls,paused_reason,created_at,updated_at FROM migration_waves WHERE project_id=$1 ORDER BY created_at DESC`, [projectId]),
    sessionPool.query(`SELECT id,snapshot_id,decision,policy_version,evidence_snapshot_ids,expires_at,decided_by,created_at FROM migration_approvals WHERE project_id=$1 ORDER BY created_at DESC`, [projectId]),
    sessionPool.query(
      `SELECT s.id,s.cohort_id,s.version,s.policy_version,s.member_count,s.source_watermark
       FROM migration_cohort_snapshots s
       JOIN migration_cohorts c ON c.id=s.cohort_id
       WHERE c.project_id=$1
       ORDER BY s.created_at DESC
       LIMIT 200`,
      [projectId],
    ),
  ]);
  // Controlled-document metadata reads are individually audit-logged through
  // the dedicated lifecycle module. Internal write return values never expose
  // document metadata as an unaudited side effect.
  const documents = actorId ? await listControlledDocuments({ projectId, actorId }) : [];
  const p = project.rows[0];
  return {
    id: p.id, seedKey: p.seed_key, displayOrder: p.display_order, name: p.name, status: p.status,
    sourceContract: p.source_contract, targetContract: p.target_contract, membershipPolicy: p.membership_policy,
    stages: p.stages, brandId: p.brand_id, environment: p.environment, liveWritesEnabled: false,
    cohortsConfigured: cohorts.rows.length > 0, sources: sources.rows, cohorts: cohorts.rows,
    waves: waves.rows, approvals: approvals.rows,
    snapshots: snapshots.rows.map((snapshot) => ({
      id: snapshot.id, cohortId: snapshot.cohort_id, version: snapshot.version,
      policyVersion: snapshot.policy_version, memberCount: snapshot.member_count,
      sourceWatermark: snapshot.source_watermark,
    })),
    controlledDocuments: documents.map((document) => ({
      id: document.id, kind: document.kind, title: document.title, version: document.version,
      checksum: document.checksumSha256, classification: document.classification,
      approvedSanitizedAt: document.approvedSanitizedAt, createdAt: document.createdAt,
    })),
  };
}

export async function assertProject(projectId: string) {
  const found = await sessionPool.query(`SELECT id FROM migration_projects WHERE id=$1`, [projectId]);
  if (!found.rows[0]) throw new MigrationError("Migration project not found", 404, "PROJECT_NOT_FOUND");
}

/**
 * Ordinary cohorts, approvals and dry-run waves are deliberately unavailable
 * while a project has a dedicated synthetic scenario run.  Scenario waves and
 * progress live in migration_simulation_* tables and must never manufacture an
 * operational approval, frozen snapshot, or worker dispatch.
 *
 * Call this inside the caller's transaction before creating an immutable
 * artifact.  The state-row lock serializes it with simulation reset/bridge
 * fencing, so a request cannot slip between a check and its write.
 */
async function assertNoDedicatedSimulationRun(projectId: string, query: Pick<typeof sessionPool, "query"> = sessionPool) {
  const state = await query.query<{ execution_mode: string; active_run_id: string | null }>(
    `SELECT execution_mode,active_run_id
       FROM migration_simulation_project_state
      WHERE project_id=$1
      FOR UPDATE`,
    [projectId],
  );
  if (state.rows[0]?.execution_mode === "simulation" && state.rows[0]?.active_run_id) {
    throw new MigrationError(
      "Dedicated synthetic scenario data cannot be frozen, approved, or dispatched through the real migration workflow",
      409,
      "DEDICATED_SIMULATION_OPERATION_BLOCKED",
    );
  }
}

export async function createProject(input: {
  name: string; sourceContract: unknown; targetContract: unknown; membershipPolicy?: unknown;
  stages?: unknown; brandId?: string | null; environment: "staging" | "production"; actorId: string;
}) {
  const id = randomUUID();
  await sessionPool.query(
    `INSERT INTO migration_projects(id,name,source_contract,target_contract,membership_policy,stages,brand_id,environment,created_by)
     VALUES($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9)`,
    [id, input.name, JSON.stringify(input.sourceContract), JSON.stringify(input.targetContract),
      JSON.stringify(input.membershipPolicy ?? { cohortsConfigured: false }), JSON.stringify(input.stages ?? []),
      input.brandId ?? null, input.environment, input.actorId],
  );
  await audit(id, input.actorId, "project_created", { mode: "planning_only", environment: input.environment });
  return getProject(id);
}

export async function updateProject(projectId: string, actorId: string, input: {
  name?: string; sourceContract?: unknown; targetContract?: unknown; membershipPolicy?: unknown;
  stages?: unknown; status?: "draft" | "paused" | "archived"; brandId?: string | null; environment?: "staging" | "production";
}) {
  await assertProject(projectId);
  const entries: Array<[string, unknown]> = [];
  if (input.name !== undefined) entries.push(["name", input.name]);
  if (input.sourceContract !== undefined) entries.push(["source_contract", JSON.stringify(input.sourceContract)]);
  if (input.targetContract !== undefined) entries.push(["target_contract", JSON.stringify(input.targetContract)]);
  if (input.membershipPolicy !== undefined) entries.push(["membership_policy", JSON.stringify(input.membershipPolicy)]);
  if (input.stages !== undefined) entries.push(["stages", JSON.stringify(input.stages)]);
  if (input.status !== undefined) entries.push(["status", input.status]);
  if (input.brandId !== undefined) entries.push(["brand_id", input.brandId]);
  if (input.environment !== undefined) entries.push(["environment", input.environment]);
  if (!entries.length) throw new MigrationError("No project fields were supplied", 400, "NO_PROJECT_CHANGES");
  const columns = entries.map(([column], index) =>
    `${column}=${column.endsWith("_contract") || column === "membership_policy" || column === "stages" ? `$${index + 1}::jsonb` : `$${index + 1}`}`);
  await sessionPool.query(
    `UPDATE migration_projects SET ${columns.join(",")},updated_at=now() WHERE id=$${entries.length + 1}`,
    [...entries.map(([, value]) => value), projectId],
  );
  await audit(projectId, actorId, "project_updated", { fields: entries.map(([key]) => key), liveWritesEnabled: false });
  return getProject(projectId);
}

export async function listAdapters() {
  const result = await sessionPool.query(
    `SELECT id,name,direction,contract_version,availability,contract_status,contract,created_at,updated_at
     FROM migration_adapters ORDER BY name,contract_version`,
  );
  return result.rows.map((row) => ({
    id: row.id, name: row.name, direction: row.direction, contractVersion: row.contract_version,
    availability: row.availability, contractStatus: row.contract_status, contract: row.contract,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
}

export async function upsertAdapter(actorId: string, input: {
  name: string; direction: "source" | "target" | "evidence"; contractVersion: string;
  availability: "available" | "disconnected" | "unavailable" | "blocked"; contractStatus: string; contract: unknown;
}) {
  // "available" is descriptive for a read adapter only. It never turns on
  // production writes; BOSS/Kloudville live migration remains unavailable.
  const id = randomUUID();
  const result = await sessionPool.query(
    `INSERT INTO migration_adapters(id,name,direction,contract_version,availability,contract_status,contract,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
     ON CONFLICT(name,contract_version) DO UPDATE SET direction=EXCLUDED.direction,availability=EXCLUDED.availability,
       contract_status=EXCLUDED.contract_status,contract=EXCLUDED.contract,updated_at=now()
     RETURNING id`,
    [id, input.name, input.direction, input.contractVersion, input.availability, input.contractStatus, JSON.stringify(input.contract), actorId],
  );
  return { id: result.rows[0]?.id ?? id, liveWritesEnabled: false };
}

export async function createSource(projectId: string, actorId: string, input: {
  name: string; sourceType: string; contractStatus: string; identityJoinability?: string; metadata?: unknown;
}) {
  await assertProject(projectId);
  const id = randomUUID();
  await sessionPool.query(
    `INSERT INTO migration_sources(id,project_id,name,source_type,contract_status,identity_joinability,metadata,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
    [id, projectId, input.name, input.sourceType, input.contractStatus, input.identityJoinability ?? "unresolved",
      JSON.stringify(input.metadata ?? {}), actorId],
  );
  await audit(projectId, actorId, "source_registered", { sourceId: id, contractStatus: input.contractStatus });
  return { id };
}

export async function createCohort(projectId: string, actorId: string, input: {
  name: string; rules?: unknown; groupingPolicy?: unknown;
}) {
  await assertProject(projectId);
  const id = randomUUID();
  await sessionPool.query(
    `INSERT INTO migration_cohorts(id,project_id,name,rules,grouping_policy,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
    [id, projectId, input.name, JSON.stringify(input.rules ?? {}), JSON.stringify(input.groupingPolicy ?? {}), actorId],
  );
  await audit(projectId, actorId, "cohort_created", { cohortId: id });
  return { id, status: "draft" };
}

function eligibilitySql(rules: Record<string, unknown>, grouping: Record<string, unknown>, alias: string, firstParameter: number) {
  const required = Array.isArray(rules.requiredAttributes)
    ? rules.requiredAttributes.filter((x): x is string => typeof x === "string") : [];
  const params: unknown[] = [];
  const unknown: string[] = [
    `${alias}.observed_at IS NULL`,
    `${alias}.observed_at > now()`,
    `COALESCE(${alias}.attributes->>'expiryAt','') = ''`,
    `COALESCE(${alias}.attributes->>'accountStatus','') = ''`,
    `jsonb_typeof(${alias}.attributes->'expiryAt') <> 'string'`,
    `jsonb_typeof(${alias}.attributes->'accountStatus') <> 'string'`,
    `(COALESCE(${alias}.attributes->>'expiryAt','') <> '' AND migration_safe_timestamptz(${alias}.attributes->>'expiryAt') IS NULL)`,
  ];
  if (grouping.wholeAccountRequired === true) unknown.push(`COALESCE(${alias}.attributes->>'accountId','') = ''`);
  const maxAge = typeof rules.maxAgeSeconds === "number" ? rules.maxAgeSeconds : null;
  if (maxAge !== null) {
    params.push(maxAge);
    unknown.push(`${alias}.observed_at < now() - ($${firstParameter + params.length - 1}::text || ' seconds')::interval`);
  }
  for (const attribute of required) {
    params.push(attribute);
    unknown.push(`COALESCE(${alias}.attributes ->> $${firstParameter + params.length - 1}, '') = ''`);
  }
  const exclusions = Array.isArray(rules.exclusions)
    ? rules.exclusions.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  const excluded = exclusions.map((sourceKey) => {
    params.push(sourceKey);
    return `${alias}.source_key = $${firstParameter + params.length - 1}`;
  });
  // These dimensions are factual source attributes.  Scenario progress remains
  // a synthetic planning label and does not change eligibility on its own.
  const allowedFilterAttributes = new Set([
    "brandId", "geography", "productId", "accountId", "userId", "lineId", "expiryAt", "osVersion",
    "segment", "lifecycle", "lineType", "secondaryLineType", "hasSecondaryLine", "simType", "deviceType", "scenarioProgress", "accountStatus",
  ]);
  const filters = Array.isArray(rules.filters) ? rules.filters.filter((filter): filter is Record<string, unknown> =>
    !!filter && typeof filter === "object" && !Array.isArray(filter) &&
    typeof filter.attribute === "string" && allowedFilterAttributes.has(filter.attribute) &&
    typeof filter.type === "string" && typeof filter.operator === "string",
  ) : [];
  const filterBlocked: string[] = [];
  for (const filter of filters) {
    const attribute = filter.attribute as string;
    if (/^(?:osVersion|deviceOS|deviceVersion|verifiedDevice)/i.test(attribute)) {
      unknown.push(`COALESCE(${alias}.provenance->>'deviceVerified','false') <> 'true'`);
    }
    const type = filter.type as string;
    const declaredOperator = filter.operator as string;
    const operator = ({
      equals: "eq", not_equals: "neq", in: "in", not_in: "nin",
      greater_than: "gt", greater_than_or_equal: "gte",
      less_than: "lt", less_than_or_equal: "lte", exists: "exists",
    } as Record<string, string>)[declaredOperator] ?? declaredOperator;
    params.push(attribute);
    const key = `$${firstParameter + params.length - 1}`;
    const value = `${alias}.attributes->>${key}`;
    unknown.push(`COALESCE(${value},'') = ''`);
    const expectedJsonType = type === "number" ? "number" : type === "boolean" ? "boolean" : "string";
    unknown.push(`jsonb_typeof(${alias}.attributes->${key}) <> '${expectedJsonType}'`);
    if (operator === "exists") continue;
    const rawValues = (operator === "in" || operator === "nin") && Array.isArray(filter.value) ? filter.value : [filter.value];
    const values = rawValues.filter((item): item is string | number | boolean =>
      typeof item === "string" || typeof item === "number" || typeof item === "boolean");
    if (!values.length) { filterBlocked.push("true"); continue; }
    const placeholders = values.map((item) => {
      params.push(String(item));
      return `$${firstParameter + params.length - 1}`;
    });
    if (type === "number") {
      unknown.push(`migration_safe_numeric(${value}) IS NULL`);
      const rhs = `migration_safe_numeric(${placeholders[0]})`;
      if (operator === "in" || operator === "nin") {
        const choices = placeholders.map((placeholder) => `migration_safe_numeric(${placeholder})`);
        filterBlocked.push(choices.map((choice) => `${choice} IS NULL`).join(" OR "));
        const match = `migration_safe_numeric(${value}) IN (${choices.join(",")})`;
        filterBlocked.push(operator === "nin" ? match : `NOT (${match})`);
      } else {
        filterBlocked.push(`${rhs} IS NULL`);
        filterBlocked.push(operator === "gte" ? `migration_safe_numeric(${value}) < ${rhs}` :
          operator === "gt" ? `migration_safe_numeric(${value}) <= ${rhs}` :
          operator === "lte" ? `migration_safe_numeric(${value}) > ${rhs}` :
          operator === "lt" ? `migration_safe_numeric(${value}) >= ${rhs}` :
          operator === "neq" ? `migration_safe_numeric(${value}) = ${rhs}` :
          `migration_safe_numeric(${value}) <> ${rhs}`);
      }
    } else if (type === "date") {
      unknown.push(`migration_safe_timestamptz(${value}) IS NULL`);
      const rhs = `migration_safe_timestamptz(${placeholders[0]})`;
      if (operator === "in" || operator === "nin") {
        const choices = placeholders.map((placeholder) => `migration_safe_timestamptz(${placeholder})`);
        filterBlocked.push(choices.map((choice) => `${choice} IS NULL`).join(" OR "));
        const match = `migration_safe_timestamptz(${value}) IN (${choices.join(",")})`;
        filterBlocked.push(operator === "nin" ? match : `NOT (${match})`);
      } else {
        filterBlocked.push(`${rhs} IS NULL`);
        filterBlocked.push(operator === "gte" ? `migration_safe_timestamptz(${value}) < ${rhs}` :
          operator === "gt" ? `migration_safe_timestamptz(${value}) <= ${rhs}` :
          operator === "lte" ? `migration_safe_timestamptz(${value}) > ${rhs}` :
          operator === "lt" ? `migration_safe_timestamptz(${value}) >= ${rhs}` :
          operator === "neq" ? `migration_safe_timestamptz(${value}) = ${rhs}` :
          `migration_safe_timestamptz(${value}) <> ${rhs}`);
      }
    } else if (operator === "in") {
      filterBlocked.push(`${value} NOT IN (${placeholders.join(",")})`);
    } else if (operator === "nin") {
      filterBlocked.push(`${value} IN (${placeholders.join(",")})`);
    } else {
      filterBlocked.push(operator === "neq" ? `${value} = ${placeholders[0]}` : `${value} <> ${placeholders[0]}`);
    }
  }
  return {
    params,
    expression: `CASE
      WHEN ${alias}.state <> 'accepted' THEN 'blocked'
      WHEN lower(COALESCE(${alias}.attributes->>'accountStatus','')) IN ('suspended','terminated','fraud_hold') THEN 'blocked'
      WHEN migration_safe_timestamptz(${alias}.attributes->>'expiryAt') <= now() THEN 'blocked'
      ${excluded.length ? `WHEN ${excluded.join(" OR ")} THEN 'blocked'` : ""}
      ${filterBlocked.length ? `WHEN ${filterBlocked.join(" OR ")} THEN 'blocked'` : ""}
      WHEN ${unknown.join(" OR ")} THEN 'unknown'
      ELSE 'eligible' END`,
  };
}

export async function cohortPreview(projectId: string, cohortId: string, sourceWatermark: string) {
  const cohort = await sessionPool.query(`SELECT rules,grouping_policy FROM migration_cohorts WHERE id=$1 AND project_id=$2`, [cohortId, projectId]);
  if (!cohort.rows[0]) throw new MigrationError("Cohort not found", 404, "COHORT_NOT_FOUND");
  const ingestion = await sessionPool.query(`SELECT id FROM migration_ingestion_jobs WHERE id=$1 AND project_id=$2 AND state='completed'`, [sourceWatermark, projectId]);
  if (!ingestion.rows[0]) throw new MigrationError("Select a completed ingestion watermark before previewing a cohort", 409, "INGESTION_WATERMARK_UNVERIFIED");
  const rules = asObject(cohort.rows[0].rules);
  const grouping = asObject(cohort.rows[0].grouping_policy);
  const sql = eligibilitySql(rules, grouping, "r", 3);
  // Grouping occurs in PostgreSQL and returns three bounded rows irrespective
  // of population size; previews do not materialize a 10M-record population.
  const wholeAccountPreview = grouping.wholeAccountRequired === true;
  const records = await sessionPool.query<{ eligibility_state: "eligible" | "blocked" | "unknown"; count: string }>(
    wholeAccountPreview
      ? `WITH classified AS (
           SELECT r.*,${sql.expression} AS eligibility_state
           FROM migration_ingestion_records r WHERE r.project_id=$1 AND r.ingestion_job_id=$2
         ), complete_accounts AS (
           SELECT attributes->>'accountId' AS account_id FROM classified
           GROUP BY attributes->>'accountId'
           HAVING count(*) FILTER (WHERE eligibility_state='eligible')=count(*) AND count(*)>0
         )
         SELECT CASE WHEN c.eligibility_state='eligible' AND a.account_id IS NULL THEN 'unknown'
                     ELSE c.eligibility_state END AS eligibility_state,count(*)::text AS count
         FROM classified c LEFT JOIN complete_accounts a ON a.account_id=c.attributes->>'accountId'
         GROUP BY CASE WHEN c.eligibility_state='eligible' AND a.account_id IS NULL THEN 'unknown'
                       ELSE c.eligibility_state END`
      : `SELECT ${sql.expression} AS eligibility_state, count(*)::text AS count
         FROM migration_ingestion_records r WHERE r.project_id=$1 AND r.ingestion_job_id=$2
         GROUP BY ${sql.expression}`,
    [projectId, sourceWatermark, ...sql.params],
  );
  const buckets: Record<"eligible" | "blocked" | "unknown", number> = { eligible: 0, blocked: 0, unknown: 0 };
  for (const row of records.rows) buckets[row.eligibility_state] = Number(row.count);
  const requiredAttributes = Array.isArray(rules.requiredAttributes)
    ? rules.requiredAttributes.filter((x): x is string => typeof x === "string") : [];
  const maxAgeSeconds = typeof rules.maxAgeSeconds === "number" ? rules.maxAgeSeconds : undefined;
  return {
    sourceWatermark, total: buckets.eligible + buckets.blocked + buckets.unknown, ...buckets,
    exclusions: [
      { reason: "Account status blocks migration", count: buckets.blocked },
      { reason: "Required/expiry/freshness attributes are unknown", count: buckets.unknown },
    ].filter((item) => item.count > 0),
    freshness: { maxAgeSeconds: maxAgeSeconds ?? null, requiredAttributes },
    message: records.rows.length ? "Preview only; no migration action has been performed." : "No approved source records are available. Cohorts are not configured for execution.",
  };
}

/** Keyset-paginated preview detail; aggregate preview remains constant-memory. */
export async function cohortPreviewPage(projectId: string, cohortId: string, sourceWatermark: string, after: string | null, limit: number) {
  const cohort = await sessionPool.query(`SELECT rules,grouping_policy FROM migration_cohorts WHERE id=$1 AND project_id=$2`, [cohortId, projectId]);
  if (!cohort.rows[0]) throw new MigrationError("Cohort not found", 404, "COHORT_NOT_FOUND");
  const ingestion = await sessionPool.query(`SELECT id FROM migration_ingestion_jobs WHERE id=$1 AND project_id=$2 AND state='completed'`, [sourceWatermark, projectId]);
  if (!ingestion.rows[0]) throw new MigrationError("Select a completed ingestion watermark before previewing cohort members", 409, "INGESTION_WATERMARK_UNVERIFIED");
  const grouping = asObject(cohort.rows[0].grouping_policy);
  const eligibility = eligibilitySql(asObject(cohort.rows[0].rules), grouping, "r", 5);
  const sibling = grouping.wholeAccountRequired === true
    ? eligibilitySql(asObject(cohort.rows[0].rules), grouping, "s", 5) : null;
  const previewExpression = sibling
    ? `CASE WHEN (${eligibility.expression})='eligible' AND NOT EXISTS (
         SELECT 1 FROM migration_ingestion_records s
         WHERE s.project_id=$1 AND s.ingestion_job_id=$2
           AND s.attributes->>'accountId'=r.attributes->>'accountId'
           AND (${sibling.expression}) <> 'eligible'
       ) THEN 'eligible'
       WHEN (${eligibility.expression})='eligible' THEN 'unknown'
       ELSE (${eligibility.expression}) END`
    : eligibility.expression;
  const rows = await sessionPool.query<{ source_key: string; eligibility_state: "eligible" | "blocked" | "unknown"; observed_at: Date | null }>(
    `SELECT r.source_key,r.observed_at,${previewExpression} AS eligibility_state
     FROM migration_ingestion_records r
     WHERE r.project_id=$1 AND r.ingestion_job_id=$2 AND ($3::text IS NULL OR r.source_key > $3)
     ORDER BY r.source_key LIMIT $4`,
    [projectId, sourceWatermark, after, limit, ...eligibility.params],
  );
  return {
    records: rows.rows.map((row) => ({ sourceKey: row.source_key, state: row.eligibility_state, observedAt: row.observed_at })),
    nextCursor: rows.rows.length === limit ? rows.rows[rows.rows.length - 1].source_key : null,
    limit, sourceWatermark,
  };
}

export async function freezeCohort(projectId: string, cohortId: string, actorId: string, input: {
  policyVersion: string; catalogVersion?: string | null; migrationPath: string; sourceWatermark: string; groupingApproved: boolean;
}) {
  const client = await sessionPool.connect();
  let frozen: { snapshotId: string; version: number; memberCount: number } | null = null;
  try {
    await client.query("BEGIN");
    await assertNoDedicatedSimulationRun(projectId, client);
    // Pin the approved source watermark while the count and immutable member
    // insert execute. Ingestion inserts take a conflicting RowExclusive lock,
    // so a snapshot cannot claim one count and store another membership set.
    await client.query("LOCK TABLE migration_ingestion_records IN SHARE MODE");
  const cohort = await client.query(`SELECT * FROM migration_cohorts WHERE id=$1 AND project_id=$2 FOR UPDATE`, [cohortId, projectId]);
  if (!cohort.rows[0]) throw new MigrationError("Cohort not found", 404, "COHORT_NOT_FOUND");
  if (cohort.rows[0].status !== "draft") throw new MigrationError("Cohort is already frozen", 409, "COHORT_ALREADY_FROZEN");
  if (!input.groupingApproved) throw new MigrationError("Owner approval of grouping rules is required", 409, "GROUPING_APPROVAL_REQUIRED");
  const watermark = await client.query<{ id: string }>(
    `SELECT j.id
     FROM migration_ingestion_jobs j
     JOIN LATERAL (
       SELECT COALESCE(sum(received_count),0)::bigint received,
              COALESCE(sum(accepted_count),0)::bigint accepted,
              COALESCE(sum(quarantined_count),0)::bigint quarantined,
              count(*)::bigint chunks
       FROM migration_ingestion_chunks c WHERE c.ingestion_job_id=j.id
     ) c ON true
     WHERE j.id=$1 AND j.project_id=$2 AND j.state='completed'
       AND j.checkpoint ? 'lastChunkToken' AND c.chunks > 0
       AND c.received=j.row_count AND c.accepted=j.accepted_count AND c.quarantined=j.quarantined_count`,
    [input.sourceWatermark, projectId],
  );
  if (!watermark.rows[0]) {
    throw new MigrationError("sourceWatermark must identify a completed, reconciled ingestion job for this project", 409, "INGESTION_WATERMARK_UNVERIFIED");
  }
  const project = await client.query(`SELECT brand_id,environment FROM migration_projects WHERE id=$1`, [projectId]);
  const groupingPolicy = asObject(cohort.rows[0].grouping_policy);
  const countSql = eligibilitySql(asObject(cohort.rows[0].rules), groupingPolicy, "r", 3);
  const countSiblingSql = groupingPolicy.wholeAccountRequired === true
    ? eligibilitySql(asObject(cohort.rows[0].rules), groupingPolicy, "s", 3) : null;
  const eligibleCountResult = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM migration_ingestion_records r
     WHERE r.project_id=$1 AND r.ingestion_job_id=$2 AND (${countSql.expression})='eligible'
       ${countSiblingSql ? `AND NOT EXISTS (
          SELECT 1 FROM migration_ingestion_records s WHERE s.project_id=$1 AND s.ingestion_job_id=$2
           AND s.attributes->>'accountId'=r.attributes->>'accountId'
           AND (${countSiblingSql.expression}) <> 'eligible'
       )` : ""}`,
    [projectId, input.sourceWatermark, ...countSql.params],
  );
  const eligibleCount = Number(eligibleCountResult.rows[0]?.count ?? 0);
  if (!eligibleCount) throw new MigrationError("A frozen cohort requires at least one explicitly eligible record", 409, "NO_ELIGIBLE_MEMBERS");
  const versionResult = await client.query<{ next_version: number }>(
    `SELECT COALESCE(MAX(version),0)+1 AS next_version FROM migration_cohort_snapshots WHERE cohort_id=$1`, [cohortId],
  );
  const snapshotId = randomUUID();
  const version = Number(versionResult.rows[0]?.next_version ?? 1);
  await client.query(
    `INSERT INTO migration_cohort_snapshots(id,cohort_id,version,source_watermark,policy_version,catalog_version,brand_id,environment,migration_path,member_count,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [snapshotId, cohortId, version, input.sourceWatermark, input.policyVersion, input.catalogVersion ?? null,
      project.rows[0]?.brand_id ?? null, project.rows[0]?.environment ?? "staging", input.migrationPath, eligibleCount, actorId],
  );
  const membershipSql = eligibilitySql(asObject(cohort.rows[0].rules), asObject(cohort.rows[0].grouping_policy), "r", 4);
  const wholeAccountRequired = groupingPolicy.wholeAccountRequired === true;
  const siblingSql = wholeAccountRequired
    ? eligibilitySql(asObject(cohort.rows[0].rules), asObject(cohort.rows[0].grouping_policy), "s", 4)
    : null;
  // Set-based snapshot insertion is bounded by PostgreSQL, avoiding an
  // application-memory scan and one network round trip per member.
  await client.query(
    `INSERT INTO migration_cohort_members(snapshot_id,ingestion_record_id,source_identity,canonical_identity,target_identity,eligibility_state,eligibility_reasons)
     SELECT $1,r.id,jsonb_build_object('sourceKey',r.source_key),'{}'::jsonb,'{}'::jsonb,'eligible','[]'::jsonb
     FROM migration_ingestion_records r
      WHERE r.project_id=$2 AND r.ingestion_job_id=$3 AND (${membershipSql.expression})='eligible'
       ${siblingSql ? `AND NOT EXISTS (
         SELECT 1 FROM migration_ingestion_records s
          WHERE s.project_id=$2 AND s.ingestion_job_id=$3
           AND s.attributes->>'accountId'=r.attributes->>'accountId'
           AND (${siblingSql.expression}) <> 'eligible'
       )` : ""}`,
    [snapshotId, projectId, input.sourceWatermark, ...membershipSql.params],
  );
  await client.query(`UPDATE migration_cohorts SET status='frozen',updated_at=now() WHERE id=$1`, [cohortId]);
    await audit(projectId, actorId, "cohort_frozen", { cohortId, snapshotId, version, eligible: eligibleCount }, client);
    await client.query("COMMIT");
    frozen = { snapshotId, version, memberCount: eligibleCount };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return frozen!;
}

export async function createApproval(projectId: string, actorId: string, input: {
  snapshotId?: string | null; decision: "approved" | "rejected"; policy: MigrationGatePolicy;
  evidence: MigrationEvidenceSnapshot | null; expiresAt: Date; rationale: string;
}) {
  await assertProject(projectId);
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await assertNoDedicatedSimulationRun(projectId, client);
  // Only synthetic fixture evidence may satisfy a dry-run approval in this
  // release. A caller-supplied "observability" object cannot impersonate an
  // unavailable registered provider or authorize operational work.
  const syntheticEvidence = input.evidence?.provider === "synthetic-fixture" &&
    input.evidence.scopeReference.startsWith("synthetic:");
  if (input.snapshotId) {
    const snapshot = await client.query(
      `SELECT s.id,s.policy_version FROM migration_cohort_snapshots s JOIN migration_cohorts c ON c.id=s.cohort_id WHERE s.id=$1 AND c.project_id=$2`,
      [input.snapshotId, projectId],
    );
    if (!snapshot.rows[0]) throw new MigrationError("Snapshot not found for project", 404, "SNAPSHOT_NOT_FOUND");
    if (snapshot.rows[0].policy_version !== input.policy.version) {
      throw new MigrationError("Approval policy must match the frozen snapshot", 409, "POLICY_VERSION_MISMATCH");
    }
    if (input.evidence && input.evidence.scopeReference !== `synthetic:${input.snapshotId}`) {
      throw new MigrationError("Evidence must cover this exact frozen snapshot", 409, "EVIDENCE_SCOPE_MISMATCH");
    }
  }
  const gate = evaluateEvidenceGate(input.policy, input.evidence);
  if (gate.outcome === "pass" && !syntheticEvidence) {
    gate.outcome = "unknown";
    gate.reasons.push("No registered operational evidence provider is available; only explicit synthetic dry-run evidence may pass");
  }
  const evidenceId = randomUUID();
  await client.query(
    `INSERT INTO migration_evidence_snapshots(id,project_id,provider,provider_version,scope_reference,payload,outcome)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [evidenceId, projectId, input.evidence?.provider ?? "unavailable", input.evidence?.version ?? "v1",
      input.evidence?.scopeReference ?? "unavailable", JSON.stringify(input.evidence ?? {}), gate.outcome],
  );
  const decision = input.decision === "approved" && gate.outcome === "pass" ? "approved" : "rejected";
  const id = randomUUID();
  await client.query(
    `INSERT INTO migration_approvals(id,project_id,snapshot_id,decision,policy_version,policy,evidence_snapshot_ids,expires_at,decided_by,rationale)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
    [id, projectId, input.snapshotId ?? null, decision, input.policy.version, JSON.stringify(input.policy),
      JSON.stringify([evidenceId]), input.expiresAt, actorId, input.rationale],
  );
  await audit(projectId, actorId, "approval_recorded", { approvalId: id, requestedDecision: input.decision, decision, gate }, client);
    await client.query("COMMIT");
    return { id, decision, gate, evidenceSnapshotId: evidenceId };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createWave(projectId: string, actorId: string, input: { snapshotId: string; approvalId?: string | null; controls?: unknown }) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await assertNoDedicatedSimulationRun(projectId, client);
  const snapshot = await client.query(
    `SELECT s.id FROM migration_cohort_snapshots s JOIN migration_cohorts c ON c.id=s.cohort_id WHERE s.id=$1 AND c.project_id=$2`,
    [input.snapshotId, projectId],
  );
  if (!snapshot.rows[0]) throw new MigrationError("Frozen cohort snapshot not found", 404, "SNAPSHOT_NOT_FOUND");
  if (input.approvalId) {
    const approval = await client.query(
      `SELECT id FROM migration_approvals WHERE id=$1 AND project_id=$2 AND snapshot_id=$3
       AND decision='approved' AND expires_at > now()`,
      [input.approvalId, projectId, input.snapshotId],
    );
    if (!approval.rows[0]) throw new MigrationError("Approval is not current for this project and frozen snapshot", 409, "APPROVAL_REQUIRED");
  }
  const id = randomUUID();
    await client.query(
      `INSERT INTO migration_waves(id,project_id,snapshot_id,approval_id,mode,state,controls,created_by)
     VALUES($1,$2,$3,$4,'dry_run','draft',$5::jsonb,$6)`,
    [id, projectId, input.snapshotId, input.approvalId ?? null, JSON.stringify(input.controls ?? {}), actorId],
  );
    await client.query(
    `INSERT INTO migration_wave_members(id,wave_id,ingestion_record_id,source_identity,canonical_identity,operation_key)
      SELECT gen_random_uuid(),$1::varchar,ingestion_record_id,source_identity,canonical_identity,'migration:' || $1::varchar || ':' || ingestion_record_id
     FROM migration_cohort_members WHERE snapshot_id=$2`,
    [id, input.snapshotId],
  );
    await audit(projectId, actorId, "wave_created", { waveId: id, mode: "dry_run" }, client);
    await client.query("COMMIT");
    return { id, mode: "dry_run", state: "draft" };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function revalidateWaveBeforeDispatch(projectId: string, wave: any) {
  await assertNoDedicatedSimulationRun(projectId);
  const approval = await sessionPool.query<{ policy: unknown; payload: unknown; expires_at: Date; decision: string }>(
    `SELECT a.policy,a.expires_at,a.decision,e.payload
     FROM migration_approvals a
     LEFT JOIN migration_evidence_snapshots e ON e.id=(a.evidence_snapshot_ids->>0)
     WHERE a.id=$1 AND a.project_id=$2 AND a.snapshot_id=$3`,
    [wave.approval_id, projectId, wave.snapshot_id],
  );
  const row = approval.rows[0];
  if (!row || row.decision !== "approved" || new Date(row.expires_at) <= new Date()) {
    throw new MigrationError("Approval is absent or expired", 409, "APPROVAL_REQUIRED");
  }
  const policy = migrationGatePolicySchema.parse(row.policy);
  const evidence = migrationEvidenceSnapshotSchema.nullable().parse(row.payload || null);
  const gate = evaluateEvidenceGate(policy, evidence);
  const synthetic = evidence?.provider === "synthetic-fixture" && evidence.scopeReference.startsWith("synthetic:");
  if (gate.outcome !== "pass" || !synthetic) {
    throw new MigrationError("Fresh approved evidence is required before dispatch", 409, "EVIDENCE_UNKNOWN");
  }
  const cohort = await sessionPool.query(
    `SELECT c.rules,c.grouping_policy,s.policy_version,
       (p.brand_id IS NOT DISTINCT FROM s.brand_id AND p.environment=s.environment AND p.status='draft') AS project_scope_current
     FROM migration_cohort_snapshots s
     JOIN migration_cohorts c ON c.id=s.cohort_id
     JOIN migration_projects p ON p.id=c.project_id WHERE s.id=$1`, [wave.snapshot_id],
  );
  if (!cohort.rows[0]) throw new MigrationError("Frozen snapshot source is unavailable", 409, "COHORT_NOT_FROZEN");
  if (!cohort.rows[0].project_scope_current || cohort.rows[0].policy_version !== policy.version ||
      evidence?.scopeReference !== `synthetic:${wave.snapshot_id}`) {
    throw new MigrationError("Project scope or approval policy changed; a new Owner decision is required", 409, "APPROVAL_SCOPE_CHANGED");
  }
  const eligibility = eligibilitySql(asObject(cohort.rows[0].rules), asObject(cohort.rows[0].grouping_policy), "r", 2);
  const changed = await sessionPool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM migration_wave_members wm
     JOIN migration_ingestion_records r ON r.id=wm.ingestion_record_id
     WHERE wm.wave_id=$1 AND (${eligibility.expression}) <> 'eligible'`,
    [wave.id, ...eligibility.params],
  );
  if (Number(changed.rows[0]?.count ?? 0) > 0) {
    throw new MigrationError("One or more frozen members changed and must be deferred/reapproved", 409, "MEMBER_REVALIDATION_REQUIRED");
  }
  if (asObject(cohort.rows[0].grouping_policy).wholeAccountRequired === true) {
    const newSiblings = await sessionPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM migration_ingestion_records r
       WHERE r.project_id=$1
         AND COALESCE(r.attributes->>'accountId','') <> ''
         AND EXISTS (
           SELECT 1 FROM migration_wave_members wm
           JOIN migration_ingestion_records frozen ON frozen.id=wm.ingestion_record_id
           WHERE wm.wave_id=$2 AND frozen.attributes->>'accountId'=r.attributes->>'accountId'
         )
         AND NOT EXISTS (
           SELECT 1 FROM migration_wave_members wm WHERE wm.wave_id=$2 AND wm.ingestion_record_id=r.id
         )`,
      [projectId, wave.id],
    );
    if (Number(newSiblings.rows[0]?.count ?? 0) > 0) {
      throw new MigrationError("New account siblings appeared after the frozen snapshot", 409, "MEMBER_REVALIDATION_REQUIRED");
    }
  }
}

/** Worker-facing read-only fence; it never enables provider actions. */
export async function assertWaveReadyForDryRun(projectId: string, wave: unknown) {
  await revalidateWaveBeforeDispatch(projectId, wave as any);
}

export async function controlWave(projectId: string, waveId: string, actorId: string, action: "schedule" | "pause" | "resume" | "stop") {
  const client = await sessionPool.connect();
  let result: { id: string; state: string; mode: string; liveWritesEnabled: false } | null = null;
  try {
    await client.query("BEGIN");
    const wave = await client.query(`SELECT * FROM migration_waves WHERE id=$1 AND project_id=$2 FOR UPDATE`, [waveId, projectId]);
    const row = wave.rows[0];
    if (!row) throw new MigrationError("Wave not found", 404, "WAVE_NOT_FOUND");
    const validTransition =
      (action === "schedule" && row.state === "draft") ||
      (action === "resume" && row.state === "paused") ||
      (action === "pause" && row.state === "scheduled") ||
      (action === "stop" && ["draft", "scheduled", "paused"].includes(row.state));
    if (!validTransition) {
      throw new MigrationError(row.state === "stopped" ? "Stopped waves are terminal" : "Invalid wave state transition", 409, "WAVE_TRANSITION_INVALID");
    }
    if (action === "schedule" || action === "resume") {
      await assertNoDedicatedSimulationRun(projectId, client);
      assertLiveWritesDisabled(row.mode);
      if (!row.approval_id) throw new MigrationError("A current Owner approval is required before scheduling", 409, "APPROVAL_REQUIRED");
      await revalidateWaveBeforeDispatch(projectId, row);
    }
    const state = action === "schedule" ? "scheduled" : action === "pause" ? "paused" : action === "resume" ? "scheduled" : "stopped";
    await client.query(`UPDATE migration_waves SET state=$1,paused_reason=$2,updated_at=now() WHERE id=$3`,
      [state, action === "pause" ? "Owner pause: new dispatch fenced; accepted work is not cancelled" : null, waveId]);
    if (state === "scheduled") {
      // The job is a dry-run evaluator only. It has no adapter/provider
      // capability and writes stage observations, never provisioning claims.
      await client.query(
        `INSERT INTO migration_worker_jobs(id,project_id,kind,payload,checkpoint,max_attempts)
         SELECT $1::varchar,$2::varchar,'wave_dry_run',$3::jsonb,'{"after":null,"processed":0}'::jsonb,3
         WHERE NOT EXISTS (
           SELECT 1 FROM migration_worker_jobs
           WHERE project_id=$2::varchar AND kind='wave_dry_run'
             AND payload->>'waveId'=$4 AND state IN ('queued','leased')
         )`,
        [randomUUID(), projectId, JSON.stringify({ waveId, mode: "dry_run" }), waveId],
      );
    }
    await audit(projectId, actorId, `wave_${action}`, { waveId, state }, client);
    await client.query("COMMIT");
    result = { id: waveId, state, mode: row.mode, liveWritesEnabled: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return result!;
}

export async function createIngestionJob(projectId: string, actorId: string, input: {
  sourceId?: string | null; sourceChecksum: string; schemaMapping: unknown; chunkSize: number;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    // This lock is shared with simulation start/reset and canonical append.
    // A normal ingestion cannot be created/reused after the project has
    // entered its dedicated synthetic boundary.
    await assertNoDedicatedSimulationRun(projectId, client);
    const project = await client.query(`SELECT id FROM migration_projects WHERE id=$1 FOR UPDATE`, [projectId]);
    if (!project.rows[0]) throw new MigrationError("Migration project not found", 404, "PROJECT_NOT_FOUND");
    if (input.sourceId) {
      const source = await client.query(
        `SELECT id FROM migration_sources WHERE id=$1 AND project_id=$2`, [input.sourceId, projectId],
      );
      if (!source.rows[0]) throw new MigrationError("Source is not registered for this project", 404, "SOURCE_NOT_FOUND");
    }
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM migration_ingestion_jobs WHERE project_id=$1 AND source_checksum=$2 FOR UPDATE`, [projectId, input.sourceChecksum],
    );
    if (existing.rows[0]) {
      await client.query("COMMIT");
      return { id: existing.rows[0].id, reused: true };
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO migration_ingestion_jobs(id,project_id,source_id,source_checksum,schema_mapping,chunk_size,created_by)
       VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)`,
      [id, projectId, input.sourceId ?? null, input.sourceChecksum, JSON.stringify(input.schemaMapping), input.chunkSize, actorId],
    );
    await audit(projectId, actorId, "ingestion_queued", { ingestionJobId: id, chunkSize: input.chunkSize }, client);
    await client.query("COMMIT");
    return { id, reused: false, state: "queued" };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Owner-visible ingestion metadata only; source records and payloads stay private. */
export async function listIngestionJobs(projectId: string) {
  await assertProject(projectId);
  const result = await sessionPool.query(
    `SELECT j.id,j.state,j.row_count,j.accepted_count,j.quarantined_count,j.checkpoint,j.created_at,j.updated_at,
            count(c.id)::int AS chunk_count,
            COALESCE(sum(c.received_count),0)::bigint AS chunk_received_count,
            COALESCE(sum(c.accepted_count),0)::bigint AS chunk_accepted_count,
            COALESCE(sum(c.quarantined_count),0)::bigint AS chunk_quarantined_count
     FROM migration_ingestion_jobs j
     LEFT JOIN migration_ingestion_chunks c ON c.ingestion_job_id=j.id
     WHERE j.project_id=$1
     GROUP BY j.id
     ORDER BY j.updated_at DESC`,
    [projectId],
  );
  return result.rows.map((row) => {
    const checkpoint = asObject(row.checkpoint);
    const watermarkVerified = row.state === "completed" &&
      typeof checkpoint.lastChunkToken === "string" && checkpoint.lastChunkToken.length > 0 &&
      Number(row.chunk_count) > 0 &&
      Number(row.chunk_received_count) === Number(row.row_count) &&
      Number(row.chunk_accepted_count) === Number(row.accepted_count) &&
      Number(row.chunk_quarantined_count) === Number(row.quarantined_count);
    return {
      id: row.id, state: row.state, rowCount: Number(row.row_count), acceptedCount: Number(row.accepted_count),
      quarantinedCount: Number(row.quarantined_count), checkpoint, createdAt: row.created_at, updatedAt: row.updated_at,
      watermarkVerified,
    };
  });
}

type CanonicalSimulationBridgeFence = {
  runId: string;
  generationFence: number;
};

async function assertCanonicalSimulationBridgeFence(
  client: Pick<typeof sessionPool, "query">,
  projectId: string,
  bridge: CanonicalSimulationBridgeFence,
) {
  const state = await client.query<{ execution_mode: string; active_run_id: string | null; generation_fence: number }>(
    `SELECT execution_mode,active_run_id,generation_fence
       FROM migration_simulation_project_state WHERE project_id=$1 FOR UPDATE`,
    [projectId],
  );
  const run = await client.query<{ id: string; state: string; generation_fence: number; target_users: number }>(
    `SELECT id,state,generation_fence,target_users FROM migration_simulation_runs
      WHERE id=$1 AND project_id=$2 FOR UPDATE`,
    [bridge.runId, projectId],
  );
  const projectState = state.rows[0];
  const simulationRun = run.rows[0];
  if (!projectState || !simulationRun ||
      projectState.execution_mode !== "simulation" || projectState.active_run_id !== bridge.runId ||
      simulationRun.state !== "awaiting_canonical_bridge" ||
      Number(projectState.generation_fence) !== bridge.generationFence ||
      Number(simulationRun.generation_fence) !== bridge.generationFence) {
    throw new MigrationError(
      "The synthetic simulation run was reset, replaced, or fenced before canonical ingestion could commit",
      409,
      "SIMULATION_CANONICAL_BRIDGE_FENCED",
    );
  }
  return simulationRun;
}

export async function appendSyntheticIngestionChunk(projectId: string, ingestionJobId: string, actorId: string | null, input: {
  chunkToken: string; checksumSha256: string; complete?: boolean;
  records: Array<{ sourceKey: string; attributes: Record<string, unknown>; provenance: Record<string, unknown>; observedAt?: string | null }>;
  /** Internal-only fence supplied by simulation-canonical.ts, never the API. */
  canonicalSimulationBridge?: CanonicalSimulationBridgeFence;
  /** Internal resumable cursor metadata; the public endpoint cannot set this. */
  checkpointExtras?: Record<string, unknown>;
}) {
  const computedChecksum = createHash("sha256").update(canonicalMigrationJson(input.records)).digest("hex");
  if (computedChecksum !== input.checksumSha256.toLowerCase()) {
    throw new MigrationError("Chunk checksum does not match the submitted synthetic records", 400, "CHUNK_CHECKSUM_MISMATCH");
  }
  // Prepare a bounded JSON recordset once. PostgreSQL performs the insert and
  // duplicate accounting set-wise; a chunk never produces N network queries.
  const recordset = input.records.map((record) => ({
    sourceKey: record.sourceKey,
    attributes: record.attributes,
    provenance: record.provenance,
    observedAt: record.observedAt ?? null,
    recordChecksum: createHash("sha256").update(canonicalMigrationJson({
      sourceKey: record.sourceKey, attributes: record.attributes, provenance: record.provenance, observedAt: record.observedAt ?? null,
    })).digest("hex"),
  }));
  const seenSourceChecksums = new Map<string, string>();
  for (const row of recordset) {
    const sourceKey = row.sourceKey.trim();
    if (!sourceKey || sourceKey.length > 300) continue;
    const prior = seenSourceChecksums.get(sourceKey);
    if (prior && prior !== row.recordChecksum) {
      throw new MigrationError("The submitted chunk contains conflicting versions of a source record", 409, "SOURCE_RECORD_CONFLICT");
    }
    seenSourceChecksums.set(sourceKey, row.recordChecksum);
  }
  const client = await sessionPool.connect();
  let result: { id: string; chunkToken: string; accepted: number; quarantined: number; duplicates: number; state: string; replayed: boolean };
  try {
    await client.query("BEGIN");
    if (input.canonicalSimulationBridge) {
      // This lock is intentionally taken in the same transaction as chunk and
      // record insertion. Clear/reset takes the same state/run locks before it
      // increments its fence, eliminating late post-reset canonical commits.
      await assertCanonicalSimulationBridgeFence(client, projectId, input.canonicalSimulationBridge);
    } else {
      // Public synthetic chunk uploads are ordinary ingestion. They must not
      // mix with a dedicated simulation's owned canonical source population,
      // including an upload that was created before simulation start and is
      // only now attempting its first append.
      await assertNoDedicatedSimulationRun(projectId, client);
    }
    const jobResult = await client.query(`SELECT * FROM migration_ingestion_jobs WHERE id=$1 AND project_id=$2 FOR UPDATE`, [ingestionJobId, projectId]);
    const job = jobResult.rows[0];
    if (!job) throw new MigrationError("Ingestion job not found", 404, "INGESTION_NOT_FOUND");
    const chunk = await client.query(
      `INSERT INTO migration_ingestion_chunks(id,ingestion_job_id,chunk_token,checksum_sha256,received_count)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT(ingestion_job_id,chunk_token) DO NOTHING RETURNING id`,
      [randomUUID(), ingestionJobId, input.chunkToken, input.checksumSha256.toLowerCase(), input.records.length],
    );
    if (!chunk.rows[0]) {
      const prior = await client.query<{ checksum_sha256: string; received_count: number }>(
        `SELECT checksum_sha256,received_count FROM migration_ingestion_chunks
         WHERE ingestion_job_id=$1 AND chunk_token=$2 FOR UPDATE`,
        [ingestionJobId, input.chunkToken],
      );
      if (!prior.rows[0] || prior.rows[0].checksum_sha256 !== computedChecksum ||
        Number(prior.rows[0].received_count) !== input.records.length) {
        throw new MigrationError("Chunk token was already used for different content", 409, "CHUNK_TOKEN_CONFLICT");
      }
      await client.query("COMMIT");
      return { id: ingestionJobId, chunkToken: input.chunkToken, accepted: 0, quarantined: 0, duplicates: 0, state: job.state, replayed: true };
    }
    // A lost final response may be retried with the exact same token/checksum.
    // New tokens cannot extend a completed ingestion watermark.
    if (job.state === "completed") throw new MigrationError("Ingestion job is completed", 409, "INGESTION_COMPLETED");
    if (seenSourceChecksums.size) {
      const existingConflict = await client.query<{ source_key: string }>(
        `SELECT r.source_key FROM migration_ingestion_records r
         JOIN unnest($2::text[], $3::text[]) AS submitted(source_key,record_checksum)
           ON submitted.source_key=r.source_key
         WHERE r.project_id=$1 AND r.record_checksum <> submitted.record_checksum
         LIMIT 1`,
        [projectId, [...seenSourceChecksums.keys()], [...seenSourceChecksums.values()]],
      );
      if (existingConflict.rows[0]) {
        throw new MigrationError("A source key already exists with different content", 409, "SOURCE_RECORD_CONFLICT");
      }
    }
    const inserted = await client.query<{ accepted: string; quarantined: string }>(
      `WITH source_rows AS (
         SELECT row_number() OVER ()::int AS ordinal, x."sourceKey" AS source_key, x.attributes, x.provenance,
                x."observedAt" AS observed_at_text, x."recordChecksum" AS record_checksum
         FROM jsonb_to_recordset($4::jsonb)
           AS x("sourceKey" text, attributes jsonb, provenance jsonb, "observedAt" text, "recordChecksum" text)
       ), inserted AS (
         INSERT INTO migration_ingestion_records
           (id,project_id,ingestion_job_id,source_key,record_checksum,attributes,provenance,observed_at,state,quarantine_reason)
         SELECT gen_random_uuid(),$1::varchar,$2::varchar,
                CASE WHEN length(trim(source_key)) BETWEEN 1 AND 300 THEN trim(source_key)
                     ELSE 'quarantine:' || $2::varchar || ':' || $3::text || ':' || ordinal::text END,
                record_checksum,attributes,provenance,migration_safe_timestamptz(observed_at_text),
                CASE WHEN length(trim(source_key)) BETWEEN 1 AND 300 THEN 'accepted' ELSE 'quarantined' END,
                CASE WHEN length(trim(source_key)) BETWEEN 1 AND 300 THEN NULL ELSE 'Missing stable source key' END
         FROM source_rows
         ON CONFLICT(project_id,source_key) DO NOTHING
         RETURNING state
       )
       SELECT count(*) FILTER (WHERE state='accepted')::text AS accepted,
              count(*) FILTER (WHERE state='quarantined')::text AS quarantined FROM inserted`,
      [projectId, ingestionJobId, input.chunkToken, canonicalMigrationJson(recordset)],
    );
    const accepted = Number(inserted.rows[0]?.accepted ?? 0);
    const quarantined = Number(inserted.rows[0]?.quarantined ?? 0);
    const duplicates = input.records.length - accepted - quarantined;
    const state = input.complete ? "completed" : "running";
    const checkpoint = {
      ...asObject(job.checkpoint),
      ...(input.checkpointExtras ?? {}),
      lastChunkToken: input.chunkToken,
      accepted,
      quarantined,
      synthetic: true,
      canonicalSimulationRunId: input.canonicalSimulationBridge?.runId ?? asObject(job.checkpoint).canonicalSimulationRunId,
    };
    await client.query(`UPDATE migration_ingestion_chunks SET accepted_count=$1,quarantined_count=$2,duplicate_count=$3,state=$4 WHERE id=$5`,
      [accepted, quarantined, duplicates, quarantined ? "quarantined" : "accepted", chunk.rows[0].id]);
    await client.query(
      `UPDATE migration_ingestion_jobs SET state=$1,row_count=row_count+$2,accepted_count=accepted_count+$3,
         quarantined_count=quarantined_count+$4,checkpoint=$5::jsonb,updated_at=now() WHERE id=$6`,
      [state, input.records.length, accepted, quarantined, JSON.stringify(checkpoint), ingestionJobId],
    );
    await audit(projectId, actorId, "synthetic_ingestion_chunk_accepted", {
      ingestionJobId, chunkToken: input.chunkToken, accepted, quarantined, duplicates,
    }, client);
    await client.query("COMMIT");
    result = { id: ingestionJobId, chunkToken: input.chunkToken, accepted, quarantined, duplicates, state, replayed: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return result!;
}

/**
 * Creates (or resumes) the one ingestion job owned by a compact simulation
 * run. It is intentionally not exposed by the ingestion API: only the
 * background canonical bridge may attach this marker and fence.
 */
export async function ensureCanonicalSimulationIngestionJob(input: {
  projectId: string;
  runId: string;
  generationFence: number;
  sourceChecksum: string;
  actorId: string | null;
  chunkSize: number;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await assertCanonicalSimulationBridgeFence(client, input.projectId, {
      runId: input.runId, generationFence: input.generationFence,
    });
    const existing = await client.query<{ id: string; state: string; checkpoint: unknown }>(
      `SELECT id,state,checkpoint FROM migration_ingestion_jobs
        WHERE project_id=$1 AND source_checksum=$2 FOR UPDATE`,
      [input.projectId, input.sourceChecksum],
    );
    if (existing.rows[0]) {
      const checkpoint = asObject(existing.rows[0].checkpoint);
      if (checkpoint.canonicalSimulationRunId !== input.runId) {
        throw new MigrationError("The canonical ingestion checksum belongs to a different simulation run", 409, "SIMULATION_CANONICAL_JOB_CONFLICT");
      }
      // Persist the ownership reference before an append can occur. A reset
      // between a completed bridge job and watermark attachment must still be
      // able to locate and remove this partial/pending canonical data.
      await client.query(
        `UPDATE migration_simulation_runs
            SET canonical_ingestion_job_id=$1,canonical_boundary_state='pending',updated_at=now()
          WHERE id=$2 AND project_id=$3`,
        [existing.rows[0].id, input.runId, input.projectId],
      );
      await client.query("COMMIT");
      return { id: existing.rows[0].id, state: existing.rows[0].state, reused: true, checkpoint };
    }
    const id = randomUUID();
    const checkpoint = { canonicalSimulationRunId: input.runId, bridgeAfterUserNumber: 0, synthetic: true };
    await client.query(
      `INSERT INTO migration_ingestion_jobs
       (id,project_id,source_checksum,schema_mapping,chunk_size,checkpoint,created_by)
       VALUES($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7)`,
      [
        id, input.projectId, input.sourceChecksum,
        JSON.stringify({
          source: "compact_simulation_canonical_bridge", synthetic: true,
          simulationRunId: input.runId, identityScope: "one_record_per_synthetic_user",
        }),
        input.chunkSize, JSON.stringify(checkpoint), input.actorId,
      ],
    );
    // The run owns this ingestion job from creation, not only after the final
    // attach. This is what lets a concurrent reset safely find a partially
    // appended bridge and prevents orphaned canonical source rows.
    await client.query(
      `UPDATE migration_simulation_runs
          SET canonical_ingestion_job_id=$1,canonical_boundary_state='pending',updated_at=now()
        WHERE id=$2 AND project_id=$3`,
      [id, input.runId, input.projectId],
    );
    await audit(input.projectId, input.actorId, "simulation_canonical_ingestion_queued", {
      ingestionJobId: id, runId: input.runId, generationFence: input.generationFence, chunkSize: input.chunkSize, synthetic: true,
    }, client);
    await client.query("COMMIT");
    return { id, state: "queued", reused: false, checkpoint };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Complete only a reconciled, non-empty simulation-owned ingestion job. */
export async function completeCanonicalSimulationIngestionJob(input: {
  projectId: string; runId: string; generationFence: number; ingestionJobId: string; actorId: string | null;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const run = await assertCanonicalSimulationBridgeFence(client, input.projectId, {
      runId: input.runId, generationFence: input.generationFence,
    });
    const result = await client.query<any>(
      `SELECT id,state,row_count,accepted_count,quarantined_count,checkpoint
         FROM migration_ingestion_jobs
        WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [input.ingestionJobId, input.projectId],
    );
    const job = result.rows[0];
    const chunkCounts = await client.query<any>(
      `SELECT COALESCE(sum(received_count),0)::bigint AS received,
              COALESCE(sum(accepted_count),0)::bigint AS accepted,
              COALESCE(sum(quarantined_count),0)::bigint AS quarantined,
              count(*)::int AS chunks
         FROM migration_ingestion_chunks WHERE ingestion_job_id=$1`,
      [input.ingestionJobId],
    );
    const chunks = chunkCounts.rows[0] ?? {};
    const checkpoint = asObject(job?.checkpoint);
    const reconciled = job && checkpoint.canonicalSimulationRunId === input.runId &&
      Number(job.row_count) === Number(run.target_users) &&
      Number(job.accepted_count) === Number(run.target_users) &&
      Number(job.quarantined_count) === 0 && Number(chunks.chunks) > 0 &&
      Number(chunks.received) === Number(job.row_count) && Number(chunks.accepted) === Number(job.accepted_count) &&
      Number(chunks.quarantined) === 0;
    if (!reconciled) {
      throw new MigrationError("Canonical simulation ingestion is not yet fully reconciled", 409, "SIMULATION_CANONICAL_INGESTION_INCOMPLETE");
    }
    if (job.state !== "completed") {
      await client.query(
        `UPDATE migration_ingestion_jobs SET state='completed',
          checkpoint=$1::jsonb,updated_at=now() WHERE id=$2`,
        [JSON.stringify({ ...checkpoint, completedBy: "canonical_simulation_bridge" }), input.ingestionJobId],
      );
      await audit(input.projectId, input.actorId, "simulation_canonical_ingestion_completed", {
        ingestionJobId: input.ingestionJobId, runId: input.runId, records: Number(job.accepted_count), synthetic: true,
      }, client);
    }
    await client.query("COMMIT");
    return { id: input.ingestionJobId, state: "completed", records: Number(job.accepted_count) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Materializes only draft, simulation-owned cohort definitions after the
 * canonical user watermark has reconciled. They remain previewable through
 * the ordinary deterministic eligibility engine, but normal freeze/approval
 * paths are fenced while the dedicated scenario is active.
 *
 * A line cohort is deliberately split into primary and secondary definitions:
 * one canonical source row represents one user, while its secondary-line
 * attributes preserve the 10% second-line relationship without multiplying
 * the 11M user watermark into duplicate ingestion records.
 */
export async function ensureCanonicalSimulationDraftCohorts(input: {
  projectId: string; runId: string; generationFence: number; ingestionJobId: string; actorId: string | null;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await assertCanonicalSimulationBridgeFence(client, input.projectId, {
      runId: input.runId, generationFence: input.generationFence,
    });
    const ingestion = await client.query<any>(
      `SELECT state,checkpoint FROM migration_ingestion_jobs
        WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [input.ingestionJobId, input.projectId],
    );
    if (ingestion.rows[0]?.state !== "completed" ||
        asObject(ingestion.rows[0]?.checkpoint).canonicalSimulationRunId !== input.runId) {
      throw new MigrationError("Draft scenario cohorts require this run's completed canonical watermark", 409, "SIMULATION_COHORT_WATERMARK_UNVERIFIED");
    }
    const plans = await client.query<{ commercial_revision_id: string; stable_key: string; revision: number }>(
      `SELECT commercial_revision_id,stable_key,revision
         FROM migration_simulation_run_plans WHERE run_id=$1 ORDER BY plan_slot`,
      [input.runId],
    );
    const definitions: Array<{
      key: string; name: string;
      filters: Array<{ attribute: string; type: "string" | "boolean"; operator: "equals"; value: string | boolean }>;
      required: string[];
    }> = [
      ...["consumer", "business", "other_wireless"].map((value) => ({
        key: `segment:${value}`, name: `Synthetic scenario — segment: ${value.replace("_", " ")}`,
        filters: [{ attribute: "segment", type: "string" as const, operator: "equals" as const, value }],
        required: ["accountId", "userId", "lineId", "segment", "accountStatus", "expiryAt"],
      })),
      ...["active", "pending_activation", "suspended", "expired", "terminated", "porting", "fraud_hold", "unknown"].map((value) => ({
        key: `lifecycle:${value}`, name: `Synthetic scenario — lifecycle: ${value.replaceAll("_", " ")}`,
        filters: [{ attribute: "lifecycle", type: "string" as const, operator: "equals" as const, value }],
        required: ["accountId", "userId", "lineId", "lifecycle", "accountStatus", "expiryAt"],
      })),
      ...plans.rows.map((plan) => ({
        key: `plan:${plan.commercial_revision_id}`,
        name: `Synthetic scenario — source plan: ${plan.stable_key} r${Number(plan.revision)}`,
        filters: [{ attribute: "productId", type: "string" as const, operator: "equals" as const, value: plan.commercial_revision_id }],
        required: ["accountId", "userId", "lineId", "productId", "accountStatus", "expiryAt"],
      })),
      ...["handset", "data_only", "fwa", "iot"].flatMap((value) => [
        {
          key: `primary-line:${value}`, name: `Synthetic scenario — primary line type: ${value.replace("_", " ")}`,
          filters: [{ attribute: "lineType", type: "string" as const, operator: "equals" as const, value }],
          required: ["accountId", "userId", "primaryLineId", "lineType", "accountStatus", "expiryAt"],
        },
        {
          key: `secondary-line:${value}`, name: `Synthetic scenario — secondary line type: ${value.replace("_", " ")}`,
          filters: [
            { attribute: "hasSecondaryLine", type: "boolean" as const, operator: "equals" as const, value: true },
            { attribute: "secondaryLineType", type: "string" as const, operator: "equals" as const, value },
          ],
          required: ["accountId", "userId", "secondaryLineId", "secondaryLineType", "accountStatus", "expiryAt"],
        },
      ]),
    ];
    let inserted = 0;
    for (const definition of definitions) {
      const rules = {
        requiredAttributes: definition.required,
        filters: definition.filters,
        simulationOwned: true,
        simulationRunId: input.runId,
        simulationCohortKey: definition.key,
        sourceWatermark: input.ingestionJobId,
      };
      const result = await client.query(
        `INSERT INTO migration_cohorts(id,project_id,name,rules,grouping_policy,created_by)
         SELECT $1,$2,$3,$4::jsonb,$5::jsonb,$6
          WHERE NOT EXISTS (
            SELECT 1 FROM migration_cohorts
             WHERE project_id=$2 AND rules->>'simulationRunId'=$7
               AND rules->>'simulationCohortKey'=$8
          )`,
        [
          randomUUID(), input.projectId, definition.name, JSON.stringify(rules),
          JSON.stringify({ wholeAccountRequired: false, multiLineBoundary: "line", simulationOwned: true }),
          input.actorId, input.runId, definition.key,
        ],
      );
      inserted += result.rowCount ?? 0;
    }
    await audit(input.projectId, input.actorId, "simulation_draft_cohorts_ready", {
      runId: input.runId, ingestionJobId: input.ingestionJobId, inserted, totalDefinitions: definitions.length, synthetic: true,
    }, client);
    await client.query("COMMIT");
    return { inserted, totalDefinitions: definitions.length, synthetic: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function assertCanonicalSimulationCompletionFence(
  client: Pick<typeof sessionPool, "query">,
  input: { projectId: string; runId: string; generationFence: number },
) {
  const state = await client.query<{ execution_mode: string; active_run_id: string | null; generation_fence: number }>(
    `SELECT execution_mode,active_run_id,generation_fence
       FROM migration_simulation_project_state WHERE project_id=$1 FOR UPDATE`,
    [input.projectId],
  );
  const run = await client.query<{ id: string; state: string; generation_fence: number; canonical_ingestion_job_id: string | null }>(
    `SELECT id,state,generation_fence,canonical_ingestion_job_id
       FROM migration_simulation_runs WHERE id=$1 AND project_id=$2 FOR UPDATE`,
    [input.runId, input.projectId],
  );
  const projectState = state.rows[0];
  const simulationRun = run.rows[0];
  if (!projectState || !simulationRun || projectState.execution_mode !== "simulation" ||
      projectState.active_run_id !== input.runId || simulationRun.state !== "complete" ||
      Number(projectState.generation_fence) !== input.generationFence ||
      Number(simulationRun.generation_fence) !== input.generationFence ||
      !simulationRun.canonical_ingestion_job_id) {
    throw new MigrationError("Simulation completion was reset, replaced, or fenced before cohort summary persistence", 409, "SIMULATION_COHORT_SUMMARY_FENCED");
  }
  return simulationRun;
}

/** Queue one durable job that calculates one real-engine preview per pass. */
export async function queueCanonicalSimulationCohortSummaries(input: {
  projectId: string; runId: string; generationFence: number;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await assertCanonicalSimulationCompletionFence(client, input);
    const active = await client.query<{ id: string }>(
      `SELECT id FROM migration_simulation_jobs
        WHERE run_id=$1 AND kind='cohort_summary' AND state IN ('queued','leased')
        FOR UPDATE`,
      [input.runId],
    );
    if (active.rows[0]) {
      await client.query("COMMIT");
      return { id: active.rows[0].id, queued: false };
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
       VALUES($1,$2,$3,'cohort_summary',$4,'{"oneCohortPerPass":true}'::jsonb)`,
      [id, input.projectId, input.runId, input.generationFence],
    );
    await client.query("COMMIT");
    return { id, queued: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Computes and persists one owned cohort's eligibility counters. The expensive
 * aggregate is delegated to `cohortPreview`, exactly as an Owner preview is;
 * subsequent status reads use migration_simulation_cohort_summaries instead.
 */
export async function summarizeCanonicalSimulationCohortPass(input: {
  projectId: string; runId: string; generationFence: number; actorId: string | null;
}) {
  const selection = await sessionPool.connect();
  let selected: { cohortId: string; ingestionJobId: string } | null = null;
  try {
    await selection.query("BEGIN");
    const run = await assertCanonicalSimulationCompletionFence(selection, input);
    const cohort = await selection.query<{ id: string }>(
      `SELECT c.id
         FROM migration_cohorts c
        WHERE c.project_id=$1 AND c.status='draft'
          AND c.rules->>'simulationRunId'=$2
          AND NOT EXISTS (
            SELECT 1 FROM migration_simulation_cohort_summaries ss
             WHERE ss.run_id=$2 AND ss.cohort_id=c.id
          )
        ORDER BY c.id
        LIMIT 1
        FOR UPDATE`,
      [input.projectId, input.runId],
    );
    selected = cohort.rows[0] && run.canonical_ingestion_job_id
      ? { cohortId: cohort.rows[0].id, ingestionJobId: run.canonical_ingestion_job_id } : null;
    await selection.query("COMMIT");
  } catch (error) {
    await selection.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    selection.release();
  }
  if (!selected) return { complete: true, more: false, summarized: null };

  // This is the only population aggregate in a worker pass, and it uses the
  // same deterministic SQL as the Owner preview route.
  const preview = await cohortPreview(input.projectId, selected.cohortId, selected.ingestionJobId);
  const persist = await sessionPool.connect();
  try {
    await persist.query("BEGIN");
    await assertCanonicalSimulationCompletionFence(persist, input);
    await persist.query(
      `INSERT INTO migration_simulation_cohort_summaries
       (run_id,cohort_id,source_watermark,eligible_count,blocked_count,unknown_count,total_count,calculated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT(run_id,cohort_id) DO NOTHING`,
      [
        input.runId, selected.cohortId, selected.ingestionJobId,
        preview.eligible, preview.blocked, preview.unknown, preview.total,
      ],
    );
    await persist.query("COMMIT");
    return {
      complete: false, more: true, summarized: {
        cohortId: selected.cohortId, eligible: preview.eligible, blocked: preview.blocked,
        unknown: preview.unknown, total: preview.total,
      },
    };
  } catch (error) {
    await persist.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    persist.release();
  }
}

/**
 * Removes only source data owned by one fenced simulation bridge. Immutable
 * ordinary snapshots/waves are never deleted: their presence is a hard stop
 * that requires Owner investigation rather than destructive trigger bypasses.
 */
export async function cleanupCanonicalSimulationBridge(input: {
  projectId: string; runId: string; generationFence: number; ingestionJobId: string; actorId: string | null;
  /** Durable cleanup worker cursor. Source keys are run-namespaced and stable. */
  afterSourceKey?: string | null;
}) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const state = await client.query<any>(
      `SELECT execution_mode,active_run_id,generation_fence
         FROM migration_simulation_project_state WHERE project_id=$1 FOR UPDATE`,
      [input.projectId],
    );
    const run = await client.query<any>(
      `SELECT id,state,generation_fence,canonical_ingestion_job_id
         FROM migration_simulation_runs WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [input.runId, input.projectId],
    );
    const projectState = state.rows[0];
    const simulationRun = run.rows[0];
    if (!projectState || !simulationRun || projectState.execution_mode !== "simulation" ||
        projectState.active_run_id !== input.runId ||
        !["clearing", "awaiting_canonical_cleanup"].includes(simulationRun.state) ||
        Number(projectState.generation_fence) !== input.generationFence ||
        Number(simulationRun.generation_fence) !== input.generationFence ||
        simulationRun.canonical_ingestion_job_id !== input.ingestionJobId) {
      throw new MigrationError("Canonical cleanup acknowledgement is stale, fenced, or cross-project", 409, "SIMULATION_CANONICAL_CLEANUP_FENCED");
    }
    // Do not circumvent the immutable-snapshot triggers. Normal real workflow
    // operations are blocked for simulations, so this should remain zero.
    const references = await client.query<{ count: string }>(
      `SELECT (
         (SELECT count(*) FROM migration_cohort_members cm
           JOIN migration_ingestion_records r ON r.id=cm.ingestion_record_id
          WHERE r.project_id=$1 AND r.ingestion_job_id=$2) +
         (SELECT count(*) FROM migration_wave_members wm
           JOIN migration_ingestion_records r ON r.id=wm.ingestion_record_id
          WHERE r.project_id=$1 AND r.ingestion_job_id=$2)
       )::text AS count`,
      [input.projectId, input.ingestionJobId],
    );
    if (Number(references.rows[0]?.count ?? 0) > 0) {
      throw new MigrationError(
        "Canonical simulation records are referenced by an immutable ordinary snapshot or wave; cleanup will not delete Owner history",
        409,
        "SIMULATION_CANONICAL_IMMUTABLE_REFERENCE",
      );
    }
    const ownedNonDraft = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM migration_cohorts
        WHERE project_id=$1 AND rules->>'simulationRunId'=$2 AND status <> 'draft'`,
      [input.projectId, input.runId],
    );
    if (Number(ownedNonDraft.rows[0]?.count ?? 0) > 0) {
      throw new MigrationError(
        "A simulation-owned cohort is no longer a draft; cleanup will not delete immutable Owner history",
        409,
        "SIMULATION_CANONICAL_IMMUTABLE_REFERENCE",
      );
    }
    // A reset and bridge append lock the same project/run rows. The fence was
    // incremented before this cleanup job was queued, so no later append can
    // pass its in-transaction fence check while these deletes execute. Delete
    // at most 10,000 source records and persist the returned keyset cursor in
    // the cleanup worker checkpoint; never hold an 11M-row delete transaction.
    const deleted = await client.query<{ count: string; next_after_source_key: string | null }>(
      `WITH selected AS (
         SELECT id,source_key FROM migration_ingestion_records
          WHERE project_id=$1 AND ingestion_job_id=$2
            AND ($3::text IS NULL OR source_key>$3)
          ORDER BY source_key
          LIMIT 10000
       ), removed AS (
         DELETE FROM migration_ingestion_records r
          USING selected s WHERE r.id=s.id
          RETURNING s.source_key
       )
       SELECT count(*)::text AS count,max(source_key) AS next_after_source_key FROM removed`,
      [input.projectId, input.ingestionJobId, input.afterSourceKey ?? null],
    );
    const removed = Number(deleted.rows[0]?.count ?? 0);
    const nextAfterSourceKey = deleted.rows[0]?.next_after_source_key ?? null;
    if (removed > 0) {
      await client.query("COMMIT");
      return {
        runId: input.runId, ingestionJobId: input.ingestionJobId, acknowledged: false,
        more: true, deletedRecords: removed, nextAfterSourceKey, synthetic: true,
      };
    }
    await client.query(`DELETE FROM migration_ingestion_chunks WHERE ingestion_job_id=$1`, [input.ingestionJobId]);
    // Never touch Owner-created cohorts or any frozen/archived cohort. The
    // summary FK cascades only from these simulation-owned draft definitions,
    // releasing its watermark reference before the owned ingestion job goes.
    await client.query(
      `DELETE FROM migration_cohorts
        WHERE project_id=$1 AND status='draft' AND rules->>'simulationRunId'=$2`,
      [input.projectId, input.runId],
    );
    await client.query(
      `UPDATE migration_simulation_runs
          SET canonical_ingestion_job_id=NULL,canonical_boundary_state='cleared',
              state='clearing',updated_at=now()
        WHERE id=$1`,
      [input.runId],
    );
    await client.query(`DELETE FROM migration_ingestion_jobs WHERE id=$1 AND project_id=$2`, [input.ingestionJobId, input.projectId]);
    await audit(input.projectId, input.actorId, "simulation_canonical_cleanup_acknowledged", {
      runId: input.runId, ingestionJobId: input.ingestionJobId, synthetic: true,
      retained: "immutable simulation summary archive only",
    }, client);
    await client.query("COMMIT");
    return {
      runId: input.runId, ingestionJobId: input.ingestionJobId, acknowledged: true,
      more: false, deletedRecords: 0, nextAfterSourceKey: null, synthetic: true,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createSyntheticRehearsal(projectId: string, actorId: string, records: number) {
  await assertProject(projectId);
  const id = randomUUID();
  await sessionPool.query(
    `INSERT INTO migration_worker_jobs(id,project_id,kind,payload,checkpoint,max_attempts)
     VALUES($1,$2,'synthetic_rehearsal',$3::jsonb,'{"processed":0}'::jsonb,3)`,
    [id, projectId, JSON.stringify({ records, synthetic: true, createdAt: nowIso() })],
  );
  await audit(projectId, actorId, "synthetic_rehearsal_queued", { jobId: id, records });
  return { id, state: "queued", synthetic: true };
}

export async function queueReconciliation(projectId: string, actorId: string, waveId?: string | null) {
  await assertProject(projectId);
  if (waveId) {
    const wave = await sessionPool.query(`SELECT id FROM migration_waves WHERE id=$1 AND project_id=$2`, [waveId, projectId]);
    if (!wave.rows[0]) throw new MigrationError("Wave not found", 404, "WAVE_NOT_FOUND");
  }
  const id = randomUUID();
  await sessionPool.query(
    `INSERT INTO migration_worker_jobs(id,project_id,kind,payload,checkpoint,max_attempts)
     VALUES($1,$2,'reconciliation',$3::jsonb,'{"state":"awaiting_certified_read"}'::jsonb,3)`,
    [id, projectId, JSON.stringify({ waveId: waveId ?? null, providerRead: "unavailable" })],
  );
  await audit(projectId, actorId, "reconciliation_queued", { jobId: id, waveId: waveId ?? null });
  return { id, state: "queued", providerRead: "unavailable" };
}

/**
 * Circuit-breaker persistence is deliberately ordered before notification.
 * It only fences live waves: planning/dry-run inspection remains available.
 * No accepted external operation is represented as cancelled.
 */
export async function fenceLiveWavesForEvidence(projectId: string, actorId: string | null, gate: { outcome: MigrationGateOutcome; reasons: string[] }) {
  if (gate.outcome === "pass") return { paused: 0 };
  const result = await sessionPool.query(
    `UPDATE migration_waves SET state='paused',
       paused_reason=$1,updated_at=now()
     WHERE project_id=$2 AND mode='live' AND state IN ('scheduled','running')`,
    [`Evidence circuit breaker (${gate.outcome}): ${gate.reasons.join("; ").slice(0, 400)}`, projectId],
  );
  await audit(projectId, actorId, "evidence_circuit_breaker", { outcome: gate.outcome, reasons: gate.reasons, paused: result.rowCount ?? 0 });
  return { paused: result.rowCount ?? 0 };
}

export async function listRuns(projectId: string) {
  await assertProject(projectId);
  const [waves, jobs, members] = await Promise.all([
    sessionPool.query(`SELECT id,mode,state,paused_reason,created_at,updated_at FROM migration_waves WHERE project_id=$1 ORDER BY created_at DESC`, [projectId]),
    sessionPool.query(`SELECT id,kind,state,checkpoint,attempts,last_error,created_at,updated_at FROM migration_worker_jobs WHERE project_id=$1 ORDER BY created_at DESC`, [projectId]),
    sessionPool.query(`SELECT wm.state,count(*)::int AS count FROM migration_wave_members wm JOIN migration_waves w ON w.id=wm.wave_id WHERE w.project_id=$1 GROUP BY wm.state`, [projectId]),
  ]);
  return { waves: waves.rows.map((x) => ({ ...x, liveWritesEnabled: false })), jobs: jobs.rows, memberStates: members.rows,
    fulfillmentEvidence: { source: "existing_certification_read_seam", status: "not queried by migration worker", certified: false },
    verificationEvidence: { source: "tester_self_report", status: "not certified for migration approval", certified: false } };
}