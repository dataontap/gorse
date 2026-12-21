import { createHash } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  bossDiagnosticsRequestSchema,
  type BossDiagnosticsRequest,
  type BossDiagnosticsScope,
} from "@shared/boss-diagnostics";
import type { MigrationEvidenceSnapshot } from "@shared/migration";
import { readObservabilityEvidenceForMigration } from "./migration-observability-evidence";

export class BossDiagnosticsError extends Error {
  constructor(message: string, readonly status = 500) {
    super(message);
  }
}

type Queryable = Pick<typeof sessionPool, "query">;
type DiagnosticDatabase = Queryable & {
  connect?: () => Promise<Queryable & { release: () => void }>;
};
type Principal = {
  userId?: string;
  role: string | undefined;
  organizationId?: string | null;
};
type GlobalDiagnosticScope = { mode: "global"; brandId?: string; environment?: "staging" | "production" };
type CohortDiagnosticScope = { mode: "cohort"; projectId: string; cohortId: string; snapshotId: string };

type ProjectRow = {
  id: string;
  name: string;
  brand_id: string | null;
  environment: "staging" | "production";
  status: string;
  execution_mode?: string | null;
};

const MAX_STALE_SECONDS = 24 * 60 * 60;
const asDate = (value: unknown): Date | null => {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
};
const iso = (value: unknown): string | null => asDate(value)?.toISOString() ?? null;
const integer = (value: unknown): number => Math.max(0, Math.floor(Number(value) || 0));

function safeIssueReference(snapshotId: string, memberId: string): string {
  // This is a correlation handle only. The immutable member id/source identity
  // never leaves the service.
  return createHash("sha256").update(`${snapshotId}:${memberId}`).digest("hex").slice(0, 24);
}

function isGlobalScope(
  scope: GlobalDiagnosticScope | ProjectRow,
): scope is GlobalDiagnosticScope {
  return (scope as { mode?: string }).mode === "global";
}

function diagnosticWindow(input: BossDiagnosticsRequest, now: Date) {
  const from = input.observationWindow?.from ?? new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const to = input.observationWindow?.to ?? now;
  return { from: from.toISOString(), to: to.toISOString() };
}

async function requireBrandAccess(
  scope: GlobalDiagnosticScope,
  principal: Principal,
  query: Queryable,
): Promise<void> {
  if (!scope.brandId) return;
  const result = await query.query<{ organization_id: string | null }>(
    "SELECT organization_id FROM brands WHERE id=$1 LIMIT 1", [scope.brandId],
  );
  const brand = result.rows[0];
  if (!brand) throw new BossDiagnosticsError("Diagnostics brand was not found", 404);
  if (principal.role === "admin" && brand.organization_id !== principal.organizationId) {
    throw new BossDiagnosticsError("Brand is outside your authorized organization", 403);
  }
}

async function loadProject(projectId: string, query: Queryable): Promise<ProjectRow> {
  const result = await query.query<ProjectRow>(
    `SELECT project.id,project.name,project.brand_id,project.environment,project.status,
            simulation.execution_mode
       FROM migration_projects project
       LEFT JOIN migration_simulation_project_state simulation ON simulation.project_id=project.id
      WHERE project.id=$1
      LIMIT 1`,
    [projectId],
  );
  const project = result.rows[0];
  if (!project) throw new BossDiagnosticsError("Migration project was not found", 404);
  return project;
}

