import { sessionPool } from "@shared/db";
import {
  type SupportKpiCards,
  type SupportKpiCoverage,
  type SupportKpiQuery,
  type SupportKpiResponse,
  type SupportKpiScopesResponse,
} from "@shared/support-kpis";

const DEMO_EMAIL_DOMAIN = "wnoc-demo.example";
const ACTIVE_STATUSES = ["open", "in_progress", "waiting_on_customer"];
// These columns are text in the CRM schema. Never return an arbitrary value
// from them: category/status values can be supplied by integrations and a
// breakdown is an aggregate projection, not a free-text disclosure channel.
const SUPPORT_TICKET_CATEGORIES = ["general", "billing", "technical", "account", "network", "device", "activation"];
const SUPPORT_TICKET_STATUSES = [...ACTIVE_STATUSES, "resolved", "closed"];
const MAX_SCOPE_SELECTOR_ROWS = 100;
const MAX_SCOPE_SNAPSHOTS = 100;
export type SupportKpiQueryExecutor = Pick<typeof sessionPool, "query">;

// This is intentionally deny-by-default. A migration reporting projection is
// enabled only by an explicit policy flag and only while every connected source
// and controlled document has passed its existing sanitization boundary. The
// predicate is used for both enumeration and direct-ID resolution.
const safeMigrationProject = (alias: string) => `
  ${alias}.membership_policy->>'supportKpiReporting'='approved'
  AND EXISTS (
    SELECT 1 FROM migration_sources source
     WHERE source.project_id=${alias}.id
       AND source.contract_status='existing' AND source.identity_joinability='verified'
  )
  AND NOT EXISTS (
    SELECT 1 FROM migration_sources source
     WHERE source.project_id=${alias}.id
       AND (source.contract_status <> 'existing' OR source.identity_joinability <> 'verified')
  )
  AND EXISTS (
    SELECT 1 FROM migration_controlled_documents document
     JOIN migration_sanitized_knowledge_reviews review
       ON review.controlled_document_id=document.id AND review.revoked_at IS NULL
    WHERE document.project_id=${alias}.id AND document.lifecycle_status='approved'
  )
  AND NOT EXISTS (
    SELECT 1 FROM migration_controlled_documents document
     WHERE document.project_id=${alias}.id
        AND (document.lifecycle_status <> 'approved' OR NOT EXISTS (
         SELECT 1 FROM migration_sanitized_knowledge_reviews review
          WHERE review.controlled_document_id=document.id AND review.revoked_at IS NULL
        ))
  )`;

export class SupportKpiError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "SUPPORT_KPI_INVALID_SCOPE") {
    super(message);
  }
}

type ResolvedScope = {
  organizationId: string | null;
  brandId: string | null;
  projectId: string | null;
  cohortId: string | null;
  snapshotId: string | null;
  environment: "staging" | "production" | null;
  kind: "global" | "organization" | "brand" | "migration";
  breadcrumbs: string[];
  snapshotVersions: Array<{ id: string; cohortId: string; version: number }>;
};

function boundedRows<T>(rows: T[], label: string, maximum = MAX_SCOPE_SELECTOR_ROWS): T[] {
  if (rows.length > maximum) {
    throw new SupportKpiError(
      `${label} is unavailable because its authorized aggregate selector exceeds the reporting bound`,
      503,
      "SUPPORT_KPI_SCOPE_UNAVAILABLE",
    );
  }
  return rows;
}

function n(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}
function round1(value: number | null): number | null {
  return value == null ? null : Math.round(value * 10) / 10;
}
function ratio(numerator: number, denominator: number, multiplier = 100): number | null {
  return denominator > 0 ? round1((numerator / denominator) * multiplier) : null;
}
function asCards(row: any, population: number): SupportKpiCards {
  const tickets = n(row.tickets);
  const customersWithTickets = n(row.customers_with_tickets);
  const slaEligibleTickets = n(row.sla_eligible_tickets);
  return {
    eligibleCustomers: population,
    customersWithTickets,
    affectedCustomerPct: ratio(customersWithTickets, population),
    tickets,
    ticketsPer100Customers: ratio(tickets, population),
    repeatContactCustomers: n(row.repeat_contact_customers),
    activeTickets: row.active_tickets == null ? null : n(row.active_tickets),
    resolvedTickets: n(row.resolved_tickets),
    resolutionEligibleTickets: tickets,
    resolutionDurationEligibleTickets: n(row.resolution_duration_eligible_tickets),
    resolutionRatePct: ratio(n(row.resolved_tickets), tickets),
    avgResolutionHours: row.avg_resolution_hours == null ? null : round1(n(row.avg_resolution_hours)),
    slaEligibleTickets,
    slaMetTickets: n(row.sla_met_tickets),
    slaMetRatePct: ratio(n(row.sla_met_tickets), slaEligibleTickets),
  };
}

/**
 * Migration scope authorization is deliberately an aggregate projection. It
 * validates the entire hierarchy, requires a canonical brand, and returns no
 * arbitrary migration names or JSON content. Admins never gain migration APIs.
 */
