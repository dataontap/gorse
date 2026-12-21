import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ApprovedExternalCollectorTransport,
  EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
  validateApprovedExternalCollectorConfig,
} from "../server/observability-adapters-transport";
import { PrometheusReadAdapter } from "../server/observability-adapters";

const config = {
  contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
  sourceId: "source-1",
  approvedContractId: "collector-contract-network-1",
  contractStatus: "approved" as const,
  connectionStatus: "connected" as const,
  collectorBaseUrl: "https://collector.fixture.invalid/base/",
  operationPaths: { prometheusRange: "/contract/prometheus-range", cloudWatchMetrics: "/contract/cloudwatch-metrics" },
};

describe("approved external collector transport", () => {
  it("uses only approved fixed paths and lets standard adapters retain bounds", async () => {
    const seen: { url: URL; body: unknown }[] = [];
    const transport = new ApprovedExternalCollectorTransport(config, async (input, init) => {
      seen.push({ url: new URL(input), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ data: { result: [] } }));
    });
    const prometheus = new PrometheusReadAdapter(config.collectorBaseUrl, transport.prometheusFetch(), {
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
    });
    await prometheus.queryRange({
      query: 'up{region="mx"}',
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-01T01:00:00Z"),
      stepSeconds: 60,
    });
    assert.equal(seen[0].url.pathname, "/contract/prometheus-range");
    assert.deepEqual(seen[0].body, {
      contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
      operation: "prometheusRange",
      payload: { query: 'up{region="mx"}', start: "2026-01-01T00:00:00.000Z", end: "2026-01-01T01:00:00.000Z", step: "60" },
    });
  });

  it("refuses unapproved operations, insecure URLs, and arbitrary operation paths", async () => {
    const transport = new ApprovedExternalCollectorTransport(config, async () => new Response("{}"));
    await assert.rejects(transport.request("lokiRange", {}), /not approved/);
    assert.throws(() => validateApprovedExternalCollectorConfig({ ...config, collectorBaseUrl: "http://collector.fixture.invalid" }));
    assert.throws(() => validateApprovedExternalCollectorConfig({
      ...config,
      operationPaths: { prometheusRange: "https://unapproved.invalid/read" },
    }));
  });
});