async function loadSharedContexts(input: {
  scope: Extract<BossDiagnosticsScope, { mode: "global" }> | ProjectRow;
  principal: Principal;
  query: Queryable;
  now: Date;
}) {
  let brandId: string | null;
  let environment: string | null;
  if (isGlobalScope(input.scope)) {
    brandId = input.scope.brandId ?? null;
    environment = input.scope.environment ?? null;
  } else {
    brandId = input.scope.brand_id;
    environment = input.scope.environment;
  }
  const organizationId = input.principal.role === "admin" ? input.principal.organizationId ?? null : null;
  const result = await input.query.query<any>(
    `SELECT config.brand_id,config.environment,config.rollout_stage,config.external_brand_id,
            config.last_catalog_sync_at,config.config,config.updated_at
       FROM boss_brand_configs config
       JOIN brands brand ON brand.id=config.brand_id
      WHERE ($1::varchar IS NULL OR config.brand_id=$1)
        AND ($2::text IS NULL OR config.environment=$2)
        AND ($3::varchar IS NULL OR brand.organization_id=$3)
      ORDER BY config.brand_id,config.environment`,
    [brandId, environment, organizationId],
  );
  return result.rows.map((row) => {
    const config = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? row.config : {};
    const observedAt = iso(row.last_catalog_sync_at) ?? iso(row.updated_at);
    const age = asDate(row.last_catalog_sync_at)
      ? Math.max(0, Math.floor((input.now.getTime() - asDate(row.last_catalog_sync_at)!.getTime()) / 1000))
      : null;
    const catalogFailure = typeof config.catalogLastFailureCode === "string";
    const status = row.rollout_stage === "simulation" ? "simulated"
      : row.rollout_stage === "killed" ? "unavailable"
        : catalogFailure ? "degraded"
          // A persisted configuration is not a connectivity/health probe.
          : "unknown";
    const reason = row.rollout_stage === "simulation" ? "simulation_configuration"
      : row.rollout_stage === "killed" ? "rollout_kill_switch_active"
        : catalogFailure ? "sanitized_catalog_failure_recorded"
          : "configuration_is_not_network_health_evidence";
    return {
      scope: { brandId: row.brand_id, environment: row.environment },
      status,
      state: row.rollout_stage === "simulation" ? "simulated" : "unknown",
      reason,
      provenance: {
        source: "boss_brand_configuration",
        observedAt,
        freshnessSeconds: age,
        coverage: null,
        reason,
      },
      observationWindowApplied: false,
    };
  });
}

function membershipSnapshotSummary(row: any, now: Date) {
  const declared = row.snapshot_id ? integer(row.member_count) : null;
  const materialized = row.snapshot_id ? integer(row.materialized_member_count) : null;
  const incomplete = declared !== null && materialized !== declared;
  const unknown = integer(row.unknown_count);
  const blocked = integer(row.blocked_count);
  const freshness = asDate(row.created_at)
    ? Math.max(0, Math.floor((now.getTime() - asDate(row.created_at)!.getTime()) / 1000))
    : null;
  const reason = !row.snapshot_id ? "immutable_snapshot_not_selected"
    : incomplete ? "immutable_membership_incomplete"
      : unknown ? "membership_contains_unknown_records"
        : blocked ? "membership_contains_blocked_records"
          : null;
  return {
    snapshotId: row.snapshot_id ?? null,
    snapshotVersion: row.snapshot_id ? integer(row.version) : null,
    status: !row.snapshot_id || incomplete || unknown ? "unknown" : blocked ? "degraded" : "healthy",
    blockedCount: row.snapshot_id && !incomplete ? blocked : null,
    unknownCount: row.snapshot_id && !incomplete ? unknown : null,
    provenance: {
      source: "migration_immutable_membership",
      observedAt: iso(row.created_at),
      freshnessSeconds: freshness,
      coverage: declared === null ? null : { numerator: materialized, denominator: declared },
      reason,
    },
  };
}

function snapshotHistoryItem(snapshot: ReturnType<typeof membershipSnapshotSummary>) {
  return {
    id: snapshot.snapshotId,
    version: snapshot.snapshotVersion,
    memberCount: snapshot.provenance.coverage?.denominator ?? null,
    blockedCount: snapshot.blockedCount,
    unknownCount: snapshot.unknownCount,
    status: snapshot.status,
    provenance: snapshot.provenance,
  };
}

