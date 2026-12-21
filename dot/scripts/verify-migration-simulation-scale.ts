/**
 * Task #862 disposable-local PostgreSQL verification harness.
 *
 * `--launch` builds a dependency-injected runner and detaches one owned shell.
 * That shell owns both PostgreSQL and the worker, so a foreground command
 * timeout cannot orphan or roll back a valid long-running measurement.
 *
 * This file never imports @shared/db in launch mode. The executable bundle
 * aliases it to scratch-simulation-db.ts, which only permits loopback URLs.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import pg from "pg";
import * as esbuild from "esbuild";

const { Pool } = pg;
// Bundles live below .local, so import.meta.url would point at the run
// directory. The launcher fixes cwd to the repository root instead.
const workspace = resolve(process.env.MIGRATION_SIMULATION_WORKSPACE ?? process.cwd());
const ROOT = resolve(process.env.MIGRATION_SIMULATION_SCRATCH_ROOT ??
  `${workspace}/.local/task862-migration-simulation`);
const markerName = ".task862-disposable-local-postgres";
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const localRole = encodeURIComponent(process.env.USER || "runner");

function requireOwnedRoot(root: string) {
  if (!root.startsWith(`${workspace}/.local/`) || basename(root).length < 8) {
    throw new Error("Scratch root must be a task-owned directory beneath .local/");
  }
  const marker = resolve(root, markerName);
  if (existsSync(root) && !existsSync(marker)) {
    throw new Error(`Refusing an unmarked scratch directory: ${root}`);
  }
  mkdirSync(root, { recursive: true });
  if (!existsSync(marker)) writeFileSync(marker, "Task #862 disposable local PostgreSQL only\n");
}

function freeBytes(path: string) {
  const info = statfsSync(path);
  return Number(info.bavail) * Number(info.bsize);
}

async function availablePort() {
  const requested = arg("port");
  if (requested) {
    const port = Number(requested);
    if (!Number.isInteger(port) || port < 20000 || port > 59999) throw new Error("--port must be 20000..59999");
    return port;
  }
  return await new Promise<number>((resolvePort, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => typeof address === "object" && address ? resolvePort(address.port) : reject(new Error("No local port")));
    });
  });
}

async function buildRunner(root: string) {
  const out = resolve(root, "verify-runner.mjs");
  await esbuild.build({
    entryPoints: [resolve(workspace, "scripts/verify-migration-simulation-scale.ts")],
    outfile: out, bundle: true, platform: "node", format: "esm", packages: "external",
    alias: { "@shared/db": resolve(workspace, "scripts/scratch-simulation-db.ts") },
  });
  return out;
}

async function launch() {
  requireOwnedRoot(ROOT);
  const port = await availablePort();
  const run = arg("run") ?? randomUUID();
  const runRoot = resolve(ROOT, `run-${run}`);
  requireOwnedRoot(runRoot);
  const runner = await buildRunner(runRoot);
  const log = resolve(runRoot, "verification.log");
  const result = resolve(runRoot, "result.json");
  const scratchUrl = `postgresql://${localRole}@127.0.0.1:${port}/postgres`;
  const command = [
    `exec env MIGRATION_SIMULATION_SCRATCH_URL=${JSON.stringify(scratchUrl)} MIGRATION_SIMULATION_SCRATCH_ERROR_PATH=${JSON.stringify(resolve(runRoot, "sql-errors.jsonl"))} node ${JSON.stringify(runner)} --execute`,
    `--root=${JSON.stringify(runRoot)}`,
    `--port=${port}`,
    `--result=${JSON.stringify(result)}`,
    ...(has("reset-scratch") ? ["--reset-scratch"] : []),
  ].join(" ");
  const child = spawn("bash", ["-lc", `${command} >> ${JSON.stringify(log)} 2>&1`], {
    detached: true, stdio: "ignore", cwd: workspace,
    env: { ...process.env, MIGRATION_SIMULATION_SCRATCH_ROOT: ROOT },
  });
  child.unref();
  writeFileSync(resolve(runRoot, "launcher.json"), JSON.stringify({
    task: 862, pid: child.pid, port, runRoot, log, result,
    startedAt: new Date().toISOString(), externalDatabaseUrlChanged: false,
  }, null, 2));
  console.log(JSON.stringify({ status: "background_started", task: 862, pid: child.pid, port, runRoot, log, result }));
}

/**
 * Intended for an outer durable ShellExec background owner. Unlike --launch it
 * never detaches a child; this process synchronously owns the execute runner,
 * which in turn owns the local PostgreSQL lifecycle.
 */
