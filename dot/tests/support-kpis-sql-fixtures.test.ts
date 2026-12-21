/**
 * Local PostgreSQL fixture: no DATABASE_URL, network, or shared tables are
 * used. It executes the production aggregate SQL through the injected query
 * seam, rather than mocking query results.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getSupportKpis, getSupportKpiScopes, resolveSupportKpiScope, type SupportKpiQueryExecutor } from "../server/support-kpis";

const ID = {
  org: "11111111-1111-4111-8111-111111111111", brand: "22222222-2222-4222-8222-222222222222",
  brand2: "33333333-3333-4333-8333-333333333333", project: "44444444-4444-4444-8444-444444444444",
  cohort: "55555555-5555-4555-8555-555555555555", snapshot: "66666666-6666-4666-8666-666666666666",
  cohort2: "77777777-7777-4777-8777-777777777777", snapshot2: "88888888-8888-4888-8888-888888888888",
};
let dir = "", port = 0, postgres: ChildProcess | undefined, psql = "", database = "postgres";

function command(sql: string) {
  return execFileSync(psql, ["-h", "127.0.0.1", "-p", String(port), "-U", "fixture", "-d", database, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", sql], { encoding: "utf8" });
}
function literal(value: unknown) {
  if (value == null) return "NULL";
  if (typeof value === "number") return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}
const executor: SupportKpiQueryExecutor = {
  async query(text: string, values: unknown[] = []) {
    const bound = text.replace(/\$(\d+)/g, (_, i) => literal(values[Number(i) - 1]));
    const json = command(`SELECT COALESCE(json_agg(row_to_json(q))::text,'[]') FROM (${bound}) q`);
    return { rows: JSON.parse(json.trim() || "[]") } as any;
  },
} as any;

before(async () => {
  psql = execFileSync("sh", ["-lc", "command -v psql"], { encoding: "utf8" }).trim();
  const bin = dirname(psql);
  dir = mkdtempSync(join(tmpdir(), "support-kpi-fixture-"));
  execFileSync(join(bin, "initdb"), ["-D", dir, "-A", "trust", "-U", "fixture"], { stdio: "ignore" });
  port = await new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => resolve(p)); });
  });
  postgres = spawn(join(bin, "postgres"), ["-D", dir, "-p", String(port), "-h", "127.0.0.1", "-k", dir], { stdio: "ignore" });
  for (let i = 0; i < 30; i++) { try { command("SELECT 1"); break; } catch { await new Promise((r) => setTimeout(r, 50)); } }
  command(`CREATE DATABASE fixture`); database = "fixture";
  command(`CREATE TABLE organizations(id varchar primary key,name text);
CREATE TABLE brands(id varchar primary key,organization_id varchar,name text);
CREATE TABLE users(id varchar primary key,email text,role text);
CREATE TABLE plans(id varchar primary key,brand_id varchar);
CREATE TABLE user_subscriptions(id integer primary key,user_id varchar,plan_id varchar,status text);
CREATE TABLE support_tickets(id integer primary key,user_id varchar,created_at timestamp,status text,category text,sla_deadline timestamp,resolved_at timestamp,closed_at timestamp,updated_at timestamp);
CREATE TABLE migration_projects(id varchar primary key,brand_id varchar,environment text,membership_policy jsonb);
CREATE TABLE migration_sources(project_id varchar,contract_status text,identity_joinability text);
CREATE TABLE migration_controlled_documents(id varchar,project_id varchar,lifecycle_status text);
CREATE TABLE migration_sanitized_knowledge_reviews(controlled_document_id varchar,revoked_at timestamp);
CREATE TABLE migration_ingestion_jobs(id varchar primary key,project_id varchar,state text);
CREATE TABLE migration_cohorts(id varchar primary key,project_id varchar,status text);
CREATE TABLE migration_cohort_snapshots(id varchar primary key,cohort_id varchar,version integer,brand_id varchar,environment text,member_count bigint,source_watermark text);
CREATE TABLE migration_ingestion_records(id varchar primary key,project_id varchar,ingestion_job_id varchar,provenance jsonb);
CREATE TABLE migration_cohort_members(snapshot_id varchar,ingestion_record_id varchar,canonical_identity jsonb,eligibility_state text);
CREATE TABLE migration_simulation_runs(canonical_ingestion_job_id varchar);
CREATE TABLE service_fulfillment_orders(subscription_id integer,user_id varchar,brand_id varchar,environment text,status text);`);
  command(`INSERT INTO organizations VALUES('${ID.org}','Fixture organization'); INSERT INTO brands VALUES('${ID.brand}','${ID.org}','Fixture brand'),('${ID.brand2}','${ID.org}','Fixture brand two');
INSERT INTO users VALUES('u1','one@example.test','user'),('u2','two@example.test','user'),('u3','three@example.test','user');
INSERT INTO plans VALUES('p1','${ID.brand}'),('p2','${ID.brand2}'),('p3',NULL);
INSERT INTO user_subscriptions VALUES(1,'u1','p1','active'),(2,'u1','p1','grace_period'),(3,'u2','p1','active'),(4,'u3','p1','active'),(5,'u3','p2','active');
INSERT INTO support_tickets VALUES(1,'u1','2026-01-02','open','technical',NULL,NULL,NULL,'2026-01-02'),(2,'u1','2026-01-03','resolved','billing','2026-01-04','2026-01-03',NULL,'2026-01-03'),(3,'u2','2025-12-28','closed','general',NULL,NULL,'2025-12-29','2025-12-29'),(4,'u3','2026-01-03','open','network',NULL,NULL,NULL,'2026-01-03');
INSERT INTO migration_projects VALUES('${ID.project}','${ID.brand}','staging','{"supportKpiReporting":"approved"}');
INSERT INTO migration_sources VALUES('${ID.project}','existing','verified');
INSERT INTO migration_controlled_documents VALUES('doc-1','${ID.project}','approved');
INSERT INTO migration_sanitized_knowledge_reviews VALUES('doc-1',NULL);
INSERT INTO migration_ingestion_jobs VALUES('job-1','${ID.project}','completed');
INSERT INTO migration_cohorts VALUES('${ID.cohort}','${ID.project}','frozen');
INSERT INTO migration_cohort_snapshots VALUES('${ID.snapshot}','${ID.cohort}',1,'${ID.brand}','staging',2,'job-1');
INSERT INTO migration_ingestion_records VALUES('r1','${ID.project}','job-1','{}'),('r2','${ID.project}','job-1','{"synthetic":true}');
INSERT INTO migration_cohort_members VALUES('${ID.snapshot}','r1','{"verified":true,"userId":"u1","subscriptionId":1,"brandId":"${ID.brand}"}','eligible'),('${ID.snapshot}','r2','{"verified":true,"userId":"u2","subscriptionId":3,"brandId":"${ID.brand}","synthetic":true}','eligible');
INSERT INTO service_fulfillment_orders VALUES(1,'u1','${ID.brand}','staging','confirmed'),(3,'u2','${ID.brand}','staging','confirmed');`);
});
after(() => { postgres?.kill(); if (dir) rmSync(dir, { recursive: true, force: true }); });

test("executes aggregate SQL with deduplication, prior boundary, and incomplete frozen coverage", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  const brand = await getSupportKpis({ ...base, brandId: ID.brand }, executor);
  assert.equal(brand.cards.eligibleCustomers, 2, "multiple lines and multi-brand user deduplicated/excluded");
  assert.equal(brand.cards.tickets, 2); assert.equal(brand.previous.tickets, 1);
  const migration = await getSupportKpis({ ...base, projectId: ID.project, cohortId: ID.cohort, snapshotId: ID.snapshot, environment: "staging" }, executor);
  assert.equal(migration.coverage.status, "partial");
  assert.equal(migration.cards.affectedCustomerPct, null, "partial frozen coverage withholds population ratios");
  assert.equal(migration.trend.length, 7, "UTC date buckets are zero-filled");
  command(`UPDATE user_subscriptions SET status='inactive' WHERE id=1`);
  const inactiveCurrentLine = await getSupportKpis({ ...base, projectId: ID.project, snapshotId: ID.snapshot, environment: "staging" }, executor);
  assert.equal(inactiveCurrentLine.cards.eligibleCustomers, 1, "a frozen verified member remains reportable after its current line deactivates");
  command(`UPDATE user_subscriptions SET status='active' WHERE id=1`);
  command(`UPDATE migration_cohort_members
             SET canonical_identity='{"verified":true,"userId":"u1","subscriptionId":"999999999999999999999999","brandId":"${ID.brand}"}'
           WHERE snapshot_id='${ID.snapshot}' AND ingestion_record_id='r1'`);
  const overflowSafe = await getSupportKpis({ ...base, projectId: ID.project, snapshotId: ID.snapshot, environment: "staging" }, executor);
  assert.equal(overflowSafe.cards.eligibleCustomers, 0, "oversized canonical subscription IDs are rejected without a database cast failure");
  command(`UPDATE migration_cohort_members
             SET canonical_identity='{"verified":true,"userId":"u1","subscriptionId":1,"brandId":"${ID.brand}"}'
           WHERE snapshot_id='${ID.snapshot}' AND ingestion_record_id='r1'`);
  await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project, environment: "production" }, executor));
});

test("fixture enforces deny-by-default project policy and synthetic-only unavailable coverage", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  command(`UPDATE migration_projects SET membership_policy='{}' WHERE id='${ID.project}'`);
  await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project }, executor), /unavailable/);
  command(`UPDATE migration_projects SET membership_policy='{"supportKpiReporting":"approved"}' WHERE id='${ID.project}';
           DELETE FROM migration_cohort_members WHERE ingestion_record_id='r1'`);
  const onlySynthetic = await getSupportKpis({ ...base, projectId: ID.project, snapshotId: ID.snapshot, environment: "staging" }, executor);
  assert.equal(onlySynthetic.coverage.status, "unavailable");
  assert.equal(onlySynthetic.cards.affectedCustomerPct, null);
  assert.equal(onlySynthetic.cards.ticketsPer100Customers, null);
});

test("uses the complete global population, withholds scoped rates for unknown attribution, and allowlists breakdown keys", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  command(`INSERT INTO users VALUES('u4','four@example.test','user');
           INSERT INTO user_subscriptions VALUES(6,'u4','p3','active');
           INSERT INTO users VALUES('u5','five@example.test','user');
           INSERT INTO user_subscriptions VALUES(8,'u5','p1','active'),(9,'u5','p3','active');
           INSERT INTO support_tickets VALUES
             (5,'u4','2026-01-04','vendor-private-status','private@source.example',NULL,NULL,NULL,'2026-01-04'),
             (8,'u5','2026-01-04','open','general',NULL,NULL,NULL,'2026-01-04')`);
  const global = await getSupportKpis(base, executor);
  assert.equal(global.cards.eligibleCustomers, 5, "unbranded active subscriptions remain in the full global denominator");
  assert.equal(global.coverage.status, "complete");
  assert.deepEqual(global.breakdowns.category.find((row) => row.key === "other"), { key: "other", tickets: 1, customers: 1 });
  assert.deepEqual(global.breakdowns.status.find((row) => row.key === "unknown"), { key: "unknown", tickets: 1, customers: 1 });
  assert.equal(global.breakdowns.category.some((row) => row.key.includes("private")), false);
  assert.deepEqual(global.breakdowns.organization.find((row) => row.key === "Fixture organization"), { key: "Fixture organization", tickets: 3, customers: 2 });
  assert.deepEqual(global.breakdowns.brand.find((row) => row.key === "Unclassified Brand"), { key: "Unclassified Brand", tickets: 3, customers: 3 });
  const scoped = await getSupportKpis({ ...base, brandId: ID.brand }, executor);
  assert.equal(scoped.coverage.status, "partial", "unknown subscriptions make a scoped Brand denominator incomplete");
  assert.equal(scoped.cards.affectedCustomerPct, null);
  assert.deepEqual(scoped.breakdowns.brand, [{ key: "Fixture brand", tickets: 2, customers: 1 }], "a known-Brand line plus an unknown line cannot leak into scoped attribution");
  const organization = await getSupportKpis({ ...base, organizationId: ID.org }, executor);
  assert.equal(organization.cards.eligibleCustomers, 3, "multi-Brand customers remain in a single safely known organization");
  assert.deepEqual(organization.breakdowns.brand.find((row) => row.key === "Unclassified Brand"), { key: "Unclassified Brand", tickets: 1, customers: 1 });
});

test("uses completion evidence rather than updated_at and counts only window-created active tickets", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  command(`INSERT INTO support_tickets VALUES
    (6,'u1','2026-01-05','resolved','general','2026-01-06',NULL,NULL,'2026-01-06'),
    (7,'u1','2025-12-20','open','general',NULL,NULL,NULL,'2026-01-06'),
    (9,'u1','2026-01-05','resolved','general','2026-01-06','2026-01-04',NULL,'2026-01-06')`);
  const report = await getSupportKpis({ ...base, brandId: ID.brand }, executor);
  assert.equal(report.cards.resolutionEligibleTickets, 4);
  assert.equal(report.cards.resolutionDurationEligibleTickets, 1, "updated_at alone is not a completion timestamp");
  assert.equal(report.cards.avgResolutionHours, 0);
  assert.equal(report.cards.slaEligibleTickets, 1, "an SLA deadline without completion evidence is not an SLA denominator entry");
  assert.equal(report.cards.slaMetTickets, 1, "a completion before ticket creation cannot count as SLA-met");
  assert.equal(report.cards.slaMetRatePct, 100, "invalid completion evidence cannot make an SLA rate exceed 100%");
  assert.equal(report.cards.activeTickets, 1, "an active ticket created outside the selected window is excluded");
  const savedTimezone = process.env.PGTZ;
  process.env.PGTZ = "America/Los_Angeles";
  try {
    const nonUtcSession = await getSupportKpis({ ...base, brandId: ID.brand }, executor);
    assert.equal(nonUtcSession.trend[0]?.start, "2026-01-01T00:00:00.000Z", "trend buckets serialize as UTC regardless of the SQL session timezone");
  } finally {
    if (savedTimezone == null) delete process.env.PGTZ;
    else process.env.PGTZ = savedTimezone;
  }
});

test("enforces source/document and immutable watermark gates in sanitized selector enumeration", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  const scopes = await getSupportKpiScopes(executor);
  assert.deepEqual(scopes.projects.map((project) => project.id), [ID.project]);
  assert.deepEqual(scopes.snapshots.map((snapshot) => snapshot.id), [ID.snapshot]);
  assert.equal(scopes.organizations[0]?.label, "Fixture organization");
  assert.equal(scopes.brands[0]?.label, "Fixture brand");
  assert.equal(scopes.cohorts[0]?.label, "Cohort 55555555");
  assert.equal("membership_policy" in (scopes.projects[0] as object), false);
  command(`UPDATE migration_sources SET identity_joinability='unresolved' WHERE project_id='${ID.project}'`);
  assert.deepEqual((await getSupportKpiScopes(executor)).projects, []);
  await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project }, executor), /unavailable/);
  command(`UPDATE migration_sources SET identity_joinability='verified' WHERE project_id='${ID.project}';
           UPDATE migration_ingestion_jobs SET state='failed' WHERE id='job-1'`);
  assert.deepEqual((await getSupportKpiScopes(executor)).projects, []);
  await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project }, executor), /unavailable/);
  command(`UPDATE migration_ingestion_jobs SET state='completed' WHERE id='job-1';
           UPDATE migration_cohort_snapshots SET environment='production' WHERE id='${ID.snapshot}'`);
  await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project, environment: "staging" }, executor), /unavailable/);
  command(`UPDATE migration_cohort_snapshots SET environment='staging' WHERE id='${ID.snapshot}'`);
  for (const lifecycle of ["rejected", "retired"]) {
    command(`UPDATE migration_controlled_documents SET lifecycle_status='${lifecycle}' WHERE id='doc-1'`);
    assert.deepEqual((await getSupportKpiScopes(executor)).projects, [], `${lifecycle} documents cannot enumerate a migration reporting scope`);
    await assert.rejects(() => resolveSupportKpiScope({ ...base, projectId: ID.project }, executor), /unavailable/);
  }
  command(`UPDATE migration_controlled_documents SET lifecycle_status='approved' WHERE id='doc-1'`);
});

test("deduplicates overlapping frozen cohorts and explicitly rejects oversized selector collections", async () => {
  const base = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z", granularity: "day" as const };
  command(`INSERT INTO migration_cohorts VALUES('${ID.cohort2}','${ID.project}','frozen');
           INSERT INTO migration_cohort_snapshots VALUES('${ID.snapshot2}','${ID.cohort2}',1,'${ID.brand}','staging',1,'job-1');
           INSERT INTO migration_cohort_members VALUES('${ID.snapshot2}','r1','{"verified":true,"userId":"u1","subscriptionId":1,"brandId":"${ID.brand}"}','eligible')`);
  const project = await getSupportKpis({ ...base, projectId: ID.project, environment: "staging" }, executor);
  assert.equal(project.cards.eligibleCustomers, 1, "the same verified user in two frozen cohorts has one denominator entry");
  assert.equal(project.cards.tickets, 4, "overlap does not multiply ticket events");
  command(`INSERT INTO migration_cohort_snapshots(id,cohort_id,version,brand_id,environment,member_count,source_watermark)
             SELECT '80000000-0000-4000-8000-' || lpad(i::text,12,'0'),'${ID.cohort}',100+i,'${ID.brand}','staging',0,'job-1'
               FROM generate_series(1,100) AS i`);
  await assert.rejects(
    () => resolveSupportKpiScope({ ...base, projectId: ID.project, environment: "staging" }, executor),
    /snapshot selection.*exceeds the reporting bound/,
  );
  command(`INSERT INTO organizations(id,name) SELECT '90000000-0000-4000-8000-' || lpad(i::text,12,'0'),'Large fixture org ' || i FROM generate_series(1,101) AS i`);
  await assert.rejects(() => getSupportKpiScopes(executor), /exceeds the reporting bound/);
});