export async function resolveSupportKpiScope(input: SupportKpiQuery, executor: SupportKpiQueryExecutor = sessionPool): Promise<ResolvedScope> {
  if (input.projectId) {
    const project = await executor.query<any>(
      `SELECT p.id,p.brand_id,p.environment,b.organization_id,
              (SELECT count(*) FROM migration_cohort_snapshots s
                 JOIN migration_cohorts c ON c.id=s.cohort_id
                WHERE c.project_id=p.id
                  AND (s.brand_id IS DISTINCT FROM p.brand_id OR s.environment IS DISTINCT FROM p.environment)
               )::int AS unsafe_snapshot_count,
              (SELECT count(*) FROM migration_cohort_snapshots s
                 JOIN migration_cohorts c ON c.id=s.cohort_id
                 LEFT JOIN migration_ingestion_jobs job
                   ON job.id=s.source_watermark AND job.project_id=p.id AND job.state='completed'
                WHERE c.project_id=p.id AND job.id IS NULL
               )::int AS unverified_watermark_count
         FROM migration_projects p
         JOIN brands b ON b.id=p.brand_id
         WHERE p.id=$1 AND ${safeMigrationProject("p")}`,
      [input.projectId],
    );
    const p = project.rows[0];
    if (!p?.brand_id || !p.organization_id || n(p.unsafe_snapshot_count) > 0 || n(p.unverified_watermark_count) > 0) throw new SupportKpiError("Migration scope is unavailable for aggregate reporting", 403, "SUPPORT_KPI_SCOPE_UNAVAILABLE");
    if (input.brandId && input.brandId !== p.brand_id) throw new SupportKpiError("Brand does not belong to migration project", 400);
    if (input.organizationId && input.organizationId !== p.organization_id) throw new SupportKpiError("Organization does not belong to migration project", 400);
    if (input.environment && input.environment !== p.environment) throw new SupportKpiError("Environment does not match migration project", 400);
    const snapshot = await executor.query<any>(
        `SELECT s.id,s.cohort_id,s.version,s.environment,s.brand_id
           FROM migration_cohort_snapshots s
           JOIN migration_cohorts c ON c.id=s.cohort_id
           JOIN migration_ingestion_jobs job
             ON job.id=s.source_watermark AND job.project_id=c.project_id AND job.state='completed'
           WHERE c.project_id=$1 AND c.status='frozen'
            AND ($2::varchar IS NULL OR c.id=$2)
             AND ($3::varchar IS NULL OR s.id=$3)
           ORDER BY s.id
           LIMIT ${MAX_SCOPE_SNAPSHOTS + 1}`,
        [input.projectId, input.cohortId ?? null, input.snapshotId ?? null],
      );
    if (input.cohortId || input.snapshotId) {
      // A cohort without an explicitly selected snapshot is a valid aggregate
      // of its frozen snapshots; a selected snapshot must be unique and exact.
      if (input.snapshotId && snapshot.rows.length !== 1) throw new SupportKpiError("Snapshot does not belong to the requested project/cohort", 400);
      if (input.cohortId && snapshot.rows.length === 0) throw new SupportKpiError("Cohort does not belong to migration project", 400);
      if (snapshot.rows.some((s: any) => s.brand_id !== p.brand_id || s.environment !== p.environment)) {
        throw new SupportKpiError("Migration snapshot has unsafe brand or environment attribution", 403, "SUPPORT_KPI_SCOPE_UNAVAILABLE");
      }
    }
    const snapshots = boundedRows(snapshot.rows, "Migration snapshot selection", MAX_SCOPE_SNAPSHOTS);
    return {
      organizationId: p.organization_id, brandId: p.brand_id, projectId: p.id,
      cohortId: input.cohortId ?? null, snapshotId: input.snapshotId ?? null,
      environment: p.environment, kind: "migration",
      breadcrumbs: ["Migration reporting", "Canonical frozen population"],
      snapshotVersions: snapshots.map((s: any) => ({ id: String(s.id), cohortId: String(s.cohort_id), version: n(s.version) })),
    };
  }
  // CRM subscriptions/tickets do not carry a durable environment key. Never
  // silently present cross-environment customer data under an environment
  // selector; only a migration project has an enforceable environment boundary.
  if (input.environment) {
    throw new SupportKpiError("Environment-scoped reporting requires a migration project", 400, "SUPPORT_KPI_SCOPE_UNAVAILABLE");
  }
  if (input.brandId) {
    const brand = await executor.query<any>("SELECT id,organization_id FROM brands WHERE id=$1", [input.brandId]);
    const b = brand.rows[0];
    if (!b) throw new SupportKpiError("Brand not found", 404);
    if (input.organizationId && input.organizationId !== b.organization_id) throw new SupportKpiError("Brand does not belong to organization", 400);
    return { organizationId: b.organization_id, brandId: b.id, projectId: null, cohortId: null, snapshotId: null, environment: null, kind: "brand", breadcrumbs: ["Organization scope", "Brand scope"], snapshotVersions: [] };
  }
  if (input.organizationId) {
    const org = await executor.query("SELECT id FROM organizations WHERE id=$1", [input.organizationId]);
    if (!org.rows[0]) throw new SupportKpiError("Organization not found", 404);
    return { organizationId: input.organizationId, brandId: null, projectId: null, cohortId: null, snapshotId: null, environment: null, kind: "organization", breadcrumbs: ["Organization scope"], snapshotVersions: [] };
  }
  return { organizationId: null, brandId: null, projectId: null, cohortId: null, snapshotId: null, environment: null, kind: "global", breadcrumbs: ["All eligible customers"], snapshotVersions: [] };
}

