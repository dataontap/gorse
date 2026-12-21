/**
 * Owner-maintained migration governance register.
 *
 * This repository is planning metadata only. It intentionally has no adapter,
 * routing, network, cohort, fulfillment, or provider client dependency.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sessionPool } from "@shared/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const entryKeySchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{1,119}$/);
const textSchema = z.string().trim().min(1).max(1_000);
const ownerSchema = z.string().trim().min(1).max(160);

export const governanceSectionSchema = z.enum([
  "dependency",
  "open_decision",
  "lifecycle_ownership",
  "staged_runbook",
  "pre_cutover_cleanup",
  "post_cutover_compensation",
  "irreversible_boundary",
]);
export const governanceStatusSchema = z.enum([
  "unresolved", "proposed", "verified", "blocked", "not_started", "in_progress", "complete",
]);
export type GovernanceSection = z.infer<typeof governanceSectionSchema>;
export type GovernanceStatus = z.infer<typeof governanceStatusSchema>;

const sharedPayload = {
  summary: textSchema,
  evidenceReference: z.string().trim().min(1).max(300).optional(),
};
const payloadSchemas = {
  dependency: z.object({
    ...sharedPayload,
    dependencyType: z.enum(["connectivity_iam", "extraction", "identity_joinability", "account_boundary", "adapter_certification", "vendor_recovery", "other"]),
    affectedPlatform: ownerSchema,
  }).strict(),
  open_decision: z.object({
    ...sharedPayload,
    decisionArea: z.enum(["population_scope", "routing_sequence", "identity_policy", "recovery_policy", "source_contract", "other"]),
    decisionOwner: ownerSchema,
  }).strict(),
  lifecycle_ownership: z.object({
    ...sharedPayload,
    domain: z.enum(["identity", "subscriber_account", "catalog", "billing", "service", "network_routing", "porting", "legacy_service"]),
    currentOwner: ownerSchema,
    targetOwner: ownerSchema,
    coexistenceMode: z.enum(["unresolved", "legacy_only", "scoped_dual_operation", "target_only"]),
    routingState: z.enum(["unresolved", "no_routing_change", "scope_validation_required"]),
  }).strict(),
  staged_runbook: z.object({
    ...sharedPayload,
    stage: z.enum(["profiling", "simulation", "staging", "canary", "wave"]),
    entryCondition: textSchema,
    exitCondition: textSchema,
  }).strict(),
  pre_cutover_cleanup: z.object({
    ...sharedPayload,
    cleanupArea: z.enum(["staging_identity", "staging_data", "submission_fence", "reconciliation", "other"]),
    validationRequired: textSchema,
  }).strict(),
  post_cutover_compensation: z.object({
    ...sharedPayload,
    trigger: textSchema,
    affectedScope: z.enum(["member", "cohort", "wave", "project"]),
    vendorSupportRequired: z.boolean(),
  }).strict(),
  irreversible_boundary: z.object({
    ...sharedPayload,
    platform: ownerSchema,
    irreversibleAction: textSchema,
    recoveryBlocker: textSchema,
    vendorRecoveryStatus: z.enum(["unresolved", "requested", "verified", "unsupported"]),
  }).strict(),
} as const;

const entryEnvelope = {
  entryKey: entryKeySchema,
  title: z.string().trim().min(1).max(180),
  status: governanceStatusSchema,
};
export const governanceEntryInputSchema = z.discriminatedUnion("section", [
  z.object({ section: z.literal("dependency"), ...entryEnvelope, data: payloadSchemas.dependency }).strict(),
  z.object({ section: z.literal("open_decision"), ...entryEnvelope, data: payloadSchemas.open_decision }).strict(),
  z.object({ section: z.literal("lifecycle_ownership"), ...entryEnvelope, data: payloadSchemas.lifecycle_ownership }).strict(),
  z.object({ section: z.literal("staged_runbook"), ...entryEnvelope, data: payloadSchemas.staged_runbook }).strict(),
  z.object({ section: z.literal("pre_cutover_cleanup"), ...entryEnvelope, data: payloadSchemas.pre_cutover_cleanup }).strict(),
  z.object({ section: z.literal("post_cutover_compensation"), ...entryEnvelope, data: payloadSchemas.post_cutover_compensation }).strict(),
  z.object({ section: z.literal("irreversible_boundary"), ...entryEnvelope, data: payloadSchemas.irreversible_boundary }).strict(),
]);
export type GovernanceEntryInput = z.infer<typeof governanceEntryInputSchema>;

export class MigrationGovernanceError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "GOVERNANCE_INVALID") {
    super(message);
    this.name = "MigrationGovernanceError";
  }
}

export type GovernanceEntry = GovernanceEntryInput & {
  id: string;
  projectId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type GovernanceHistoryEntry = GovernanceEntry & {
  action: "created" | "updated";
  changedAt: string;
};

type Row = Record<string, unknown>;

function requireProjectId(value: string): string {
  if (!UUID_RE.test(String(value || ""))) throw new MigrationGovernanceError("Invalid migration project id");
  return value;
}
function toIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}
function asPayload(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}
function payloadFor(section: GovernanceSection, value: unknown) {
  return payloadSchemas[section].parse(asPayload(value));
}
function entryFromRow(row: Row): GovernanceEntry {
  const section = governanceSectionSchema.parse(row.section);
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    section,
    entryKey: entryKeySchema.parse(row.entry_key),
    title: String(row.title),
    status: governanceStatusSchema.parse(row.status),
    data: payloadFor(section, row.payload),
    version: Number(row.version),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  } as GovernanceEntry;
}
function historyFromRow(row: Row): GovernanceHistoryEntry {
  const entry = entryFromRow(row);
  return {
    ...entry,
    action: z.enum(["created", "updated"]).parse(row.action),
    changedAt: toIso(row.created_at),
  };
}
async function assertProject(projectId: string): Promise<void> {
  const found = await sessionPool.query("SELECT id FROM migration_projects WHERE id=$1", [projectId]);
  if (!found.rows[0]) throw new MigrationGovernanceError("Migration project not found", 404, "PROJECT_NOT_FOUND");
}

/**
 * Readable, sanitized unresolved governance topics for precisely the two
 * existing scoped projects. INSERT ... ON CONFLICT preserves every Owner edit.
 */