async function cohortSnapshotHistory(cohortId: string, query: Queryable, now: Date) {
  const result = await query.query<any>(
    `SELECT s.id AS snapshot_id,s.version,s.member_count,s.created_at,
            count(member.ingestion_record_id)::bigint AS materialized_member_count,
            count(member.ingestion_record_id) FILTER (WHERE member.eligibility_state='blocked')::bigint AS blocked_count,
            count(member.ingestion_record_id) FILTER (WHERE member.eligibility_state='unknown')::bigint AS unknown_count
       FROM migration_cohort_snapshots s
       LEFT JOIN migration_cohort_members member ON member.snapshot_id=s.id
      WHERE s.cohort_id=$1
      GROUP BY s.id,s.version,s.member_count,s.created_at
      ORDER BY s.version DESC,s.created_at DESC,s.id DESC`,
    [cohortId],
  );
  return result.rows.map((row) => snapshotHistoryItem(membershipSnapshotSummary(row, now)));
}

async function cohortSummaries(projectId: string, query: Queryable, now: Date) {
  const result = await query.query<any>(
    `SELECT c.id AS cohort_id,c.name,s.id AS snapshot_id,s.version,s.member_count,s.created_at,
            count(member.ingestion_record_id)::bigint AS materialized_member_count,
            count(member.ingestion_record_id) FILTER (WHERE member.eligibility_state='blocked')::bigint AS blocked_count,
            count(member.ingestion_record_id) FILTER (WHERE member.eligibility_state='unknown')::bigint AS unknown_count
       FROM migration_cohorts c
        LEFT JOIN migration_cohort_snapshots s ON s.cohort_id=c.id
        LEFT JOIN migration_cohort_members member ON member.snapshot_id=s.id
      WHERE c.project_id=$1
       GROUP BY c.id,c.name,c.created_at,s.id,s.version,s.member_count,s.created_at
       ORDER BY c.created_at,c.id,s.version DESC,s.created_at DESC,s.id DESC`,
    [projectId],
  );
  const cohorts = new Map<string, any>();
  for (const row of result.rows) {
    const snapshot = membershipSnapshotSummary(row, now);
    const existing = cohorts.get(row.cohort_id);
    const historyItem = snapshot.snapshotId ? snapshotHistoryItem(snapshot) : null;
    if (existing) {
      if (historyItem) existing.snapshots.push(historyItem);
      continue;
    }
    cohorts.set(row.cohort_id, {
      cohortId: row.cohort_id,
      cohortName: String(row.name).slice(0, 200),
      ...snapshot,
      // Immutable history is returned in full, newest snapshot first. The
      // legacy latest-snapshot fields remain for existing callers.
      snapshotCount: row.snapshot_id ? 1 : 0,
      snapshots: historyItem ? [historyItem] : [],
    });
  }
  return [...cohorts.values()].map((cohort) => ({
    ...cohort,
    snapshotCount: cohort.snapshots.length,
  }));
}

async function selectedCohort(
  scope: CohortDiagnosticScope,
  query: Queryable,
  now: Date,
) {
  const result = await query.query<any>(
    `SELECT p.id AS project_id,p.name AS project_name,p.brand_id,p.environment,
            c.id AS cohort_id,c.name AS cohort_name,s.id AS snapshot_id,s.version,s.member_count,s.created_at
       FROM migration_projects p
       JOIN migration_cohorts c ON c.project_id=p.id
       JOIN migration_cohort_snapshots s ON s.cohort_id=c.id
      WHERE p.id=$1 AND c.id=$2 AND s.id=$3
      LIMIT 1`,
    [scope.projectId, scope.cohortId, scope.snapshotId],
  );
  const row = result.rows[0];
  if (!row) throw new BossDiagnosticsError("Cohort snapshot was not found for migration project", 404);
  const aggregate = await query.query<any>(
    `SELECT count(*)::bigint AS materialized_member_count,
            count(*) FILTER (WHERE eligibility_state='blocked')::bigint AS blocked_count,
            count(*) FILTER (WHERE eligibility_state='unknown')::bigint AS unknown_count
       FROM migration_cohort_members
      WHERE snapshot_id=$1`,
    [scope.snapshotId],
  );
  const counts = aggregate.rows[0] ?? {};
  const summary = membershipSnapshotSummary({ ...row, ...counts }, now);
  const snapshots = await cohortSnapshotHistory(scope.cohortId, query, now);
  return {
    project: { id: row.project_id, name: String(row.project_name).slice(0, 200), brandId: row.brand_id, environment: row.environment },
    cohort: {
      cohortId: row.cohort_id, cohortName: String(row.cohort_name).slice(0, 200),
      ...summary,
      // Direct cohort links select one immutable snapshot but retain the
      // complete authorized history so the UI can move between snapshots
      // without discarding that context.
      snapshotCount: snapshots.length,
      snapshots,
    },
  };
}