function subscriptionPopulation(scope: ResolvedScope): { sql: string; params: unknown[] } {
  // Global incidence includes every eligible subscription holder, even where a
  // plan/Brand is absent. Brand/org attribution is stricter: an unbranded
  // subscription prevents us assigning that user's ticket to another line.
  let condition = "TRUE";
  if (scope.kind === "brand") condition = "unbranded_subscriptions=0 AND cardinality(brand_ids) = 1 AND $1::varchar = ANY(brand_ids)";
  if (scope.kind === "organization") condition = "unbranded_subscriptions=0 AND cardinality(org_ids) = 1 AND $1::varchar = ANY(org_ids)";
  const params = scope.kind === "brand" ? [scope.brandId] : scope.kind === "organization" ? [scope.organizationId] : [];
  return {
    params,
    sql: `WITH subscription_customers AS (
      SELECT u.id AS user_id,
             array_agg(DISTINCT b.id) AS brand_ids,
             array_agg(DISTINCT b.organization_id) AS org_ids,
             count(*) FILTER (WHERE b.id IS NULL)::int AS unbranded_subscriptions
        FROM users u
        JOIN user_subscriptions us ON us.user_id=u.id AND us.status IN ('active','grace_period')
        LEFT JOIN plans pl ON pl.id=us.plan_id
        LEFT JOIN brands b ON b.id=pl.brand_id
       WHERE u.role IN ('user','tester')
         AND lower(u.email) NOT LIKE '%@${DEMO_EMAIL_DOMAIN}'
       GROUP BY u.id
    ), population AS (
      SELECT user_id FROM subscription_customers WHERE ${condition}
    ), ambiguity AS (
      SELECT count(*)::bigint AS ambiguous_customers FROM subscription_customers
       WHERE ${scope.kind === "brand" ? "unbranded_subscriptions > 0 OR ($1::varchar = ANY(brand_ids) AND cardinality(brand_ids) > 1)" :
          scope.kind === "organization" ? "unbranded_subscriptions > 0 OR ($1::varchar = ANY(org_ids) AND cardinality(org_ids) > 1)" :
         "unbranded_subscriptions > 0"}
    )`,
  };
}