const initialTopics: GovernanceEntryInput[] = [
  {
    section: "dependency", entryKey: "connectivity-iam", title: "Connectivity and IAM dependency", status: "unresolved",
    data: { dependencyType: "connectivity_iam", affectedPlatform: "Source and target platforms", summary: "Access scope and approval remain to be evidenced." },
  },
  {
    section: "dependency", entryKey: "extraction-mechanism", title: "Source extraction mechanism", status: "unresolved",
    data: { dependencyType: "extraction", affectedPlatform: "Source platform", summary: "Approved extraction mechanism and data contract remain unresolved." },
  },
  {
    section: "dependency", entryKey: "identity-joinability", title: "Source-to-target identity joinability", status: "unresolved",
    data: { dependencyType: "identity_joinability", affectedPlatform: "Source and target platforms", summary: "Identity linkage requires an evidenced, Owner-approved rule." },
  },
  {
    section: "dependency", entryKey: "account-boundaries", title: "Multi-line account boundaries", status: "unresolved",
    data: { dependencyType: "account_boundary", affectedPlatform: "Source platform", summary: "Account grouping and cross-line boundaries remain unresolved." },
  },
  {
    section: "open_decision", entryKey: "population-scope", title: "Population and cohort scope", status: "unresolved",
    data: { decisionArea: "population_scope", decisionOwner: "Owner", summary: "No operational cohort, population assignment, pilot size, or threshold is defined." },
  },
  {
    section: "open_decision", entryKey: "routing-sequence", title: "Routing and coexistence sequence", status: "unresolved",
    data: { decisionArea: "routing_sequence", decisionOwner: "Owner", summary: "Per-platform sequencing and validation must be evidenced before any routing change." },
  },
  {
    section: "open_decision", entryKey: "recovery-policy", title: "Recovery and reversal policy", status: "unresolved",
    data: { decisionArea: "recovery_policy", decisionOwner: "Owner", summary: "Vendor-supported recovery proof is required; code rollback is not subscriber recovery." },
  },
  {
    section: "lifecycle_ownership", entryKey: "identity-coexistence", title: "Identity lifecycle ownership and coexistence", status: "unresolved",
    data: {
      domain: "identity", currentOwner: "Legacy BrandVNO for unmigrated scoped identities", targetOwner: "BOSS/Kloudville for approved migrated identities",
      coexistenceMode: "scoped_dual_operation", routingState: "no_routing_change",
      summary: "Coexistence is scoped; no global switchover or uncontrolled dual write is authorized.",
    },
  },
  {
    section: "lifecycle_ownership", entryKey: "network-routing", title: "Network routing lifecycle ownership", status: "unresolved",
    data: {
      domain: "network_routing", currentOwner: "Existing platform routing", targetOwner: "Unresolved pending certified target routing ownership",
      coexistenceMode: "unresolved", routingState: "scope_validation_required",
      summary: "This register cannot issue routing or network writes.",
    },
  },
  ...(["profiling", "simulation", "staging", "canary", "wave"] as const).map((stage): GovernanceEntryInput => ({
    section: "staged_runbook", entryKey: `stage-${stage}`, title: `${stage[0].toUpperCase()}${stage.slice(1)} stage runbook`, status: "not_started",
    data: {
      stage, entryCondition: "Owner-approved evidence for this stage is required.",
      exitCondition: "Owner decision and documented evidence are required before any subsequent stage.",
      summary: "Planning-only staged runbook; no threshold, pilot size, or live action is implied.",
    },
  })),
  {
    section: "pre_cutover_cleanup", entryKey: "staging-cleanup", title: "Pre-cutover staging cleanup", status: "not_started",
    data: {
      cleanupArea: "staging_data", validationRequired: "Validate that staging artifacts and submission fences are isolated before cutover consideration.",
      summary: "Pre-cutover cleanup is distinct from post-cutover compensation and does not alter routing.",
    },
  },
  {
    section: "post_cutover_compensation", entryKey: "post-cutover-compensation", title: "Post-cutover compensation", status: "unresolved",
    data: {
      trigger: "Verified affected-scope issue after cutover with an Owner-approved, vendor-supported recovery path.",
      affectedScope: "member", vendorSupportRequired: true,
      summary: "Compensation is not automatic reversal and must not claim to undo submitted provider work.",
    },
  },
  ...(["Legacy BrandVNO", "BOSS", "Kloudville"] as const).map((platform): GovernanceEntryInput => ({
    section: "irreversible_boundary", entryKey: `irreversible-${platform.toLowerCase().replace(/\s+/g, "-")}`,
    title: `${platform} irreversible boundary and recovery blocker`, status: "unresolved",
    data: {
      platform, irreversibleAction: "Irreversible boundary is not evidenced.",
      recoveryBlocker: "Vendor-supported recovery procedure and sequencing are unresolved.",
      vendorRecoveryStatus: "unresolved",
      summary: "No cutover or routing change is authorized until this platform-specific boundary is proven.",
    },
  })),
];