async function cohortIssues(
  snapshotId: string,
  limit: number,
  offset: number,
  query: Queryable,
  observedAt: string | null,
  window: { from: string; to: string },
  now: Date,
  filter: Pick<BossDiagnosticsRequest, "issueCategory" | "issueStage" | "issueComponent" | "safeCorrelationReference">,
) {
  // Membership is immutable snapshot evidence, so its observation time is the
  // freeze time. Do not return it as a current-window issue when that freeze is
  // outside the requested window.
  if (!observedAt || observedAt < window.from || observedAt > window.to) {
    return { issues: [], nextCursor: null, excludedByObservationWindow: true };
  }
  // A correlation handle is a one-way digest and cannot be translated into a
  // member id for SQL. For that narrow filter, filter the immutable candidate
  // set before applying the requested page; applying OFFSET first can skip its
  // only matching issue. Unfiltered requests retain bounded SQL pagination.
  const result = filter.safeCorrelationReference
    ? await query.query<any>(
      `SELECT ingestion_record_id,eligibility_state
         FROM migration_cohort_members
        WHERE snapshot_id=$1
          AND eligibility_state IN ('blocked','unknown')
        ORDER BY ingestion_record_id`,
      [snapshotId],
    )
    : await query.query<any>(
      `SELECT ingestion_record_id,eligibility_state
         FROM migration_cohort_members
        WHERE snapshot_id=$1
          AND eligibility_state IN ('blocked','unknown')
        ORDER BY ingestion_record_id
        LIMIT $2 OFFSET $3`,
      [snapshotId, limit + 1, offset],
    );
  const matchingRows = filter.safeCorrelationReference
    ? result.rows.filter((row) =>
      `cohort_issue_${safeIssueReference(snapshotId, String(row.ingestion_record_id))}` === filter.safeCorrelationReference)
    : result.rows;
  const hasMore = filter.safeCorrelationReference
    ? matchingRows.length > offset + limit
    : matchingRows.length > limit;
  const rows = filter.safeCorrelationReference
    ? matchingRows.slice(offset, offset + limit)
    : matchingRows.slice(0, limit);
  const issues = rows.map((row) => {
    const digest = safeIssueReference(snapshotId, String(row.ingestion_record_id));
    const unknown = row.eligibility_state === "unknown";
    return {
      id: `issue_${digest}`,
      category: "membership_eligibility",
      stage: "membership",
      component: "immutable_cohort",
      severity: unknown ? "unknown" : "warning",
      code: unknown ? "MEMBERSHIP_UNKNOWN" : "MEMBERSHIP_BLOCKED",
      safeCorrelationReference: `cohort_issue_${digest}`,
      observedAt,
      provenance: {
        source: "migration_immutable_membership",
        observedAt,
        freshnessSeconds: observedAt ? Math.max(0, Math.floor((now.getTime() - new Date(observedAt).getTime()) / 1000)) : null,
        coverage: null,
        reason: unknown ? "member_eligibility_unknown" : "member_eligibility_blocked",
      },
    };
  });
  return { issues, nextCursor: hasMore ? offset + rows.length : null, excludedByObservationWindow: false };
}

