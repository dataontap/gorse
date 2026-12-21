import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { sessionPool } from "../shared/db";
import { buildEvidenceSnapshot } from "../server/observability";
import { observabilityRouter } from "../server/routes-observability";

const evidenceRequest = {
  scope: {}, filters: [], metricIds: ["p95_latency_ms"],
  window: { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) },
} as any;

describe("restricted-source evidence snapshots", { concurrency: false }, () => {
  const originalQuery = sessionPool.query;
  afterEach(() => { (sessionPool as any).query = originalQuery; });

  it("derives restricted context from contributing sources even for an Owner request", async () => {
    let aggregateSql = "";
    (sessionPool as any).query = async (sql: string) => {
      if (/WITH filtered AS MATERIALIZED/.test(sql)) {
        aggregateSql = sql;
        return { rows: [{
          metric_id: "p95_latency_ms", unit: "milliseconds", units: ["milliseconds"],
          latest_value: 10, average_value: 10, sum_value: 10, weighted_numerator: null, denominator: null,
          measurement_count: 1, scan_capped: false, measured_at: new Date(), source_watermark: new Date(),
          completeness: 1, all_measured: true, has_demo: false, provenance: ["approved"],
          has_restricted_source: true, has_unknown_sla: false, has_stale_source: false,
        }] };
      }
      return { rows: [] };
    };
    const snapshot = await buildEvidenceSnapshot(evidenceRequest, {
      actorUserId: "owner", allowRestrictedSources: true,
    });
    assert.match(aggregateSql, /has_restricted_source/);
    assert.equal(snapshot.restrictedConsumerContext, true);
  });

  it("does not let one fresh SLA source mask an unknown or stale contributor", async () => {
    for (const [unknown, stale, expected] of [[true, false, "unknown"], [false, true, "stale"]] as const) {
      (sessionPool as any).query = async (sql: string) => {
        if (/WITH filtered AS MATERIALIZED/.test(sql)) return { rows: [{
          metric_id: "p95_latency_ms", unit: "milliseconds", units: ["milliseconds"],
          latest_value: 10, average_value: 10, sum_value: 10, weighted_numerator: null, denominator: null,
          measurement_count: 2, scan_capped: false, measured_at: new Date(), source_watermark: new Date(),
          completeness: 1, all_measured: true, has_demo: false, provenance: ["approved"],
          has_restricted_source: false, has_unknown_sla: unknown, has_stale_source: stale,
        }] };
        return { rows: [] };
      };
      const snapshot = await buildEvidenceSnapshot(evidenceRequest, { actorUserId: "owner", allowRestrictedSources: true });
      assert.equal(snapshot.metrics[0].availability, expected);
    }
  });

  it("blocks an admin from a real Owner-created restricted snapshot and baseline", async () => {
    const org = "11111111-1111-4111-8111-111111111111";
    let persisted: any;
    (sessionPool as any).query = async (sql: string, args: any[] = []) => {
      if (/WITH filtered AS MATERIALIZED/.test(sql)) return { rows: [{
        metric_id: "p95_latency_ms", unit: "milliseconds", units: ["milliseconds"],
        latest_value: 10, average_value: 10, sum_value: 10, weighted_numerator: null, denominator: null,
        measurement_count: 1, scan_capped: false, measured_at: new Date(), source_watermark: new Date(),
        completeness: 1, all_measured: true, has_demo: false, provenance: ["approved"],
        has_restricted_source: true, has_unknown_sla: false, has_stale_source: false,
      }] };
      if (/INSERT INTO observability_evidence_snapshots/.test(sql)) { persisted = JSON.parse(args[4]); return { rows: [] }; }
      if (/SELECT payload FROM observability_evidence_snapshots/.test(sql)) return { rows: [{ payload: persisted }] };
      return { rows: [] };
    };
    const snapshot = await buildEvidenceSnapshot({ ...evidenceRequest, scope: { organizationId: org } }, {
      actorUserId: "owner", allowRestrictedSources: true,
    });
    assert.equal(snapshot.restrictedConsumerContext, true);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).session = {};
      (req as any).user = { id: org, role: "admin", organizationId: org };
      (req as any).isAuthenticated = () => true;
      next();
    });
    app.use("/obs", observabilityRouter);
    const server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as any).port}/obs`;
      assert.equal((await fetch(`${base}/evidence/${snapshot.evidenceId}`)).status, 403);
      assert.equal((await fetch(`${base}/evidence`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...evidenceRequest, scope: { organizationId: org }, baselineEvidenceId: snapshot.evidenceId }),
      })).status, 403);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});