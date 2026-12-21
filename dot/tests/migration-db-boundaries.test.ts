import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET ||= "migration-db-boundary-test-secret";
const databaseUrl = process.env.DATABASE_URL;

test("migration SQL safely classifies invalid and already-expired timestamps", { skip: !databaseUrl }, async (t) => {
  const { sessionPool } = await import("../shared/db");
  const installed = await sessionPool.query<{ available: boolean }>(
    `SELECT to_regprocedure('migration_safe_timestamptz(text)') IS NOT NULL AS available`,
  );
  if (!installed.rows[0]?.available) {
    t.skip("migration workspace DDL is not installed on this database");
    return;
  }
  const result = await sessionPool.query<{ invalid: string | null; expired: boolean; stringNumberIsUnknown: boolean }>(
    `SELECT migration_safe_timestamptz('2026-02-30T12:00:00Z')::text AS invalid,
            migration_safe_timestamptz('2000-01-01T00:00:00Z') <= now() AS expired,
            jsonb_typeof('{"lineId":"5"}'::jsonb->'lineId') <> 'number' AS "stringNumberIsUnknown"`,
  );
  assert.equal(result.rows[0].invalid, null);
  assert.equal(result.rows[0].expired, true);
  assert.equal(result.rows[0].stringNumberIsUnknown, true);
});

test("cohort preview is strictly scoped to the requested completed ingestion", { skip: !databaseUrl }, async (t) => {
  const { sessionPool } = await import("../shared/db");
  const installed = await sessionPool.query<{ available: boolean }>(
    `SELECT to_regclass('migration_ingestion_records') IS NOT NULL AS available`,
  );
  if (!installed.rows[0]?.available) return t.skip("migration workspace DDL is not installed on this database");
  const projectId = randomUUID();
  const cohortId = randomUUID();
  const firstJobId = randomUUID();
  const secondJobId = randomUUID();
  try {
    await sessionPool.query(`INSERT INTO migration_projects(id,name) VALUES($1,'preview scope test')`, [projectId]);
    await sessionPool.query(`INSERT INTO migration_cohorts(id,project_id,name) VALUES($1,$2,'scope')`, [cohortId, projectId]);
    for (const id of [firstJobId, secondJobId]) {
      await sessionPool.query(
        `INSERT INTO migration_ingestion_jobs(id,project_id,state,source_checksum,checkpoint)
         VALUES($1,$2,'completed',$3,'{"lastChunkToken":"complete"}'::jsonb)`,
        [id, projectId, randomUUID().replaceAll("-", "")],
      );
    }
    for (const [jobId, sourceKey] of [[firstJobId, "first"], [secondJobId, "second"]] as const) {
      await sessionPool.query(
        `INSERT INTO migration_ingestion_records(id,project_id,ingestion_job_id,source_key,record_checksum,attributes,provenance,observed_at)
         VALUES($1,$2,$3,$4,$5,'{"accountStatus":"active","expiryAt":"2099-01-01T00:00:00Z"}'::jsonb,'{}'::jsonb,now())`,
        [randomUUID(), projectId, jobId, sourceKey, randomUUID().replaceAll("-", "")],
      );
    }
    const { cohortPreview } = await import("../server/migration/engine");
    const preview = await cohortPreview(projectId, cohortId, firstJobId);
    assert.equal(preview.total, 1);
    assert.equal(preview.eligible, 1);
  } finally {
    await sessionPool.query(`DELETE FROM migration_ingestion_records WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await sessionPool.query(`DELETE FROM migration_ingestion_jobs WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await sessionPool.query(`DELETE FROM migration_cohorts WHERE id=$1`, [cohortId]).catch(() => undefined);
    await sessionPool.query(`DELETE FROM migration_projects WHERE id=$1`, [projectId]).catch(() => undefined);
  }
});