async function observabilityEvidence(
  snapshotId: string,
  project: ProjectRow,
  actorId: string | undefined,
  query: Queryable,
  window: { from: string; to: string },
  now: Date,
  readEvidence: typeof readObservabilityEvidenceForMigration = readObservabilityEvidenceForMigration,
) {
  if (!project.brand_id) {
    return { state: "unavailable", reason: "project_brand_unbound", evidence: [] };
  }
  if (!actorId) throw new BossDiagnosticsError("Owner principal is required", 403);
  // Candidate selection is intentionally narrow but not treated as proof. The
  // migration evidence bridge below re-checks project/brand/environment,
  // immutable membership, and measured classification before any payload is
  // returned.
  const result = await query.query<{ id: string }>(
    `SELECT id
       FROM observability_evidence_snapshots
      WHERE membership_snapshot_id=$1
      ORDER BY created_at DESC,id DESC
      LIMIT 1`,
    [snapshotId],
  );
  const row = result.rows[0];
  if (!row) return { state: "unavailable", reason: "verified_observability_evidence_unavailable", evidence: [] };
  let snapshot: MigrationEvidenceSnapshot;
  try {
    snapshot = await readEvidence({
      projectId: project.id, snapshotId, observabilityEvidenceId: row.id, actorId,
    }, { query: query.query.bind(query) as typeof sessionPool.query });
  } catch {
    return { state: "unavailable", reason: "verified_observability_evidence_unavailable", evidence: [] };
  }
  const evidence = snapshot.metrics
    .filter((metric) => {
      if (!metric.measuredAt) return false;
      return metric.measuredAt >= window.from && metric.measuredAt <= window.to;
    })
    .map((metric) => {
      const measuredAt = metric.measuredAt;
      const age = measuredAt ? Math.max(0, Math.floor((now.getTime() - new Date(measuredAt).getTime()) / 1000)) : null;
      const sourceStale = metric.provenance.split(",").includes("observability_source_stale");
      const stale = sourceStale || (age !== null && age > MAX_STALE_SECONDS);
      const measured = metric.availability === "available" && !sourceStale;
      return {
    metricId: metric.metricId,
    value: metric.value,
    unit: metric.unit,
    // Availability is evidence quality, not a service-health threshold. This
    // endpoint intentionally makes no healthy/unhealthy network claim.
    status: stale ? "stale" : "unknown",
    state: measured && !stale ? "measured" : "unknown",
    provenance: {
      source: "observability_evidence_snapshot",
      observedAt: measuredAt,
      freshnessSeconds: age ?? metric.freshnessSeconds,
      coverage: metric.denominator === null ? null : { numerator: null, denominator: Math.floor(metric.denominator) },
       reason: sourceStale ? "metric_source_stale"
         : stale ? "metric_stale_at_read_time"
        : measured ? "no_diagnostic_health_threshold_is_defined"
          : "metric_not_complete_measured_evidence",
    },
  };
    });
  const hasMeasuredEvidence = evidence.some((metric) => metric.state === "measured");
  return hasMeasuredEvidence
    ? { state: "measured", reason: "availability_is_not_a_service_health_claim", evidence }
    : evidence.length
      ? { state: "unknown", reason: "no_complete_measured_evidence_in_observation_window", evidence }
    : { state: "unavailable", reason: "no_verified_evidence_in_observation_window", evidence: [] };
}

