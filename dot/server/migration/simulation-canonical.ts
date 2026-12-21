/**
 * Canonical bridge for the compact synthetic population.
 *
 * This is intentionally a worker seam, not an HTTP export: it reads one
 * bounded, keyset-paginated page of actual simulation user rows and commits it
 * through the normal migration ingestion repository.  Every append holds the
 * same project/run fence as reset, so a late leased worker cannot recreate
 * canonical records after "clear simulation and start real".
 */
import { createHash } from "node:crypto";
import { sessionPool } from "@shared/db";
import { canonicalMigrationJson } from "@shared/migration";
import {
  appendSyntheticIngestionChunk,
  completeCanonicalSimulationIngestionJob,
  ensureCanonicalSimulationDraftCohorts,
  ensureCanonicalSimulationIngestionJob,
  MigrationError,
  queueCanonicalSimulationCohortSummaries,
} from "./engine";
import {
  attachCompletedCanonicalSimulationWatermark,
  readSimulationCanonicalSourcePage,
} from "./simulation";

const DEFAULT_CHUNK_SIZE = 10_000;

export type CanonicalSimulationBridgeInput = {
  projectId: string;
  runId: string;
  generationFence: number;
  actorId?: string | null;
  /** Worker passes may lower this for fixture tests; never exceeds 10,000. */
  chunkSize?: number;
};

function boundedChunkSize(value: number | undefined) {
  if (!Number.isSafeInteger(value) || !value) return DEFAULT_CHUNK_SIZE;
  return Math.max(1, Math.min(value, DEFAULT_CHUNK_SIZE));
}

function bridgeSourceChecksum(input: CanonicalSimulationBridgeInput) {
  return createHash("sha256").update(canonicalMigrationJson({
    source: "compact_simulation_canonical_bridge",
    projectId: input.projectId,
    runId: input.runId,
  })).digest("hex");
}

/**
 * The canonical watermark remains one record per user, not one duplicate
 * record per line. Fetching at most 10% secondary rows for the same bounded
 * user page preserves the complete user-to-line relationship for line-type
 * cohorts and inspection without turning 11M users into 12.1M user records.
 */
async function addSecondaryLineAttributes(
  input: CanonicalSimulationBridgeInput,
  afterUserNumber: number,
  records: Array<{ sourceKey: string; attributes: Record<string, unknown>; provenance: Record<string, unknown>; observedAt?: string | null }>,
) {
  const lastUserNumber = afterUserNumber + records.length;
  const lines = await sessionPool.query<{
    user_number: number; synthetic_line_key: string; line_type: string; sim_type: string; device_type: string;
  }>(
    `SELECT l.user_number,l.synthetic_line_key,l.line_type,l.sim_type,l.device_type
       FROM migration_simulation_lines l
       JOIN migration_simulation_runs r ON r.id=l.run_id
      WHERE l.run_id=$1 AND r.project_id=$2 AND l.line_ordinal=2
        AND l.user_number>$3 AND l.user_number<=$4
      ORDER BY l.user_number`,
    [input.runId, input.projectId, afterUserNumber, lastUserNumber],
  );
  const secondaryByUser = new Map(lines.rows.map((line) => [Number(line.user_number), line]));
  return records.map((record, index) => {
    const userNumber = afterUserNumber + index + 1;
    const secondary = secondaryByUser.get(userNumber);
    return {
      ...record,
      attributes: {
        ...record.attributes,
        primaryLineId: record.attributes.lineId,
        primaryLineType: record.attributes.lineType,
        secondaryLineId: secondary?.synthetic_line_key ?? null,
        secondaryLineType: secondary?.line_type ?? null,
        secondarySimType: secondary?.sim_type ?? null,
        secondaryDeviceType: secondary?.device_type ?? null,
        hasSecondaryLine: Boolean(secondary),
        lineCount: secondary ? 2 : 1,
      },
      provenance: {
        ...record.provenance,
        lineRelationship: secondary ? "primary_and_secondary" : "primary_only",
      },
    };
  });
}

/**
 * Ingest exactly one bounded canonical page, or complete/attach after the
 * final page. Call it from a durable simulation worker job until `complete`
 * is true. The caller must not synthesize an empty watermark or treat
 * `more=true` as population completion.
 */