export async function ensureInitialMigrationGovernance(): Promise<void> {
  let projects: Array<{ id: string }> = [];
  try {
    const result = await sessionPool.query<{ id: string }>(
      "SELECT id FROM migration_projects WHERE seed_key IN ($1,$2)",
      ["task-858-legacy-brandvno-boss-kv", "task-858-melissa-mexico-boss-kv"],
    );
    projects = result.rows;
  } catch {
    throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
  }
  for (const project of projects) {
    for (const topic of initialTopics) {
      try {
        await sessionPool.query(
          `WITH inserted AS (
             INSERT INTO migration_governance_entries
               (id,project_id,section,entry_key,title,status,version,payload)
             VALUES ($1,$2,$3,$4,$5,$6,1,$7::jsonb)
             ON CONFLICT (project_id,section,entry_key) DO NOTHING
             RETURNING id,project_id,section,entry_key,title,status,version,payload,created_at
           )
           INSERT INTO migration_governance_entry_history
             (id,entry_id,project_id,version,action,section,entry_key,title,status,payload,changed_by,created_at)
           SELECT $8,id,project_id,version,'created',section,entry_key,title,status,payload,NULL,created_at FROM inserted`,
          [randomUUID(), project.id, topic.section, topic.entryKey, topic.title, topic.status, JSON.stringify(topic.data), randomUUID()],
        );
      } catch {
        throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
      }
    }
  }
}

export async function listGovernanceEntries(projectIdInput: string): Promise<GovernanceEntry[]> {
  const projectId = requireProjectId(projectIdInput);
  await assertProject(projectId);
  try {
    const result = await sessionPool.query(
      `SELECT id,project_id,section,entry_key,title,status,version,payload,created_at,updated_at
       FROM migration_governance_entries WHERE project_id=$1
       ORDER BY section, created_at, entry_key`,
      [projectId],
    );
    return result.rows.map(entryFromRow);
  } catch (error) {
    if (error instanceof MigrationGovernanceError) throw error;
    throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
  }
}