async function withReadOnlyProjectSnapshot<T>(
  database: DiagnosticDatabase,
  operation: (query: Queryable) => Promise<T>,
): Promise<T> {
  // Project/cohort rows can be changed by migration workers. Use one
  // repeatable-read, read-only connection when running against the pool so
  // relationship validation, membership, and evidence are a single snapshot.
  // Lightweight injected query doubles deliberately remain supported in unit
  // tests and cannot accidentally open a live connection.
  if (!database.connect) return operation(database);
  const client = await database.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the diagnostic read failure, not a cleanup failure.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function getBossDiagnosticsOptions(principal: Principal, dependencies: { query?: Queryable } = {}) {
  const query = dependencies.query ?? sessionPool;
  if (principal.role !== "owner" && principal.role !== "admin") throw new BossDiagnosticsError("Admin access required", 403);
  if (principal.role === "admin" && !principal.organizationId) throw new BossDiagnosticsError("Admin account has no organization scope", 403);
  const organizationId = principal.role === "admin" ? principal.organizationId : null;
  const contexts = await query.query<any>(
    `SELECT DISTINCT brand.id AS brand_id,brand.name AS brand_name,config.environment
       FROM boss_brand_configs config
       JOIN brands brand ON brand.id=config.brand_id
      WHERE ($1::varchar IS NULL OR brand.organization_id=$1)
      ORDER BY brand.name,config.environment`,
    [organizationId],
  );
  const projects = principal.role === "owner"
    ? await query.query<any>(
      `SELECT id,name,brand_id,environment FROM migration_projects ORDER BY display_order NULLS LAST,created_at,id`,
    )
    : { rows: [] };
  return {
    globalContexts: contexts.rows.map((row) => ({
      brandId: row.brand_id, brandName: String(row.brand_name ?? "Authorized brand").slice(0, 200), environment: row.environment,
    })),
    projects: projects.rows.map((row: any) => ({
      id: row.id, name: String(row.name).slice(0, 200), brandId: row.brand_id, environment: row.environment,
    })),
    projectSelection: principal.role === "owner" ? "available_to_owner" : "unavailable_to_effective_role",
    authority: "read_only",
  };
}

/**
 * Composes only persisted, scoped evidence. It deliberately makes no provider
 * calls and never joins BOSS rows to a migration member without a verified
 * member-level binding (none exists in this capability).
 */
export async function getScopedBossDiagnostics(
  unvalidated: unknown,
  principal: Principal,
  dependencies: {
    query?: Queryable;
    now?: () => Date;
    readObservabilityEvidence?: typeof readObservabilityEvidenceForMigration;
  } = {},
) {
  const input = bossDiagnosticsRequestSchema.parse(unvalidated) as BossDiagnosticsRequest;
  const database: DiagnosticDatabase = dependencies.query ?? sessionPool;
  const now = dependencies.now?.() ?? new Date();
  if (principal.role !== "owner" && principal.role !== "admin") throw new BossDiagnosticsError("Admin access required", 403);
  if (principal.role === "admin" && !principal.organizationId) throw new BossDiagnosticsError("Admin account has no organization scope", 403);
  if (input.scope.mode !== "global" && principal.role !== "owner") {
    throw new BossDiagnosticsError("Owner access required for migration diagnostics", 403);
  }
  if (input.scope.mode === "global") await requireBrandAccess(input.scope, principal, database);

  const window = diagnosticWindow(input, now);
  if (input.scope.mode === "global") {
    const sharedIntegration = await loadSharedContexts({ scope: input.scope, principal, query: database, now });
    return {
      version: "1.0", generatedAt: now.toISOString(), scope: input.scope, observationWindow: window,
      authority: "read_only",
      sharedIntegration,
      migration: {
        state: "unavailable", reason: "select_an_owner_authorized_immutable_cohort_snapshot",
        memberTelemetry: "unavailable_without_verified_member_correlation",
      },
      issues: [], nextIssueCursor: null,
      dataSemantics: {
        sharedIntegration: "configuration_as_of_not_windowed",
        cohortIssues: "not_requested",
        observability: "not_requested",
      },
    };
  }

  const projectScope = input.scope as Extract<BossDiagnosticsScope, { mode: "project" | "cohort" }>;
  return withReadOnlyProjectSnapshot(database, async (query) => {
  const project = await loadProject(projectScope.projectId, query);
  // Validate a cohort/snapshot relationship before returning a project-bound
  // unavailable state. A null brand must not turn a tampered cohort URL into a
  // successful broad project response.
  const selected = projectScope.mode === "cohort"
    ? await selectedCohort(projectScope, query, now)
    : null;
  if (!project.brand_id) {
    return {
      version: "1.0", generatedAt: now.toISOString(), scope: input.scope, observationWindow: window,
      authority: "read_only", sharedIntegration: [],
      project: { id: project.id, name: project.name, brandId: null, environment: project.environment },
      migration: { state: "unavailable", reason: "project_brand_unbound", memberTelemetry: "unavailable_without_verified_member_correlation" },
      ...(selected ? { cohort: selected.cohort } : {}),
       cohorts: projectScope.mode === "project" ? await cohortSummaries(project.id, query, now) : [],
      issues: [], nextIssueCursor: null,
      dataSemantics: {
        sharedIntegration: "not_available_without_project_brand",
        cohortIssues: "not_returned_without_project_brand",
        observability: "not_available_without_project_brand",
      },
    };
  }
  if (projectScope.mode === "project") {
    const sharedIntegration = await loadSharedContexts({ scope: project, principal, query, now });
    return {
      version: "1.0", generatedAt: now.toISOString(), scope: input.scope, observationWindow: window,
      authority: "read_only", sharedIntegration,
      project: { id: project.id, name: project.name, brandId: project.brand_id, environment: project.environment },
      cohorts: await cohortSummaries(project.id, query, now),
      migration: {
        state: "unavailable", reason: "select_an_immutable_cohort_snapshot",
        memberTelemetry: "unavailable_without_verified_member_correlation",
      },
      issues: [], nextIssueCursor: null,
      dataSemantics: {
        sharedIntegration: "configuration_as_of_not_windowed",
        cohortIssues: "select_immutable_snapshot",
        observability: "select_immutable_snapshot",
      },
    };
  }

  const exactCohort = selected!;
  // Re-read the project relationship from the exact snapshot query before
  // touching BOSS/observability evidence; a tampered cohort cannot broaden.
  if (exactCohort.project.id !== project.id) throw new BossDiagnosticsError("Cohort snapshot was not found for migration project", 404);
  const boundProject: ProjectRow = { ...project, brand_id: exactCohort.project.brandId, environment: exactCohort.project.environment };
  const [sharedIntegration, evidence, page] = await Promise.all([
    loadSharedContexts({ scope: boundProject, principal, query, now }),
    observabilityEvidence(projectScope.snapshotId, boundProject, principal.userId, query, window, now, dependencies.readObservabilityEvidence),
    cohortIssues(
       projectScope.snapshotId, input.issueLimit, input.issueCursor, query,
      exactCohort.cohort.provenance.observedAt, window, now, input,
    ),
  ]);
  const executionModeUnavailable = project.execution_mode !== "simulation" && project.execution_mode !== "real";
  const membershipUnknown = exactCohort.cohort.status === "unknown";
  return {
    version: "1.0", generatedAt: now.toISOString(), scope: input.scope, observationWindow: window,
    authority: "read_only", sharedIntegration,
    project: exactCohort.project, cohort: exactCohort.cohort,
    migration: {
      state: project.execution_mode === "simulation" ? "simulated"
        : executionModeUnavailable || membershipUnknown || page.excludedByObservationWindow || evidence.state !== "measured"
          ? "unknown" : "measured",
      reason: project.execution_mode === "simulation"
        ? "synthetic_simulation_is_not_measured_evidence"
        : executionModeUnavailable ? "migration_execution_mode_unavailable"
          : page.excludedByObservationWindow ? "immutable_snapshot_outside_observation_window"
          : exactCohort.cohort.provenance.reason ?? evidence.reason,
      memberTelemetry: "unavailable_without_verified_member_correlation",
      observability: evidence,
    },
    issues: page.issues, nextIssueCursor: page.nextCursor,
    dataSemantics: {
      sharedIntegration: "configuration_as_of_not_windowed",
      cohortIssues: "immutable_snapshot_time_filtered",
      observability: "verified_measured_evidence_time_filtered",
    },
  };
  });
}