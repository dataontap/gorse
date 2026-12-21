import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import { collectWithApprovedExternalCollector } from "../server/observability-adapters-runner";
import { buildEvidenceSnapshot, persistNormalizedObservations } from "../server/observability";

describe("approved collector evidence normalization", () => {
  const originalQuery = sessionPool.query;
  const originalConnect = sessionPool.connect;
  afterEach(() => {
    (sessionPool as any).query = originalQuery;
    (sessionPool as any).connect = originalConnect;
  });
  it("emits provenance-bearing geography facts without promoting device labels", async () => {
    const now = new Date("2025-01-01T00:01:00.000Z");
    const collected = await collectWithApprovedExternalCollector(
      { id: "source-1", organizationId: "org-1", environmentScope: "production" },
      {
        config: {
          contractVersion: "observability-external-collector/v1",
          sourceId: "source-1",
          approvedContractId: "collector-contract-1",
          contractStatus: "approved",
          connectionStatus: "connected",
          collectorBaseUrl: "https://collector.example.test",
          operationPaths: { prometheusRange: "/query_range" },
        },
        authenticatedFetch: async () => new Response(JSON.stringify({
          data: { result: [{ metric: { geography: "north", deviceOs: "untrusted-os" }, values: [[1735689600, "99"]] }] },
        }), { status: 200 }),
        readPlan: {
          kind: "prometheus_range", metricId: "p95_latency_ms", unit: "milliseconds",
          sourceVersion: "v1", windowSeconds: 60, stepSeconds: 60, query: "approved_metric",
        },
      },
      now,
    );
    assert.equal(collected.quality.freshnessSeconds, 0);
    assert.equal(collected.observations.length, 1);
    const observation = collected.observations[0];
    assert.deepEqual(observation.dimensionFacts, [{
      dimension: "geography", value: "north", observedAt: new Date("2025-01-01T00:00:00.000Z"),
      provenance: "source_declared", quality: "unknown",
    }]);
    assert.equal(observation.dimensions.deviceOs, undefined);
  });

  it("carries runner geography facts through persistence into a fresh SLA-backed aggregate", async () => {
    const now = new Date();
    let request = 0;
    const collected = await collectWithApprovedExternalCollector(
      { id: "11111111-1111-4111-8111-111111111111" },
      {
        config: { contractVersion: "observability-external-collector/v1", sourceId: "11111111-1111-4111-8111-111111111111", approvedContractId: "collector-contract-1", contractStatus: "approved", connectionStatus: "connected", collectorBaseUrl: "https://collector.example.test", operationPaths: { prometheusRange: "/query_range" } },
        authenticatedFetch: async () => new Response(JSON.stringify({ data: { result: [{ metric: { geography: "north" }, values: [[now.valueOf() / 1000, String(++request === 1 ? 90 : 100)]] }] } }), { status: 200 }),
        readPlan: { kind: "prometheus_range", metricId: "availability", unit: "percent", sourceVersion: "v1", windowSeconds: 60, stepSeconds: 60, query: "approved_success", denominatorQuery: "approved_total" },
      }, now,
    );
    const writes: any[] = [];
    const client = {
      query: async (sql: string, args?: any[]) => {
        if (/SELECT organization_id/.test(sql)) return { rows: [{}] };
        if (/INSERT INTO observability_observations/.test(sql)) { writes.push(args); return { rowCount: 1, rows: [] }; }
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    (sessionPool as any).connect = async () => client;
    await persistNormalizedObservations(collected.observations);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][6], 90);
    assert.equal(writes[0][8], 100);
    assert.equal(JSON.parse(writes[0][14]).geography.value, "north");

    let aggregateSql = "";
    (sessionPool as any).query = async (sql: string) => {
      if (/WITH filtered AS MATERIALIZED/.test(sql)) {
        aggregateSql = sql;
        return { rows: [{ metric_id: "availability", unit: "percent", units: ["percent"], latest_value: 90, average_value: 90, sum_value: 90, weighted_numerator: 9000, denominator: 100, measurement_count: 1, scan_capped: false, measured_at: now, source_watermark: now, completeness: 1, all_measured: true, has_demo: false, expected_freshness_seconds: 60, provenance: ["approved"] }] };
      }
      return { rows: [] };
    };
    const evidence = await buildEvidenceSnapshot({
      scope: {}, filters: [{ dimension: "geography", operator: "eq", values: ["north"] }],
      metricIds: ["availability"], window: { from: new Date(now.valueOf() - 60_000), to: new Date(now.valueOf() + 60_000) },
    } as any, { actorUserId: "actor" });
    assert.match(aggregateSql, /dimensions/);
    assert.equal(evidence.metrics[0].value, 90);
    assert.equal(evidence.metrics[0].denominator, 100);
    assert.equal(evidence.metrics[0].availability, "available");
  });
});