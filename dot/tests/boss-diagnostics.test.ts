import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import express from "express";
import type { Server } from "node:http";
import { sessionPool } from "../shared/db";
import {
  bossDiagnosticsRequestSchema,
  bossDiagnosticsScopeSchema,
} from "../shared/boss-diagnostics";
import {
  BossDiagnosticsError,
  getScopedBossDiagnostics,
} from "../server/boss-diagnostics";
import { readObservabilityEvidenceForMigration } from "../server/migration-observability-evidence";
import { bossAdminRouter } from "../server/routes-boss";

const brandId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const cohortId = "33333333-3333-4333-8333-333333333333";
const snapshotId = "44444444-4444-4444-8444-444444444444";
const memberId = "55555555-5555-4555-8555-555555555555";
const now = new Date("2026-04-14T12:00:00.000Z");

function query(handler: (sql: string, values: readonly unknown[]) => unknown[]) {
  return {
    query: async (sql: string, values: readonly unknown[] = []) => ({ rows: handler(sql, values) }),
  } as any;
}

const evidenceId = "77777777-7777-4777-8777-777777777777";
const observedWindow = {
  from: new Date("2026-04-13T00:00:00.000Z"),
  to: new Date("2026-04-14T23:00:00.000Z"),
};
function evidenceMetric(availability: "available" | "unknown", measuredAt = "2026-04-14T11:00:00.000Z") {
  return {
    provider: "observability",
    version: "1.0",
    scopeReference: `observability:${evidenceId}:snapshot:${snapshotId}`,
    baselineReference: null,
    observedAt: measuredAt,
    metrics: [{
      metricId: "availability",
      value: 99.9,
      unit: "percent",
      denominator: 100,
      measuredAt,
      provenance: "approved_source",
      completeness: "complete" as const,
      freshnessSeconds: 0,
      availability,
    }],
  };
}

function projectCohortRows(sql: string, executionMode: string | null, counts = { blocked_count: 0, unknown_count: 0 }) {
  if (sql.includes("FROM migration_projects project")) {
    return [{ id: projectId, name: "Project", brand_id: brandId, environment: "staging", status: "draft", execution_mode: executionMode }];
  }
  if (sql.includes("FROM migration_projects p")) {
    return [{
      project_id: projectId, project_name: "Project", brand_id: brandId, environment: "staging",
      cohort_id: cohortId, cohort_name: "Cohort", snapshot_id: snapshotId, version: 2, member_count: 2,
      created_at: "2026-04-14T10:00:00.000Z",
    }];
  }
  if (sql.includes("AS materialized_member_count")) {
    return [{ materialized_member_count: 2, ...counts }];
  }
  if (sql.includes("FROM observability_evidence_snapshots")) return [{ id: evidenceId }];
  if (sql.includes("FROM boss_brand_configs config")) return [];
  if (sql.includes("eligibility_state IN ('blocked','unknown')")) return [];
  return [];
}

