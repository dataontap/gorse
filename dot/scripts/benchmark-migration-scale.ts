/**
 * Opt-in, database-backed scale verification for the isolated migration schema.
 *
 * This deliberately refuses the application's normal database URL. Set a
 * disposable, migration-only database in MIGRATION_BENCHMARK_DATABASE_URL and
 * explicitly acknowledge synthetic writes before running it. It never imports
 * a carrier client or invokes a migration live-write route.
 *
 * Example (after applying migrations to an empty scratch database):
 * MIGRATION_BENCHMARK_DATABASE_URL='postgresql://...' \
 * MIGRATION_BENCHMARK_SYNTHETIC=1 \
 * MIGRATION_BENCHMARK_ALLOW_DATABASE_WRITES=YES \
 * npx tsx scripts/benchmark-migration-scale.ts --records=10000000
 *
 * To exercise durable restart recovery, stop after a known number of batches
 * and repeat the exact command with the printed --run-id:
 *   ... --stop-after-batches=250
 *   ... --run-id=<printed-id>
 */
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { canonicalMigrationJson } from "../shared/migration";

const { Pool } = pg;

type DatabaseStats = {
  xact_commit: string | null;
  blks_read: string | null;
  blks_hit: string | null;
  temp_files: string | null;
  temp_bytes: string | null;
};

const argument = (name: string): string | undefined =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const positiveInteger = (name: string, fallback: number, maximum: number) => {
  const value = argument(name);
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`--${name} must be an integer between 1 and ${maximum}`);
  }
  return parsed;
};
const checksum = (value: string) => createHash("sha256").update(value).digest("hex");

const targetUrl = process.env.MIGRATION_BENCHMARK_DATABASE_URL;
if (!targetUrl || process.env.MIGRATION_BENCHMARK_SYNTHETIC !== "1" ||
  process.env.MIGRATION_BENCHMARK_ALLOW_DATABASE_WRITES !== "YES") {
  throw new Error(
    "Refusing database writes. Set MIGRATION_BENCHMARK_DATABASE_URL, " +
    "MIGRATION_BENCHMARK_SYNTHETIC=1, and MIGRATION_BENCHMARK_ALLOW_DATABASE_WRITES=YES. " +
    "Use an empty disposable database only.",
  );
}
if (process.env.DATABASE_URL !== undefined) {
  throw new Error(
    "Refusing benchmark isolation while DATABASE_URL is set. " +
    "Unset the application DATABASE_URL before running the isolated benchmark.",
  );
}

const records = positiveInteger("records", 10_000_000, 10_000_000);
const batchSize = positiveInteger("batch-size", 10_000, 10_000);
const stopAfterBatches = argument("stop-after-batches")
  ? positiveInteger("stop-after-batches", 1, Math.ceil(records / batchSize))
  : null;
const completeExisting = argument("complete-existing") === "true";
const skipKeysetPages = argument("skip-keyset-pages") === "true";
const runId = argument("run-id") ?? randomUUID();
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)) {
  throw new Error("--run-id must be a UUID");
}

const pool = new Pool({ connectionString: targetUrl, max: 1 });
let peakRss = process.memoryUsage().rss;
const sampleRss = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 100);
sampleRss.unref();

async function relationCheck() {
  const result = await pool.query<{
    projects: string | null; jobs: string | null; records: string | null; cohorts: string | null;
  }>(`SELECT to_regclass('public.migration_projects') AS projects,
            to_regclass('public.migration_ingestion_jobs') AS jobs,
            to_regclass('public.migration_ingestion_records') AS records,
            to_regclass('public.migration_cohorts') AS cohorts`);
  const missing = Object.entries(result.rows[0]).filter(([, value]) => value === null).map(([name]) => name);
  if (missing.length) throw new Error(`Scratch database is missing Task 858 migration relations: ${missing.join(", ")}`);
}

async function databaseStats(): Promise<DatabaseStats | null> {
  try {
    const result = await pool.query<DatabaseStats>(
      "SELECT xact_commit,blks_read,blks_hit,temp_files,temp_bytes FROM pg_stat_database WHERE datname=current_database()",
    );
    return result.rows[0] ?? null;
  } catch {
    return null; // Some managed database roles cannot read pg_stat_database.
  }
}

function difference(before: DatabaseStats | null, after: DatabaseStats | null) {
  if (!before || !after) return null;
  return Object.fromEntries(Object.keys(before).map((key) => [
    key,
    Number(after[key as keyof DatabaseStats] ?? 0) - Number(before[key as keyof DatabaseStats] ?? 0),
  ]));
}

