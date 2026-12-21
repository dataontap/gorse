import { createHash, randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  canonicalMigrationJson,
} from "@shared/migration";
import {
  initialSimulationSeedKeys,
  simulationDefaults,
  simulationScenarioVersion,
  type MigrationSimulationStatus,
  type SimulationCapacityMeasurement,
  type SimulationCatalogSelection,
} from "@shared/migration-simulation";

type Queryable = Pick<typeof sessionPool, "query">;
type TransactionClient = Queryable & { release(): void };
const ALLOWED = new Set<string>(initialSimulationSeedKeys);
const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const MIN_RESERVE_BYTES = 15 * GIB;

export class MigrationSimulationError extends Error {
  constructor(message: string, readonly status = 409, readonly code = "SIMULATION_BLOCKED") {
    super(message);
    this.name = "MigrationSimulationError";
  }
}

export function scenarioForSeed(seedKey: string) {
  const scenario = simulationDefaults[seedKey as keyof typeof simulationDefaults];
  if (!scenario || !("users" in scenario)) {
    throw new MigrationSimulationError("Synthetic population is not available for this migration project", 404, "SIMULATION_PROJECT_NOT_ALLOWED");
  }
  return scenario;
}

export function estimateSimulationCapacity(seedKey: string) {
  const scenario = scenarioForSeed(seedKey);
  // Deliberately conservative planning estimate, not a claim about a remote
  // database. It includes compact table/index working headroom plus a scaled
  // canonical-ingestion bridge allowance; frozen cohorts/backups remain out
  // of scope and must be measured independently.
  const compactDataBytes = scenario.users * 176 + scenario.lines * 112 + scenario.users * 28;
  const indexAndMaintenanceBytes = Math.ceil(compactDataBytes * 1.15);
  // Canonical bridge is a distinct, accepted-record-per-user boundary. The
  // estimate is scaled from a deliberately conservative 50 GiB / 11M users;
  // it is planning headroom, not a claim that a remote DB has that storage.
  const canonicalBridgeBytes = Math.ceil(50 * GIB * scenario.users / 11_000_000);
  const reserveBytes = MIN_RESERVE_BYTES;
  const requiredBytes = compactDataBytes + indexAndMaintenanceBytes + canonicalBridgeBytes + reserveBytes;
  return {
    users: scenario.users,
    lines: scenario.lines,
    estimatedCompactDataBytes: compactDataBytes,
    estimatedIndexAndMaintenanceBytes: indexAndMaintenanceBytes,
    estimatedCanonicalBridgeBytes: canonicalBridgeBytes,
    reserveBytes,
    requiredBytes,
    requiredGiB: Number((requiredBytes / (1024 ** 3)).toFixed(2)),
    assumptions: [
      "Compact normalized simulation users/lines only; no copied JSON source payload per line.",
      "Includes a scaled canonical ingestion bridge allowance; excludes frozen cohorts, backups, WAL, and concurrent application usage.",
      "A measured database-specific capacity result is required before generation.",
    ],
  };
}

export type ServerSimulationCapacity = {
  source: "server_quota" | "unavailable";
  quotaBytes: number | null;
  databaseBytes: number | null;
  reserveBytes: number | null;
  usableQuotaHeadroomBytes: number | null;
  isOsFreeSpace: false;
  note: string;
};

/**
 * This is deliberately a database quota figure, not a claimed filesystem/OS
 * free-space measurement. A null/invalid setting fails closed.
 */
export async function readServerSimulationCapacity(query: Queryable = sessionPool): Promise<ServerSimulationCapacity> {
  const result = await query.query<any>(
    `SELECT current_setting('neon.max_cluster_size',true) AS quota_setting,
            pg_database_size(current_database())::bigint AS database_bytes,
            CASE WHEN current_setting('neon.max_cluster_size',true) ~ '^[0-9]+(?:\\.[0-9]+)?\\s*(?:B|kB|MB|GB|TB)$'
              THEN pg_size_bytes(current_setting('neon.max_cluster_size',true))::bigint
              ELSE NULL END AS quota_bytes`,
  );
  const row = result.rows[0];
  const quotaBytes = asNumber(row?.quota_bytes);
  const databaseBytes = asNumber(row?.database_bytes);
  if (!quotaBytes || databaseBytes < 0 || quotaBytes <= databaseBytes) {
    return {
      source: "unavailable", quotaBytes: quotaBytes || null, databaseBytes: databaseBytes || null,
      reserveBytes: null, usableQuotaHeadroomBytes: null, isOsFreeSpace: false,
      note: "Database quota headroom is unavailable; it is not OS/free-disk measurement.",
    };
  }
  const reserveBytes = Math.min(MIN_RESERVE_BYTES, Math.floor(quotaBytes * 0.2));
  return {
    source: "server_quota", quotaBytes, databaseBytes, reserveBytes,
    usableQuotaHeadroomBytes: Math.max(0, quotaBytes - databaseBytes - reserveBytes),
    isOsFreeSpace: false,
    note: "Measured from Neon cluster quota minus current database size and a reserved WAL/maintenance margin; this is not OS/free-disk space.",
  };
}

function asNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

async function allowedProject(projectId: string, query: Queryable = sessionPool) {
  const result = await query.query<{ id: string; seed_key: string; status: string }>(
    `SELECT id,seed_key,status FROM migration_projects WHERE id=$1`, [projectId],
  );
  const project = result.rows[0];
  if (!project) throw new MigrationSimulationError("Migration project not found", 404, "PROJECT_NOT_FOUND");
  if (!project.seed_key || !ALLOWED.has(project.seed_key)) {
    throw new MigrationSimulationError("Synthetic population is only available for the two scoped initial projects", 403, "SIMULATION_PROJECT_NOT_ALLOWED");
  }
  if (project.status !== "draft") {
    throw new MigrationSimulationError("A synthetic population can only be prepared while the project is a draft", 409, "SIMULATION_PROJECT_STATE_BLOCKED");
  }
  return project;
}