describe("scoped BOSS diagnostics contracts", () => {
  it("requires one validated global context or an exact migration identity", () => {
    assert.equal(bossDiagnosticsScopeSchema.safeParse({ mode: "global" }).success, true);
    assert.equal(bossDiagnosticsScopeSchema.safeParse({ mode: "global", brandId }).success, false);
    assert.equal(bossDiagnosticsScopeSchema.safeParse({ mode: "global", brandId, environment: "staging" }).success, true);
    assert.equal(bossDiagnosticsScopeSchema.safeParse({ mode: "project", projectId, brandId }).success, false);
    assert.equal(bossDiagnosticsScopeSchema.safeParse({ mode: "cohort", projectId, cohortId, snapshotId }).success, true);
    assert.equal(bossDiagnosticsRequestSchema.safeParse({
      scope: { mode: "cohort", projectId, cohortId, snapshotId },
      issueLimit: 101,
    }).success, false);
  });

  it("keeps global admin data organization-scoped and environment-labelled", async () => {
    const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
    const result = await getScopedBossDiagnostics(
      { scope: { mode: "global" } },
      { userId: "admin", role: "admin", organizationId: "org-a" },
      {
        query: query((sql, values) => {
          calls.push({ sql, values });
          if (sql.includes("FROM boss_brand_configs config")) {
            return [
              { brand_id: brandId, environment: "staging", rollout_stage: "simulation", external_brand_id: "x", last_catalog_sync_at: now, config: {}, updated_at: now },
              { brand_id: brandId, environment: "production", rollout_stage: "cutover", external_brand_id: "x", last_catalog_sync_at: now, config: {}, updated_at: now },
            ];
          }
          return [];
        }),
        now: () => now,
      },
    );
    assert.equal(result.sharedIntegration.length, 2);
    assert.deepEqual(result.sharedIntegration.map((item) => item.scope.environment), ["staging", "production"]);
    assert.equal(result.sharedIntegration[1].status, "unknown", "configuration is not promoted to connectivity health");
    assert.equal(result.sharedIntegration[0].observationWindowApplied, false);
    const read = calls.find((call) => call.sql.includes("FROM boss_brand_configs config"));
    assert.deepEqual(read?.values, [null, null, "org-a"]);
    assert.equal(calls.some((call) => /\b(INSERT|UPDATE|DELETE)\b/i.test(call.sql)), false);
  });

  it("denies non-Owners project diagnostics before any migration read", async () => {
    let queried = false;
    await assert.rejects(
      () => getScopedBossDiagnostics(
        { scope: { mode: "project", projectId } },
        { userId: "admin", role: "admin", organizationId: "org-a" },
        { query: query(() => { queried = true; return []; }), now: () => now },
      ),
      (error: unknown) => error instanceof BossDiagnosticsError && error.status === 403,
    );
    assert.equal(queried, false);
  });

  it("validates a requested cohort before returning an unbound project response", async () => {
    const calls: string[] = [];
    await assert.rejects(
      () => getScopedBossDiagnostics(
        { scope: { mode: "cohort", projectId, cohortId, snapshotId } },
        { userId: "owner", role: "owner" },
        {
          query: query((sql) => {
            calls.push(sql);
            if (sql.includes("FROM migration_projects project")) {
              return [{ id: projectId, name: "Unbound", brand_id: null, environment: "staging", status: "draft", execution_mode: null }];
            }
            if (sql.includes("FROM migration_projects p")) return [];
            return [];
          }),
          now: () => now,
        },
      ),
      (error: unknown) => error instanceof BossDiagnosticsError && error.status === 404,
    );
    assert.ok(calls.some((sql) => sql.includes("FROM migration_projects p")), "exact cohort relationship is checked even for a null brand");
  });

  it("returns a bounded sanitized immutable-membership issue page and no raw member identity", async () => {
    const result = await getScopedBossDiagnostics(
      {
        scope: { mode: "cohort", projectId, cohortId, snapshotId },
        observationWindow: { from: new Date("2026-04-14T00:00:00.000Z"), to: new Date("2026-04-14T23:00:00.000Z") },
        issueLimit: 1,
        issueCursor: 0,
      },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => {
          if (sql.includes("FROM migration_projects project")) {
            return [{ id: projectId, name: "Project", brand_id: brandId, environment: "staging", status: "draft", execution_mode: null }];
          }
          if (sql.includes("FROM migration_projects p")) {
            return [{
              project_id: projectId, project_name: "Project", brand_id: brandId, environment: "staging",
              cohort_id: cohortId, cohort_name: "Cohort", snapshot_id: snapshotId, version: 2, member_count: 2,
              created_at: "2026-04-14T10:00:00.000Z",
            }];
          }
          if (sql.includes("AS materialized_member_count")) {
            return [{ materialized_member_count: 2, blocked_count: 1, unknown_count: 1 }];
          }
          if (sql.includes("FROM boss_brand_configs config")) return [];
          if (sql.includes("FROM observability_evidence_snapshots")) return [];
          if (sql.includes("eligibility_state IN ('blocked','unknown')")) {
            return [{ ingestion_record_id: memberId, eligibility_state: "blocked" }, {
              ingestion_record_id: "66666666-6666-4666-8666-666666666666", eligibility_state: "unknown",
            }];
          }
          return [];
        }),
        now: () => now,
      },
    );
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0].safeCorrelationReference.startsWith("cohort_issue_"), true);
    assert.equal(result.nextIssueCursor, 1);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(memberId), false);
    assert.equal(serialized.includes("source_identity"), false);
    assert.equal(result.migration.memberTelemetry, "unavailable_without_verified_member_correlation");
    assert.equal(result.migration.state, "unknown", "missing verified observability feed must remain unknown");
  });

  it("retains full immutable snapshot history, newest first, for project diagnostics", async () => {
    const result: any = await getScopedBossDiagnostics(
      { scope: { mode: "project", projectId } },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => {
          if (sql.includes("FROM migration_projects project")) {
            return [{ id: projectId, name: "Project", brand_id: brandId, environment: "staging", status: "draft", execution_mode: "real" }];
          }
          if (sql.includes("FROM migration_cohorts c")) {
            return [
              { cohort_id: cohortId, name: "Cohort", snapshot_id: snapshotId, version: 2, member_count: 3, created_at: "2026-04-14T10:00:00.000Z", materialized_member_count: 3, blocked_count: 0, unknown_count: 0 },
              { cohort_id: cohortId, name: "Cohort", snapshot_id: "88888888-8888-4888-8888-888888888888", version: 1, member_count: 2, created_at: "2026-04-13T10:00:00.000Z", materialized_member_count: 2, blocked_count: 0, unknown_count: 0 },
            ];
          }
          if (sql.includes("FROM boss_brand_configs config")) return [];
          return [];
        }),
        now: () => now,
      },
    );
    assert.equal(result.cohorts.length, 1);
    assert.equal(result.cohorts[0].snapshotCount, 2);
    assert.deepEqual(result.cohorts[0].snapshots.map((item: any) => item.version), [2, 1]);
  });

  it("retains the selected cohort's full authorized snapshot history on a direct cohort response", async () => {
    const earlierSnapshotId = "88888888-8888-4888-8888-888888888888";
    const result: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => {
          if (sql.includes("FROM migration_projects project")) {
            return [{ id: projectId, name: "Project", brand_id: brandId, environment: "staging", status: "draft", execution_mode: "real" }];
          }
          if (sql.includes("FROM migration_projects p")) {
            return [{
              project_id: projectId, project_name: "Project", brand_id: brandId, environment: "staging",
              cohort_id: cohortId, cohort_name: "Cohort", snapshot_id: snapshotId, version: 2, member_count: 3,
              created_at: "2026-04-14T10:00:00.000Z",
            }];
          }
          if (sql.includes("FROM migration_cohort_snapshots s")) {
            return [
              { snapshot_id: snapshotId, version: 2, member_count: 3, created_at: "2026-04-14T10:00:00.000Z", materialized_member_count: 3, blocked_count: 0, unknown_count: 0 },
              { snapshot_id: earlierSnapshotId, version: 1, member_count: 2, created_at: "2026-04-13T10:00:00.000Z", materialized_member_count: 2, blocked_count: 0, unknown_count: 0 },
            ];
          }
          if (sql.includes("AS materialized_member_count")) return [{ materialized_member_count: 3, blocked_count: 0, unknown_count: 0 }];
          if (sql.includes("FROM observability_evidence_snapshots")) return [];
          if (sql.includes("FROM boss_brand_configs config")) return [];
          if (sql.includes("eligibility_state IN ('blocked','unknown')")) return [];
          return [];
        }),
        now: () => now,
      },
    );
    assert.equal(result.cohort.snapshotId, snapshotId, "the direct URL retains its selected snapshot");
    assert.equal(result.cohort.snapshotCount, 2);
    assert.deepEqual(result.cohort.snapshots.map((item: any) => item.id), [snapshotId, earlierSnapshotId]);
  });

  it("applies an opaque correlation filter before issue paging", async () => {
    const matchingMemberId = "66666666-6666-4666-8666-666666666666";
    const correlation = `cohort_issue_${createHash("sha256").update(`${snapshotId}:${matchingMemberId}`).digest("hex").slice(0, 24)}`;
    const issueQueries: string[] = [];
    const result: any = await getScopedBossDiagnostics(
      {
        scope: { mode: "cohort", projectId, cohortId, snapshotId },
        observationWindow: observedWindow,
        issueLimit: 1,
        safeCorrelationReference: correlation,
      },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => {
          if (sql.includes("eligibility_state IN ('blocked','unknown')")) {
            issueQueries.push(sql);
            return [{ ingestion_record_id: memberId, eligibility_state: "blocked" }, { ingestion_record_id: matchingMemberId, eligibility_state: "unknown" }];
          }
          return projectCohortRows(sql, "real");
        }),
        now: () => now,
      },
    );
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0].safeCorrelationReference, correlation);
    assert.equal(result.nextIssueCursor, null);
    assert.doesNotMatch(issueQueries[0], /\bLIMIT\b/i, "the digest filter is applied before a page is selected");
  });

  it("keeps unknown membership, a missing execution mode, simulation, and stale evidence explicit", async () => {
    const membershipUnknown: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => projectCohortRows(sql, "real", { blocked_count: 0, unknown_count: 1 })),
        now: () => now,
        readObservabilityEvidence: async () => evidenceMetric("available") as any,
      },
    );
    assert.equal(membershipUnknown.cohort.provenance.reason, "membership_contains_unknown_records");
    assert.equal(membershipUnknown.migration.state, "unknown");

    const modeMissing: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => projectCohortRows(sql, null)),
        now: () => now,
        readObservabilityEvidence: async () => evidenceMetric("available") as any,
      },
    );
    assert.equal(modeMissing.migration.state, "unknown");
    assert.equal(modeMissing.migration.reason, "migration_execution_mode_unavailable");

    const simulated: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      { query: query((sql) => projectCohortRows(sql, "simulation")), now: () => now },
    );
    assert.equal(simulated.migration.state, "simulated");
    assert.equal(simulated.migration.reason, "synthetic_simulation_is_not_measured_evidence");
    assert.equal(simulated.migration.observability.state, "unavailable", "synthetic scope has no implied telemetry");

    const missingTelemetry: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      { query: query((sql) => projectCohortRows(sql, "real")), now: () => now },
    );
    assert.equal(missingTelemetry.migration.observability.state, "unavailable");
    assert.equal(missingTelemetry.migration.state, "unknown");

    const snapshotOutsideWindow: any = await getScopedBossDiagnostics(
      {
        scope: { mode: "cohort", projectId, cohortId, snapshotId },
        observationWindow: { from: new Date("2026-04-14T11:00:00.000Z"), to: new Date("2026-04-14T13:00:00.000Z") },
      },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => projectCohortRows(sql, "real")),
        now: () => now,
        readObservabilityEvidence: async () => evidenceMetric("available", "2026-04-14T12:00:00.000Z") as any,
      },
    );
    assert.equal(snapshotOutsideWindow.migration.state, "unknown");
    assert.equal(snapshotOutsideWindow.migration.reason, "immutable_snapshot_outside_observation_window");

    const stale: any = await getScopedBossDiagnostics(
      { scope: { mode: "cohort", projectId, cohortId, snapshotId }, observationWindow: observedWindow },
      { userId: "owner", role: "owner" },
      {
        query: query((sql) => projectCohortRows(sql, "real")),
        now: () => now,
        readObservabilityEvidence: async () => evidenceMetric("unknown", "2026-04-13T11:00:00.000Z") as any,
      },
    );
    assert.equal(stale.migration.observability.state, "unknown", "all stale or unknown metrics cannot promote outer evidence");
    assert.equal(stale.migration.observability.evidence[0].status, "stale");
    assert.equal(stale.migration.state, "unknown");
  });

  it("uses one repeatable-read, read-only connection for project scope", async () => {
    const statements: string[] = [];
    let released = false;
    const client = query((sql) => {
      statements.push(sql);
      if (sql.includes("FROM migration_projects project")) {
        return [{ id: projectId, name: "Project", brand_id: brandId, environment: "staging", status: "draft", execution_mode: "real" }];
      }
      if (sql.includes("FROM migration_cohorts c")) return [];
      if (sql.includes("FROM boss_brand_configs config")) return [];
      return [];
    });
    client.release = () => { released = true; };
    const database = { query: () => { throw new Error("pool query must not be used after connect"); }, connect: async () => client };
    await getScopedBossDiagnostics(
      { scope: { mode: "project", projectId } },
      { userId: "owner", role: "owner" },
      { query: database as any, now: () => now },
    );
    assert.equal(statements[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.ok(statements.includes("COMMIT"));
    assert.equal(released, true);
  });

  it("retains an upstream source-stale conclusion through the migration evidence bridge", async () => {
    const mapped = await readObservabilityEvidenceForMigration(
      { projectId, snapshotId, observabilityEvidenceId: evidenceId, actorId: "owner" },
      {
        query: async () => ({ rows: [{ brand_id: brandId, environment: "staging" }] }) as any,
        getSnapshot: async () => ({
          evidenceVersion: "1.0",
          evidenceId,
          createdAt: now.toISOString(),
          scope: { brandId, environment: "staging" },
          canonicalScope: null,
          window: { from: observedWindow.from.toISOString(), to: observedWindow.to.toISOString() },
          sourceWatermark: now.toISOString(),
          baselineEvidenceId: null,
          restrictedConsumerContext: true,
          membershipSnapshot: { snapshotId, sourceId: memberId, capturedAt: now.toISOString(), attribution: "verified" },
          metrics: [{
            metricId: "availability", definition: "availability", reducer: "weighted_ratio", value: 99,
            unit: "percent", denominator: 100, measurementCount: 100, measuredAt: now.toISOString(),
            provenance: ["approved_source"], completeness: 1, freshnessSeconds: 0,
            window: { from: observedWindow.from.toISOString(), to: observedWindow.to.toISOString() },
            availability: "stale", classification: "measured",
          }],
        }) as any,
      },
    );
    assert.match(mapped.metrics[0].provenance, /^observability_source_stale,/);
    assert.equal(mapped.metrics[0].availability, "unknown");
  });
});