export async function runCanonicalSimulationBridgePass(input: CanonicalSimulationBridgeInput) {
  const chunkSize = boundedChunkSize(input.chunkSize);
  const actorId = input.actorId ?? null;
  // Recovery for a process interruption after attach but before the summary
  // job was queued. It does not reopen ingestion or write a new watermark.
  const alreadyAttached = await sessionPool.query<{ canonical_ingestion_job_id: string | null }>(
    `SELECT canonical_ingestion_job_id
       FROM migration_simulation_runs
      WHERE id=$1 AND project_id=$2 AND state='complete' AND generation_fence=$3`,
    [input.runId, input.projectId, input.generationFence],
  );
  if (alreadyAttached.rows[0]?.canonical_ingestion_job_id) {
    const cohortSummaryJob = await queueCanonicalSimulationCohortSummaries({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
    });
    return {
      ingestionJobId: alreadyAttached.rows[0].canonical_ingestion_job_id,
      accepted: 0, more: false, complete: true,
      attached: { runId: input.runId, ingestionJobId: alreadyAttached.rows[0].canonical_ingestion_job_id, state: "complete", synthetic: true },
      cohortSummaryJob, synthetic: true,
    };
  }
  const job = await ensureCanonicalSimulationIngestionJob({
    projectId: input.projectId,
    runId: input.runId,
    generationFence: input.generationFence,
    sourceChecksum: bridgeSourceChecksum(input),
    actorId,
    chunkSize,
  });
  if (job.state === "completed") {
    const cohorts = await ensureCanonicalSimulationDraftCohorts({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
      ingestionJobId: job.id, actorId,
    });
    const attached = await attachCompletedCanonicalSimulationWatermark(input.projectId, input.runId, job.id);
    const cohortSummaryJob = await queueCanonicalSimulationCohortSummaries({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
    });
    return { ingestionJobId: job.id, accepted: 0, more: false, complete: true, cohorts, attached, cohortSummaryJob, synthetic: true };
  }
  if (!["queued", "running"].includes(job.state)) {
    throw new MigrationError(
      "The simulation-owned canonical ingestion job is not resumable without explicit review",
      409,
      "SIMULATION_CANONICAL_JOB_NOT_RESUMABLE",
    );
  }
  const checkpoint = job.checkpoint && typeof job.checkpoint === "object" && !Array.isArray(job.checkpoint)
    ? job.checkpoint as Record<string, unknown> : {};
  const after = typeof checkpoint.bridgeAfterUserNumber === "number" &&
    Number.isSafeInteger(checkpoint.bridgeAfterUserNumber) && checkpoint.bridgeAfterUserNumber >= 0
    ? checkpoint.bridgeAfterUserNumber : 0;
  const page = await readSimulationCanonicalSourcePage({
    projectId: input.projectId, runId: input.runId, afterUserNumber: after, limit: chunkSize,
  });

  // A full final page deliberately gets one harmless read pass with no rows.
  // Completion still requires reconciled non-zero chunks and the exact target
  // count in engine.ts before the simulation module may attach its watermark.
  if (!page.records.length) {
    await completeCanonicalSimulationIngestionJob({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
      ingestionJobId: job.id, actorId,
    });
    const cohorts = await ensureCanonicalSimulationDraftCohorts({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
      ingestionJobId: job.id, actorId,
    });
    const attached = await attachCompletedCanonicalSimulationWatermark(input.projectId, input.runId, job.id);
    const cohortSummaryJob = await queueCanonicalSimulationCohortSummaries({
      projectId: input.projectId, runId: input.runId, generationFence: input.generationFence,
    });
    return { ingestionJobId: job.id, accepted: 0, more: false, complete: true, cohorts, attached, cohortSummaryJob, synthetic: true };
  }

  const records = await addSecondaryLineAttributes(input, after, page.records);
  const lastUserNumber = page.nextAfterUserNumber ??
    after + page.records.length;
  const chunkToken = `simulation-canonical:${lastUserNumber - page.records.length + 1}-${lastUserNumber}`;
  const checksumSha256 = createHash("sha256").update(canonicalMigrationJson(records)).digest("hex");
  const appended = await appendSyntheticIngestionChunk(input.projectId, job.id, actorId, {
    chunkToken,
    checksumSha256,
    records,
    canonicalSimulationBridge: { runId: input.runId, generationFence: input.generationFence },
    checkpointExtras: { bridgeAfterUserNumber: lastUserNumber },
  });
  return {
    ingestionJobId: job.id,
    accepted: appended.accepted,
    replayed: appended.replayed,
    more: true,
    complete: false,
    afterUserNumber: lastUserNumber,
    synthetic: true,
  };
}

/**
 * Classifies a reset fence as an expected worker stop rather than a source
 * failure. The simulation worker should complete/cancel its bridge job when
 * this is true, never retry it into a new real-migration boundary.
 */
export function isCanonicalSimulationBridgeFenced(error: unknown) {
  return error instanceof MigrationError &&
    error.code === "SIMULATION_CANONICAL_BRIDGE_FENCED";
}

export const simulationCanonicalInternals = {
  DEFAULT_CHUNK_SIZE,
  boundedChunkSize,
  bridgeSourceChecksum,
  addSecondaryLineAttributes,
};