function migrationPopulation(scope: ResolvedScope): { sql: string; params: unknown[] } {
  // `canonical_identity` alone is never trusted. The explicit verification
  // marker, project/snapshot brand equality, independently owned subscription,
  // and synthetic exclusion are all predicates before ticket aggregation.
  return {
    params: [scope.projectId, scope.cohortId, scope.snapshotId],
    sql: `WITH snapshots AS (
      SELECT s.id,s.cohort_id,s.member_count,s.source_watermark,s.brand_id,s.environment
        FROM migration_cohort_snapshots s
        JOIN migration_cohorts c ON c.id=s.cohort_id
        JOIN migration_ingestion_jobs job
          ON job.id=s.source_watermark AND job.project_id=c.project_id AND job.state='completed'
        WHERE c.project_id=$1 AND c.status='frozen'
         AND ($2::varchar IS NULL OR c.id=$2)
         AND ($3::varchar IS NULL OR s.id=$3)
     ), all_members AS (
      SELECT cm.canonical_identity, cm.eligibility_state, ir.provenance, ir.ingestion_job_id,
             s.id AS snapshot_id,c.id AS cohort_id
        FROM migration_cohort_members cm
        JOIN snapshots s ON s.id=cm.snapshot_id
        JOIN migration_cohorts c ON c.id=s.cohort_id
         JOIN migration_projects p ON p.id=c.project_id
        JOIN migration_ingestion_records ir ON ir.id=cm.ingestion_record_id AND ir.project_id=p.id
       WHERE p.id=$1
         AND s.brand_id=p.brand_id AND s.environment=p.environment
         AND ir.ingestion_job_id=s.source_watermark
     ), members AS (
      SELECT * FROM all_members WHERE eligibility_state='eligible'
    ), verified_members AS (
      SELECT m.snapshot_id,m.cohort_id,m.canonical_identity->>'userId' AS user_id
        FROM members m
        JOIN migration_projects p ON p.id=$1
        JOIN user_subscriptions us
          ON us.id=CASE WHEN m.canonical_identity->>'subscriptionId' ~ '^[1-9][0-9]*$'
                              AND (length(m.canonical_identity->>'subscriptionId') < 10
                                OR (length(m.canonical_identity->>'subscriptionId') = 10
                                  AND m.canonical_identity->>'subscriptionId' <= '2147483647'))
                        THEN (m.canonical_identity->>'subscriptionId')::integer ELSE NULL END
          AND us.user_id=m.canonical_identity->>'userId'
        JOIN users u ON u.id=us.user_id
                    AND u.role IN ('user','tester')
                    AND lower(u.email) NOT LIKE '%@${DEMO_EMAIL_DOMAIN}'
        JOIN plans pl ON pl.id=us.plan_id AND pl.brand_id=p.brand_id
       WHERE (m.canonical_identity->>'verified'='true' OR m.canonical_identity->>'verificationState'='verified')
         AND m.canonical_identity->>'brandId'=p.brand_id
          -- Provenance JSON is descriptive only. It is never authority for a
          -- customer identity; exact local ownership plus confirmed fulfillment
          -- below are the independent reporting evidence.
         AND COALESCE(m.canonical_identity->>'synthetic','false') <> 'true'
         AND COALESCE(m.provenance->>'synthetic','false') <> 'true'
          -- A durable fulfillment observation is the environment boundary:
          -- tickets lack an environment and cannot be assigned by inference.
          AND EXISTS (
            SELECT 1 FROM service_fulfillment_orders f
             WHERE f.subscription_id=us.id AND f.user_id=us.user_id
               AND f.brand_id=p.brand_id AND f.environment=p.environment
               AND f.status='confirmed'
          )
          AND NOT EXISTS (
            SELECT 1 FROM service_fulfillment_orders f
             WHERE f.user_id=us.user_id
               AND f.environment IS DISTINCT FROM p.environment
          )
          AND NOT EXISTS (
            SELECT 1 FROM user_subscriptions other_us
            JOIN plans other_pl ON other_pl.id=other_us.plan_id
             WHERE other_us.user_id=us.user_id
               AND other_us.status IN ('active','grace_period')
               AND other_pl.brand_id IS DISTINCT FROM p.brand_id
          )
         AND NOT EXISTS (
           SELECT 1 FROM migration_simulation_runs sr
            WHERE sr.canonical_ingestion_job_id=m.ingestion_job_id
         )
     ), population_members AS (SELECT DISTINCT cohort_id,user_id FROM verified_members WHERE user_id IS NOT NULL),
    population AS (SELECT DISTINCT user_id FROM population_members),
    coverage AS (
      SELECT (SELECT COALESCE(sum(member_count),0) FROM snapshots)::bigint AS declared_snapshot_members,
             (SELECT count(*) FROM all_members)::bigint AS captured_snapshot_members,
             count(*)::bigint AS eligible_snapshot_members,
             (SELECT count(*) FROM verified_members)::bigint AS canonical_linked_members,
             count(*) FILTER (
               WHERE COALESCE(canonical_identity->>'synthetic','false')='true'
                  OR COALESCE(provenance->>'synthetic','false')='true'
             )::bigint AS synthetic_members_excluded
        FROM members
    ), ambiguity AS (SELECT 0::bigint AS ambiguous_customers)`,
  };
}

function aggregateSql(populationSql: string, parameterOffset: number) {
  const a = `$${parameterOffset + 1}`, b = `$${parameterOffset + 2}`;
  const c = `$${parameterOffset + 3}`, d = `$${parameterOffset + 4}`;
  return `${populationSql},
    current_tickets AS (
      SELECT t.* FROM support_tickets t JOIN population p ON p.user_id=t.user_id
       WHERE t.created_at >= ${a}::timestamp AND t.created_at < ${b}::timestamp
    ), prior_tickets AS (
      SELECT t.* FROM support_tickets t JOIN population p ON p.user_id=t.user_id
       WHERE t.created_at >= ${c}::timestamp AND t.created_at < ${d}::timestamp
    ), current_rollup AS (
      SELECT count(*)::bigint AS tickets, count(DISTINCT user_id)::bigint AS customers_with_tickets,
        count(DISTINCT user_id) FILTER (WHERE user_id IN (SELECT user_id FROM current_tickets GROUP BY user_id HAVING count(*) > 1))::bigint AS repeat_contact_customers,
        count(*) FILTER (WHERE status IN ('resolved','closed'))::bigint AS resolved_tickets,
        count(*) FILTER (WHERE status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at)::bigint AS resolution_duration_eligible_tickets,
        avg(EXTRACT(EPOCH FROM (COALESCE(resolved_at,closed_at)-created_at)) / 3600)
          FILTER (WHERE status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at) AS avg_resolution_hours,
        count(*) FILTER (WHERE sla_deadline IS NOT NULL AND status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at)::bigint AS sla_eligible_tickets,
        count(*) FILTER (WHERE sla_deadline IS NOT NULL AND status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at AND COALESCE(resolved_at,closed_at) <= sla_deadline)::bigint AS sla_met_tickets
      FROM current_tickets
    ), prior_rollup AS (
      SELECT count(*)::bigint AS tickets, count(DISTINCT user_id)::bigint AS customers_with_tickets,
        count(DISTINCT user_id) FILTER (WHERE user_id IN (SELECT user_id FROM prior_tickets GROUP BY user_id HAVING count(*) > 1))::bigint AS repeat_contact_customers,
        count(*) FILTER (WHERE status IN ('resolved','closed'))::bigint AS resolved_tickets,
        count(*) FILTER (WHERE status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at)::bigint AS resolution_duration_eligible_tickets,
        avg(EXTRACT(EPOCH FROM (COALESCE(resolved_at,closed_at)-created_at)) / 3600)
          FILTER (WHERE status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at) AS avg_resolution_hours,
        count(*) FILTER (WHERE sla_deadline IS NOT NULL AND status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at)::bigint AS sla_eligible_tickets,
        count(*) FILTER (WHERE sla_deadline IS NOT NULL AND status IN ('resolved','closed') AND COALESCE(resolved_at,closed_at) >= created_at AND COALESCE(resolved_at,closed_at) <= sla_deadline)::bigint AS sla_met_tickets
      FROM prior_tickets
    ), active_rollup AS (
      SELECT count(*)::bigint AS active_tickets FROM support_tickets t JOIN population p ON p.user_id=t.user_id
       WHERE t.status = ANY(ARRAY['open','in_progress','waiting_on_customer'])
         AND t.created_at >= ${a}::timestamp AND t.created_at < ${b}::timestamp
    )
    SELECT (SELECT count(*) FROM population)::bigint AS eligible_customers,
      (SELECT ambiguous_customers FROM ambiguity) AS ambiguous_customers,
      (SELECT row_to_json(current_rollup) FROM current_rollup) AS current,
      (SELECT row_to_json(prior_rollup) FROM prior_rollup) AS prior,
      (SELECT active_tickets FROM active_rollup) AS active_tickets,
      ${populationSql.includes("coverage AS") ? "(SELECT row_to_json(coverage) FROM coverage)" : "NULL"} AS migration_coverage`;
}