/**
 * Reads pinned commercial revisions without altering catalog state. For the
 * initial brand-unbound projects, only legacy global templates are eligible.
 * An active catalog compatibility row is not represented as a BOSS/KV mapping.
 */
export async function listSimulationCatalogOptions(projectId: string, revisionIds?: string[], query: Queryable = sessionPool): Promise<SimulationCatalogSelection[]> {
  const project = await allowedProject(projectId, query);
  const result = await query.query<any>(
    `SELECT ct.id AS commercial_template_id,cr.id AS commercial_revision_id,ct.stable_key,
            cr.revision,cr.lifecycle_status,
            EXISTS (
              SELECT 1 FROM catalog_compatibility_mappings cm
               WHERE cm.commercial_revision_id=cr.id AND cm.status='active'
                 AND cm.mapping_kind='PRIMARY' AND cm.is_primary=true AND cm.effective_to IS NULL
            ) AS catalog_mapping_present
        FROM migration_projects mp
        JOIN catalog_commercial_templates ct ON true
       JOIN catalog_commercial_template_revisions cr ON cr.template_id=ct.id AND cr.effective_to IS NULL
       JOIN templates t ON t.id=ct.legacy_template_id AND t.is_global=true
       WHERE mp.id=$1
         AND cr.lifecycle_status IN ('active','quarantined')
         -- Existing canonical revisions do not have a synthetic
         -- marketScope/environmentScope contract. Use their actual immutable
         -- source country field only to exclude an explicit cross-market
         -- mismatch: legacy is US/CA and Melissa is MX. These are still
         -- source-plan illustrations, never target-ready mappings.
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(coalesce(cr.snapshot->'country',cr.snapshot->'planData'->'country'))='array'
               THEN coalesce(cr.snapshot->'country',cr.snapshot->'planData'->'country')
               ELSE jsonb_build_array(coalesce(cr.snapshot->'country',cr.snapshot->'planData'->'country'))
             END
           ) AS country(value)
           WHERE (mp.seed_key='task-858-melissa-mexico-boss-kv' AND upper(trim(country.value)) IN ('MX','MEX','MEXICO'))
              OR (mp.seed_key='task-858-legacy-brandvno-boss-kv' AND upper(trim(country.value)) IN ('US','USA','UNITED STATES','UNITED STATES OF AMERICA','CA','CANADA','USCA','US/CA','US_CA','US-CA'))
         )
         -- Where a revision already carries an environment declaration, it
         -- must match. Missing environment scope remains visibly source-only
         -- rather than causing a fabricated catalog mutation or target claim.
         AND (
           NOT (cr.snapshot ? 'environment' OR cr.snapshot ? 'environmentScope' OR cr.snapshot ? 'environments')
           OR coalesce(cr.snapshot->>'environmentScope',cr.snapshot->>'environment','') IN ('global','all',mp.environment)
           OR (jsonb_typeof(cr.snapshot->'environments')='array' AND cr.snapshot->'environments' ? mp.environment)
         )
         AND ($2::varchar[] IS NULL OR cr.id=ANY($2::varchar[]))
      ORDER BY CASE WHEN cr.lifecycle_status='active' THEN 0 ELSE 1 END,ct.stable_key,cr.revision`,
    [project.id, revisionIds?.length ? revisionIds : null],
  );
  return result.rows.map((row) => ({
    commercialTemplateId: row.commercial_template_id,
    commercialRevisionId: row.commercial_revision_id,
    stableKey: row.stable_key,
    revision: Number(row.revision),
    lifecycleStatus: row.lifecycle_status,
    marketScope: "source_market_only" as const,
    // Catalog compatibility is not target certification. Every legacy source
    // revision remains illustration-only; quarantine and absent/unknown
    // mapping are explicit gaps rather than a BOSS/Kloudville claim.
    targetMappingStatus: row.lifecycle_status === "quarantined" ? "quarantined" as const
      : row.catalog_mapping_present ? "unknown" as const : "missing" as const,
    sourceIllustrationOnly: true,
  }));
}

