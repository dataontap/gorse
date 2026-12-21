import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import {
  preflightSecureCollectorConnection,
  saveSecureCollectorConnection,
  type ConnectionPgClient,
  type ConnectionPgPool,
} from "../server/observability-connections";

/**
 * This is deliberately opt-in: it exercises PostgreSQL's real parameter
 * binding, INSERT target/value arity, jsonb casts, ON CONFLICT, and RETURNING
 * behavior. It never uses public tables or a mock query client.
 */
const databaseTestEnabled = process.env.OBSERVABILITY_DB_TEST === "1";

describe("secure collector connection persistence (PostgreSQL)", {
  skip: !databaseTestEnabled,
  concurrency: false,
}, () => {
  const sourceId = "11111111-1111-4111-8111-111111111111";
  const ownerId = "22222222-2222-4222-8222-222222222222";
  const actor = { userId: ownerId, role: "owner" as const, trusted: true as const };
  // A test-only input to prove it is encrypted before persistence. It is never
  // logged, returned by a route, or read from an environment secret.
  const submittedCredential = "persistence-regression-fixture-credential";
  let client: any;
  let pool: ConnectionPgPool;
  let savepoint = 0;
  const savepoints: string[] = [];

  before(async () => {
    client = await sessionPool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path = pg_temp, public");
    await client.query(`
      CREATE TEMP TABLE data_sources (
        id varchar PRIMARY KEY,
        organization_id varchar NOT NULL,
        brand_id varchar NOT NULL,
        environment_scope text NOT NULL,
        collection_method text,
        auth_config jsonb,
        connection_status text,
        contract_status text,
        is_enabled boolean NOT NULL DEFAULT true,
        sanitized_error text,
        updated_at timestamptz NOT NULL DEFAULT now()
      ) ON COMMIT DROP;
      CREATE TEMP TABLE observability_collector_connections (
        id varchar PRIMARY KEY,
        source_id varchar NOT NULL UNIQUE,
        connection_ref text NOT NULL UNIQUE,
        organization_id varchar NOT NULL,
        brand_id varchar NOT NULL,
        environment_scope text NOT NULL,
        collector_base_url text NOT NULL,
        encrypted_bearer_credential text NOT NULL,
        approved_contract_id text NOT NULL,
        collector_kind text NOT NULL,
        operation_paths jsonb NOT NULL,
        read_plan jsonb NOT NULL,
        analytical_plan jsonb NOT NULL DEFAULT '{}'::jsonb,
        reachability_mode text NOT NULL,
        gateway_evidence_id text,
        gateway_attestation text,
        config_revision varchar NOT NULL,
        connection_status text NOT NULL,
        contract_status text NOT NULL,
        preflight_result text NOT NULL,
        verified_at timestamptz,
        verified_by_user_id varchar,
        created_by_user_id varchar NOT NULL,
        updated_by_user_id varchar NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      ) ON COMMIT DROP;
      CREATE TEMP TABLE observability_collector_connection_audits (
        id varchar PRIMARY KEY,
        connection_id varchar NOT NULL,
        source_id varchar NOT NULL,
        actor_user_id varchar NOT NULL,
        event_type text NOT NULL,
        result text NOT NULL,
        config_revision varchar NOT NULL,
        verified_at timestamptz,
        details jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      ) ON COMMIT DROP;
    `);
    await client.query(
      `INSERT INTO data_sources
        (id, organization_id, brand_id, environment_scope, collection_method, connection_status, contract_status)
       VALUES ($1,$2,$3,'production','poll','blocked','blocked')`,
      [sourceId, "org-persistence-test", "brand-persistence-test"],
    );

    // The production code owns BEGIN/COMMIT. Map those nested boundaries to
    // savepoints while keeping one pinned, rollback-only real PostgreSQL
    // transaction and temporary-table search path for the entire regression.
    const sandboxClient: ConnectionPgClient = {
      async query(text: string, values?: readonly unknown[]) {
        const command = text.trim().toUpperCase();
        if (command === "BEGIN") {
          const name = `collector_test_${++savepoint}`;
          savepoints.push(name);
          return client.query(`SAVEPOINT ${name}`);
        }
        if (command === "COMMIT") {
          const name = savepoints.pop();
          if (!name) throw new Error("unexpected test transaction commit");
          return client.query(`RELEASE SAVEPOINT ${name}`);
        }
        if (command === "ROLLBACK") {
          const name = savepoints.pop();
          if (!name) return client.query("ROLLBACK");
          await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          return client.query(`RELEASE SAVEPOINT ${name}`);
        }
        return client.query(text, values);
      },
      release() {},
    };
    pool = {
      query: (text, values) => client.query(text, values),
      async connect() { return sandboxClient; },
    };
  });

  after(async () => {
    if (client) {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("saves, preflights, and audits encrypted source-bound settings without public-table writes", async () => {
    const saved = await saveSecureCollectorConnection({
      sourceId,
      collectorBaseUrl: "https://collector.persistence.test/",
      bearerCredential: submittedCredential,
      approvedContractId: "collector-contract-persistence-test",
      collectorKind: "metrics",
      operationPaths: { prometheusRange: "/contract/prometheus-range" },
      readPlan: {
        kind: "prometheus_range", sourceVersion: "persistence-test", metricId: "availability",
        unit: "percent", windowSeconds: 60, stepSeconds: 60, query: "up", denominatorQuery: "total",
      },
      reachability: { mode: "public" },
    }, actor, { pool });

    assert.equal(saved.connectionStatus, "blocked");
    assert.equal(saved.contractStatus, "blocked");
    const before = (await client.query(
      `SELECT config_revision, created_by_user_id, updated_by_user_id,
              encrypted_bearer_credential, auth.auth_config::text AS auth_config
         FROM observability_collector_connections connection
         JOIN data_sources auth ON auth.id = connection.source_id
        WHERE connection.source_id = $1`,
      [sourceId],
    )).rows[0];
    assert.match(before.config_revision, /^[0-9a-f-]{36}$/i);
    assert.equal(before.created_by_user_id, ownerId);
    assert.equal(before.updated_by_user_id, ownerId);
    assert.notEqual(before.encrypted_bearer_credential, submittedCredential);
    assert.equal(before.encrypted_bearer_credential.includes(submittedCredential), false);
    assert.equal(before.auth_config.includes(submittedCredential), false);

    const preflight = await preflightSecureCollectorConnection(sourceId, actor, {
      pool,
      dnsResolver: async () => [{ address: "198.51.100.70" }],
      fetch: async (_url, init) => {
        const request = JSON.parse(String(init.body));
        const { operation: _operation, ...attestation } = request;
        return new Response(JSON.stringify({ ...attestation, result: "approved" }), { status: 200 });
      },
    });
    assert.equal(preflight.connectionStatus, "connected");
    assert.equal(preflight.contractStatus, "approved");
    assert.equal(preflight.preflightResult, "passed");

    const afterPreflight = (await client.query(
      `SELECT config_revision, created_by_user_id, updated_by_user_id, verified_by_user_id,
              connection_status, contract_status, preflight_result, encrypted_bearer_credential
         FROM observability_collector_connections WHERE source_id = $1`,
      [sourceId],
    )).rows[0];
    assert.equal(afterPreflight.config_revision, before.config_revision);
    assert.equal(afterPreflight.created_by_user_id, ownerId);
    assert.equal(afterPreflight.updated_by_user_id, ownerId);
    assert.equal(afterPreflight.verified_by_user_id, ownerId);
    assert.deepEqual(
      [afterPreflight.connection_status, afterPreflight.contract_status, afterPreflight.preflight_result],
      ["connected", "approved", "passed"],
    );
    assert.equal(afterPreflight.encrypted_bearer_credential.includes(submittedCredential), false);

    const audits = (await client.query(
      `SELECT event_type, result, actor_user_id, config_revision, details::text AS details
         FROM observability_collector_connection_audits WHERE source_id = $1 ORDER BY created_at, event_type`,
      [sourceId],
    )).rows;
    assert.deepEqual(audits.map((audit: any) => audit.event_type).sort(), ["configured", "preflight"]);
    for (const audit of audits) {
      assert.equal(audit.actor_user_id, ownerId);
      assert.equal(audit.config_revision, before.config_revision);
      assert.equal(audit.details.includes(submittedCredential), false);
    }
  });
});