async function setup() {
  // The production schema references users for Owner audit attribution. This
  // local-only stub is the synthetic benchmark actor, not an application user.
  await pool.query("INSERT INTO users(id) VALUES($1) ON CONFLICT (id) DO NOTHING", [runId]);
  await pool.query(
    `INSERT INTO migration_projects(id,name,source_contract,target_contract,membership_policy,stages,environment,live_writes_enabled)
     VALUES($1,$2,'{"synthetic":true}'::jsonb,'{"synthetic":true}'::jsonb,
            '{"cohortsConfigured":false}'::jsonb,'["benchmark"]'::jsonb,'staging',false)
     ON CONFLICT (id) DO NOTHING`,
    [runId, `Synthetic scale benchmark ${runId}`],
  );
  await pool.query(
    `INSERT INTO migration_ingestion_jobs(id,project_id,source_checksum,schema_mapping,chunk_size,checkpoint,state)
     VALUES($1,$1,$2,'{"fixture":"synthetic-only"}'::jsonb,$3,'{"processed":0}'::jsonb,'running')
     ON CONFLICT (id) DO NOTHING`,
    [runId, checksum(`synthetic-scale:${runId}`), batchSize],
  );
  await pool.query(
    `INSERT INTO migration_cohorts(id,project_id,name,rules,grouping_policy)
     VALUES($1,$1,'Synthetic benchmark cohort',
            '{"requiredAttributes":["accountStatus"],"maxAgeSeconds":86400}'::jsonb,
            '{"wholeAccountRequired":false,"multiLineBoundary":"line"}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [runId],
  );
}

async function useLocalEngine<T>(action: (engine: typeof import("../server/migration/engine")) => Promise<T>): Promise<T> {
  // The application resolver reads DATABASE_URL. Do not overwrite an
  // application URL: this benchmark is only safe when launched in a process
  // that has no application database configured. Setting the explicit
  // migration target only after that guard keeps the engine import isolated.
  if (process.env.DATABASE_URL !== undefined) {
    throw new Error(
      "Refusing benchmark isolation while DATABASE_URL is set. " +
      "Unset the application DATABASE_URL before running the isolated benchmark.",
    );
  }
  process.env.DATABASE_URL = targetUrl;
  try {
    const { sessionPool } = await import("../shared/db");
    const engine = await import("../server/migration/engine");
    const originalQuery = sessionPool.query;
    const originalConnect = sessionPool.connect;
    (sessionPool as any).query = pool.query.bind(pool);
    (sessionPool as any).connect = pool.connect.bind(pool);
    try {
      return await action(engine);
    } finally {
      (sessionPool as any).query = originalQuery;
      (sessionPool as any).connect = originalConnect;
      // No connection is opened on the application pool: both query and connect
      // were replaced before invoking the engine. Do not call end() here because
      // this helper is used once per bounded chunk and ESM caches that pool.
    }
  } finally {
    delete process.env.DATABASE_URL;
  }
}

async function persistedCount() {
  const result = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM migration_ingestion_records WHERE project_id=$1",
    [runId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function relationSizes() {
  const result = await pool.query<{ relation: string; bytes: string }>(
    `SELECT c.relname AS relation,pg_total_relation_size(c.oid)::text AS bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN
       ('migration_ingestion_records','migration_ingestion_jobs','migration_cohorts')
      ORDER BY c.relname`,
  );
  return result.rows.map((row) => ({ relation: row.relation, bytes: Number(row.bytes) }));
}

async function main() {
  await relationCheck();
  await setup();
  const beforeStats = await databaseStats();
  const startedAt = process.hrtime.bigint();
  const existing = await persistedCount();
  if (existing > records) throw new Error(`Run ${runId} has ${existing} records, more than requested ${records}`);

  let inserted = existing;
  let batches = 0;
  for (let offset = existing; offset < records; offset += batchSize) {
    const end = Math.min(records, offset + batchSize);
    const now = new Date().toISOString();
    const rows = Array.from({ length: end - offset }, (_, index) => {
      const sourceKey = `synthetic-${offset + index}`;
      return {
        source_key: sourceKey,
        record_checksum: checksum(sourceKey),
        attributes: { accountStatus: "active", expiryAt: "2030-01-01T00:00:00.000Z", fixture: true },
        provenance: { provider: "synthetic-scale-fixture", version: "v1", operationalData: false },
        observed_at: now,
      };
    });
    const engineRecords = rows.map((row) => ({
      sourceKey: row.source_key,
      attributes: row.attributes,
      provenance: row.provenance,
      observedAt: row.observed_at,
    }));
    const result = await useLocalEngine((engine) => engine.appendSyntheticIngestionChunk(runId, runId, runId, {
      chunkToken: `synthetic-${offset}-${end}`,
      checksumSha256: checksum(canonicalMigrationJson(engineRecords)),
      records: engineRecords,
      // A requested recovery stop is an intentional interruption before the
      // end-of-stream marker, even if its final chunk happens to reach the
      // temporary record target used for a smoke phase.
      complete: end === records && !(stopAfterBatches && batches + 1 >= stopAfterBatches),
    }));
    inserted += result.accepted;
    batches++;
    if (stopAfterBatches && batches >= stopAfterBatches) {
      const elapsedSeconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      console.log(JSON.stringify({
        status: "stopped_for_recovery_exercise", runId, persistedRecords: inserted, batches,
        elapsedSeconds, peakRssBytes: peakRss, resume: `--run-id=${runId}`,
        carrierWrites: 0, operationalRecords: 0,
      }));
      return;
    }
  }
  if (completeExisting && existing === records) {
    // This is an explicit synthetic end-of-stream marker. It uses the engine
    // seam (rather than mutating the job state) so the reconciled watermark
    // remains subject to the same chunk accounting as normal completion.
    await useLocalEngine((engine) => engine.appendSyntheticIngestionChunk(runId, runId, runId, {
      chunkToken: `synthetic-complete-${records}`,
      checksumSha256: checksum(canonicalMigrationJson([])),
      records: [],
      complete: true,
    }));
  }

  const ingestionElapsedSeconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
  const cohortStartedAt = process.hrtime.bigint();
  const cohort = await useLocalEngine(async (engine) => {
    const aggregate = await engine.cohortPreview(runId, runId, runId);
    let after: string | null = null;
    let pages = 0;
    let pagedRecords = 0;
    if (!skipKeysetPages) {
      do {
        const page = await engine.cohortPreviewPage(runId, runId, runId, after, batchSize);
        pagedRecords += page.records.length;
        pages++;
        after = page.nextCursor;
      } while (after);
    }
    const freezeStartedAt = process.hrtime.bigint();
    const frozen = await engine.freezeCohort(runId, runId, runId, {
      policyVersion: "synthetic-scale-v1",
      catalogVersion: null,
      migrationPath: "batch",
      // The ingestion job ID is the engine's durable, reconciled watermark;
      // a descriptive synthetic label is not sufficient to freeze a cohort.
      sourceWatermark: runId,
      groupingApproved: true,
    });
    const reconciliation = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM migration_cohort_members WHERE snapshot_id=$1",
      [frozen.snapshotId],
    );
    const reconciledMembers = Number(reconciliation.rows[0]?.count ?? 0);
    if (reconciledMembers !== frozen.memberCount || (!skipKeysetPages && pagedRecords !== aggregate.total)) {
      throw new Error("Synthetic cohort page/snapshot reconciliation failed");
    }
    return {
      aggregate,
      keysetPagesExercised: !skipKeysetPages,
      pages,
      pagedRecords,
      freeze: frozen,
      reconciledMembers,
      freezeElapsedSeconds: Number(process.hrtime.bigint() - freezeStartedAt) / 1e9,
    };
  });
  const cohortElapsedSeconds = Number(process.hrtime.bigint() - cohortStartedAt) / 1e9;
  const afterStats = await databaseStats();
  const output = {
    status: "local_synthetic_ingestion_and_cohort_complete",
    runId,
    requestedRecords: records,
    persistedRecords: await persistedCount(),
    resumedFromRecords: existing,
    recoveryExercised: existing > 0,
    batchSize,
    batches,
    ingestionElapsedSeconds,
    ingestionRecordsPerSecond: ingestionElapsedSeconds ? (inserted - existing) / ingestionElapsedSeconds : null,
    cohortElapsedSeconds,
    cohort,
    peakRssBytes: peakRss,
    relationSizes: await relationSizes(),
    databasePressureDelta: difference(beforeStats, afterStats),
    carrierWrites: 0,
    operationalRecords: 0,
    limitation: "This is a localhost PostgreSQL synthetic benchmark of the implemented synthetic ingestion, aggregate cohort preview, keyset page preview, and set-based freeze paths. It is not source-adapter, observability-provider, carrier, or live-production capacity certification.",
  };
  console.log(JSON.stringify(output, null, 2));
}

main().finally(async () => {
  clearInterval(sampleRss);
  await pool.end();
}).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});