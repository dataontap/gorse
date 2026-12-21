/**
 * Narrow read-only bridge between the migration evidence-provider contract and
 * Task #859 observability snapshots. Generic migration engine code does not
 * import observability storage or tables.
 */
import { sessionPool } from "@shared/db";
import type { MigrationEvidenceSnapshot } from "@shared/migration";
import { evidenceSnapshotSchema, type EvidenceSnapshot } from "@shared/observability";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function readObservabilityEvidenceForMigration(input: {
  projectId: string; snapshotId: string; observabilityEvidenceId: string; actorId: string;
}, dependencies: {
  query?: typeof sessionPool.query;
  getSnapshot?: (id: string) => Promise<EvidenceSnapshot | null>;
} = {}): Promise<MigrationEvidenceSnapshot> {
  // actorId comes only from the Owner-protected migration router. It is
  // intentionally required so this bridge cannot become an ambient reader.
  if (!input.actorId) throw Object.assign(new Error("Owner principal is required"), { status: 403 });
  const query = dependencies.query ?? sessionPool.query.bind(sessionPool);
  const bound = await query<{ brand_id: string | null; environment: string }>(
    `SELECT p.brand_id,p.environment FROM migration_cohort_snapshots s
     JOIN migration_cohorts c ON c.id=s.cohort_id
     JOIN migration_projects p ON p.id=c.project_id
     WHERE s.id=$1 AND p.id=$2`,
    [input.snapshotId, input.projectId],
  );
  if (!bound.rows[0]) throw Object.assign(new Error("Frozen cohort snapshot was not found for project"), { status: 404 });
  const project = bound.rows[0];
  const unavailable = (reason: string): MigrationEvidenceSnapshot => ({
    provider: "observability", version: "v1",
    scopeReference: `observability:${input.observabilityEvidenceId}:snapshot:${input.snapshotId}`,
    baselineReference: null, observedAt: null,
    metrics: [{ metricId: "observability.binding", value: null, unit: "count", denominator: null,
      measuredAt: null, provenance: reason, completeness: "unknown", freshnessSeconds: null, availability: "unknown" }],
  });
  let evidence: EvidenceSnapshot | null = null;
  try {
    // When a caller supplied a transaction-bound query, read the payload on
    // that same connection. A project diagnostic must not validate a snapshot
    // relationship at one point in time and read a changed payload at another.
    const stored = dependencies.getSnapshot
      ? await dependencies.getSnapshot(input.observabilityEvidenceId)
      : (await query<{ payload: unknown }>(
        "SELECT payload FROM observability_evidence_snapshots WHERE id=$1 LIMIT 1",
        [input.observabilityEvidenceId],
      )).rows[0]?.payload ?? null;
    evidence = evidenceSnapshotSchema.nullable().parse(
      stored,
    );
  } catch {
    return unavailable("observability_snapshot_invalid");
  }
  if (!evidence) return unavailable("observability_snapshot_unavailable");
  // There is no global fallback: an aggregate is usable only if it was
  // produced for this exact immutable cohort reference and exact scope.
  if (!project.brand_id || !UUID.test(project.brand_id) ||
    evidence.scope.brandId !== project.brand_id || evidence.scope.environment !== project.environment ||
    evidence.membershipSnapshot?.snapshotId !== input.snapshotId ||
    evidence.membershipSnapshot.attribution !== "verified" ||
    evidence.canonicalScope !== null) {
    return unavailable("observability_scope_or_membership_unmatched");
  }
  return {
    provider: "observability", version: evidence.evidenceVersion,
    scopeReference: `observability:${input.observabilityEvidenceId}:snapshot:${input.snapshotId}`,
    baselineReference: evidence.baselineEvidenceId,
    observedAt: evidence.sourceWatermark ?? evidence.createdAt,
    metrics: evidence.metrics.map((metric) => ({
      metricId: metric.metricId, value: metric.value, unit: metric.unit ?? "unknown", denominator: metric.denominator,
      measuredAt: metric.measuredAt,
      // The migration evidence contract has no `stale` availability member.
      // Retain the producer's source-stale conclusion in the bounded
      // provenance value so diagnostics does not reinterpret a recently
      // measured aggregate as fresh source evidence.
      provenance: [
        ...(metric.availability === "stale" ? ["observability_source_stale"] : []),
        ...metric.provenance,
      ].join(",").slice(0, 200) || "observability",
      completeness: metric.completeness >= 1 ? "complete" : metric.completeness > 0 ? "partial" : "unknown",
      freshnessSeconds: metric.freshnessSeconds,
      availability: metric.availability === "available" && metric.classification === "measured" ? "available" : "unknown",
    })),
  };
}