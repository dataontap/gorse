import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import { buildEvidenceSnapshot } from "../server/observability";

// This is intentionally opt-in: it executes the production evidence SQL
// against temporary clones only, never public data or a collector endpoint.
const enabled = process.env.OBSERVABILITY_DB_TEST === "1";

describe("evidence source freshness rollup (PostgreSQL)", {
  skip: !enabled,
  concurrency: false,
}, () => {
  let client: any;
  let originalQuery: any;
  const now = new Date();
  const sourceFresh = "11111111-1111-4111-8111-111111111111";
  const sourceStale = "22222222-2222-4222-8222-222222222222";
  const sourceUnknown = "33333333-3333-4333-8333-333333333333";

  before(async () => {
    client = await sessionPool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path = pg_temp, public");
    await client.query(`
      CREATE TEMP TABLE data_sources
        (LIKE public.data_sources INCLUDING DEFAULTS) ON COMMIT DROP;
      CREATE TEMP TABLE observability_observations
        (LIKE public.observability_observations INCLUDING DEFAULTS) ON COMMIT DROP;
      CREATE TEMP TABLE observability_evidence_snapshots
        (LIKE public.observability_evidence_snapshots INCLUDING DEFAULTS) ON COMMIT DROP;
    `);
    originalQuery = sessionPool.query;
    (sessionPool as any).query = (text: string, values?: unknown[]) => client.query(text, values);
  });

  beforeEach(async () => {
    await client.query("TRUNCATE data_sources, observability_observations, observability_evidence_snapshots");
  });

  after(async () => {
    (sessionPool as any).query = originalQuery;
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  });

  async function source(id: string, sla: number | null) {
    await client.query(
      `INSERT INTO data_sources
        (id, name, source_type, freshness_sla_seconds, restricted_source, is_enabled)
       VALUES ($1, $2, 'api_poll', $3, false, true)`,
      [id, `freshness-${id}`, sla],
    );
  }

  async function observation(sourceId: string, externalEventId: string, observedAt: Date) {
    await client.query(
      `INSERT INTO observability_observations
        (source_id, source_version, external_event_id, metric_id, value, unit,
         observed_at, ingested_at, dimensions, attribution_confidence,
         classification, completeness, provenance)
       VALUES ($1, 'v1', $2, 'p95_latency_ms', 10, 'milliseconds',
               $3, $3, '{}'::jsonb, 'unknown', 'measured', 1, 'freshness-test')`,
      [sourceId, externalEventId, observedAt],
    );
  }

  async function evidence() {
    return buildEvidenceSnapshot({
      scope: {}, filters: [], metricIds: ["p95_latency_ms"],
      window: { from: new Date(now.valueOf() - 24 * 60 * 60_000), to: new Date(now.valueOf() + 1_000) },
    }, { actorUserId: sourceFresh, allowRestrictedSources: true });
  }

  it("uses each source's latest observation rather than marking a source stale for old history", async () => {
    await source(sourceFresh, 3600);
    await observation(sourceFresh, "old-history", new Date(now.valueOf() - 12 * 60 * 60_000));
    await observation(sourceFresh, "fresh-latest", new Date(now.valueOf() - 60_000));
    assert.equal((await evidence()).metrics[0].availability, "available");
  });

  it("reports stale when another source's latest contribution is stale", async () => {
    await source(sourceFresh, 3600);
    await source(sourceStale, 3600);
    await observation(sourceFresh, "fresh", new Date(now.valueOf() - 60_000));
    await observation(sourceStale, "stale", new Date(now.valueOf() - 2 * 60 * 60_000));
    assert.equal((await evidence()).metrics[0].availability, "stale");
  });

  it("reports unknown when any contributing source lacks an explicit SLA", async () => {
    await source(sourceFresh, 3600);
    await source(sourceUnknown, null);
    await observation(sourceFresh, "fresh", new Date(now.valueOf() - 60_000));
    await observation(sourceUnknown, "unknown-sla", new Date(now.valueOf() - 60_000));
    assert.equal((await evidence()).metrics[0].availability, "unknown");
  });
});