describe("scoped BOSS diagnostics HTTP API", { concurrency: false }, () => {
  it("uses the admin gate, no-store cache policy, and owner-only options without writes", async () => {
    const originalQuery = sessionPool.query;
    const calls: string[] = [];
    (sessionPool as any).query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("SELECT organization_id FROM brands")) {
        return { rows: [{ organization_id: "org-a" }] };
      }
      if (sql.includes("SELECT DISTINCT brand.id")) {
        return { rows: [{ brand_id: brandId, brand_name: "Authorized Brand", environment: "staging" }] };
      }
      if (sql.includes("FROM boss_brand_configs config")) {
        return { rows: [{ brand_id: brandId, environment: "staging", rollout_stage: "simulation", external_brand_id: "x", last_catalog_sync_at: now, config: {}, updated_at: now }] };
      }
      return { rows: [] };
    };
    const app = express();
    app.use((req, _res, next) => {
      (req as any).session = {};
      (req as any).user = { id: "actor", role: req.header("x-test-role") ?? "admin", organizationId: "org-a" };
      (req as any).isAuthenticated = () => req.header("x-test-auth") !== "no";
      next();
    });
    app.use("/boss", bossAdminRouter);
    let server: Server | undefined;
    try {
      server = await new Promise<Server>((resolve) => {
        const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      });
      const base = `http://127.0.0.1:${(server.address() as any).port}/boss`;
      assert.equal((await fetch(`${base}/diagnostics`, { headers: { "x-test-role": "user" } })).status, 403);
      assert.equal(calls.length, 0, "authorization occurs before reads");

      const global = await fetch(`${base}/diagnostics?mode=global&brandId=${brandId}&environment=staging`);
      assert.equal(global.status, 200);
      assert.match(global.headers.get("cache-control") ?? "", /private,\s*no-store/);
      const body = await global.json();
      assert.equal(body.authority, "read_only");
      assert.equal(body.sharedIntegration[0].scope.environment, "staging");
      assert.equal((await fetch(`${base}/diagnostics?mode=global&projectId=${projectId}`)).status, 400,
        "irrelevant declared scope parameters are rejected rather than stripped");
      assert.equal((await fetch(`${base}/diagnostics?mode=global&unexpected=1`)).status, 400,
        "unknown query parameters are rejected");

      const options = await fetch(`${base}/diagnostics/options`, { headers: { "x-test-role": "admin" } });
      assert.equal(options.status, 200);
      const optionsBody = await options.json();
      assert.deepEqual(optionsBody.projects, []);
      assert.equal(optionsBody.projectSelection, "unavailable_to_effective_role");
      assert.equal(calls.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)), false);
    } finally {
      (sessionPool as any).query = originalQuery;
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
  });
});