export async function getSupportKpis(input: SupportKpiQuery, executor: SupportKpiQueryExecutor = sessionPool): Promise<SupportKpiResponse> {
  const scope = await resolveSupportKpiScope(input, executor);
  const source = scope.kind === "migration" ? migrationPopulation(scope) : subscriptionPopulation(scope);
  const end = new Date(input.end), start = new Date(input.start);
  const duration = end.getTime() - start.getTime();
  const previousStart = new Date(start.getTime() - duration);
  const summary = await executor.query<any>(
    aggregateSql(source.sql, source.params.length),
    [...source.params, start.toISOString(), end.toISOString(), previousStart.toISOString(), start.toISOString()],
  );
  const row = summary.rows[0] ?? {};
  const population = n(row.eligible_customers);
  const cards = asCards({ ...(row.current ?? {}), active_tickets: row.active_tickets }, population);
  // Active is an as-of-now measure; the previous window has no corresponding
  // historical status snapshot, so it is explicitly unavailable rather than 0.
  const previous = asCards(row.prior ?? {}, population);
  const interval = input.granularity === "hour" ? "hour" : "day";
  const trend = await executor.query<any>(
    `${source.sql},
      bounds AS (SELECT $${source.params.length + 1}::timestamp AS start_at,$${source.params.length + 2}::timestamp AS end_at),
      buckets AS (
        SELECT bucket FROM bounds,
          generate_series(date_trunc('${interval}', start_at), date_trunc('${interval}', end_at - interval '1 millisecond'), interval '1 ${interval}') AS bucket
      ), tickets AS (
        SELECT date_trunc('${interval}', t.created_at) AS bucket,t.user_id FROM support_tickets t JOIN population p ON p.user_id=t.user_id,bounds
         WHERE t.created_at >= bounds.start_at AND t.created_at < bounds.end_at
      ), grouped AS (SELECT bucket,count(*)::bigint AS tickets,count(DISTINCT user_id)::bigint AS customers FROM tickets GROUP BY bucket)
     SELECT to_char(GREATEST(buckets.bucket,bounds.start_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS start,COALESCE(grouped.tickets,0)::bigint AS tickets,COALESCE(grouped.customers,0)::bigint AS customers
       FROM buckets CROSS JOIN bounds LEFT JOIN grouped ON grouped.bucket=buckets.bucket ORDER BY buckets.bucket`,
    [...source.params, start.toISOString(), end.toISOString()],
  );
  const breakdown = await executor.query<any>(
    `${source.sql},
       tickets AS (
         SELECT CASE WHEN t.category = ANY(ARRAY[${SUPPORT_TICKET_CATEGORIES.map((value) => `'${value}'`).join(",")}]) THEN t.category ELSE 'other' END AS category,
                CASE WHEN t.status = ANY(ARRAY[${SUPPORT_TICKET_STATUSES.map((value) => `'${value}'`).join(",")}]) THEN t.status ELSE 'unknown' END AS status,
                t.user_id
           FROM support_tickets t JOIN population p ON p.user_id=t.user_id
          WHERE t.created_at >= $${source.params.length + 1}::timestamp AND t.created_at < $${source.params.length + 2}::timestamp
       ),
      grouped AS (
         SELECT 'category'::text AS dimension,category AS key,count(*)::bigint AS tickets,count(DISTINCT user_id)::bigint AS customers FROM tickets GROUP BY 1,2
        UNION ALL
         SELECT 'status',status,count(*)::bigint,count(DISTINCT user_id)::bigint FROM tickets GROUP BY 1,2
       ) SELECT * FROM grouped ORDER BY dimension,tickets DESC,key`,
    [...source.params, start.toISOString(), end.toISOString()],
  );
  let organizationBreakdown: Array<{ key: string; tickets: number; customers: number }> = [];
  let brandBreakdown: Array<{ key: string; tickets: number; customers: number }> = [];
  let cohortBreakdown: Array<{ key: string; tickets: number; customers: number }> = [];
  if (scope.kind === "migration") {
    const cohortRows = await executor.query<any>(
      `${source.sql},
       tickets AS (
         SELECT t.id,t.user_id,pm.cohort_id FROM support_tickets t
         JOIN population_members pm ON pm.user_id=t.user_id
         WHERE t.created_at >= $${source.params.length + 1}::timestamp
           AND t.created_at < $${source.params.length + 2}::timestamp
       )
       SELECT cohort_id,count(DISTINCT id)::bigint AS tickets,count(DISTINCT user_id)::bigint AS customers
         FROM tickets GROUP BY cohort_id ORDER BY tickets DESC,cohort_id LIMIT 20`,
      [...source.params, start.toISOString(), end.toISOString()],
    );
    cohortBreakdown = cohortRows.rows.map((r: any) => ({
      key: `Cohort ${String(r.cohort_id).slice(0, 8)}`, tickets: n(r.tickets), customers: n(r.customers),
    }));
  } else {
    const dimensions = await executor.query<any>(
      `${source.sql},
       attribution AS (
        SELECT p.user_id,
          CASE WHEN sc.unbranded_subscriptions=0 AND cardinality(sc.org_ids)=1 THEN sc.org_ids[1] ELSE NULL END AS organization_id,
          CASE WHEN sc.unbranded_subscriptions=0 AND cardinality(sc.brand_ids)=1 THEN sc.brand_ids[1] ELSE NULL END AS brand_id
          FROM population p
          JOIN subscription_customers sc ON sc.user_id=p.user_id
       ), tickets AS (
          SELECT t.id,t.user_id,a.organization_id,a.brand_id
            FROM support_tickets t
            JOIN attribution a ON a.user_id=t.user_id
           WHERE t.created_at >= $${source.params.length + 1}::timestamp
             AND t.created_at < $${source.params.length + 2}::timestamp
       ), grouped AS (
          SELECT 'organization'::text AS dimension,
                 COALESCE(o.name,'Unclassified organization') AS key,
                 count(*)::bigint AS tickets,count(DISTINCT t.user_id)::bigint AS customers
            FROM tickets t LEFT JOIN organizations o ON o.id=t.organization_id GROUP BY 1,2
         UNION ALL
          SELECT 'brand',COALESCE(b.name,'Unclassified Brand'),count(*)::bigint,count(DISTINCT t.user_id)::bigint
            FROM tickets t LEFT JOIN brands b ON b.id=t.brand_id GROUP BY 1,2
        ), ranked AS (
          SELECT *,row_number() OVER (PARTITION BY dimension ORDER BY tickets DESC,key) AS rank
            FROM grouped
        ) SELECT dimension,key,tickets,customers FROM ranked WHERE rank <= 20 ORDER BY dimension,tickets DESC,key`,
      [...source.params, start.toISOString(), end.toISOString()],
    );
    organizationBreakdown = dimensions.rows.filter((r: any) => r.dimension === "organization").slice(0, 20)
      .map((r: any) => ({ key: String(r.key), tickets: n(r.tickets), customers: n(r.customers) }));
    brandBreakdown = dimensions.rows.filter((r: any) => r.dimension === "brand").slice(0, 20)
      .map((r: any) => ({ key: String(r.key), tickets: n(r.tickets), customers: n(r.customers) }));
  }
  const migration = row.migration_coverage as any;
  const linked = migration ? n(migration.canonical_linked_members) : null;
  const eligibleSnapshotMembers = migration ? n(migration.declared_snapshot_members) : null;
  const capturedSnapshotMembers = migration ? n(migration.captured_snapshot_members) : null;
  const synthetic = migration ? n(migration.synthetic_members_excluded) : 0;
  const coverage: SupportKpiCoverage = migration
    ? {
      status: eligibleSnapshotMembers! === 0 || population === 0 ? "unavailable" : capturedSnapshotMembers !== eligibleSnapshotMembers! || linked! !== eligibleSnapshotMembers! || synthetic > 0 ? "partial" : "complete",
      eligibleSnapshotMembers, canonicalLinkedMembers: linked,
      unlinkedMembers: capturedSnapshotMembers !== eligibleSnapshotMembers! ? null : Math.max(0, eligibleSnapshotMembers! - linked! - synthetic),
      ambiguousCustomers: 0, syntheticMembersExcluded: synthetic,
      reason: eligibleSnapshotMembers! === 0 ? "No eligible immutable snapshot population is available." : population === 0 && synthetic > 0 ? "Only synthetic or non-authoritative frozen members are present; no real customer denominator is available." : capturedSnapshotMembers !== eligibleSnapshotMembers! ? "Frozen member count does not reconcile with the immutable snapshot declaration." : linked! < eligibleSnapshotMembers! ? "Some frozen members lack a verified canonical subscription ownership link." : synthetic ? "Synthetic migration members were excluded." : null,
    }
    : {
      status: population === 0 ? "unavailable" : scope.kind !== "global" && n(row.ambiguous_customers) ? "partial" : "complete",
      eligibleSnapshotMembers: null, canonicalLinkedMembers: null, unlinkedMembers: null,
      ambiguousCustomers: n(row.ambiguous_customers), syntheticMembersExcluded: 0,
      reason: n(row.ambiguous_customers)
        ? scope.kind === "global"
          ? "Some eligible customers lack complete Brand attribution; they remain in the global denominator and are omitted only from Brand/org attribution."
          : "Multi-brand or unbranded customers were excluded because ticket attribution is ambiguous."
        : population === 0 ? "No currently eligible customer population is available." : null,
    };
  const byDimension = (dimension: string) => breakdown.rows.filter((r: any) => r.dimension === dimension).slice(0, 20).map((r: any) => ({ key: String(r.key), tickets: n(r.tickets), customers: n(r.customers) }));
  // Dimensions without a safe, independent attribution are intentionally
  // absent rather than fabricated. Selected scope dimensions are still useful
  // aggregate concentration rows and use generated labels only.
  const selectedDimension = (label: string, selected: boolean) =>
    selected ? [{ key: label, tickets: cards.tickets, customers: cards.customersWithTickets }] : [];
  // A partial or unavailable denominator must never produce an apparently
  // precise customer-incidence/rate value from only its linked subset.
  if (coverage.status !== "complete") {
    cards.affectedCustomerPct = null;
    cards.ticketsPer100Customers = null;
    previous.affectedCustomerPct = null;
    previous.ticketsPer100Customers = null;
  }
  return {
    generatedAt: new Date().toISOString(),
    scope: {
      organizationId: scope.organizationId, brandId: scope.brandId, projectId: scope.projectId,
      cohortId: scope.cohortId, snapshotId: scope.snapshotId, environment: scope.environment,
      breadcrumbs: scope.breadcrumbs,
      snapshot: scope.snapshotId ? scope.snapshotVersions.find((snapshot) => snapshot.id === scope.snapshotId) ?? null : null,
      snapshotVersions: scope.snapshotVersions,
    },
    window: { start: start.toISOString(), end: end.toISOString(), previousStart: previousStart.toISOString(), previousEnd: start.toISOString(), timezone: "UTC", granularity: input.granularity },
    population: { definition: scope.kind === "migration" ? "Distinct real user/tester accounts linked to the selected immutable frozen eligible membership through verified canonical subscription ownership; later subscription status changes do not shrink this population." : scope.kind === "global" ? "Distinct real user/tester accounts with an active or grace subscription, deduplicated across every line including subscriptions without a current Brand attribution." : "Distinct real user/tester accounts with an active or grace subscription, deduplicated across lines; ambiguous or unknown scoped Brand attribution is excluded.", historicalSemantics: "fixed_current_population", provenance: scope.kind === "migration" ? "Immutable frozen membership with verified canonical subscription ownership." : "Current subscription ownership and plan-to-brand attribution." },
    coverage, cards, previous,
    comparison: {
      affectedCustomerPercentagePointChange: cards.affectedCustomerPct == null || previous.affectedCustomerPct == null ? null : round1(cards.affectedCustomerPct - previous.affectedCustomerPct),
      ticketsPer100CustomersChange: cards.ticketsPer100Customers == null || previous.ticketsPer100Customers == null ? null : round1(cards.ticketsPer100Customers - previous.ticketsPer100Customers),
      ticketsChangePct: previous.tickets === 0 ? null : round1(((cards.tickets - previous.tickets) / previous.tickets) * 100),
    },
    trend: trend.rows.map((r: any) => ({
      start: new Date(r.start).toISOString(), tickets: n(r.tickets), customersWithTickets: n(r.customers),
      affectedCustomerPct: coverage.status === "complete" ? ratio(n(r.customers), population) : null,
      ticketsPer100Customers: coverage.status === "complete" ? ratio(n(r.tickets), population) : null,
    })),
    breakdowns: {
      category: byDimension("category"), status: byDimension("status"),
      organization: organizationBreakdown,
      brand: brandBreakdown,
      project: selectedDimension("Selected migration project", !!scope.projectId),
      cohort: cohortBreakdown.length ? cohortBreakdown : selectedDimension("Selected cohort", !!scope.cohortId),
    },
  };
}

