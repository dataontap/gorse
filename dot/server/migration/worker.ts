/**
 * Restart-safe, bounded worker for migration-only jobs.  It processes metadata
 * ingestion and isolated synthetic rehearsals only; it has no provider client
 * and cannot create identities, logins, lines, orders, or network services.
 */
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { sessionPool } from "@shared/db";
import { storage } from "../storage";
import { assertWaveReadyForDryRun, migrationWorkspaceEnabled } from "./engine";

const workerId = `migration-${process.pid}-${randomUUID()}`;
let timer: NodeJS.Timeout | null = null;

type WorkerJob = {
  id: string; project_id: string; kind: "synthetic_rehearsal" | "ingestion" | "reconciliation" | "wave_dry_run";
  payload: unknown; checkpoint: unknown; attempts: number; max_attempts: number;
};

async function notifyOwners(title: string, message: string, metadata: Record<string, unknown>) {
  const owners = await sessionPool.query<{ id: string }>(`SELECT id FROM users WHERE role='owner' AND enabled IS DISTINCT FROM false`);
  await Promise.all(owners.rows.map((owner) => storage.createNotification({
    userId: owner.id, category: "migration", title, message, icon: "TriangleAlert", metadata, isRead: false,
  }).catch(() => undefined)));
}

async function claimOne(): Promise<WorkerJob | null> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const candidate = await client.query<WorkerJob>(
      `SELECT * FROM migration_worker_jobs
       WHERE (state='queued' OR (state='leased' AND lease_expires_at < now()))
         AND attempts < max_attempts
       ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    const job = candidate.rows[0];
    if (!job) {
      await client.query("COMMIT");
      return null;
    }
    await client.query(
      `UPDATE migration_worker_jobs SET state='leased',lease_owner=$1,lease_expires_at=now()+interval '2 minutes',
      updated_at=now() WHERE id=$2`,
      [workerId, job.id],
    );
    await client.query("COMMIT");
    return job;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

type QueryClient = Pick<PoolClient, "query">;

/**
 * The optional query client is required by the pinned wave transaction. A
 * release only succeeds while this worker still owns an unexpired lease.
 */
async function complete(id: string, checkpoint: Record<string, unknown>, client: QueryClient = sessionPool): Promise<boolean> {
  const result = await client.query(
    `UPDATE migration_worker_jobs SET state='completed',checkpoint=$1::jsonb,lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
     WHERE id=$2 AND lease_owner=$3 AND lease_expires_at > now()`,
    [JSON.stringify(checkpoint), id, workerId],
  );
  return result.rowCount === 1;
}

async function requeue(id: string, checkpoint: Record<string, unknown>, client: QueryClient = sessionPool): Promise<boolean> {
  const result = await client.query(
    `UPDATE migration_worker_jobs SET state='queued',checkpoint=$1::jsonb,lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
     WHERE id=$2 AND lease_owner=$3 AND lease_expires_at > now()`,
    [JSON.stringify(checkpoint), id, workerId],
  );
  return result.rowCount === 1;
}

type TransactionClient = QueryClient & { release(): void };
export type WaveDryRunDependencies = {
  connect?: () => Promise<TransactionClient>;
  revalidate?: (projectId: string, wave: unknown) => Promise<void>;
};

async function assertFreshLease(client: QueryClient, jobId: string) {
  const result = await client.query(
    `SELECT id FROM migration_worker_jobs
      WHERE id=$1 AND lease_owner=$2 AND lease_expires_at > now()
      FOR UPDATE`,
    [jobId, workerId],
  );
  if (!result.rows[0]) throw new Error("Migration worker lease is no longer owned or fresh");
}

/**
 * One wave batch is one transaction. Holding the wave row lock through
 * revalidation and member observation serializes an Owner pause/stop: an Owner
 * waits for an in-flight batch, and no batch can start after that transition
 * commits. The job lease is locked and freshness-checked before any mutation.
 */
export async function processWaveDryRun(
  job: WorkerJob,
  waveId: string,
  dependencies: WaveDryRunDependencies = {},
) {
  const client = await (dependencies.connect ?? (() => sessionPool.connect()))();
  const revalidate = dependencies.revalidate ?? assertWaveReadyForDryRun;
  try {
    await client.query("BEGIN");
    await assertFreshLease(client, job.id);
    const wave = await client.query(
      `SELECT * FROM migration_waves WHERE id=$1 AND project_id=$2 FOR UPDATE`,
      [waveId, job.project_id],
    );
    const current = wave.rows[0];
    if (!current || current.mode !== "dry_run") throw new Error("Dry-run wave reference is invalid");
    if (current.state !== "scheduled") {
      if (!await complete(job.id, { waveId, result: "dry-run evaluator fenced before dispatch", waveState: current.state }, client)) {
        throw new Error("Migration worker lease expired before fence release");
      }
      await client.query("COMMIT");
      return;
    }
    // This helper uses the migration repository's read-only checks. The wave
    // row remains locked on this client for its entire execution, so Owner
    // transitions cannot interleave between readiness and member observation.
    await revalidate(job.project_id, current);
    const checkpoint = object(job.checkpoint);
    const after = typeof checkpoint.after === "string" ? checkpoint.after : null;
    await assertFreshLease(client, job.id);
    const batch = await client.query<{ operation_key: string }>(
      `WITH lease AS (
         SELECT id FROM migration_worker_jobs
          WHERE id=$3 AND lease_owner=$4 AND lease_expires_at > now()
       ), selected AS (
         SELECT id FROM migration_wave_members WHERE wave_id=$1
           AND ($2::text IS NULL OR operation_key > $2)
           AND EXISTS (SELECT 1 FROM lease)
         ORDER BY operation_key LIMIT 1000 FOR UPDATE SKIP LOCKED
       ), updated AS (
         UPDATE migration_wave_members wm SET state='simulated',
           identity_evidence='{"mode":"dry_run","result":"not_attempted"}'::jsonb,
           provisioning_evidence='{"mode":"dry_run","result":"not_attempted"}'::jsonb,
           verification_evidence='{"mode":"dry_run","result":"not_applicable"}'::jsonb,
           updated_at=now()
         WHERE wm.id IN (SELECT id FROM selected)
         RETURNING wm.operation_key
       ) SELECT operation_key FROM updated ORDER BY operation_key`,
      [waveId, after, job.id, workerId],
    );
    const last = batch.rows[batch.rows.length - 1]?.operation_key ?? after;
    const processed = (typeof checkpoint.processed === "number" ? checkpoint.processed : 0) + batch.rows.length;
    if (batch.rows.length === 1000) {
      if (!await requeue(job.id, { waveId, after: last, processed, boundedBatchSize: 1000, stage: "dry_run_simulation" }, client)) {
        throw new Error("Migration worker lease expired before checkpoint release");
      }
      await client.query("COMMIT");
      return;
    }
    // The wave row is still locked and was observed as scheduled above. The
    // lease predicate means a stale/displaced worker cannot complete the wave.
    const completedWave = await client.query(
      `UPDATE migration_waves SET state='completed',updated_at=now()
        WHERE id=$1 AND state='scheduled'
          AND EXISTS (
            SELECT 1 FROM migration_worker_jobs
             WHERE id=$2 AND lease_owner=$3 AND lease_expires_at > now()
          )
        RETURNING id`,
      [waveId, job.id, workerId],
    );
    if (!completedWave.rows[0]) throw new Error("Wave was fenced or migration worker lease expired");
    if (!await complete(job.id, {
      waveId, after: last, processed, boundedBatchSize: 1000, stage: "dry_run_simulation",
      result: "Dry-run member simulation completed; no identity, provisioning, service, carrier, or provider success was claimed",
    }, client)) {
      throw new Error("Migration worker lease expired before completion release");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function processJob(job: WorkerJob) {
  const payload = object(job.payload);
  if (job.kind === "ingestion") {
    // Metadata jobs are not ingestion work. In particular, never overwrite
    // chunks/final checkpoints uploaded through the synthetic-only API.
    const ingestionJobId = typeof payload.ingestionJobId === "string" ? payload.ingestionJobId : "";
    if (!ingestionJobId) throw new Error("Ingestion job lacks durable metadata reference");
    await complete(job.id, { mode: "awaiting_synthetic_chunks", ingestionJobId });
    return;
  }
  if (job.kind === "synthetic_rehearsal") {
    if (payload.synthetic !== true) throw new Error("Only explicitly synthetic rehearsals are executable");
    const total = typeof payload.records === "number" ? payload.records : 0;
    if (!Number.isInteger(total) || total < 1 || total > 10_000_000) throw new Error("Synthetic rehearsal records are outside bounded range");
    const checkpoint = object(job.checkpoint);
    const processed = typeof checkpoint.processed === "number" ? checkpoint.processed : 0;
    // Deterministic fixtures exercise a real bounded validation/shadow-stage
    // loop. Its checksum is evidence of fixture processing only, never a
    // provider, identity, or service verification claim.
    const next = Math.min(total, processed + 10_000);
    const digest = createHash("sha256");
    for (let index = processed; index < next; index++) {
      const fixture = { fixtureId: index, accountStatus: "active", expiryAt: "2099-01-01T00:00:00.000Z", synthetic: true };
      if (fixture.accountStatus !== "active" || new Date(fixture.expiryAt) <= new Date()) throw new Error("Synthetic fixture eligibility validation failed");
      digest.update(JSON.stringify(fixture));
    }
    const fixtureChecksum = digest.digest("hex");
    if (next < total) return requeue(job.id, {
      processed: next, total, boundedChunkSize: 10_000, synthetic: true, lastFixtureChecksum: fixtureChecksum,
      stage: "eligibility_shadow_validation",
    });
    await complete(job.id, {
      processed: next, total, boundedChunkSize: 10_000, synthetic: true,
      stage: "eligibility_shadow_validation",
      fixtureChecksum,
      result: "Synthetic fixture validation complete; no identity, provisioning, service, carrier, or provider verification occurred",
    });
    return;
  }
  if (job.kind === "wave_dry_run") {
    const waveId = typeof payload.waveId === "string" ? payload.waveId : "";
    if (!waveId) throw new Error("Dry-run wave job lacks durable wave reference");
    await processWaveDryRun(job, waveId);
    return;
  }
  // Reconciliation is intentionally a fence/report task until adapters provide
  // certified read contracts. Unknown outcomes remain blocked, never retried.
  await complete(job.id, { result: "no certified adapter read contract; reconciliation remains blocked" });
}

export async function runMigrationWorkerPass(limit = 4) {
  if (!migrationWorkspaceEnabled()) return { processed: 0, disabled: true };
  const bounded = Math.max(1, Math.min(limit, 20));
  let processed = 0;
  for (let i = 0; i < bounded; i++) {
    const job = await claimOne();
    if (!job) break;
    try {
      await processJob(job);
      processed++;
    } catch (error) {
      // Do not persist source values or driver errors in a broadly queryable
      // job field. Detail remains at the controlled adapter boundary.
      const message = error instanceof Error && /synthetic|metadata|bounded/i.test(error.message)
        ? "MIGRATION_JOB_VALIDATION_FAILED" : "MIGRATION_JOB_FAILED";
      const terminal = job.attempts + 1 >= job.max_attempts;
      await sessionPool.query(
        `UPDATE migration_worker_jobs SET state=$1,last_error=$2,attempts=attempts+1,lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
         WHERE id=$3 AND lease_owner=$4 AND lease_expires_at > now()`,
        [terminal ? "dead_letter" : "queued", message.slice(0, 500), job.id, workerId],
      );
      if (terminal) {
        await notifyOwners("Migration job requires review", "A migration-only background job entered dead letter. No provider work was submitted.", {
          projectId: job.project_id, jobId: job.id, kind: job.kind,
        });
      }
    }
  }
  return { processed, disabled: false };
}

export function startMigrationWorker(intervalMs = Number(process.env.MIGRATION_WORKER_INTERVAL_MS) || 60_000) {
  if (!migrationWorkspaceEnabled() || timer) return false;
  const bounded = Math.max(10_000, Math.min(intervalMs, 15 * 60_000));
  void runMigrationWorkerPass().catch(() =>
    console.error("[migration-worker] startup pass failed"));
  timer = setInterval(() => void runMigrationWorkerPass().catch(() =>
    console.error("[migration-worker] pass failed")), bounded);
  timer.unref();
  return true;
}

export function stopMigrationWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}