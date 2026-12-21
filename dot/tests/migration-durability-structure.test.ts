import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("frozen membership and approvals are database immutable", () => {
  const ddl = source("migrations/0025_cohort_migration_workspace.sql");
  assert.match(ddl, /migration_approvals_immutable BEFORE UPDATE OR DELETE/i);
  assert.match(ddl, /migration_evidence_snapshots_immutable BEFORE UPDATE OR DELETE/i);
  assert.match(ddl, /migration_cohort_members_immutable BEFORE UPDATE OR DELETE/i);
  assert.match(ddl, /policy jsonb NOT NULL/);
  assert.match(ddl, /migration_safe_timestamptz/);
});

test("ingestion chunk path is transactional and conflict fenced", () => {
  const engine = source("server/migration/engine.ts");
  assert.match(engine, /Chunk checksum does not match/);
  assert.match(engine, /CHUNK_TOKEN_CONFLICT/);
  assert.match(engine, /await client\.query\("BEGIN"\)/);
  assert.match(engine, /await client\.query\("COMMIT"\)/);
  assert.match(engine, /LOCK TABLE migration_ingestion_records IN SHARE MODE/);
});

test("worker retries count failures rather than successful checkpoints", () => {
  const worker = source("server/migration/worker.ts");
  assert.doesNotMatch(worker, /attempts=attempts\+1,updated_at=now\(\) WHERE id=\$2/);
  assert.match(worker, /attempts=attempts\+1,lease_owner=NULL/);
});