/** Sanitized selector data: IDs and generated labels only, never project/cohort names or policy/source JSON. */
export async function getSupportKpiScopes(executor: SupportKpiQueryExecutor = sessionPool): Promise<SupportKpiScopesResponse> {
  const [orgs, brands, projects, cohorts, snapshots] = await Promise.all([
    executor.query<any>(`SELECT id,name FROM organizations ORDER BY name,id LIMIT ${MAX_SCOPE_SELECTOR_ROWS + 1}`),
    executor.query<any>(`SELECT id,organization_id,name FROM brands WHERE organization_id IS NOT NULL ORDER BY name,id LIMIT ${MAX_SCOPE_SELECTOR_ROWS + 1}`),
    executor.query<any>(`SELECT p.id,p.brand_id,p.environment FROM migration_projects p JOIN brands b ON b.id=p.brand_id
      WHERE p.brand_id IS NOT NULL AND ${safeMigrationProject("p")} AND EXISTS (SELECT 1 FROM migration_cohort_snapshots available JOIN migration_cohorts available_cohort ON available_cohort.id=available.cohort_id WHERE available_cohort.project_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM migration_cohort_snapshots s JOIN migration_cohorts c ON c.id=s.cohort_id
        WHERE c.project_id=p.id AND (s.brand_id IS DISTINCT FROM p.brand_id OR s.environment IS DISTINCT FROM p.environment))
        AND NOT EXISTS (SELECT 1 FROM migration_cohort_snapshots s JOIN migration_cohorts c ON c.id=s.cohort_id
          LEFT JOIN migration_ingestion_jobs job ON job.id=s.source_watermark AND job.project_id=p.id AND job.state='completed'
        WHERE c.project_id=p.id AND job.id IS NULL) ORDER BY p.id LIMIT ${MAX_SCOPE_SELECTOR_ROWS + 1}`),
    executor.query<any>(`SELECT c.id,c.project_id FROM migration_cohorts c JOIN migration_projects p ON p.id=c.project_id JOIN brands b ON b.id=p.brand_id
      WHERE p.brand_id IS NOT NULL AND ${safeMigrationProject("p")} AND c.status='frozen' AND EXISTS (SELECT 1 FROM migration_cohort_snapshots available WHERE available.cohort_id=c.id)
        AND NOT EXISTS (SELECT 1 FROM migration_cohort_snapshots s JOIN migration_cohorts cx ON cx.id=s.cohort_id
        WHERE cx.project_id=p.id AND (s.brand_id IS DISTINCT FROM p.brand_id OR s.environment IS DISTINCT FROM p.environment))
        AND NOT EXISTS (SELECT 1 FROM migration_cohort_snapshots s JOIN migration_cohorts cx ON cx.id=s.cohort_id
          LEFT JOIN migration_ingestion_jobs job ON job.id=s.source_watermark AND job.project_id=p.id AND job.state='completed'
        WHERE cx.project_id=p.id AND job.id IS NULL) ORDER BY c.id LIMIT ${MAX_SCOPE_SELECTOR_ROWS + 1}`),
    executor.query<any>(`SELECT s.id,s.cohort_id,c.project_id,s.version,s.environment FROM migration_cohort_snapshots s JOIN migration_cohorts c ON c.id=s.cohort_id JOIN migration_projects p ON p.id=c.project_id
      JOIN migration_ingestion_jobs job ON job.id=s.source_watermark AND job.project_id=p.id AND job.state='completed'
      WHERE s.brand_id=p.brand_id AND s.environment=p.environment AND ${safeMigrationProject("p")} AND c.status='frozen' AND NOT EXISTS (SELECT 1 FROM migration_cohort_snapshots sx JOIN migration_cohorts cx ON cx.id=sx.cohort_id
        WHERE cx.project_id=p.id AND (sx.brand_id IS DISTINCT FROM p.brand_id OR sx.environment IS DISTINCT FROM p.environment)) ORDER BY s.id LIMIT ${MAX_SCOPE_SELECTOR_ROWS + 1}`),
  ]);
  boundedRows(orgs.rows, "Organization selector");
  boundedRows(brands.rows, "Brand selector");
  boundedRows(projects.rows, "Migration project selector");
  boundedRows(cohorts.rows, "Migration cohort selector");
  boundedRows(snapshots.rows, "Migration snapshot selector");
  return {
    organizations: orgs.rows.map((r: any) => ({ id: r.id, label: String(r.name) })),
    brands: brands.rows.map((r: any) => ({ id: r.id, organizationId: r.organization_id, label: String(r.name) })),
    projects: projects.rows.map((r: any, i: number) => ({ id: r.id, brandId: r.brand_id, environment: r.environment, label: `Migration project ${i + 1}` })),
    cohorts: cohorts.rows.map((r: any) => ({ id: r.id, projectId: r.project_id, label: `Cohort ${String(r.id).slice(0, 8)}` })),
    snapshots: snapshots.rows.map((r: any) => ({ id: r.id, projectId: r.project_id, cohortId: r.cohort_id, version: n(r.version), environment: r.environment, label: `Snapshot v${n(r.version)}` })),
  };
}