async function foregroundLaunch() {
  requireOwnedRoot(ROOT);
  const port = await availablePort();
  const run = arg("run") ?? randomUUID();
  const runRoot = resolve(ROOT, `run-${run}`);
  requireOwnedRoot(runRoot);
  const runner = await buildRunner(runRoot);
  const result = resolve(runRoot, "result.json");
  const scratchUrl = `postgresql://${localRole}@127.0.0.1:${port}/postgres`;
  const executeArgs = [
    runner, "--execute", `--root=${runRoot}`, `--port=${port}`, `--result=${result}`,
    ...(has("reset-scratch") ? ["--reset-scratch"] : []),
  ];
  const environment = {
    ...process.env,
    MIGRATION_SIMULATION_SCRATCH_ROOT: ROOT,
    MIGRATION_SIMULATION_SCRATCH_URL: scratchUrl,
    MIGRATION_SIMULATION_SCRATCH_ERROR_PATH: resolve(runRoot, "sql-errors.jsonl"),
  };
  const exactCommand = `env MIGRATION_SIMULATION_SCRATCH_URL=${JSON.stringify(scratchUrl)} ` +
    `MIGRATION_SIMULATION_SCRATCH_ERROR_PATH=${JSON.stringify(environment.MIGRATION_SIMULATION_SCRATCH_ERROR_PATH)} ` +
    `node ${executeArgs.map((item) => JSON.stringify(item)).join(" ")}`;
  console.log(JSON.stringify({
    status: "foreground_launch_ready", task: 862, port, runRoot, result,
    command: exactCommand,
  }));
  const child = spawnSync("node", executeArgs, { cwd: workspace, env: environment, stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exitCode = child.status ?? 1;
}

function assertTask862Scenario(defaults: Record<string, any>) {
  const scenarios = Object.entries(defaults).filter(([, value]) => value && typeof value === "object" && "users" in value)
    .map(([seedKey, value]) => ({ seedKey, users: Number((value as any).users), lines: Number((value as any).lines) }));
  const users = scenarios.reduce((total, scenario) => total + scenario.users, 0);
  const lines = scenarios.reduce((total, scenario) => total + scenario.lines, 0);
  if (scenarios.length !== 2 || users !== 110_000 || lines !== 121_000 ||
    !scenarios.some((s) => s.users === 10_000 && s.lines === 11_000) ||
    !scenarios.some((s) => s.users === 100_000 && s.lines === 110_000)) {
    throw Object.assign(new Error("Task #862 scenario configuration is not available: expected stable 10K/11K and 100K/110K projects totaling exactly 110,000 users and 121,000 lines"), { code: "TASK862_SCENARIO_UNAVAILABLE" });
  }
  return scenarios;
}

// The prior hand-maintained definition remains below for history only. The
// runner applies the actual 0025/0030 migration DDL through catalog fixtures.
const legacyFixtureSql = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE OR REPLACE FUNCTION migration_safe_timestamptz(value text) RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN value::timestamptz; EXCEPTION WHEN others THEN RETURN NULL; END; $$;
CREATE TABLE users (id varchar PRIMARY KEY);
CREATE TABLE templates (id integer PRIMARY KEY, is_global boolean NOT NULL DEFAULT true);
CREATE TABLE catalog_commercial_templates (id varchar PRIMARY KEY, stable_key text NOT NULL UNIQUE, legacy_template_id integer REFERENCES templates(id));
CREATE TABLE catalog_commercial_template_revisions (id varchar PRIMARY KEY, template_id varchar NOT NULL REFERENCES catalog_commercial_templates(id), revision integer NOT NULL, lifecycle_status text NOT NULL, snapshot jsonb NOT NULL DEFAULT '{}'::jsonb, effective_to timestamp);
CREATE TABLE catalog_compatibility_mappings (id varchar PRIMARY KEY, commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id), status text NOT NULL, mapping_kind text NOT NULL, is_primary boolean NOT NULL, effective_to timestamp);
CREATE TABLE migration_projects (id varchar PRIMARY KEY, seed_key text UNIQUE, name text NOT NULL, status text NOT NULL DEFAULT 'draft', source_contract jsonb NOT NULL DEFAULT '{}'::jsonb, target_contract jsonb NOT NULL DEFAULT '{}'::jsonb, membership_policy jsonb NOT NULL DEFAULT '{}'::jsonb, stages jsonb NOT NULL DEFAULT '[]'::jsonb, environment text NOT NULL DEFAULT 'staging', live_writes_enabled boolean NOT NULL DEFAULT false);
CREATE TABLE migration_ingestion_jobs (id varchar PRIMARY KEY, project_id varchar NOT NULL REFERENCES migration_projects(id), state text NOT NULL DEFAULT 'queued', source_checksum text NOT NULL, schema_mapping jsonb NOT NULL DEFAULT '{}'::jsonb, chunk_size integer NOT NULL DEFAULT 10000, checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb, row_count bigint NOT NULL DEFAULT 0, accepted_count bigint NOT NULL DEFAULT 0, quarantined_count bigint NOT NULL DEFAULT 0, created_by varchar REFERENCES users(id), updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE migration_ingestion_chunks (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), ingestion_job_id varchar NOT NULL REFERENCES migration_ingestion_jobs(id), chunk_token text NOT NULL, checksum_sha256 text NOT NULL, received_count integer NOT NULL, accepted_count integer NOT NULL DEFAULT 0, quarantined_count integer NOT NULL DEFAULT 0, duplicate_count integer NOT NULL DEFAULT 0, state text NOT NULL DEFAULT 'accepted', UNIQUE(ingestion_job_id,chunk_token));
CREATE TABLE migration_ingestion_records (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), project_id varchar NOT NULL REFERENCES migration_projects(id), ingestion_job_id varchar NOT NULL REFERENCES migration_ingestion_jobs(id), source_key text NOT NULL, record_checksum text NOT NULL, attributes jsonb NOT NULL DEFAULT '{}'::jsonb, provenance jsonb NOT NULL DEFAULT '{}'::jsonb, observed_at timestamp, state text NOT NULL DEFAULT 'accepted', quarantine_reason text, UNIQUE(project_id,source_key));
CREATE INDEX migration_ingestion_records_watermark_cursor_idx ON migration_ingestion_records(project_id,ingestion_job_id,source_key) INCLUDE(id,observed_at,state,attributes,provenance);
CREATE TABLE migration_sources (id varchar PRIMARY KEY, project_id varchar NOT NULL REFERENCES migration_projects(id));
CREATE TABLE migration_cohorts (id varchar PRIMARY KEY, project_id varchar NOT NULL REFERENCES migration_projects(id), name text NOT NULL, status text NOT NULL DEFAULT 'draft', rules jsonb NOT NULL DEFAULT '{}'::jsonb, grouping_policy jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE migration_cohort_snapshots (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), cohort_id varchar NOT NULL REFERENCES migration_cohorts(id), version integer NOT NULL, source_watermark text NOT NULL, policy_version text NOT NULL, catalog_version text, brand_id varchar, environment text NOT NULL, migration_path text NOT NULL, member_count bigint NOT NULL, created_by varchar NOT NULL REFERENCES users(id), UNIQUE(cohort_id,version));
CREATE TABLE migration_cohort_members (snapshot_id varchar NOT NULL REFERENCES migration_cohort_snapshots(id), ingestion_record_id varchar NOT NULL REFERENCES migration_ingestion_records(id), source_identity jsonb NOT NULL, canonical_identity jsonb NOT NULL DEFAULT '{}'::jsonb, target_identity jsonb NOT NULL DEFAULT '{}'::jsonb, eligibility_state text NOT NULL, eligibility_reasons jsonb NOT NULL DEFAULT '[]'::jsonb, PRIMARY KEY(snapshot_id,ingestion_record_id));
CREATE TABLE migration_approvals (id varchar PRIMARY KEY, project_id varchar NOT NULL REFERENCES migration_projects(id));
CREATE TABLE migration_waves (id varchar PRIMARY KEY, project_id varchar NOT NULL REFERENCES migration_projects(id));
CREATE TABLE migration_audit_events (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), project_id varchar NOT NULL REFERENCES migration_projects(id), actor_id varchar REFERENCES users(id), event_type text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE migration_simulation_project_state (project_id varchar PRIMARY KEY REFERENCES migration_projects(id), execution_mode text NOT NULL DEFAULT 'simulation', generation_fence bigint NOT NULL DEFAULT 0, active_run_id varchar, real_started_at timestamp, updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE migration_simulation_runs (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), project_id varchar NOT NULL REFERENCES migration_projects(id), scenario_version text NOT NULL, scenario_checksum text NOT NULL, state text NOT NULL DEFAULT 'queued', generation_fence bigint NOT NULL, target_users bigint NOT NULL, target_lines bigint NOT NULL, target_accounts bigint NOT NULL DEFAULT 0, generated_users bigint NOT NULL DEFAULT 0, generated_lines bigint NOT NULL DEFAULT 0, generated_accounts bigint NOT NULL DEFAULT 0, catalog_provenance jsonb NOT NULL DEFAULT '[]'::jsonb, capacity_measurement jsonb NOT NULL DEFAULT '{}'::jsonb, canonical_ingestion_job_id varchar REFERENCES migration_ingestion_jobs(id), canonical_boundary_state text NOT NULL DEFAULT 'not_started', created_by varchar REFERENCES users(id), created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
ALTER TABLE migration_simulation_project_state ADD CONSTRAINT migration_simulation_project_state_active_run_fk FOREIGN KEY(active_run_id) REFERENCES migration_simulation_runs(id);
CREATE UNIQUE INDEX migration_simulation_one_active_run_idx ON migration_simulation_runs(project_id) WHERE state IN ('queued','running','partial','awaiting_canonical_bridge','clearing','awaiting_canonical_cleanup');
CREATE TABLE migration_simulation_run_plans (run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), plan_slot smallint NOT NULL, commercial_template_id varchar NOT NULL REFERENCES catalog_commercial_templates(id), commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id), stable_key text NOT NULL, revision integer NOT NULL, lifecycle_status text NOT NULL, market_scope text NOT NULL, target_mapping_status text NOT NULL, source_illustration_only boolean NOT NULL DEFAULT false, PRIMARY KEY(run_id,plan_slot), UNIQUE(run_id,commercial_revision_id));
CREATE TABLE migration_simulation_accounts (run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), account_number bigint NOT NULL, synthetic_account_key text NOT NULL, account_kind text NOT NULL, account_status text NOT NULL, geography text NOT NULL, PRIMARY KEY(run_id,account_number), UNIQUE(run_id,synthetic_account_key));
CREATE TABLE migration_simulation_users (run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), user_number bigint NOT NULL, synthetic_user_key text NOT NULL, account_number bigint NOT NULL, segment text NOT NULL, lifecycle text NOT NULL, scenario_progress text NOT NULL, plan_slot smallint NOT NULL, service_state text NOT NULL, observed_at timestamp NOT NULL, expiry_at timestamp, PRIMARY KEY(run_id,user_number), UNIQUE(run_id,synthetic_user_key), FOREIGN KEY(run_id,account_number) REFERENCES migration_simulation_accounts(run_id,account_number), FOREIGN KEY(run_id,plan_slot) REFERENCES migration_simulation_run_plans(run_id,plan_slot));
CREATE TABLE migration_simulation_lines (run_id varchar NOT NULL, user_number bigint NOT NULL, line_ordinal smallint NOT NULL, synthetic_line_key text NOT NULL, line_type text NOT NULL, service_state text NOT NULL, sim_type text NOT NULL, device_type text NOT NULL, PRIMARY KEY(run_id,user_number,line_ordinal), UNIQUE(run_id,synthetic_line_key), FOREIGN KEY(run_id,user_number) REFERENCES migration_simulation_users(run_id,user_number));
CREATE TABLE migration_simulation_run_statistics (run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), dimension text NOT NULL, bucket text NOT NULL, record_count bigint NOT NULL DEFAULT 0, PRIMARY KEY(run_id,dimension,bucket));
CREATE TABLE migration_simulation_waves (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), wave_number smallint NOT NULL, name text NOT NULL, state text NOT NULL, user_count bigint NOT NULL, started_at timestamp, completed_at timestamp, UNIQUE(run_id,wave_number));
CREATE TABLE migration_simulation_exceptions (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), user_number bigint NOT NULL, code text NOT NULL, disposition text NOT NULL, observed_at timestamp NOT NULL DEFAULT now(), UNIQUE(run_id,user_number,code), FOREIGN KEY(run_id,user_number) REFERENCES migration_simulation_users(run_id,user_number));
CREATE TABLE migration_simulation_jobs (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), project_id varchar NOT NULL REFERENCES migration_projects(id), run_id varchar NOT NULL REFERENCES migration_simulation_runs(id), kind text NOT NULL, state text NOT NULL DEFAULT 'queued', generation_fence bigint NOT NULL, checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb, lease_owner text, lease_expires_at timestamp, attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 3, last_error text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX migration_simulation_one_active_job_idx ON migration_simulation_jobs(run_id,kind) WHERE state IN ('queued','leased');
CREATE TABLE migration_simulation_archives (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), project_id varchar NOT NULL REFERENCES migration_projects(id), run_id varchar NOT NULL, scenario_version text NOT NULL, summary jsonb NOT NULL, archived_by varchar REFERENCES users(id), archived_at timestamp NOT NULL DEFAULT now(), UNIQUE(project_id,run_id));
`;
void legacyFixtureSql;

const catalogFixtureSql = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE users (id varchar PRIMARY KEY);
CREATE TABLE brands (id varchar PRIMARY KEY, name text NOT NULL);
CREATE TABLE templates (id integer PRIMARY KEY, is_global boolean NOT NULL DEFAULT true);
CREATE TABLE catalog_commercial_templates (id varchar PRIMARY KEY, stable_key text NOT NULL UNIQUE, legacy_template_id integer REFERENCES templates(id));
CREATE TABLE catalog_commercial_template_revisions (id varchar PRIMARY KEY, template_id varchar NOT NULL REFERENCES catalog_commercial_templates(id), revision integer NOT NULL, lifecycle_status text NOT NULL, snapshot jsonb NOT NULL DEFAULT '{}'::jsonb, effective_to timestamp);
CREATE TABLE catalog_compatibility_mappings (id varchar PRIMARY KEY, commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id), status text NOT NULL, mapping_kind text NOT NULL, is_primary boolean NOT NULL, effective_to timestamp);
`;

