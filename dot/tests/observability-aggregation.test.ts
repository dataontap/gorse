import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import { buildEvidenceSnapshot, compareEvidence } from "../server/observability";

const request = (metricIds: any[]) => ({
  scope: {},
  filters: [],
  metricIds,
  window: { from: new Date("2025-01-01T00:00:00.000Z"), to: new Date("2025-01-02T00:00:00.000Z") },
});

describe("observability aggregation conservatism", { concurrency: false }, () => {
  const originalQuery = sessionPool.query;
  afterEach(() => { (sessionPool as any).query = originalQuery; });

  it("marks every requested metric partial when the global bounded scan omits rows", async () => {
    const calls: string[] = [];
    (sessionPool as any).query = async (sql: string) => {
      calls.push(sql);
      if (/WITH filtered AS MATERIALIZED/.test(sql)) {
        return { rows: [{
          metric_id: "availability", unit: "percent", units: ["percent"],
          latest_value: 99, average_value: 99, sum_value: 99, weighted_numerator: null, denominator: null,
          measurement_count: 50000, scan_capped: true, measured_at: new Date(),
          source_watermark: new Date(), completeness: 1, all_measured: true, has_demo: false,
          expected_freshness_seconds: 3600, provenance: ["test"],
        }] };
      }
      return { rows: [] };
    };
    const snapshot = await buildEvidenceSnapshot(request(["availability", "traffic_bytes"]) as any, { actorUserId: "actor" });
    assert.match(calls[0], /population AS/);
    assert.match(calls[0], /population\.total_count > 50000/);
    assert.equal(snapshot.metrics[0].availability, "partial");
    assert.ok(snapshot.metrics[0].completeness < 1);
    assert.equal(snapshot.metrics[1].availability, "partial");
    assert.equal(snapshot.metrics[1].value, null);
  });

  it("withholds values from incompatible source units instead of relabeling them", async () => {
    (sessionPool as any).query = async (sql: string) => {
      if (/WITH filtered AS MATERIALIZED/.test(sql)) {
        return { rows: [{
          metric_id: "availability", unit: "ratio", units: ["ratio"],
          latest_value: 0.99, average_value: 0.99, sum_value: 0.99, weighted_numerator: null, denominator: null,
          measurement_count: 1, scan_capped: false, measured_at: new Date(),
          source_watermark: new Date(), completeness: 1, all_measured: true, has_demo: false,
          expected_freshness_seconds: 3600, provenance: ["test"],
        }] };
      }
      return { rows: [] };
    };
    const snapshot = await buildEvidenceSnapshot(request(["availability"]) as any, { actorUserId: "actor" });
    assert.equal(snapshot.metrics[0].unit, "percent");
    assert.equal(snapshot.metrics[0].value, null);
    assert.equal(snapshot.metrics[0].availability, "partial");
  });

  it("rejects comparisons with mismatched metric arrays before creating evidence", async () => {
    await assert.rejects(
      compareEvidence(request(["availability"]) as any, request(["traffic_bytes"]) as any, "actor"),
      /same metric IDs in the same order/,
    );
  });
});