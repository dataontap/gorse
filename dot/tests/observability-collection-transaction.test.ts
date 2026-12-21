import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import {
  registerApprovedCollectionRunner,
  runApprovedCollection,
  unregisterApprovedCollectionRunner,
  type ObservabilityPersistenceClient,
} from "../server/observability";

// Opt-in integration regression: it uses a temporary clone, keeps the entire
// test rollback-only, and maps production BEGIN/COMMIT to savepoints.
const enabled = process.env.OBSERVABILITY_DB_TEST === "1";
describe("ordinary collection transaction (PostgreSQL)", { skip: !enabled, concurrency: false }, () => {
  const sourceId = "11111111-1111-4111-8111-111111111111";
  let client: any;
  let originalQuery: any;
  let originalConnect: any;
  let failMetadata = false;
  let savepoint = 0;
  const savepoints: string[] = [];

  before(async () => {
    client = await sessionPool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path = pg_temp, public");
    await client.query(`
      CREATE TEMP TABLE data_sources (
        id varchar PRIMARY KEY, name text, description text, source_type text,
        organization_id varchar, brand_id varchar, provider text, source_purpose text,
        environment_scope text, owner_user_id varchar, collection_method text,
        upstream_feed_id text, upstream_signal_id text, signal_families jsonb,
        connection_status text, contract_status text, freshness_seconds integer,
        freshness_sla_seconds integer, completeness numeric, lag_seconds integer,
        last_successful_collection_at timestamptz, sanitized_error text, is_enabled boolean,
        status text, success_count integer NOT NULL DEFAULT 0, error_count integer NOT NULL DEFAULT 0,
        last_error text, last_sync_at timestamptz,
        updated_at timestamptz
      ) ON COMMIT DROP;
      CREATE TEMP TABLE observability_observations (
        source_id varchar, source_version text, external_event_id text,
        protected_subject_reference text, upstream_feed_id text, metric_id text,
        value numeric, unit text, denominator numeric, observed_at timestamptz,
        ingested_at timestamptz, organization_id varchar, brand_id varchar,
        environment text, dimensions jsonb, attribution_confidence text,
        classification text, completeness numeric, provenance text,
        UNIQUE (source_id, source_version, external_event_id)
      ) ON COMMIT DROP;
      INSERT INTO data_sources
        (id, name, source_type, connection_status, contract_status, is_enabled, status)
      VALUES ('11111111-1111-4111-8111-111111111111', 'test', 'api_poll', 'connected', 'approved', true, 'active');
    `);
    originalQuery = sessionPool.query;
    originalConnect = sessionPool.connect;
    const sandbox: ObservabilityPersistenceClient = {
      async query(text: string, values?: readonly unknown[]) {
        const command = text.trim().toUpperCase();
        if (command === "BEGIN") {
          const name = `ordinary_collection_${++savepoint}`; savepoints.push(name);
          return client.query(`SAVEPOINT ${name}`);
        }
        if (command === "COMMIT") return client.query(`RELEASE SAVEPOINT ${savepoints.pop()}`);
        if (command === "ROLLBACK") {
          const name = savepoints.pop();
          if (!name) return client.query("ROLLBACK");
          await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          return client.query(`RELEASE SAVEPOINT ${name}`);
        }
        if (failMetadata && /UPDATE data_sources\s+SET last_successful_collection_at/.test(text)) {
          throw new Error("forced metadata failure");
        }
        return client.query(text, values);
      },
      release() {},
    };
    (sessionPool as any).query = (text: string, values?: unknown[]) => client.query(text, values);
    (sessionPool as any).connect = async () => sandbox;
    registerApprovedCollectionRunner(sourceId, {
      collect: async () => ({
        observations: [{
          sourceId, sourceVersion: "v1", externalEventId: "event-1", metricId: "p95_latency_ms",
          value: 10, unit: "milliseconds", observedAt: new Date(), scope: {},
          dimensions: {}, classification: "measured", completeness: 1, provenance: "test",
        }],
        quality: { freshnessSeconds: 0, completeness: 1 },
      }),
    });
  });
  after(async () => {
    unregisterApprovedCollectionRunner(sourceId);
    (sessionPool as any).query = originalQuery;
    (sessionPool as any).connect = originalConnect;
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  });

  it("rolls observations back with metadata and increments success exactly once", async () => {
    failMetadata = true;
    await assert.rejects(runApprovedCollection(sourceId), /forced metadata failure/);
    assert.equal(Number((await client.query("SELECT count(*) AS count FROM observability_observations")).rows[0].count), 0);
    assert.equal(Number((await client.query("SELECT success_count FROM data_sources WHERE id = $1", [sourceId])).rows[0].success_count), 0);

    await client.query("UPDATE data_sources SET connection_status = 'connected' WHERE id = $1", [sourceId]);
    failMetadata = false;
    await runApprovedCollection(sourceId);
    // The event is replay-protected, while a successfully completed collection
    // invocation is still counted exactly once per invocation.
    await runApprovedCollection(sourceId);
    assert.equal(Number((await client.query("SELECT count(*) AS count FROM observability_observations")).rows[0].count), 1);
    assert.equal(Number((await client.query("SELECT success_count FROM data_sources WHERE id = $1", [sourceId])).rows[0].success_count), 2);
  });
});