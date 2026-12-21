import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectWithApprovedExternalCollector,
  parsePersistedCollectorReference,
} from "../server/observability-adapters-runner";
import { EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION } from "../server/observability-adapters-transport";

describe("approved collector runner", () => {
  it("runs an approved persisted-plan collection through the bounded adapter", async () => {
    let request = 0;
    const result = await collectWithApprovedExternalCollector(
      { id: "123e4567-e89b-12d3-a456-426614174000", organizationId: "123e4567-e89b-12d3-a456-426614174001", environmentScope: "test" },
      {
        config: {
          contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
          sourceId: "123e4567-e89b-12d3-a456-426614174000",
          approvedContractId: "collector-contract-fixture-1",
          contractStatus: "approved",
          connectionStatus: "connected",
          collectorBaseUrl: "https://collector.fixture.invalid",
          operationPaths: { prometheusRange: "/contract/prometheus-range" },
        },
        authenticatedFetch: async () => new Response(JSON.stringify({
          data: { result: [{ metric: { region: "mx" }, values: [[1_700_000_000, String(++request === 1 ? 90 : 100)]] }] },
        })),
        readPlan: {
          kind: "prometheus_range",
          sourceVersion: "fixture-v1",
          metricId: "availability",
          unit: "percent",
          windowSeconds: 3600,
          stepSeconds: 60,
          query: 'up{region="mx"}',
          denominatorQuery: 'total{region="mx"}',
        },
      },
      new Date("2026-01-01T01:00:00Z"),
    );
    assert.equal(result.observations.length, 1);
    assert.equal(result.observations[0].dimensions.geography, "mx");
    assert.equal(result.observations[0].value, 90);
    assert.equal(result.observations[0].denominator, 100);
    assert.equal(result.observations[0].provenance, "approved-external-collector:collector-contract-fixture-1");
  });

  it("accepts only an opaque secure collector reference", () => {
    assert.deepEqual(parsePersistedCollectorReference({ connectionRef: "secure-collector:fixture-1" }), {
      connectionRef: "secure-collector:fixture-1",
    });
    assert.throws(() => parsePersistedCollectorReference({ endpoint: "https://aws.example", token: "secret" }));
  });

  it("executes and exactly pairs approved CloudWatch numerator and denominator queries", async () => {
    const now = new Date("2026-01-01T01:00:00.000Z");
    let requests = 0;
    const result = await collectWithApprovedExternalCollector(
      { id: "123e4567-e89b-12d3-a456-426614174000" },
      {
        config: {
          contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
          sourceId: "123e4567-e89b-12d3-a456-426614174000",
          approvedContractId: "collector-contract-fixture-1",
          contractStatus: "approved", connectionStatus: "connected",
          collectorBaseUrl: "https://collector.fixture.invalid",
          operationPaths: { cloudWatchMetrics: "/contract/cloudwatch-metrics" },
        },
        authenticatedFetch: async () => new Response(JSON.stringify({
          metricDataResults: [{
            id: "availability_rate",
            timestamps: [now.toISOString()],
            values: [++requests === 1 ? 90 : 100],
          }],
        })),
        readPlan: {
          kind: "cloudwatch_metrics", sourceVersion: "fixture-v1", metricId: "availability",
          unit: "percent", windowSeconds: 60, metricDataQueries: [{ Id: "availability_rate" }],
          denominatorQuery: JSON.stringify([{ Id: "availability_rate" }]),
        },
      },
      now,
    );
    assert.equal(requests, 2);
    assert.equal(result.observations.length, 1);
    assert.equal(result.observations[0].value, 90);
    assert.equal(result.observations[0].denominator, 100);
  });
});