export async function getMigrationSimulationStatus(projectId: string, query: Queryable = sessionPool): Promise<MigrationSimulationStatus> {
  const project = await allowedProject(projectId, query);
  const [capacity, result] = await Promise.all([readServerSimulationCapacity(query), query.query<any>(
    `SELECT ps.execution_mode,ps.generation_fence,
             r.id,r.state,r.scenario_version,r.target_users,r.target_lines,r.target_accounts,
             r.generated_users,r.generated_lines,r.generated_accounts,r.catalog_provenance,r.capacity_measurement,
             r.canonical_ingestion_job_id,r.canonical_boundary_state
       FROM migration_simulation_project_state ps
       LEFT JOIN migration_simulation_runs r ON r.id=ps.active_run_id
      WHERE ps.project_id=$1`,
    [project.id],
  )]);
  const row = result.rows[0];
  if (!row?.id) return {
    projectId,
    allowed: true,
    executionMode: row?.execution_mode === "real" ? "real" : "simulation",
    fence: asNumber(row?.generation_fence),
    capacity,
    activeRun: null,
    synthetic: true,
    liveWritesEnabled: false,
  };
  const [dimensionRows, waves, checkpoints, cohorts] = await Promise.all([
    query.query<any>(
      `SELECT dimension,bucket AS value,record_count::text AS count
         FROM migration_simulation_run_statistics WHERE run_id=$1
        ORDER BY dimension,bucket`,
      [row.id],
    ),
    query.query<any>(`SELECT id,wave_number,name,state,user_count,started_at,completed_at FROM migration_simulation_waves WHERE run_id=$1 ORDER BY wave_number`, [row.id]),
    query.query<any>(`SELECT id,kind,state,checkpoint,attempts,updated_at FROM migration_simulation_jobs WHERE run_id=$1 ORDER BY created_at`, [row.id]),
    query.query<any>(
      `SELECT c.id,c.name,c.status,
              CASE WHEN c.rules->>'simulationRunId'=$2::varchar THEN c.rules->>'simulationCohortKey' END AS simulation_cohort_key,
              s.id AS snapshot_id,s.source_watermark,s.member_count,
              ss.source_watermark AS simulation_source_watermark,
              ss.eligible_count AS simulation_eligible_count,
              ss.blocked_count AS simulation_blocked_count,
              ss.unknown_count AS simulation_unknown_count,
              ss.total_count AS simulation_total_count,
              ss.calculated_at AS simulation_calculated_at
         FROM migration_cohorts c
         LEFT JOIN migration_cohort_snapshots s ON s.cohort_id=c.id
         LEFT JOIN migration_simulation_cohort_summaries ss ON ss.cohort_id=c.id AND ss.run_id=$2::varchar
        WHERE c.project_id=$1 ORDER BY c.created_at,s.version`,
      [projectId, row.id],
    ),
  ]);
  const distributions = { segments: {} as Record<string, number>, lifecycle: {} as Record<string, number>, progress: {} as Record<string, number>, lineTypes: {} as Record<string, number> };
  const planCounts: Record<string, number> = {};
  for (const item of dimensionRows.rows) {
    if (item.dimension === "plan") {
      planCounts[item.value] = asNumber(item.count);
      continue;
    }
    const target = item.dimension === "segment" ? distributions.segments
      : item.dimension === "lifecycle" ? distributions.lifecycle
        : item.dimension === "progress" ? distributions.progress : distributions.lineTypes;
    target[item.value] = asNumber(item.count);
  }
  const cohortMap = new Map<string, {
    id: string; name: string; status: string; cohortKey?: string;
    snapshots: Array<{ id: string; sourceWatermark: string; memberCount: number }>;
    simulationSummary?: { sourceWatermark: string; eligible: number; blocked: number; unknown: number; total: number; calculatedAt: string | null };
  }>();
  for (const item of cohorts.rows) {
    const cohort: {
      id: string; name: string; status: string; cohortKey?: string;
      snapshots: Array<{ id: string; sourceWatermark: string; memberCount: number }>;
      simulationSummary?: { sourceWatermark: string; eligible: number; blocked: number; unknown: number; total: number; calculatedAt: string | null };
    } =
      cohortMap.get(item.id) ?? {
        id: item.id, name: item.name, status: item.status, snapshots: [],
        ...(item.simulation_cohort_key ? { cohortKey: item.simulation_cohort_key } : {}),
      };
    if (item.snapshot_id) cohort.snapshots.push({ id: item.snapshot_id, sourceWatermark: item.source_watermark, memberCount: asNumber(item.member_count) });
    if (item.simulation_source_watermark) {
      cohort.simulationSummary = {
        sourceWatermark: item.simulation_source_watermark,
        eligible: asNumber(item.simulation_eligible_count),
        blocked: asNumber(item.simulation_blocked_count),
        unknown: asNumber(item.simulation_unknown_count),
        total: asNumber(item.simulation_total_count),
        calculatedAt: item.simulation_calculated_at ? new Date(item.simulation_calculated_at).toISOString() : null,
      };
    }
    cohortMap.set(item.id, cohort);
  }
  const measurement = row.capacity_measurement && typeof row.capacity_measurement === "object" ? row.capacity_measurement : {};
  const estimate = estimateSimulationCapacity(project.seed_key);
  const target = { users: asNumber(row.target_users), accounts: asNumber(row.target_accounts), lines: asNumber(row.target_lines) };
  const generated = { users: asNumber(row.generated_users), accounts: asNumber(row.generated_accounts), lines: asNumber(row.generated_lines) };
  const catalog = Array.isArray(row.catalog_provenance) ? row.catalog_provenance as SimulationCatalogSelection[] : [];
  const percent = (value: number, total: number) => total ? Number((value * 100 / total).toFixed(2)) : 0;
  const entries = (values: Record<string, number>, total: number) => Object.entries(values).map(([key, count]) => ({ key, label: key.replaceAll("_", " "), count, percent: percent(count, total) }));
  const planMix = catalog.map((plan, index) => ({
    key: plan.commercialRevisionId, label: plan.stableKey, revision: plan.revision,
    count: planCounts[String(index + 1)] ?? 0, percent: percent(planCounts[String(index + 1)] ?? 0, target.users),
  }));
  const catalogGaps = catalog.filter((plan) => plan.targetMappingStatus !== "verified").map((plan, index) => ({
    key: plan.commercialRevisionId, label: `${plan.stableKey}: target mapping ${plan.targetMappingStatus}`,
    count: planCounts[String(index + 1)] ?? 0,
  }));
  const heldCount = distributions.progress.held_for_review ?? 0;
  const failedCount = distributions.progress.failed_retry ?? 0;
  const compactExceptionSummary = [
    { code: "SYNTHETIC_REVIEW_REQUIRED", disposition: "held_for_review", count: heldCount },
    { code: "SYNTHETIC_RETRY_PENDING", disposition: "retry_pending", count: failedCount },
  ].filter((item) => item.count > 0);
  const outwardWaves = waves.rows.map((wave) => ({
    id: wave.id, name: wave.name, status: wave.state, userCount: asNumber(wave.user_count), users: asNumber(wave.user_count),
    percent: percent(asNumber(wave.user_count), target.users),
    startedAt: wave.started_at ? new Date(wave.started_at).toISOString() : null,
    completedAt: wave.completed_at ? new Date(wave.completed_at).toISOString() : null,
    exceptions: wave.state === "held" ? heldCount + failedCount : 0,
  }));
  const outwardExceptions = [
    {
      id: "SYNTHETIC_REVIEW_REQUIRED:held_for_review", code: "SYNTHETIC_REVIEW_REQUIRED", status: "held_for_review",
      message: "Actual synthetic held-for-review population count; stored exception rows are bounded representative records only.",
      count: heldCount, exampleRecovery: "Synthetic review requires an Owner decision in a future real run.",
    },
    {
      id: "SYNTHETIC_RETRY_PENDING:retry_pending", code: "SYNTHETIC_RETRY_PENDING", status: "retry_pending",
      message: "Actual synthetic failed-retry population count; stored exception rows are bounded representative records only.",
      count: failedCount, exampleRecovery: "Synthetic retry remains pending review.",
    },
  ].filter((item) => item.count > 0);
  const outwardCheckpoints = checkpoints.rows.map((item) => ({
    id: item.id, kind: item.kind, state: item.state,
    checkpoint: item.checkpoint && typeof item.checkpoint === "object" ? item.checkpoint : {},
    attempts: asNumber(item.attempts), updatedAt: item.updated_at ? new Date(item.updated_at).toISOString() : null,
  }));
  return {
    projectId, allowed: true, executionMode: row.execution_mode === "real" ? "real" : "simulation", capacity,
    fence: asNumber(row.generation_fence),
    activeRun: {
      id: row.id, state: row.state, scenarioVersion: row.scenario_version,
      generatedUsers: asNumber(row.generated_users), generatedLines: asNumber(row.generated_lines), generatedAccounts: asNumber(row.generated_accounts),
      targetUsers: target.users, targetLines: target.lines, targetAccounts: target.accounts,
      canonicalIngestionJobId: row.canonical_ingestion_job_id ?? null, canonicalBoundaryState: row.canonical_boundary_state,
      capacity: {
        requiredBytes: estimate.requiredBytes,
        measuredAvailableBytes: typeof measurement.measuredAvailableBytes === "number" ? measurement.measuredAvailableBytes : null,
        sufficient: typeof measurement.measuredAvailableBytes === "number" ? measurement.measuredAvailableBytes >= estimate.requiredBytes : null,
        measurementContext: typeof measurement.measurementContext === "string" ? measurement.measurementContext : null,
      },
      catalog,
      distributions,
      waves: waves.rows.map((wave) => ({
        id: wave.id, waveNumber: asNumber(wave.wave_number), name: wave.name, state: wave.state, userCount: asNumber(wave.user_count),
        startedAt: wave.started_at ? new Date(wave.started_at).toISOString() : null,
        completedAt: wave.completed_at ? new Date(wave.completed_at).toISOString() : null,
      })),
      exceptions: compactExceptionSummary,
      checkpoints: outwardCheckpoints,
      cohorts: [...cohortMap.values()],
    },
    synthetic: true, liveWritesEnabled: false,
    target, generated, counts: generated,
    progress: entries(distributions.progress, target.users),
    distributions: {
      segments: entries(distributions.segments, target.users),
      lifecycles: entries(distributions.lifecycle, target.users),
      lineTypes: entries(distributions.lineTypes, target.lines),
      plans: planMix, catalogGaps,
    },
    waves: outwardWaves, exceptions: outwardExceptions, checkpoints: outwardCheckpoints, cohorts: [...cohortMap.values()],
  };
}