export async function listGovernanceHistory(projectIdInput: string, entryId: string): Promise<GovernanceHistoryEntry[]> {
  const projectId = requireProjectId(projectIdInput);
  if (!UUID_RE.test(String(entryId || ""))) throw new MigrationGovernanceError("Invalid governance entry id");
  try {
    const result = await sessionPool.query(
      `SELECT h.entry_id AS id,h.project_id,h.section,h.entry_key,h.title,h.status,h.version,h.payload,
              h.action,h.created_at,h.created_at AS updated_at
       FROM migration_governance_entry_history h
       WHERE h.project_id=$1 AND h.entry_id=$2 ORDER BY h.version DESC`,
      [projectId, entryId],
    );
    if (!result.rows.length) {
      const exists = await sessionPool.query("SELECT id FROM migration_governance_entries WHERE id=$1 AND project_id=$2", [entryId, projectId]);
      if (!exists.rows[0]) throw new MigrationGovernanceError("Governance entry not found", 404, "GOVERNANCE_NOT_FOUND");
    }
    return result.rows.map(historyFromRow);
  } catch (error) {
    if (error instanceof MigrationGovernanceError) throw error;
    throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
  }
}

export async function createGovernanceEntry(projectIdInput: string, actorId: string, input: GovernanceEntryInput): Promise<GovernanceEntry> {
  const projectId = requireProjectId(projectIdInput);
  const entry = governanceEntryInputSchema.parse(input);
  await assertProject(projectId);
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO migration_governance_entries
        (id,project_id,section,entry_key,title,status,version,payload,created_by,updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,1,$7::jsonb,$8,$8)
       RETURNING id,project_id,section,entry_key,title,status,version,payload,created_at,updated_at`,
      [randomUUID(), projectId, entry.section, entry.entryKey, entry.title, entry.status, JSON.stringify(entry.data), actorId],
    );
    const row = result.rows[0] as Row;
    await client.query(
      `INSERT INTO migration_governance_entry_history
        (id,entry_id,project_id,version,action,section,entry_key,title,status,payload,changed_by)
       VALUES ($1,$2,$3,$4,'created',$5,$6,$7,$8,$9::jsonb,$10)`,
      [randomUUID(), row.id, projectId, row.version, row.section, row.entry_key, row.title, row.status, JSON.stringify(row.payload), actorId],
    );
    await client.query("COMMIT");
    return entryFromRow(row);
  } catch (error: any) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error?.code === "23505") throw new MigrationGovernanceError("A governance entry with this section and key already exists", 409, "GOVERNANCE_DUPLICATE");
    if (error instanceof MigrationGovernanceError || error instanceof z.ZodError) throw error;
    throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
  } finally {
    client.release();
  }
}

export async function updateGovernanceEntry(input: {
  projectId: string; entryId: string; actorId: string; expectedVersion: number; entry: GovernanceEntryInput;
}): Promise<GovernanceEntry> {
  const projectId = requireProjectId(input.projectId);
  if (!UUID_RE.test(String(input.entryId || ""))) throw new MigrationGovernanceError("Invalid governance entry id");
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) throw new MigrationGovernanceError("A current entry version is required");
  const entry = governanceEntryInputSchema.parse(input.entry);
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE migration_governance_entries
       SET section=$1,entry_key=$2,title=$3,status=$4,payload=$5::jsonb,version=version+1,updated_by=$6,updated_at=now()
       WHERE id=$7 AND project_id=$8 AND version=$9
       RETURNING id,project_id,section,entry_key,title,status,version,payload,created_at,updated_at`,
      [entry.section, entry.entryKey, entry.title, entry.status, JSON.stringify(entry.data), input.actorId, input.entryId, projectId, input.expectedVersion],
    );
    if (!result.rows[0]) {
      const exists = await client.query("SELECT id FROM migration_governance_entries WHERE id=$1 AND project_id=$2", [input.entryId, projectId]);
      throw new MigrationGovernanceError(
        exists.rows[0] ? "Governance entry changed by another Owner; refresh before saving" : "Governance entry not found",
        exists.rows[0] ? 409 : 404,
        exists.rows[0] ? "GOVERNANCE_VERSION_CONFLICT" : "GOVERNANCE_NOT_FOUND",
      );
    }
    const row = result.rows[0] as Row;
    await client.query(
      `INSERT INTO migration_governance_entry_history
        (id,entry_id,project_id,version,action,section,entry_key,title,status,payload,changed_by)
       VALUES ($1,$2,$3,$4,'updated',$5,$6,$7,$8,$9::jsonb,$10)`,
      [randomUUID(), row.id, projectId, row.version, row.section, row.entry_key, row.title, row.status, JSON.stringify(row.payload), input.actorId],
    );
    await client.query("COMMIT");
    return entryFromRow(row);
  } catch (error: any) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error?.code === "23505") throw new MigrationGovernanceError("A governance entry with this section and key already exists", 409, "GOVERNANCE_DUPLICATE");
    if (error instanceof MigrationGovernanceError || error instanceof z.ZodError) throw error;
    throw new MigrationGovernanceError("Migration governance storage is unavailable", 503, "GOVERNANCE_UNAVAILABLE");
  } finally {
    client.release();
  }
}