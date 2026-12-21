/**
 * Durable bounded worker for synthetic source population only.  It has no
 * provider client and performs no subscriber, login, order, or network write.
 * Every mutation verifies the same project/run fence held by reset.
 */
import { randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import { scenarioForSeed } from "./simulation";
import { isCanonicalSimulationBridgeFenced, runCanonicalSimulationBridgePass } from "./simulation-canonical";
import {
  cleanupCanonicalSimulationBridge,
  MigrationError,
  summarizeCanonicalSimulationCohortPass,
} from "./engine";

const workerId = `migration-simulation-${process.pid}-${randomUUID()}`;
let timer: NodeJS.Timeout | null = null;
let workerPassInFlight = false;
const BATCH_SIZE = 10_000;
const DEFAULT_TICK_INTERVAL_MS = 1_000;
const DEFAULT_CHUNKS_PER_TICK = 4;
const DEFAULT_TICK_BUDGET_MS = 900;

type Job = {
  id: string; project_id: string; run_id: string; kind: "generate" | "canonical_bridge" | "cohort_summary" | "cleanup";
  generation_fence: number; checkpoint: unknown; attempts: number; max_attempts: number;
};
type Client = Pick<typeof sessionPool, "query"> & { release(): void };

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function claimOne(): Promise<Job | null> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query<Job>(
      `SELECT * FROM migration_simulation_jobs
        WHERE (state='queued' OR (state='leased' AND lease_expires_at < now()))
          AND attempts < max_attempts
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    const job = selected.rows[0];
    if (!job) { await client.query("COMMIT"); return null; }
    await client.query(
      `UPDATE migration_simulation_jobs SET state='leased',lease_owner=$1,
       lease_expires_at=now()+interval '2 minutes',updated_at=now() WHERE id=$2`,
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

async function assertFence(client: Client, job: Job) {
  const result = await client.query<any>(
    `SELECT j.id,r.state,p.execution_mode,p.generation_fence,r.generation_fence AS run_fence
       FROM migration_simulation_jobs j
       JOIN migration_simulation_runs r ON r.id=j.run_id
       JOIN migration_simulation_project_state p ON p.project_id=j.project_id
      WHERE j.id=$1 AND j.lease_owner=$2 AND j.lease_expires_at>now()
        AND j.generation_fence=$3 AND p.generation_fence=$3 AND r.generation_fence=$3
        AND p.active_run_id=j.run_id
      FOR UPDATE`,
    [job.id, workerId, job.generation_fence],
  );
  if (!result.rows[0]) throw new Error("SIMULATION_FENCE_LOST");
  return result.rows[0];
}

async function complete(client: Client, job: Job, checkpoint: Record<string, unknown>) {
  const result = await client.query(
    `UPDATE migration_simulation_jobs SET state='completed',checkpoint=$1::jsonb,
       lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
     WHERE id=$2 AND lease_owner=$3 AND lease_expires_at>now() AND generation_fence=$4`,
    [JSON.stringify(checkpoint), job.id, workerId, job.generation_fence],
  );
  if (result.rowCount !== 1) throw new Error("SIMULATION_LEASE_LOST");
}

async function requeue(client: Client, job: Job, checkpoint: Record<string, unknown>) {
  const result = await client.query(
    `UPDATE migration_simulation_jobs SET state='queued',checkpoint=$1::jsonb,
       lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
     WHERE id=$2 AND lease_owner=$3 AND lease_expires_at>now() AND generation_fence=$4`,
    [JSON.stringify(checkpoint), job.id, workerId, job.generation_fence],
  );
  if (result.rowCount !== 1) throw new Error("SIMULATION_LEASE_LOST");
}

function dimensionsSql(seedKey: string) {
  const scenario = scenarioForSeed(seedKey);
  const consumerLimit = Math.floor(scenario.users * scenario.segments.consumer / 100);
  const businessLimit = consumerLimit + Math.floor(scenario.users * scenario.segments.business / 100);
  const progress = scenario.progress;
  const progressLimits = [
    progress.simulated_completed,
    progress.simulated_completed + progress.simulated_in_progress,
    progress.simulated_completed + progress.simulated_in_progress + progress.pending,
    progress.simulated_completed + progress.simulated_in_progress + progress.pending + progress.held_for_review,
  ];
  return { scenario, consumerLimit, businessLimit, progressLimits };
}

async function generateChunk(client: Client, job: Job) {
  const lock = await assertFence(client, job);
  if (!["queued", "running", "partial"].includes(lock.state)) {
    await complete(client, job, { result: "generation_fenced_before_write" });
    return;
  }
  const run = await client.query<any>(
    `SELECT r.id,r.target_users,r.target_lines,r.scenario_version,p.seed_key,
            (SELECT count(*)::int FROM migration_simulation_run_plans rp WHERE rp.run_id=r.id) AS plan_count
       FROM migration_simulation_runs r JOIN migration_projects p ON p.id=r.project_id
      WHERE r.id=$1 FOR UPDATE`, [job.run_id],
  );
  const row = run.rows[0];
  if (!row || Number(row.plan_count) < 1) throw new Error("SIMULATION_CATALOG_MISSING");
  const checkpoint = object(job.checkpoint);
  const after = Number(checkpoint.afterUserNumber ?? 0);
  if (!Number.isSafeInteger(after) || after < 0) throw new Error("SIMULATION_CHECKPOINT_INVALID");
  const end = Math.min(Number(row.target_users), after + BATCH_SIZE);
  if (end <= after) throw new Error("SIMULATION_CHECKPOINT_INVALID");
  const d = dimensionsSql(row.seed_key);
  const consumerAccounts = Math.ceil(Math.min(end, d.consumerLimit) / 2);
  const businessUsers = Math.max(0, Math.min(end, d.businessLimit) - d.consumerLimit);
  const otherUsers = Math.max(0, end - d.businessLimit);
  const generatedAccounts = consumerAccounts + Math.ceil(businessUsers / 5) + otherUsers;
  const generatedLines = end + Math.floor(end / 10);
  const params = [job.run_id, after + 1, end, d.consumerLimit, d.businessLimit, Number(row.plan_count),
    d.progressLimits[0], d.progressLimits[1], d.progressLimits[2], d.progressLimits[3],
    row.seed_key === "task-858-melissa-mexico-boss-kv" ? "MX" : "US"];
  // Insert all relationship layers set-wise. Keys carry a run namespace and a
  // numeric synthetic marker; they cannot look like MSISDN/ICCID credentials.
  await client.query(
    `WITH population_base AS (
       SELECT n::bigint AS user_number,
         CASE WHEN n<=$4 THEN ((n-1)/2)+1
              WHEN n<=$5 THEN 600000000+((n-$4-1)/5)+1
              ELSE 700000000+(n-$5) END::bigint AS account_number,
         CASE WHEN n<=$4 THEN 'consumer' WHEN n<=$5 THEN 'business' ELSE 'other_wireless' END AS segment,
         CASE (n % 100)
           WHEN 0 THEN 'unknown' WHEN 99 THEN 'unknown' WHEN 1 THEN 'fraud_hold' WHEN 2 THEN 'porting'
           WHEN 3 THEN 'porting' WHEN 4 THEN 'porting'
           WHEN 5 THEN 'terminated' WHEN 6 THEN 'terminated' WHEN 7 THEN 'terminated' WHEN 8 THEN 'terminated'
           WHEN 9 THEN 'expired' WHEN 10 THEN 'expired' WHEN 11 THEN 'expired' WHEN 12 THEN 'expired' WHEN 13 THEN 'expired'
           WHEN 14 THEN 'suspended' WHEN 15 THEN 'suspended' WHEN 16 THEN 'suspended' WHEN 17 THEN 'suspended' WHEN 18 THEN 'suspended' WHEN 19 THEN 'suspended' WHEN 20 THEN 'suspended'
           WHEN 21 THEN 'pending_activation' WHEN 22 THEN 'pending_activation' WHEN 23 THEN 'pending_activation' WHEN 24 THEN 'pending_activation' WHEN 25 THEN 'pending_activation' WHEN 26 THEN 'pending_activation' WHEN 27 THEN 'pending_activation' WHEN 28 THEN 'pending_activation'
            ELSE 'active' END AS lifecycle
        FROM generate_series($2::bigint,$3::bigint) n
      ), population AS (
        SELECT population_base.*,
          -- The rotation maps eligible active residues 29..98 to 0..69.
          -- Completion is exact while impossible for a non-active lifecycle
          -- record. Remaining states retain the scenario's exact per-100 mix.
          CASE WHEN lifecycle='active' AND ((user_number + 71) % 100)<$7 THEN 'simulated_completed'
               WHEN ((user_number + 71) % 100)<$8 THEN 'simulated_in_progress'
               WHEN ((user_number + 71) % 100)<$9 THEN 'pending'
               WHEN ((user_number + 71) % 100)<$10 THEN 'held_for_review' ELSE 'failed_retry' END AS scenario_progress
        FROM population_base
     ), accounts AS (
       INSERT INTO migration_simulation_accounts(run_id,account_number,synthetic_account_key,account_kind,account_status,geography)
        SELECT $1::varchar,account_number,'synthetic:' || $1::varchar || ':account:' || account_number,
         CASE WHEN segment='consumer' THEN 'household_shared' WHEN segment='business' THEN 'business_shared' ELSE 'individual' END,
         CASE WHEN lifecycle IN ('suspended','terminated','fraud_hold') THEN lifecycle ELSE 'active' END,
         $11 || '-synthetic-region-' || ((account_number % 16)+1)
       FROM population ON CONFLICT DO NOTHING
       RETURNING account_number
     )
     INSERT INTO migration_simulation_users
       (run_id,user_number,synthetic_user_key,account_number,segment,lifecycle,scenario_progress,plan_slot,service_state,observed_at,expiry_at)
      SELECT $1::varchar,user_number,'synthetic:' || $1::varchar || ':user:' || user_number,account_number,segment,lifecycle,scenario_progress,
       ((user_number-1)%$6)+1,
       CASE WHEN lifecycle IN ('suspended','terminated','fraud_hold') THEN lifecycle
            WHEN lifecycle='expired' THEN 'expired' ELSE 'active' END,
       now()-((user_number%30)::text || ' days')::interval,
       CASE WHEN lifecycle IN ('unknown','expired') THEN NULL ELSE now()+(((user_number%365)+1)::text || ' days')::interval END
     FROM population ON CONFLICT DO NOTHING`,
    params,
  );
  await client.query(
    `WITH population AS (SELECT n::bigint AS user_number FROM generate_series($2::bigint,$3::bigint) n),
     lines AS (
       SELECT user_number,1::smallint AS ordinal FROM population
       UNION ALL SELECT user_number,2::smallint FROM population WHERE user_number % 10=0
     )
     INSERT INTO migration_simulation_lines(run_id,user_number,line_ordinal,synthetic_line_key,line_type,service_state,sim_type,device_type)
      SELECT $1::varchar,lines.user_number,ordinal,'synthetic:' || $1::varchar || ':line:' || lines.user_number || ':' || ordinal,
        CASE ((lines.user_number+ordinal)%4) WHEN 0 THEN 'handset' WHEN 1 THEN 'data_only' WHEN 2 THEN 'fwa' ELSE 'iot' END,
        u.service_state,CASE WHEN ((lines.user_number+ordinal)%3)=0 THEN 'esim' WHEN ((lines.user_number+ordinal)%3)=1 THEN 'physical_sim' ELSE 'unknown' END,
        CASE ((lines.user_number+ordinal)%4) WHEN 0 THEN 'handset' WHEN 1 THEN 'modem' WHEN 2 THEN 'router' ELSE 'iot_module' END
      FROM lines JOIN migration_simulation_users u ON u.run_id=$1 AND u.user_number=lines.user_number
     ON CONFLICT DO NOTHING`,
    [job.run_id, after + 1, end],
  );
  // This projection is updated in the same transaction as the rows above.
  // It makes status/report reads O(number of buckets), not O(population).
  await client.query(
    `INSERT INTO migration_simulation_run_statistics(run_id,dimension,bucket,record_count)
     SELECT $1,'segment',segment,count(*) FROM migration_simulation_users
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3 GROUP BY segment
     UNION ALL
     SELECT $1,'lifecycle',lifecycle,count(*) FROM migration_simulation_users
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3 GROUP BY lifecycle
     UNION ALL
     SELECT $1,'progress',scenario_progress,count(*) FROM migration_simulation_users
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3 GROUP BY scenario_progress
     UNION ALL
     SELECT $1,'lineType',line_type,count(*) FROM migration_simulation_lines
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3 GROUP BY line_type
     UNION ALL
     SELECT $1,'plan',plan_slot::text,count(*) FROM migration_simulation_users
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3 GROUP BY plan_slot
     ON CONFLICT(run_id,dimension,bucket) DO UPDATE
       SET record_count=migration_simulation_run_statistics.record_count+EXCLUDED.record_count`,
    [job.run_id, after + 1, end],
  );
  await client.query(
    `UPDATE migration_simulation_runs SET generated_users=$2,generated_lines=$3,generated_accounts=$4,
       state=CASE WHEN $2::bigint < target_users THEN 'partial' ELSE 'awaiting_canonical_bridge' END,
       canonical_boundary_state=CASE WHEN $2::bigint < target_users THEN canonical_boundary_state ELSE 'pending' END,
       updated_at=now() WHERE id=$1`,
    [job.run_id, end, generatedLines, generatedAccounts],
  );
  await client.query(
    `INSERT INTO migration_simulation_exceptions(run_id,user_number,code,disposition)
      SELECT $1::varchar,user_number,CASE WHEN scenario_progress='held_for_review' THEN 'SYNTHETIC_REVIEW_REQUIRED' ELSE 'SYNTHETIC_RETRY_PENDING' END,
             CASE WHEN scenario_progress='held_for_review' THEN 'held_for_review' ELSE 'retry_pending' END
       FROM migration_simulation_users
      WHERE run_id=$1 AND user_number BETWEEN $2 AND $3
        AND ((scenario_progress='held_for_review' AND user_number % 1000=19)
          OR (scenario_progress='failed_retry' AND user_number % 1000=27))
      ON CONFLICT DO NOTHING`,
    [job.run_id, after + 1, end],
  );
  if (end < Number(row.target_users)) {
    await requeue(client, job, { afterUserNumber: end, boundedChunkSize: BATCH_SIZE, synthetic: true });
    return;
  }
  const reconciliation = await client.query<any>(
    `SELECT r.target_users,r.target_lines,r.target_accounts,
       (SELECT count(*) FROM migration_simulation_users u WHERE u.run_id=r.id) AS users,
       (SELECT count(*) FROM migration_simulation_lines l WHERE l.run_id=r.id) AS lines,
       (SELECT count(*) FROM migration_simulation_accounts a WHERE a.run_id=r.id) AS accounts
       FROM migration_simulation_runs r WHERE r.id=$1`, [job.run_id],
  );
  const counts = reconciliation.rows[0];
  if (!counts || Number(counts.target_users) !== Number(counts.users) || Number(counts.target_lines) !== Number(counts.lines) ||
      Number(counts.target_accounts) !== Number(counts.accounts)) throw new Error("SIMULATION_RECONCILIATION_FAILED");
  await client.query(
    `INSERT INTO migration_simulation_waves(run_id,wave_number,name,state,user_count,started_at,completed_at)
      VALUES($1::varchar,1,'Synthetic completed wave','completed',(SELECT record_count FROM migration_simulation_run_statistics WHERE run_id=$1::varchar AND dimension='progress' AND bucket='simulated_completed'),now()-interval '7 days',now()-interval '1 day'),
             ($1::varchar,2,'Synthetic in-progress wave','in_progress',(SELECT record_count FROM migration_simulation_run_statistics WHERE run_id=$1::varchar AND dimension='progress' AND bucket='simulated_in_progress'),now()-interval '1 day',NULL),
             ($1::varchar,3,'Synthetic pending wave','planned',(SELECT record_count FROM migration_simulation_run_statistics WHERE run_id=$1::varchar AND dimension='progress' AND bucket='pending'),NULL,NULL),
             ($1::varchar,4,'Synthetic exception review','held',(SELECT coalesce(sum(record_count),0) FROM migration_simulation_run_statistics WHERE run_id=$1::varchar AND dimension='progress' AND bucket IN ('held_for_review','failed_retry')),now()-interval '12 hours',NULL)
     ON CONFLICT(run_id,wave_number) DO NOTHING`, [job.run_id],
  );
  await complete(client, job, {
    afterUserNumber: end, boundedChunkSize: BATCH_SIZE, synthetic: true,
    reconciliation: { users: Number(counts.users), lines: Number(counts.lines), accounts: Number(counts.accounts) },
    result: "Compact source generation reconciled; canonical ingestion watermark is still required.",
  });
  // The source tables are reconciled, but not yet an ingestion watermark.
  // A separate durable bridge job inserts real accepted canonical records.
  await client.query(
    `INSERT INTO migration_simulation_jobs(id,project_id,run_id,kind,generation_fence,checkpoint)
     VALUES($1,$2,$3,'canonical_bridge',$4,'{}'::jsonb) ON CONFLICT DO NOTHING`,
    [randomUUID(), job.project_id, job.run_id, job.generation_fence],
  );
}

async function deleteSome(client: Client, table: "migration_simulation_lines" | "migration_simulation_users" | "migration_simulation_accounts", runId: string) {
  return client.query<{ count: string }>(
    `WITH selected AS (SELECT ctid FROM ${table} WHERE run_id=$1 LIMIT ${BATCH_SIZE}),
      deleted AS (DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM selected) RETURNING 1)
     SELECT count(*)::text AS count FROM deleted`, [runId],
  );
}

async function cleanupChunk(client: Client, job: Job) {
  const lock = await assertFence(client, job);
  if (!["clearing", "awaiting_canonical_cleanup"].includes(lock.state)) {
    await complete(client, job, { result: "cleanup_fenced_before_write" });
    return;
  }
  const run = await client.query<any>(`SELECT * FROM migration_simulation_runs WHERE id=$1 FOR UPDATE`, [job.run_id]);
  const row = run.rows[0];
  if (!row) throw new Error("SIMULATION_RUN_MISSING");
  if (row.canonical_boundary_state === "attached" || (row.canonical_boundary_state === "pending" && row.canonical_ingestion_job_id)) {
    await client.query(`UPDATE migration_simulation_runs SET state='awaiting_canonical_cleanup',updated_at=now() WHERE id=$1`, [job.run_id]);
    await complete(client, job, { result: "awaiting_scoped_canonical_cleanup", synthetic: true });
    return;
  }
  if (row.canonical_boundary_state === "pending") {
    // Generation completed but its bridge never established a canonical job;
    // no canonical source rows exist to carry into the real boundary.
    await client.query(`UPDATE migration_simulation_runs SET canonical_boundary_state='cleared',updated_at=now() WHERE id=$1`, [job.run_id]);
  }
  await client.query(`DELETE FROM migration_simulation_exceptions WHERE run_id=$1`, [job.run_id]);
  await client.query(`DELETE FROM migration_simulation_waves WHERE run_id=$1`, [job.run_id]);
  const lines = await deleteSome(client, "migration_simulation_lines", job.run_id);
  if (Number(lines.rows[0]?.count ?? 0) > 0) {
    await requeue(client, job, { stage: "lines", boundedChunkSize: BATCH_SIZE }); return;
  }
  const users = await deleteSome(client, "migration_simulation_users", job.run_id);
  if (Number(users.rows[0]?.count ?? 0) > 0) {
    await requeue(client, job, { stage: "users", boundedChunkSize: BATCH_SIZE }); return;
  }
  const accounts = await deleteSome(client, "migration_simulation_accounts", job.run_id);
  if (Number(accounts.rows[0]?.count ?? 0) > 0) {
    await requeue(client, job, { stage: "accounts", boundedChunkSize: BATCH_SIZE }); return;
  }
  await client.query(`DELETE FROM migration_simulation_run_statistics WHERE run_id=$1`, [job.run_id]);
  await client.query(`DELETE FROM migration_simulation_run_plans WHERE run_id=$1`, [job.run_id]);
  await client.query(`UPDATE migration_simulation_runs SET state='cleared',updated_at=now() WHERE id=$1`, [job.run_id]);
  await client.query(
    `UPDATE migration_simulation_project_state SET execution_mode='real',active_run_id=NULL,real_started_at=now(),updated_at=now()
      WHERE project_id=$1 AND active_run_id=$2 AND generation_fence=$3`,
    [job.project_id, job.run_id, job.generation_fence],
  );
  await complete(client, job, { result: "simulation source data cleared; clean real boundary created", synthetic: true });
}

async function processCanonicalBridgeJob(job: Job) {
  try {
    const result = await runCanonicalSimulationBridgePass({
      projectId: job.project_id, runId: job.run_id, generationFence: job.generation_fence,
    });
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      if (result.complete) await complete(client, job, { ...result, boundedChunkSize: BATCH_SIZE });
      else await requeue(client, job, { ...result, boundedChunkSize: BATCH_SIZE });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (!isCanonicalSimulationBridgeFenced(error)) throw error;
    // Reset owns the project/run fence and may already have cancelled this
    // lease. This update is conditional so it cannot overwrite reset state.
    await sessionPool.query(
      `UPDATE migration_simulation_jobs SET state='cancelled',lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
        WHERE id=$1 AND lease_owner=$2 AND generation_fence=$3`,
      [job.id, workerId, job.generation_fence],
    );
  }
}

async function processCanonicalCohortSummaryJob(job: Job) {
  try {
    const result = await summarizeCanonicalSimulationCohortPass({
      projectId: job.project_id, runId: job.run_id, generationFence: job.generation_fence, actorId: null,
    });
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      if (result.complete) await complete(client, job, { ...result, oneCohortPerPass: true, synthetic: true });
      else await requeue(client, job, { ...result, oneCohortPerPass: true, synthetic: true });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (!(error instanceof MigrationError) || error.code !== "SIMULATION_COHORT_SUMMARY_FENCED") throw error;
    await sessionPool.query(
      `UPDATE migration_simulation_jobs SET state='cancelled',lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
        WHERE id=$1 AND lease_owner=$2 AND generation_fence=$3`,
      [job.id, workerId, job.generation_fence],
    );
  }
}

async function processCleanupBridgeIfNeeded(job: Job) {
  const run = await sessionPool.query<any>(
    `SELECT canonical_ingestion_job_id,canonical_boundary_state,state,generation_fence
       FROM migration_simulation_runs WHERE id=$1 AND project_id=$2`,
    [job.run_id, job.project_id],
  );
  const row = run.rows[0];
  if (!row || !["clearing", "awaiting_canonical_cleanup"].includes(row.state) ||
    !["attached", "pending"].includes(row.canonical_boundary_state) || !row.canonical_ingestion_job_id) return false;
  const checkpoint = object(job.checkpoint);
  const cleaned = await cleanupCanonicalSimulationBridge({
    projectId: job.project_id, runId: job.run_id, generationFence: job.generation_fence,
    ingestionJobId: row.canonical_ingestion_job_id, actorId: null,
    afterSourceKey: typeof checkpoint.canonicalCleanupAfterSourceKey === "string"
      ? checkpoint.canonicalCleanupAfterSourceKey : null,
  });
  if (!cleaned.more) return false;
  // The bridge committed one bounded keyset delete. Keep this durable cleanup
  // job leased only through its checkpoint update; the next worker pass owns
  // the next 10,000 records and rechecks the same project/run fence.
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await requeue(client, job, {
      stage: "canonical_ingestion_records",
      canonicalCleanupAfterSourceKey: cleaned.nextAfterSourceKey,
      deletedRecords: cleaned.deletedRecords,
      boundedBatchSize: BATCH_SIZE,
      synthetic: true,
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return true;
}

async function processSimulationJob(job: Job) {
  if (job.kind === "canonical_bridge") return processCanonicalBridgeJob(job);
  if (job.kind === "cohort_summary") return processCanonicalCohortSummaryJob(job);
  if (job.kind === "cleanup" && await processCleanupBridgeIfNeeded(job)) return;
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    if (job.kind === "generate") await generateChunk(client, job);
    else await cleanupChunk(client, job);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function runMigrationSimulationWorkerPass(limit = DEFAULT_CHUNKS_PER_TICK, timeBudgetMs = DEFAULT_TICK_BUDGET_MS) {
  const bounded = Math.max(1, Math.min(limit, 10));
  const budget = Math.max(100, Math.min(timeBudgetMs, 10_000));
  const startedAt = Date.now();
  let processed = 0;
  for (let index = 0; index < bounded; index++) {
    // Each individual SQL chunk remains atomic. Stop before claiming another
    // one once the short tick budget is spent, so a large run stays responsive
    // and resumable rather than monopolizing the worker event loop.
    if (index > 0 && Date.now() - startedAt >= budget) break;
    const job = await claimOne();
    if (!job) break;
    try {
      await processSimulationJob(job); processed++;
    } catch {
      const terminal = job.attempts + 1 >= job.max_attempts;
      await sessionPool.query(
        `UPDATE migration_simulation_jobs SET state=$1,attempts=attempts+1,last_error='SIMULATION_JOB_FAILED',
           lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
         WHERE id=$2 AND lease_owner=$3 AND lease_expires_at>now()`,
        [terminal ? "dead_letter" : "queued", job.id, workerId],
      );
    }
  }
  return { processed };
}

export function startMigrationSimulationWorker(intervalMs = Number(process.env.MIGRATION_SIMULATION_WORKER_INTERVAL_MS) || DEFAULT_TICK_INTERVAL_MS) {
  if (timer || process.env.MIGRATION_WORKSPACE_ENABLED === "false") return false;
  const bounded = Math.max(DEFAULT_TICK_INTERVAL_MS, Math.min(intervalMs || DEFAULT_TICK_INTERVAL_MS, 60_000));
  const tick = async () => {
    if (workerPassInFlight) return;
    workerPassInFlight = true;
    try {
      await runMigrationSimulationWorkerPass();
    } catch {
      // Individual jobs retain retry/dead-letter state; a later tick is the
      // bounded backoff rather than a concurrent duplicate pass.
    } finally {
      workerPassInFlight = false;
    }
  };
  void tick();
  timer = setInterval(() => void tick(), bounded);
  timer.unref();
  return true;
}

export function stopMigrationSimulationWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}