function requiredAccountCount(seedKey: string) {
  const scenario = scenarioForSeed(seedKey);
  const consumer = Math.floor(scenario.users * scenario.segments.consumer / 100);
  const business = Math.floor(scenario.users * scenario.segments.business / 100);
  return Math.ceil(consumer / 2) + Math.ceil(business / 5) + (scenario.users - consumer - business);
}

/**
 * A simulation may only begin before ordinary migration source/history exists.
 * This is a boundary guard, never a deletion path: a project with any ordinary
 * migration artifact needs an explicitly separate simulation project instead.
 */
async function assertNoOrdinaryMigrationHistory(client: TransactionClient, projectId: string) {
  const history = await client.query<{ ordinary_history_present: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM migration_ingestion_jobs
                   WHERE project_id=$1
                     AND coalesce(schema_mapping->>'source','') <> 'compact_simulation_canonical_bridge')
       OR EXISTS (SELECT 1 FROM migration_ingestion_records WHERE project_id=$1)
       OR EXISTS (SELECT 1 FROM migration_cohorts WHERE project_id=$1 AND status IN ('frozen','archived'))
       OR EXISTS (SELECT 1 FROM migration_cohort_snapshots s
                   JOIN migration_cohorts c ON c.id=s.cohort_id WHERE c.project_id=$1)
       OR EXISTS (SELECT 1 FROM migration_approvals WHERE project_id=$1)
       OR EXISTS (SELECT 1 FROM migration_waves WHERE project_id=$1)
     ) AS ordinary_history_present`,
    [projectId],
  );
  if (history.rows[0]?.ordinary_history_present) {
    throw new MigrationSimulationError(
      "This project already has ordinary migration source or history. Synthetic population generation will not alter or coexist with it; use a separate allowed draft project.",
      409,
      "SIMULATION_ORDINARY_HISTORY_PRESENT",
    );
  }
}

async function lockProjectState(client: TransactionClient, projectId: string) {
  await client.query(
    `INSERT INTO migration_simulation_project_state(project_id) VALUES($1)
     ON CONFLICT(project_id) DO NOTHING`, [projectId],
  );
  const result = await client.query<any>(
    `SELECT * FROM migration_simulation_project_state WHERE project_id=$1 FOR UPDATE`, [projectId],
  );
  if (!result.rows[0]) throw new MigrationSimulationError("Simulation state could not be locked", 503, "SIMULATION_LOCK_UNAVAILABLE");
  return result.rows[0];
}

export async function startMigrationSimulation(input: {
  projectId: string;
  actorId: string;
  scenarioVersion: string;
  capacityConfirmed: true;
  capacity?: SimulationCapacityMeasurement;
  catalogRevisionIds: string[];
}) {
  const project = await allowedProject(input.projectId);
  if (input.scenarioVersion !== simulationScenarioVersion) {
    throw new MigrationSimulationError("Unsupported deterministic scenario version", 400, "SIMULATION_SCENARIO_VERSION_INVALID");
  }
  if (input.capacityConfirmed !== true) {
    throw new MigrationSimulationError("Owner confirmation of the measured capacity plan is required", 400, "SIMULATION_CAPACITY_CONFIRMATION_REQUIRED");
  }
  const estimate = estimateSimulationCapacity(project.seed_key);
  const serverCapacity = await readServerSimulationCapacity();
  const capacity = input.capacity ?? (serverCapacity.source === "server_quota" && serverCapacity.usableQuotaHeadroomBytes !== null
    ? {
      measuredAvailableBytes: serverCapacity.usableQuotaHeadroomBytes,
      measuredAt: new Date().toISOString(),
      measurementContext: serverCapacity.note,
    } : null);
  if (input.capacity && serverCapacity.usableQuotaHeadroomBytes !== null &&
    input.capacity.measuredAvailableBytes > serverCapacity.usableQuotaHeadroomBytes) {
    throw new MigrationSimulationError("Capacity override exceeds current server quota headroom and cannot be used", 409, "SIMULATION_CAPACITY_OVERRIDE_UNVERIFIABLE");
  }
  if (!capacity || capacity.measuredAvailableBytes < estimate.requiredBytes) {
    throw new MigrationSimulationError(
      `Measured capacity is insufficient for this compact simulation estimate (${estimate.requiredGiB} GiB required before canonical bridge overhead)`,
      409,
      "SIMULATION_CAPACITY_INSUFFICIENT",
    );
  }
  const selections = await listSimulationCatalogOptions(input.projectId, input.catalogRevisionIds);
  if (!selections.length || selections.length !== input.catalogRevisionIds.length) {
    throw new MigrationSimulationError("One or more selected catalog revisions are unavailable, non-global, or no longer current", 409, "SIMULATION_CATALOG_UNAVAILABLE");
  }
  const scenario = scenarioForSeed(project.seed_key);
  const manifest = {
    scenarioVersion: input.scenarioVersion, projectSeedKey: project.seed_key,
    users: scenario.users, lines: scenario.lines, accounts: requiredAccountCount(project.seed_key),
    catalog: selections.map(({ commercialRevisionId, revision, stableKey }) => ({ commercialRevisionId, revision, stableKey })),
  };
  const checksum = createHash("sha256").update(canonicalMigrationJson(manifest)).digest("hex");
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    // Serialize the no-ordinary-history decision with any normal migration
    // writer that uses the project as its ownership boundary. This is before
    // state/history inspection so a concurrent real ingestion cannot slip
    // between the preflight and the first synthetic write.
    const lockedProject = await client.query<{ seed_key: string | null; status: string }>(
      `SELECT seed_key,status FROM migration_projects WHERE id=$1 FOR UPDATE`,
      [input.projectId],
    );
    const locked = lockedProject.rows[0];
    if (!locked || !locked.seed_key || !ALLOWED.has(locked.seed_key)) {
      throw new MigrationSimulationError("Synthetic population is only available for the two scoped initial projects", 403, "SIMULATION_PROJECT_NOT_ALLOWED");
    }
    if (locked.status !== "draft") {
      throw new MigrationSimulationError("A synthetic population can only be prepared while the project is a draft", 409, "SIMULATION_PROJECT_STATE_BLOCKED");
    }
    const state = await lockProjectState(client, input.projectId);
    if (state.execution_mode === "real") {
      throw new MigrationSimulationError("This project has entered a clean real-migration boundary; recreation requires a separate Owner-approved simulation boundary", 409, "SIMULATION_REAL_BOUNDARY");
    }
    const existing = state.active_run_id
      ? await client.query<any>(
        `SELECT id,state,generation_fence,scenario_checksum FROM migration_simulation_runs
          WHERE id=$1 AND project_id=$2 FOR UPDATE`, [state.active_run_id, input.projectId],
      )
      : { rows: [] as any[] };
    if (existing.rows[0]) {
      if (!["queued", "running", "partial", "awaiting_canonical_bridge"].includes(existing.rows[0].state)) {
        throw new MigrationSimulationError("Simulation cleanup or a real-run boundary is active; this project cannot be reseeded", 409, "SIMULATION_RESEED_BLOCKED");
      }
      if (existing.rows[0].scenario_checksum !== checksum) {
        throw new MigrationSimulationError("A different simulation run is already active for this project", 409, "SIMULATION_RUN_ACTIVE");
      }
      await client.query("COMMIT");
      return { runId: existing.rows[0].id, state: existing.rows[0].state, reused: true, estimate, liveWritesEnabled: false };
    }
    await assertNoOrdinaryMigrationHistory(client, input.projectId);
    const runId = randomUUID();
    const fence = asNumber(state.generation_fence);
    await client.query(
      `INSERT INTO migration_simulation_runs
       (id,project_id,scenario_version,scenario_checksum,generation_fence,target_users,target_lines,target_accounts,catalog_provenance,capacity_measurement,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [runId, input.projectId, input.scenarioVersion, checksum, fence, scenario.users, scenario.lines,
        requiredAccountCount(project.seed_key), JSON.stringify(selections), JSON.stringify(capacity), input.actorId],
    );
    for (const [index, selection] of selections.entries()) {
      await client.query(
        `INSERT INTO migration_simulation_run_plans
         (run_id,plan_slot,commercial_template_id,commercial_revision_id,stable_key,revision,lifecycle_status,market_scope,target_mapping_status,source_illustration_only)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [runId, index + 1, selection.commercialTemplateId, selection.commercialRevisionId, selection.stableKey,
          selection.revision, selection.lifecycleStatus, selection.marketScope, selection.targetMappingStatus, selection.sourceIllustrationOnly],
      );
    }
    await client.query(`UPDATE migration_simulation_project_state SET active_run_id=$1,updated_at=now() WHERE project_id=$2`, [runId, input.projectId]);
    await client.query(
      `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
       VALUES($1,$2,$3,'generate',$4,'{"afterUserNumber":0,"boundedChunkSize":10000}'::jsonb)`,
      [randomUUID(), input.projectId, runId, fence],
    );
    await client.query(
      `INSERT INTO migration_audit_events(id,project_id,actor_id,event_type,details)
       VALUES($1,$2,$3,'simulation_generation_queued',$4::jsonb)`,
      [randomUUID(), input.projectId, input.actorId, JSON.stringify({ runId, scenarioVersion: input.scenarioVersion, synthetic: true, estimatedRequiredBytes: estimate.requiredBytes })],
    );
    await client.query("COMMIT");
    return { runId, state: "queued", reused: false, estimate, liveWritesEnabled: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The clear request fences simulation writes before cleanup. It archives only
 * immutable compact summary metadata; source users, accounts, lines, and
 * mutable scenario state are removed in resumable worker batches.
 */
export async function clearSimulationAndStartReal(input: {
  projectId: string; actorId: string; confirmation: string; confirmProjectId: string; expectedFence: number; expectedRunId?: string;
}) {
  await allowedProject(input.projectId);
  if (input.confirmation !== "CLEAR_SIMULATION_AND_START_REAL" || input.confirmProjectId !== input.projectId) {
    throw new MigrationSimulationError("Project-specific clear confirmation is required", 400, "SIMULATION_CONFIRMATION_REQUIRED");
  }
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const state = await lockProjectState(client, input.projectId);
    if (asNumber(state.generation_fence) !== input.expectedFence) {
      throw new MigrationSimulationError("Simulation state changed; reload the project before confirming clear", 409, "SIMULATION_FENCE_STALE");
    }
    if (state.execution_mode === "real") {
      await client.query("COMMIT");
      return { state: "real", alreadyClean: true, liveWritesEnabled: false };
    }
    const run = state.active_run_id
      ? await client.query<any>(`SELECT * FROM migration_simulation_runs WHERE id=$1 FOR UPDATE`, [state.active_run_id])
      : { rows: [] as any[] };
    const row = run.rows[0];
    if (input.expectedRunId && (!row || row.id !== input.expectedRunId)) {
      throw new MigrationSimulationError("Simulation run changed; reload the project before confirming clear", 409, "SIMULATION_RUN_STALE");
    }
    const nextFence = asNumber(state.generation_fence) + 1;
    await client.query(
      `UPDATE migration_simulation_project_state
          SET generation_fence=$1,execution_mode='simulation',updated_at=now()
        WHERE project_id=$2`, [nextFence, input.projectId],
    );
    if (!row) {
      await client.query(
        `UPDATE migration_simulation_project_state
            SET execution_mode='real',active_run_id=NULL,real_started_at=now(),updated_at=now()
          WHERE project_id=$1`, [input.projectId],
      );
      await client.query("COMMIT");
      return { state: "real", alreadyClean: true, liveWritesEnabled: false };
    }
    await client.query(
      `INSERT INTO migration_simulation_archives(id,project_id,run_id,scenario_version,summary,archived_by)
       VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(project_id,run_id) DO NOTHING`,
      [randomUUID(), input.projectId, row.id, row.scenario_version, JSON.stringify({
        synthetic: true, generatedUsers: asNumber(row.generated_users), generatedLines: asNumber(row.generated_lines),
        generatedAccounts: asNumber(row.generated_accounts), stateAtClear: row.state,
        canonicalBoundaryState: row.canonical_boundary_state,
      }), input.actorId],
    );
    await client.query(
      `UPDATE migration_simulation_runs SET state='clearing',generation_fence=$1,updated_at=now() WHERE id=$2`,
      [nextFence, row.id],
    );
    await client.query(
      `UPDATE migration_simulation_jobs SET state='cancelled',updated_at=now()
        WHERE run_id=$1 AND kind IN ('generate','canonical_bridge','cohort_summary') AND state IN ('queued','leased')`, [row.id],
    );
    await client.query(
      `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
       VALUES($1,$2,$3,'cleanup',$4,'{}'::jsonb)
       ON CONFLICT DO NOTHING`,
      [randomUUID(), input.projectId, row.id, nextFence],
    );
    await client.query(
      `INSERT INTO migration_audit_events(id,project_id,actor_id,event_type,details)
       VALUES($1,$2,$3,'simulation_clear_requested',$4::jsonb)`,
      [randomUUID(), input.projectId, input.actorId, JSON.stringify({ runId: row.id, synthetic: true, nextFence })],
    );
    await client.query("COMMIT");
    return { state: "clearing", runId: row.id, nextFence, liveWritesEnabled: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Requeues a fenced partial/failed generation without reseeding from zero. */
export async function resumeMigrationSimulation(input: { projectId: string; actorId: string; expectedFence: number }) {
  await allowedProject(input.projectId);
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const state = await lockProjectState(client, input.projectId);
    if (state.execution_mode !== "simulation" || asNumber(state.generation_fence) !== input.expectedFence || !state.active_run_id) {
      throw new MigrationSimulationError("Simulation state changed; reload before resuming", 409, "SIMULATION_FENCE_STALE");
    }
    const result = await client.query<any>(
      `SELECT * FROM migration_simulation_runs WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [state.active_run_id, input.projectId],
    );
    const run = result.rows[0];
    if (!run || !["partial", "failed", "queued", "running"].includes(run.state)) {
      throw new MigrationSimulationError("This run cannot be resumed; complete canonical bridging or start a new isolated simulation boundary", 409, "SIMULATION_RESUME_BLOCKED");
    }
    const active = await client.query<any>(
      `SELECT id,state FROM migration_simulation_jobs WHERE run_id=$1 AND kind='generate' AND state IN ('queued','leased') LIMIT 1 FOR UPDATE`,
      [run.id],
    );
    if (active.rows[0]) {
      await client.query("COMMIT");
      return { runId: run.id, state: run.state, reused: true, liveWritesEnabled: false };
    }
    const previous = await client.query<any>(
      `SELECT checkpoint FROM migration_simulation_jobs WHERE run_id=$1 AND kind='generate' ORDER BY updated_at DESC LIMIT 1`,
      [run.id],
    );
    const checkpoint = previous.rows[0]?.checkpoint && typeof previous.rows[0].checkpoint === "object"
      ? previous.rows[0].checkpoint : { afterUserNumber: asNumber(run.generated_users), boundedChunkSize: 10_000 };
    await client.query(`UPDATE migration_simulation_runs SET state='queued',updated_at=now() WHERE id=$1`, [run.id]);
    await client.query(
      `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
       VALUES($1,$2,$3,'generate',$4,$5::jsonb)`,
      [randomUUID(), input.projectId, run.id, asNumber(state.generation_fence), JSON.stringify(checkpoint)],
    );
    await client.query(
      `INSERT INTO migration_audit_events(id,project_id,actor_id,event_type,details)
       VALUES($1,$2,$3,'simulation_generation_resumed',$4::jsonb)`,
      [randomUUID(), input.projectId, input.actorId, JSON.stringify({ runId: run.id, synthetic: true })],
    );
    await client.query("COMMIT");
    return { runId: run.id, state: "queued", reused: false, liveWritesEnabled: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Bridge hook for engine.ts: call only after a real completed/reconciled
 * migration_ingestion_job has accepted exactly one compact source record per
 * simulated user. This intentionally refuses aggregate-only watermarks.
 */
export async function attachCompletedCanonicalSimulationWatermark(projectId: string, runId: string, ingestionJobId: string) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const state = await lockProjectState(client, projectId);
    const run = await client.query<any>(`SELECT * FROM migration_simulation_runs WHERE id=$1 AND project_id=$2 FOR UPDATE`, [runId, projectId]);
    const row = run.rows[0];
    if (!row || state.active_run_id !== runId || state.execution_mode !== "simulation" ||
        row.state !== "awaiting_canonical_bridge" || asNumber(row.generation_fence) !== asNumber(state.generation_fence)) {
      throw new MigrationSimulationError("Simulation run is no longer eligible for a canonical watermark", 409, "SIMULATION_BRIDGE_FENCED");
    }
    const job = await client.query<any>(
      `SELECT j.id,j.state,j.row_count,j.accepted_count,j.quarantined_count,j.checkpoint,
              COALESCE(sum(c.received_count),0)::bigint AS received,
              COALESCE(sum(c.accepted_count),0)::bigint AS accepted,
              COALESCE(sum(c.quarantined_count),0)::bigint AS quarantined,
              count(c.id)::int AS chunks
         FROM migration_ingestion_jobs j LEFT JOIN migration_ingestion_chunks c ON c.ingestion_job_id=j.id
        WHERE j.id=$1 AND j.project_id=$2 GROUP BY j.id`,
      [ingestionJobId, projectId],
    );
    const ingestion = job.rows[0];
    if (!ingestion || ingestion.state !== "completed" || !ingestion.checkpoint?.lastChunkToken ||
      asNumber(ingestion.chunks) < 1 || asNumber(ingestion.row_count) !== asNumber(row.target_users) ||
      asNumber(ingestion.accepted_count) !== asNumber(row.target_users) || asNumber(ingestion.quarantined_count) !== 0 ||
      asNumber(ingestion.received) !== asNumber(ingestion.row_count) || asNumber(ingestion.accepted) !== asNumber(ingestion.accepted_count) ||
      asNumber(ingestion.quarantined) !== 0) {
      throw new MigrationSimulationError("Canonical ingestion watermark is not completed, reconciled, and one-accepted-record-per-synthetic-user", 409, "SIMULATION_WATERMARK_UNVERIFIED");
    }
    await client.query(
      `UPDATE migration_simulation_runs
          SET canonical_ingestion_job_id=$1,canonical_boundary_state='attached',state='complete',updated_at=now()
        WHERE id=$2`, [ingestionJobId, runId],
    );
    await client.query("COMMIT");
    return { runId, ingestionJobId, state: "complete", synthetic: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Engine cleanup hook: it must first remove the scoped canonical ingestion
 * records/chunks and any derived synthetic cohorts. This acknowledgement is
 * checked before the real boundary can be committed.
 */
export async function acknowledgeCanonicalSimulationCleanup(projectId: string, runId: string, ingestionJobId: string) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const state = await lockProjectState(client, projectId);
    const run = await client.query<any>(`SELECT * FROM migration_simulation_runs WHERE id=$1 AND project_id=$2 FOR UPDATE`, [runId, projectId]);
    const row = run.rows[0];
    if (!row || state.active_run_id !== runId || !["clearing", "awaiting_canonical_cleanup"].includes(row.state) ||
      row.canonical_ingestion_job_id !== ingestionJobId) {
      throw new MigrationSimulationError("Canonical cleanup acknowledgement is stale or cross-project", 409, "SIMULATION_CLEANUP_FENCED");
    }
    const remaining = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM migration_ingestion_records WHERE project_id=$1 AND ingestion_job_id=$2`,
      [projectId, ingestionJobId],
    );
    if (asNumber(remaining.rows[0]?.count) !== 0) {
      throw new MigrationSimulationError("Scoped canonical source records remain; real boundary cannot be completed", 409, "SIMULATION_CANONICAL_DATA_REMAINS");
    }
    await client.query(
      `UPDATE migration_simulation_runs SET canonical_ingestion_job_id=NULL,canonical_boundary_state='cleared',state='clearing',updated_at=now() WHERE id=$1`,
      [runId],
    );
    await client.query(
      `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
       VALUES($1,$2,$3,'cleanup',$4,'{}'::jsonb) ON CONFLICT DO NOTHING`,
      [randomUUID(), projectId, runId, asNumber(state.generation_fence)],
    );
    await client.query("COMMIT");
    return { runId, acknowledged: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Compact, keyset-paginated bridge records for engine ingestion and Owner inspection. */
export async function readSimulationCanonicalSourcePage(input: {
  projectId: string; runId: string; afterUserNumber?: number | null; limit: number;
}, query: Queryable = sessionPool) {
  await allowedProject(input.projectId, query);
  const rows = await query.query<any>(
    `SELECT u.user_number,u.synthetic_user_key,u.account_number,u.segment,u.lifecycle,u.scenario_progress,
            u.service_state,u.observed_at,u.expiry_at,p.stable_key,p.commercial_revision_id,p.revision,
            l.synthetic_line_key,l.line_type,l.sim_type,l.device_type,a.synthetic_account_key,a.geography
       FROM migration_simulation_runs r
       JOIN migration_simulation_users u ON u.run_id=r.id
       JOIN migration_simulation_accounts a ON a.run_id=u.run_id AND a.account_number=u.account_number
       JOIN migration_simulation_run_plans p ON p.run_id=u.run_id AND p.plan_slot=u.plan_slot
       JOIN migration_simulation_lines l ON l.run_id=u.run_id AND l.user_number=u.user_number AND l.line_ordinal=1
      WHERE r.id=$1 AND r.project_id=$2
        AND ($3::bigint IS NULL OR u.user_number>$3)
      ORDER BY u.user_number LIMIT $4`,
    [input.runId, input.projectId, input.afterUserNumber ?? null, input.limit],
  );
  return {
    records: rows.rows.map((row) => ({
      sourceKey: row.synthetic_user_key,
      attributes: {
        accountId: row.synthetic_account_key, userId: row.synthetic_user_key, lineId: row.synthetic_line_key,
        segment: row.segment, lifecycle: row.lifecycle, accountStatus: row.service_state,
        expiryAt: row.expiry_at ? new Date(row.expiry_at).toISOString() : null,
        geography: row.geography, productId: row.commercial_revision_id, lineType: row.line_type,
        simType: row.sim_type, deviceType: row.device_type, scenarioProgress: row.scenario_progress,
      },
      provenance: {
        synthetic: true, runId: input.runId, scenarioVersion: simulationScenarioVersion,
        catalog: { stableKey: row.stable_key, commercialRevisionId: row.commercial_revision_id, revision: row.revision },
      },
      observedAt: new Date(row.observed_at).toISOString(),
    })),
    nextAfterUserNumber: rows.rows.length === input.limit ? asNumber(rows.rows.at(-1)?.user_number) : null,
  };
}

/** Owner inspection seam for compact user/account/line source identities. */
export async function readSimulationMembersPage(input: {
  projectId: string; scope: "user" | "account" | "line"; after?: string | null; limit: number;
}, query: Queryable = sessionPool) {
  await allowedProject(input.projectId, query);
  const current = await query.query<{ active_run_id: string | null; execution_mode: string }>(
    `SELECT active_run_id,execution_mode FROM migration_simulation_project_state WHERE project_id=$1`, [input.projectId],
  );
  const runId = current.rows[0]?.active_run_id;
  if (!runId) throw new MigrationSimulationError("No active simulation source population is available for inspection", 404, "SIMULATION_RUN_NOT_FOUND");
  const after = input.after ?? null;
  if (input.scope === "user") {
    const parsed = after === null ? null : Number(after);
    if (parsed !== null && (!Number.isSafeInteger(parsed) || parsed < 0)) throw new MigrationSimulationError("User cursor is invalid", 400, "SIMULATION_CURSOR_INVALID");
    const page = await readSimulationCanonicalSourcePage({
      projectId: input.projectId, runId, afterUserNumber: parsed === null ? null : parsed, limit: input.limit,
    }, query);
    return { scope: "user", data: page.records, nextCursor: page.nextAfterUserNumber?.toString() ?? null, runId };
  }
  if (input.scope === "account") {
    const parsed = after === null ? null : Number(after);
    if (parsed !== null && (!Number.isSafeInteger(parsed) || parsed < 0)) throw new MigrationSimulationError("Account cursor is invalid", 400, "SIMULATION_CURSOR_INVALID");
    const result = await query.query<any>(
      `SELECT a.account_number,a.synthetic_account_key,a.account_kind,a.account_status,a.geography,count(u.user_number)::text AS user_count
         FROM migration_simulation_accounts a JOIN migration_simulation_users u ON u.run_id=a.run_id AND u.account_number=a.account_number
        WHERE a.run_id=$1 AND ($2::bigint IS NULL OR a.account_number>$2)
        GROUP BY a.run_id,a.account_number,a.synthetic_account_key,a.account_kind,a.account_status,a.geography
        ORDER BY a.account_number LIMIT $3`,
      [runId, parsed === null ? null : parsed, input.limit],
    );
    return {
      scope: "account", runId,
      data: result.rows.map((row) => ({ accountId: row.synthetic_account_key, accountNumber: asNumber(row.account_number), kind: row.account_kind, state: row.account_status, geography: row.geography, userCount: asNumber(row.user_count) })),
      nextCursor: result.rows.length === input.limit ? String(result.rows.at(-1)?.account_number) : null,
    };
  }
  const result = await query.query<any>(
    `SELECT l.synthetic_line_key,l.user_number,l.line_ordinal,l.line_type,l.service_state,l.sim_type,l.device_type,u.synthetic_user_key,a.synthetic_account_key
       FROM migration_simulation_lines l
       JOIN migration_simulation_users u ON u.run_id=l.run_id AND u.user_number=l.user_number
       JOIN migration_simulation_accounts a ON a.run_id=u.run_id AND a.account_number=u.account_number
      WHERE l.run_id=$1 AND ($2::text IS NULL OR l.synthetic_line_key>$2)
      ORDER BY l.synthetic_line_key LIMIT $3`,
    [runId, after, input.limit],
  );
  return {
    scope: "line", runId,
    data: result.rows.map((row) => ({ lineId: row.synthetic_line_key, userId: row.synthetic_user_key, accountId: row.synthetic_account_key, ordinal: asNumber(row.line_ordinal), lineType: row.line_type, state: row.service_state, simType: row.sim_type, deviceType: row.device_type })),
    nextCursor: result.rows.length === input.limit ? result.rows.at(-1)?.synthetic_line_key ?? null : null,
  };
}

export const migrationSimulationInternals = {
  MIB,
  requiredAccountCount,
  scenarioForSeed,
};