const migrationDdl = [
  readFileSync(resolve(workspace, "migrations/0025_cohort_migration_workspace.sql"), "utf8"),
  readFileSync(resolve(workspace, "migrations/0030_migration_simulation.sql"), "utf8"),
].join("\n");

async function execute() {
  const root = resolve(arg("root") ?? ROOT);
  const port = Number(arg("port"));
  const resultPath = resolve(arg("result") ?? `${root}/result.json`);
  requireOwnedRoot(root);
  const data = resolve(root, "postgres-data");
  const sqlErrorPath = process.env.MIGRATION_SIMULATION_SCRATCH_ERROR_PATH;
  const marker = resolve(data, markerName);
  const result: Record<string, unknown> = { task: 862, startedAt: new Date().toISOString(), root, port, synthetic: true, carrierWrites: 0, operationalRecords: 0, productionCertificate: false };
  const writeResult = (status: string, extra: Record<string, unknown> = {}) => {
    Object.assign(result, extra, { status, finishedAt: new Date().toISOString() });
    writeFileSync(resultPath, JSON.stringify(result, null, 2));
  };
  let postgres: ReturnType<typeof spawn> | undefined;
  let pool: pg.Pool | undefined;
  try {
    if (!Number.isInteger(port) || port < 20000 || port > 59999) throw new Error("Runner requires a safe unique local port");
    if (existsSync(data) && !existsSync(marker)) throw new Error("Refusing unmarked PostgreSQL data directory");
    if (has("reset-scratch") && existsSync(data)) {
      // An explicit retry may reset only the existing marker-guarded local
      // cluster; it never touches an application database or another path.
      rmSync(data, { recursive: true, force: false });
    }
    if (has("reset-scratch") && sqlErrorPath) rmSync(sqlErrorPath, { force: true });
    if (!existsSync(data)) {
      const initialized = spawnSync("initdb", ["-D", data, "--auth=trust", "--no-locale", "--encoding=UTF8"], { encoding: "utf8" });
      if (initialized.status !== 0) throw new Error(`initdb failed: ${initialized.stderr}`);
      // initdb rejects a pre-created dotfile; write the nested ownership
      // marker only after it has initialized the otherwise empty directory.
      writeFileSync(marker, "Task #862 runner owns this disposable PostgreSQL cluster\n");
    }
    const readiness = spawnSync("pg_isready", ["-h", "127.0.0.1", "-p", String(port)], { encoding: "utf8" });
    if (readiness.status === 0) throw new Error(`Refusing port ${port}: a PostgreSQL server already listens there`);
    // This is a socket directory only, not PostgreSQL storage. Keeping it
    // short avoids the Unix socket path limit while all database/WAL data
    // remains on the task-owned workspace volume rather than /tmp.
    const socketDirectory = resolve(workspace, ".local/task862-pg-socket");
    mkdirSync(socketDirectory, { recursive: true });
    postgres = spawn("postgres", ["-D", data, "-h", "127.0.0.1", "-p", String(port), "-k", socketDirectory], { stdio: "ignore" });
    const url = `postgresql://${localRole}@127.0.0.1:${port}/postgres`;
    for (let attempt = 0; attempt < 80; attempt++) {
      try { pool = new Pool({ connectionString: url, max: 8 }); await pool.query("SELECT 1"); break; }
      catch { await pool?.end().catch(() => undefined); pool = undefined; await sleep(250); }
    }
    if (!pool) throw new Error("Owned local PostgreSQL did not become ready");
    process.env.MIGRATION_SIMULATION_SCRATCH_URL = url;
    await pool.query(catalogFixtureSql);
    await pool.query(migrationDdl);
    const { simulationDefaults, simulationScenarioVersion } = await import("../shared/migration-simulation");
    const scenarios = assertTask862Scenario(simulationDefaults as Record<string, any>);
    const [{ seedKey: smallSeed }, fullScenario] = [...scenarios].sort((a, b) => a.users - b.users);
    const actorId = randomUUID(), smallProject = randomUUID(), fullProject = randomUUID();
    const catalogTemplate = randomUUID(), catalogRevision = randomUUID();
    const melissaCatalogTemplate = randomUUID(), melissaCatalogRevision = randomUUID();
    await pool.query("INSERT INTO users(id) VALUES($1)", [actorId]);
    await pool.query("INSERT INTO templates(id,is_global) VALUES(862,true)");
    await pool.query("INSERT INTO templates(id,is_global) VALUES(863,true)");
    await pool.query("INSERT INTO catalog_commercial_templates(id,stable_key,legacy_template_id) VALUES($1,'task862-local-catalog',862)", [catalogTemplate]);
    await pool.query("INSERT INTO catalog_commercial_templates(id,stable_key,legacy_template_id) VALUES($1,'task862-local-melissa-catalog',863)", [melissaCatalogTemplate]);
    await pool.query("INSERT INTO catalog_commercial_template_revisions(id,template_id,revision,lifecycle_status,snapshot) VALUES($1,$2,1,'active','{\"country\":\"US\",\"environmentScope\":\"global\"}'::jsonb)", [catalogRevision, catalogTemplate]);
    await pool.query("INSERT INTO catalog_commercial_template_revisions(id,template_id,revision,lifecycle_status,snapshot) VALUES($1,$2,1,'active','{\"country\":\"MX\",\"environmentScope\":\"global\"}'::jsonb)", [melissaCatalogRevision, melissaCatalogTemplate]);
    await pool.query("INSERT INTO catalog_compatibility_mappings(id,commercial_revision_id,status,mapping_kind,is_primary) VALUES($1,$2,'active','PRIMARY',true)", [randomUUID(), catalogRevision]);
    await pool.query("INSERT INTO catalog_compatibility_mappings(id,commercial_revision_id,status,mapping_kind,is_primary) VALUES($1,$2,'active','PRIMARY',true)", [randomUUID(), melissaCatalogRevision]);
    for (const [id, seedKey, name] of [[smallProject, smallSeed, "Task 862 small worker fixture"], [fullProject, fullScenario.seedKey, "Task 862 full-scale fixture"]] as const) {
      await pool.query("INSERT INTO migration_projects(id,seed_key,name) VALUES($1,$2,$3)", [id, seedKey, name]);
    }
    const simulation = await import("../server/migration/simulation");
    const worker = await import("../server/migration/simulation-worker");
    const capacity = { measuredAvailableBytes: freeBytes(root), measuredAt: new Date().toISOString(), measurementContext: "Measured statfs available bytes on the task-owned .local disposable PostgreSQL volume." };
    const fixtureCatalog = await simulation.listSimulationCatalogOptions(smallProject, [catalogRevision]);
    if (fixtureCatalog.length !== 1) {
      const raw = await pool.query("SELECT ct.id,ct.legacy_template_id,cr.id revision_id,cr.lifecycle_status,cr.snapshot,t.is_global,mp.environment,cr.effective_to IS NULL effective,coalesce(cr.snapshot->>'marketScope',cr.snapshot->>'market','')='global' market_ok,coalesce(cr.snapshot->>'environmentScope',cr.snapshot->>'environment','') IN ('global','all',mp.environment) environment_ok,cr.id=ANY($2::varchar[]) requested,EXISTS(SELECT 1 FROM catalog_compatibility_mappings cm WHERE cm.commercial_revision_id=cr.id AND cm.status='active' AND cm.mapping_kind='PRIMARY' AND cm.is_primary=true AND cm.effective_to IS NULL) mapping_ok FROM migration_projects mp JOIN catalog_commercial_templates ct ON true JOIN catalog_commercial_template_revisions cr ON cr.template_id=ct.id LEFT JOIN templates t ON t.id=ct.legacy_template_id WHERE mp.id=$1", [smallProject, [catalogRevision]]);
      throw new Error(`Fixture catalog is not selectable: ${JSON.stringify({ fixtureCatalog, raw: raw.rows })}`);
    }
    const fullFixtureCatalog = await simulation.listSimulationCatalogOptions(fullProject, [melissaCatalogRevision]);
    if (fullFixtureCatalog.length !== 1) throw new Error(`Full fixture catalog is not selectable: ${JSON.stringify(fullFixtureCatalog)}`);
    const startedSmall = await simulation.startMigrationSimulation({ projectId: smallProject, actorId, scenarioVersion: simulationScenarioVersion, capacityConfirmed: true, capacity, catalogRevisionIds: [catalogRevision] });
    const startedFull = await simulation.startMigrationSimulation({ projectId: fullProject, actorId, scenarioVersion: simulationScenarioVersion, capacityConfirmed: true, capacity, catalogRevisionIds: [melissaCatalogRevision] });
    // A small fixture exercises the actual worker state machine without
    // misrepresenting it as full-scale. Its account target follows the worker's
    // consumer household grouping for the first 20,000 synthetic users.
    await pool.query("UPDATE migration_simulation_runs SET target_users=20000,target_lines=22000,target_accounts=10000 WHERE id=$1", [startedSmall.runId]);
    // Lease the full project momentarily so the first checkpoint assertion is
    // unambiguous; this is the worker's normal expired-lease recovery shape.
    await pool.query("UPDATE migration_simulation_jobs SET state='leased',lease_owner='task862-fixture-hold',lease_expires_at=now()+interval '1 hour' WHERE run_id=$1 AND kind='generate'", [startedFull.runId]);
    await worker.runMigrationSimulationWorkerPass(1);
    const smallCheckpoint = await pool.query<{ checkpoint: { afterUserNumber?: number } }>("SELECT checkpoint FROM migration_simulation_jobs WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1", [startedSmall.runId]);
    if (Number(smallCheckpoint.rows[0]?.checkpoint?.afterUserNumber) !== 10000) {
      const jobs = await pool.query("SELECT state,attempts,last_error,checkpoint FROM migration_simulation_jobs WHERE run_id=$1", [startedSmall.runId]);
      throw new Error(`Small fixture did not persist its first worker checkpoint: ${JSON.stringify({ checkpoint: smallCheckpoint.rows[0] ?? null, jobs: jobs.rows })}`);
    }
    // Simulate a process loss after the durable transaction and use the real
    // resume boundary to create a new leased job from that checkpoint.
    await pool.query("UPDATE migration_simulation_jobs SET state='dead_letter',lease_owner=NULL,lease_expires_at=NULL WHERE run_id=$1 AND kind='generate'", [startedSmall.runId]);
    await simulation.resumeMigrationSimulation({ projectId: smallProject, actorId, expectedFence: 0 });
    // Two concurrent actual worker passes claim the resumed and full-project
    // jobs through SKIP LOCKED; the small job cannot be claimed twice because
    // its second chunk is terminal.
    await pool.query("UPDATE migration_simulation_jobs SET state='queued',lease_owner=NULL,lease_expires_at=NULL WHERE run_id=$1 AND kind='generate' AND lease_owner='task862-fixture-hold'", [startedFull.runId]);
    await Promise.all([worker.runMigrationSimulationWorkerPass(1), worker.runMigrationSimulationWorkerPass(1)]);
    const smallCounts = await pool.query<{ users: string; lines: string; accounts: string; state: string }>(
      "SELECT generated_users::text users,generated_lines::text lines,generated_accounts::text accounts,state FROM migration_simulation_runs WHERE id=$1", [startedSmall.runId],
    );
    if (JSON.stringify(smallCounts.rows[0]) !== JSON.stringify({ users: "20000", lines: "22000", accounts: "10000", state: "awaiting_canonical_bridge" })) throw new Error("Small fixture resume reconciliation failed");
    const beforeReset = await pool.query<{ count: string }>("SELECT count(*)::text count FROM migration_simulation_users WHERE run_id=$1", [startedFull.runId]);
    await pool.query("UPDATE migration_simulation_jobs SET state='leased',lease_owner='task862-fixture-hold',lease_expires_at=now()+interval '1 hour' WHERE run_id=$1 AND kind='generate'", [startedFull.runId]);
    await simulation.clearSimulationAndStartReal({ projectId: smallProject, actorId, confirmation: "CLEAR_SIMULATION_AND_START_REAL", confirmProjectId: smallProject, expectedFence: 0, expectedRunId: startedSmall.runId });
    for (let i = 0; i < 12; i++) await worker.runMigrationSimulationWorkerPass(1);
    const afterReset = await pool.query<{ small: string; full: string }>(
      "SELECT (SELECT count(*) FROM migration_simulation_users WHERE run_id=$1)::text small,(SELECT count(*) FROM migration_simulation_users WHERE run_id=$2)::text full", [startedSmall.runId, startedFull.runId],
    );
    if (afterReset.rows[0]?.small !== "0" || afterReset.rows[0]?.full !== beforeReset.rows[0]?.count) throw new Error("Reset crossed the project boundary");
    await pool.query("UPDATE migration_simulation_jobs SET state='queued',lease_owner=NULL,lease_expires_at=NULL WHERE run_id=$1 AND kind='generate' AND lease_owner='task862-fixture-hold'", [startedFull.runId]);
    // The reset assertion above deliberately reaches the real boundary. This
    // is fixture-only teardown in a marker-guarded disposable database; rearm
    // the same stable project so both configured populations (10K + 100K)
    // are generated for the combined full-scale measurement.
    await pool.query("UPDATE migration_simulation_project_state SET execution_mode='simulation',active_run_id=NULL,real_started_at=NULL WHERE project_id=$1", [smallProject]);
    const startedLegacyFull = await simulation.startMigrationSimulation({ projectId: smallProject, actorId, scenarioVersion: simulationScenarioVersion, capacityConfirmed: true, capacity, catalogRevisionIds: [catalogRevision] });
    const fullRuns = [
      { projectId: smallProject, runId: startedLegacyFull.runId, expectedUsers: 10_000, expectedLines: 11_000 },
      { projectId: fullProject, runId: startedFull.runId, expectedUsers: fullScenario.users, expectedLines: fullScenario.lines },
    ];
    result.smallFixture = { checkpointResume: true, concurrentClaims: true, resetIsolation: true, counts: smallCounts.rows[0] };
    result.fullScenarios = fullRuns;
    writeResult("full_generation_running");
    const measuredStart = process.hrtime.bigint();
    for (;;) {
      const state = await pool.query<{ id: string; state: string; generated_users: string; generated_lines: string }>(
        "SELECT id,state,generated_users::text,generated_lines::text FROM migration_simulation_runs WHERE id=ANY($1::varchar[]) ORDER BY id", [fullRuns.map((run) => run.runId)],
      );
      if (state.rows.length !== fullRuns.length) throw new Error("A full-scale run disappeared");
      // The integrated worker may finish a canonical bridge before the other
      // project has completed compact generation. Both states prove source
      // generation is done; `complete` is not a failure.
      const incomplete = state.rows.filter((current) => !["awaiting_canonical_bridge", "complete"].includes(current.state));
      if (!incomplete.length) break;
      const invalid = incomplete.find((current) => !["queued", "running", "partial"].includes(current.state));
      if (invalid) throw new Error(`Full-scale generation ended unexpectedly in ${invalid.state}`);
      await worker.runMigrationSimulationWorkerPass(1);
      writeResult("full_generation_running", { progress: state.rows });
    }
    const final = await pool.query<{ id: string; users: string; lines: string; accounts: string; state: string }>(
      "SELECT id,generated_users::text users,generated_lines::text lines,generated_accounts::text accounts,state FROM migration_simulation_runs WHERE id=ANY($1::varchar[]) ORDER BY id", [fullRuns.map((run) => run.runId)],
    );
    for (const run of fullRuns) {
      const actual = final.rows.find((row) => row.id === run.runId);
      if (actual?.users !== String(run.expectedUsers) || actual.lines !== String(run.expectedLines) ||
        !["awaiting_canonical_bridge", "complete"].includes(actual.state)) {
        throw new Error(`Full-scale project reconciliation failed: ${JSON.stringify({ run, actual })}`);
      }
    }
    const totals = final.rows.reduce((total, row) => ({ users: total.users + Number(row.users), lines: total.lines + Number(row.lines) }), { users: 0, lines: 0 });
    if (totals.users !== 110_000 || totals.lines !== 121_000) throw new Error(`Combined exact-count reconciliation failed: ${JSON.stringify(totals)}`);
    const stats = await pool.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text bytes");
    const fullScale = { projects: final.rows, totals, elapsedSeconds: Number(process.hrtime.bigint() - measuredStart) / 1e9, databaseBytes: stats.rows[0]?.bytes };
    const canonicalRunner = resolve(root, "canonical-driver.mjs");
    await esbuild.build({
      entryPoints: [resolve(workspace, "scripts/verify-migration-simulation-canonical-driver.ts")],
      outfile: canonicalRunner, bundle: true, platform: "node", format: "esm", packages: "external",
      alias: { "@shared/db": resolve(workspace, "scripts/scratch-simulation-db.ts") },
    });
    const canonical = fullRuns.map((run) => {
      const processResult = spawnSync("node", [
        canonicalRunner, `--project=${run.projectId}`, `--run=${run.runId}`,
        `--expected-users=${run.expectedUsers}`, "--fence=0", `--actor=${actorId}`,
      ], {
        cwd: workspace, encoding: "utf8",
        env: { ...process.env, MIGRATION_SIMULATION_SCRATCH_URL: url, MIGRATION_SIMULATION_WORKSPACE: workspace },
        maxBuffer: 4 * 1024 * 1024,
      });
      if (processResult.status !== 0) throw new Error(processResult.stderr.trim() || processResult.stdout.trim() || "canonical bridge driver failed");
      return JSON.parse(processResult.stdout);
    });
    writeResult("complete_local_synthetic_verification", { fullScale, canonical });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string })?.code;
    writeResult(code === "TASK862_SCENARIO_UNAVAILABLE" ? "blocked_task862_configuration" : "failed", { error: message });
    process.exitCode = 1;
  } finally {
    await pool?.end().catch(() => undefined);
    postgres?.kill("SIGTERM");
  }
}

if (has("foreground-launch")) await foregroundLaunch();
else if (has("launch")) await launch();
else if (has("execute")) await execute();
else {
  console.log("Use --foreground-launch under a durable background ShellExec owner, or --launch for a detached local shell.");
}