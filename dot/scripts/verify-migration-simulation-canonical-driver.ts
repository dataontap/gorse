/**
 * Built only after the concurrently delivered canonical bridge exists. The
 * Task #862 runner aliases @shared/db to scratch-simulation-db.ts while
 * bundling this entry point; it must never execute against application DB.
 */
import * as canonicalBridge from "../server/migration/simulation-canonical";
import { sessionPool } from "@shared/db";
import { cohortPreview, cohortPreviewPage } from "../server/migration/engine";
import { resolve } from "node:path";

const value = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
// The bundle is written beneath the scratch run, so resolve workspace from the
// process invocation rather than import.meta.url.
process.chdir(resolve(process.env.MIGRATION_SIMULATION_WORKSPACE ?? process.cwd()));
const projectId = value("project");
const runId = value("run");
const actorId = value("actor");
const generationFence = Number(value("fence"));
const expectedRecords = Number(value("expected-users"));
if (!projectId || !runId || !actorId || !Number.isSafeInteger(generationFence) || generationFence < 0 ||
  !Number.isSafeInteger(expectedRecords) || expectedRecords < 1) {
  throw new Error("project, run, actor, expected-users, and nonnegative fence are required");
}

const bridge = [
  "runCanonicalSimulationBridgePass",
  "runCanonicalSimulationBridge",
  "runMigrationSimulationCanonicalBridge",
  "bridgeCanonicalSimulation",
].map((name) => (canonicalBridge as Record<string, unknown>)[name]).find((candidate) => typeof candidate === "function") as
  | ((input: { projectId: string; runId: string; actorId: string; generationFence: number; chunkSize: number }) => Promise<unknown>)
  | undefined;
if (!bridge) throw new Error("Canonical bridge module has no supported local runner entry point");

let bridgeResult: Record<string, unknown> = {};
const existing = await sessionPool.query<{ state: string; canonical_ingestion_job_id: string | null }>(
  "SELECT state,canonical_ingestion_job_id FROM migration_simulation_runs WHERE id=$1 AND project_id=$2",
  [runId, projectId],
);
if (existing.rows[0]?.state === "complete" && existing.rows[0].canonical_ingestion_job_id) {
  bridgeResult = { complete: true, resumedCompletedWorkerBridge: true, ingestionJobId: existing.rows[0].canonical_ingestion_job_id };
} else {
  for (;;) {
    bridgeResult = await bridge({ projectId, runId, actorId, generationFence, chunkSize: 10_000 }) as Record<string, unknown>;
    if (bridgeResult.complete === true) break;
    if (bridgeResult.more !== true) throw new Error("Canonical bridge stopped before completion");
  }
}
const ingestionJobId = typeof bridgeResult.ingestionJobId === "string"
  ? bridgeResult.ingestionJobId
  : typeof bridgeResult.canonicalIngestionJobId === "string" ? bridgeResult.canonicalIngestionJobId : null;
if (!ingestionJobId) throw new Error("Canonical bridge did not return a completed ingestion job ID");

const cohortId = `task862-canonical-preview-${runId}`;
await sessionPool.query(
  `INSERT INTO migration_cohorts(id,project_id,name,rules,grouping_policy)
   VALUES($1,$2,'Task 862 canonical preview','{"requiredAttributes":["accountStatus"],"maxAgeSeconds":86400}'::jsonb,'{"wholeAccountRequired":false,"multiLineBoundary":"line"}'::jsonb)`,
  [cohortId, projectId],
);
const aggregate = await cohortPreview(projectId, cohortId, ingestionJobId);
if (aggregate.total !== expectedRecords) {
  throw new Error(`Canonical aggregate preview count mismatch: expected ${expectedRecords}, got ${aggregate.total}`);
}
const persisted = await sessionPool.query<{ count: string }>(
  "SELECT count(*)::text count FROM migration_ingestion_records WHERE project_id=$1 AND ingestion_job_id=$2 AND state='accepted'",
  [projectId, ingestionJobId],
);
if (Number(persisted.rows[0]?.count ?? 0) !== expectedRecords) {
  throw new Error(`Canonical watermark record count mismatch: expected ${expectedRecords}, got ${persisted.rows[0]?.count ?? "0"}`);
}

// Exercise the engine's actual keyset detail path across every individual
// canonical record. This validates complete cursor coverage without fetching
// an unbounded result into process memory.
let after: string | null = null;
let keysetRecords = 0;
let keysetPages = 0;
let firstSourceKey: string | null = null;
let lastSourceKey: string | null = null;
for (;;) {
  const page = await cohortPreviewPage(projectId, cohortId, ingestionJobId, after, 20_000);
  if (page.records.length > 20_000) throw new Error("Engine returned a page larger than its requested keyset limit");
  for (const record of page.records) {
    if (lastSourceKey !== null && record.sourceKey <= lastSourceKey) throw new Error("Canonical keyset cursor was not strictly increasing");
    firstSourceKey ??= record.sourceKey;
    lastSourceKey = record.sourceKey;
  }
  keysetRecords += page.records.length;
  keysetPages++;
  if (!page.nextCursor) break;
  if (!page.records.length || page.nextCursor !== lastSourceKey) throw new Error("Canonical keyset cursor did not advance");
  after = page.nextCursor;
}
if (keysetRecords !== expectedRecords) {
  throw new Error(`Canonical keyset coverage mismatch: expected ${expectedRecords}, got ${keysetRecords}`);
}

const representatives = await sessionPool.query<{ id: string; cohort_key: string }>(
  `SELECT id,rules->>'simulationCohortKey' cohort_key
     FROM migration_cohorts
    WHERE project_id=$1 AND rules->>'simulationRunId'=$2
      AND rules->>'simulationCohortKey' IN ('segment:consumer','lifecycle:active','primary-line:handset')
    ORDER BY rules->>'simulationCohortKey'`,
  [projectId, runId],
);
if (representatives.rows.length !== 3) throw new Error("Canonical bridge did not create all representative draft cohorts");
const representativePreviews = [];
for (const representative of representatives.rows) {
  const preview = await cohortPreview(projectId, representative.id, ingestionJobId);
  if (preview.total !== expectedRecords) {
    throw new Error(`Representative ${representative.cohort_key} preview did not retain the canonical watermark`);
  }
  representativePreviews.push({ cohortKey: representative.cohort_key, preview });
}
console.log(JSON.stringify({
  bridge: bridgeResult, ingestionJobId, canonicalWatermark: ingestionJobId,
  cohortPreview: aggregate, persistedCanonicalRecords: expectedRecords,
  keyset: { records: keysetRecords, pages: keysetPages, firstSourceKey, lastSourceKey },
  representativePreviews,
  synthetic: true, carrierWrites: 0, operationalRecords: 0,
}));
await sessionPool.end();