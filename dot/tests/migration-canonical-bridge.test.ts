import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isCanonicalSimulationBridgeFenced,
  simulationCanonicalInternals,
} from "../server/migration/simulation-canonical";
import { MigrationError } from "../server/migration/engine";

test("canonical bridge has a deterministic namespaced job checksum and bounded pages", () => {
  const input = {
    projectId: "00000000-0000-4000-8000-000000000862",
    runId: "00000000-0000-4000-8000-000000000863",
    generationFence: 7,
  };
  assert.equal(
    simulationCanonicalInternals.bridgeSourceChecksum(input),
    simulationCanonicalInternals.bridgeSourceChecksum(input),
  );
  assert.notEqual(
    simulationCanonicalInternals.bridgeSourceChecksum(input),
    simulationCanonicalInternals.bridgeSourceChecksum({ ...input, runId: "00000000-0000-4000-8000-000000000864" }),
  );
  assert.equal(simulationCanonicalInternals.boundedChunkSize(99_999), 10_000);
  assert.equal(simulationCanonicalInternals.boundedChunkSize(0), 10_000);
});

test("canonical bridge uses the transactional engine fence and never creates an empty watermark", () => {
  const bridge = readFileSync(new URL("../server/migration/simulation-canonical.ts", import.meta.url), "utf8");
  const engine = readFileSync(new URL("../server/migration/engine.ts", import.meta.url), "utf8");
  assert.match(bridge, /canonicalSimulationBridge: \{ runId: input\.runId, generationFence: input\.generationFence \}/);
  assert.match(bridge, /if \(!page\.records\.length\) \{\s*await completeCanonicalSimulationIngestionJob/s);
  assert.match(bridge, /attachCompletedCanonicalSimulationWatermark/);
  assert.match(engine, /assertCanonicalSimulationBridgeFence\(client, projectId, input\.canonicalSimulationBridge\)/);
  assert.match(engine, /SIMULATION_CANONICAL_IMMUTABLE_REFERENCE/);
  assert.match(engine, /SET canonical_ingestion_job_id=\$1,canonical_boundary_state='pending'/);
  assert.match(engine, /LIMIT 10000/);
  assert.match(engine, /next_after_source_key/);
});

test("a reset fence is an expected canonical worker stop, never a retry into real migration", () => {
  assert.equal(
    isCanonicalSimulationBridgeFenced(new MigrationError("reset won", 409, "SIMULATION_CANONICAL_BRIDGE_FENCED")),
    true,
  );
  assert.equal(
    isCanonicalSimulationBridgeFenced(new MigrationError("other failure", 409, "INGESTION_NOT_FOUND")),
    false,
  );
});

test("reset and canonical final chunks share a transaction fence before source insertion", () => {
  const engine = readFileSync(new URL("../server/migration/engine.ts", import.meta.url), "utf8");
  const append = engine.slice(engine.indexOf("export async function appendSyntheticIngestionChunk"));
  const fencedLock = append.indexOf("assertCanonicalSimulationBridgeFence(client, projectId, input.canonicalSimulationBridge)");
  const chunkInsert = append.indexOf("INSERT INTO migration_ingestion_chunks");
  const recordInsert = append.indexOf("INSERT INTO migration_ingestion_records");
  assert.ok(fencedLock >= 0 && chunkInsert > fencedLock && recordInsert > fencedLock);
  assert.match(engine, /await client\.query\("BEGIN"\);\s*const state = await client\.query<any>\(\s*`SELECT execution_mode,active_run_id,generation_fence/s);
  assert.match(engine, /SIMULATION_CANONICAL_CLEANUP_FENCED/);
});

test("canonical user records retain primary and secondary line attributes for line cohorts", () => {
  const bridge = readFileSync(new URL("../server/migration/simulation-canonical.ts", import.meta.url), "utf8");
  const engine = readFileSync(new URL("../server/migration/engine.ts", import.meta.url), "utf8");
  assert.match(bridge, /l\.line_ordinal=2/);
  assert.match(bridge, /primaryLineId: record\.attributes\.lineId/);
  assert.match(bridge, /secondaryLineId: secondary\?\.synthetic_line_key/);
  assert.match(engine, /secondary-line:\$\{value\}/);
  assert.match(engine, /hasSecondaryLine/);
});

test("cleanup persists a bounded canonical keyset cursor and cohort summaries are one-preview-per-pass", () => {
  const worker = readFileSync(new URL("../server/migration/simulation-worker.ts", import.meta.url), "utf8");
  const engine = readFileSync(new URL("../server/migration/engine.ts", import.meta.url), "utf8");
  const ddl = readFileSync(new URL("../migrations/0030_migration_simulation.sql", import.meta.url), "utf8");
  assert.match(worker, /canonicalCleanupAfterSourceKey: cleaned\.nextAfterSourceKey/);
  assert.match(worker, /if \(job\.kind === "cleanup" && await processCleanupBridgeIfNeeded\(job\)\) return/);
  assert.match(engine, /export async function summarizeCanonicalSimulationCohortPass/);
  assert.match(engine, /const preview = await cohortPreview\(input\.projectId, selected\.cohortId, selected\.ingestionJobId\)/);
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS migration_simulation_cohort_summaries/);
  assert.match(ddl, /'cohort_summary'/);
});