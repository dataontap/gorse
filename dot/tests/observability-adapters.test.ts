import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AthenaReadAdapter,
  assessSourceFreshness,
  CloudWatchReadAdapter,
  CloudWatchLogsReadAdapter,
  ExternalKafkaCollectorBridge,
  estimateSyntheticLoad,
  InMemoryKafkaCollectorBridgeStore,
  LokiReadAdapter,
  ObservabilityAdapterError,
  PrometheusReadAdapter,
  redactObservabilityText,
  safeObservabilityDimensions,
  S3AnalyticalSnapshotAdapter,
  TELECOM_SYNTHETIC_FIXTURES,
  validateTelecomObservation,
  validateTelecomReadOnlyContract,
} from "../server/observability-adapters";

const noRetry = { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 };

describe("observability read-only adapters", () => {
  it("quantifies a bounded one-minute synthetic load and recovery plan", () => {
    const estimate = estimateSyntheticLoad(1);
    assert.deepEqual(estimate, {
      durationMinutes: 1,
      maxReadRequestUnits: 180,
      maxRecoveryRequestUnits: 360,
      maxPrometheusSamples: 330_000,
      maxLokiRecords: 150_000,
      maxCloudWatchPoints: 300_000,
      maxCloudWatchLogRecords: 150_000,
      maxS3ManifestEntries: 30_000,
      maxAthenaRows: 15_000,
      maxKafkaEvents: 60_000,
    });
    assert.throws(() => estimateSyntheticLoad(1.5));
  });

  it("bounds and de-identifies Prometheus reads", async () => {
    const adapter = new PrometheusReadAdapter(
      "https://prometheus.fixture.invalid",
      async () => new Response(JSON.stringify({
        data: { result: [{ metric: { __name__: "attach_total", region: "mx", subscriber_id: "not-exported" }, values: [[1_700_000_000, "4"]] }] },
      })),
      { retryPolicy: noRetry },
    );
    const points = await adapter.queryRange({
      query: 'attach_total{region="mx"}',
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-01T01:00:00Z"),
      stepSeconds: 60,
    });
    assert.deepEqual(points.points[0].dimensions, { region: "mx" });
    await assert.rejects(
      adapter.queryRange({ query: 'attach_total{subscriber_id="x"}', start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-01T01:00:00Z"), stepSeconds: 60 }),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "UNSAFE_QUERY",
    );
  });

  it("retries transient failures, rate limits requests, and surfaces malformed data", async () => {
    let calls = 0;
    const adapter = new PrometheusReadAdapter(
      "https://prometheus.fixture.invalid",
      async () => {
        calls++;
        if (calls === 1) return new Response("temporary", { status: 503 });
        return new Response(JSON.stringify({ data: { result: [] } }));
      },
      { retryPolicy: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0 }, sleep: async () => undefined, requestsPerMinute: 2, now: () => 0 },
    );
    const input = { query: "up", start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-01T01:00:00Z"), stepSeconds: 60 };
    await adapter.queryRange(input);
    assert.equal(calls, 2);
    await assert.rejects(
      adapter.queryRange(input),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "RATE_LIMITED",
    );
    const malformed = new PrometheusReadAdapter(
      "https://prometheus.fixture.invalid",
      async () => new Response(JSON.stringify({ data: { result: [{ metric: {}, values: [["not-a-time", "x"]] }] } })),
      { retryPolicy: noRetry },
    );
    await assert.rejects(
      malformed.queryRange(input),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "INVALID_DATA",
    );
  });

  it("executes a synthetic bounded read load and recovers without exceeding its request budget", async () => {
    const samples = Array.from({ length: 100 }, (_, index) => [1_700_000_000 + index, "1"]);
    let calls = 0;
    let recoverySleeps = 0;
    const adapter = new PrometheusReadAdapter(
      "https://prometheus.fixture.invalid",
      async () => {
        calls++;
        if (calls === 1) return new Response("temporary", { status: 503 });
        return new Response(JSON.stringify({ data: { result: [{ metric: { region: "mx" }, values: samples }] } }));
      },
      {
        retryPolicy: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 },
        sleep: async () => { recoverySleeps++; },
        requestsPerMinute: 30,
        now: () => 0,
      },
    );
    const input = {
      query: 'up{region="mx"}',
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-01T01:00:00Z"),
      stepSeconds: 60,
    };
    const accepted = await Promise.all(Array.from({ length: 29 }, () => adapter.queryRange(input)));
    assert.equal(accepted.reduce((total, result) => total + result.points.length, 0), 2_900);
    assert.equal(calls, 30, "one recovered 503 plus 29 bounded logical reads consumes 30 request units");
    assert.equal(recoverySleeps, 1);
    await assert.rejects(
      adapter.queryRange(input),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "RATE_LIMITED",
    );
  });

  it("marks absent and overdue sources explicitly rather than healthy", () => {
    assert.equal(assessSourceFreshness(undefined, 60_000, 1_000_000), "unknown");
    assert.equal(assessSourceFreshness(new Date(0), 60_000, 1_000_000), "stale");
    assert.equal(assessSourceFreshness(new Date(990_000), 60_000, 1_000_000), "fresh");
  });

  it("redacts Loki records and rejects malformed output", async () => {
    const adapter = new LokiReadAdapter(
      "https://loki.fixture.invalid",
      async () => new Response(JSON.stringify({
        data: { result: [{ stream: { service: "pcrf", imsi: "hidden" }, values: [["1700000000000000000", "msisdn=15551234567 policy timeout"]] }] },
      })),
      { retryPolicy: noRetry },
    );
    const entries = await adapter.queryRange({ query: '{app="pcrf"}', start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-01T01:00:00Z") });
    assert.deepEqual(entries[0].labels, { service: "pcrf" });
    assert.deepEqual(entries[0], {
      observedAt: "2023-11-14T22:13:20.000Z",
      labels: { service: "pcrf" },
      eventCategory: "redacted_log",
      eventCount: 1,
    });
  });

  it("uses bounded CloudWatch pagination and detects token replay", async () => {
    let call = 0;
    const adapter = new CloudWatchReadAdapter({
      async getMetricData() {
        call++;
        return {
          metricDataResults: [{ id: "availability", timestamps: [new Date("2026-01-01T00:00:00Z")], values: [99] }],
          nextToken: "repeated",
        };
      },
    }, { retryPolicy: noRetry });
    await assert.rejects(
      adapter.getMetricData({ metricDataQueries: [{}], startTime: new Date("2026-01-01T00:00:00Z"), endTime: new Date("2026-01-01T01:00:00Z") }, 3),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "REPLAY_REJECTED",
    );
    assert.equal(call, 2);
  });

  it("redacts CloudWatch log events", async () => {
    const adapter = new CloudWatchLogsReadAdapter({
      async filterLogEvents() {
        return { events: [{ timestamp: 1_700_000_000_000, message: "imsi=123456789012345 failure" }] };
      },
    }, { retryPolicy: noRetry });
    const events = await adapter.filterLogEvents({
      logGroupName: "/approved/network",
      startTime: new Date("2026-01-01T00:00:00Z"),
      endTime: new Date("2026-01-01T01:00:00Z"),
    });
    assert.deepEqual(events[0], {
      observedAt: "2023-11-14T22:13:20.000Z",
      labels: { service: "cloudwatch" },
      eventCategory: "redacted_log",
      eventCount: 1,
    });
  });

  it("keeps Athena asynchronous, paged, and read-only", async () => {
    const adapter = new AthenaReadAdapter({
      async startQueryExecution() { return { queryExecutionId: "job-1" }; },
      async getQueryExecution() { return { queryExecutionId: "job-1", state: "SUCCEEDED" }; },
      async getQueryResults() { return { rows: [["region", "mx"]], nextToken: undefined }; },
    }, { retryPolicy: noRetry });
    const job = await adapter.submitReadOnlyQuery("SELECT region FROM network_snapshot LIMIT 10", "approved-workgroup");
    assert.equal(job.status, "submitted");
    assert.deepEqual((await adapter.getResultPage("job-1")).rows, [["region", "mx"]]);
    await assert.rejects(adapter.submitReadOnlyQuery("DELETE FROM network_snapshot", "approved-workgroup"));
  });

  it("lists only a bounded S3 analytical snapshot manifest", async () => {
    const adapter = new S3AnalyticalSnapshotAdapter({
      async listSnapshots() {
        return {
          snapshots: [{ objectRef: "approved/network/date=2026-01-01/manifest.json", observedAt: "2026-01-01T00:00:00Z", sizeBytes: 100 }],
        };
      },
    }, { retryPolicy: noRetry });
    assert.equal((await adapter.listSnapshotManifest("approved/network/")).length, 1);
    await assert.rejects(adapter.listSnapshotManifest("../raw-archive/"));
  });

  it("validates collector identity, deduplicates batches, and rejects checkpoint replay", async () => {
    const bridge = new ExternalKafkaCollectorBridge(new InMemoryKafkaCollectorBridgeStore());
    const envelope = {
      contractVersion: "observability-adapters/v1" as const,
      sourceId: "source-1",
      collectorId: "collector-1",
      nonce: "12345678-1234-1234-1234-123456789012",
      collectedAt: "2026-01-01T00:00:00Z",
      checkpoint: { topic: "network.events", partition: 0, offset: "11" },
      events: [
        { eventId: "evt-2", occurredAt: "2026-01-01T00:02:00Z", signalFamily: "routing" as const, payload: { category: "operational_event" as const } },
        { eventId: "evt-2", occurredAt: "2026-01-01T00:01:00Z", signalFamily: "routing" as const, payload: { category: "operational_event" as const } },
        { eventId: "evt-1", occurredAt: "2026-01-01T00:01:00Z", signalFamily: "routing" as const, payload: { category: "operational_event" as const } },
      ],
    };
    const context = { authenticatedSourceId: "source-1", approvedContractId: "contract-1", sourceEnabled: true };
    const accepted = await bridge.accept(envelope, context);
    assert.deepEqual(accepted.duplicateEventIds, ["evt-2"]);
    assert.deepEqual(accepted.outOfOrderEventIds, ["evt-1"]);
    await assert.rejects(
      bridge.accept({ ...envelope, nonce: "12345678-1234-1234-1234-123456789013" }, context),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "REPLAY_REJECTED",
    );
  });

  it("drops unknown labels and never exposes unkeyed raw log, token, email, or phone text", async () => {
    assert.deepEqual(safeObservabilityDimensions({
      region: "mx",
      caller: "person@example.test",
      subscriber_id: "123",
    }), { region: "mx" });
    assert.throws(() => safeObservabilityDimensions({ service: "person@example.test" }));
    assert.equal(redactObservabilityText("person@example.test +15551234567 Bearer abc.def.ghi"), "[REDACTED RAW OBSERVABILITY CONTENT]");
    const adapter = new LokiReadAdapter(
      "https://loki.fixture.invalid",
      async () => new Response(JSON.stringify({
        data: { result: [{ stream: { service: "pcrf", caller: "unknown" }, values: [["1700000000000000000", "person@example.test +15551234567 Bearer abc.def.ghi"]] }] },
      })),
      { retryPolicy: noRetry },
    );
    const output = await adapter.queryRange({ query: '{service="pcrf"}', start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-01T01:00:00Z") });
    assert.doesNotMatch(JSON.stringify(output), /example\.test|15551234567|abc\.def\.ghi|caller/);
  });

  it("rejects nested or arbitrary collector payload fields", async () => {
    const bridge = new ExternalKafkaCollectorBridge(new InMemoryKafkaCollectorBridgeStore());
    await assert.rejects(
      bridge.accept({
        contractVersion: "observability-adapters/v1",
        sourceId: "source-1",
        collectorId: "collector-1",
        nonce: "12345678-1234-1234-1234-123456789014",
        collectedAt: "2026-01-01T00:00:00Z",
        checkpoint: { topic: "network.events", partition: 0, offset: "12" },
        events: [{
          eventId: "evt-raw",
          occurredAt: "2026-01-01T00:01:00Z",
          signalFamily: "routing",
          payload: { category: "operational_event", nested: { caller: "person@example.test" } } as never,
        }],
      }, { authenticatedSourceId: "source-1", approvedContractId: "contract-1", sourceEnabled: true }),
      (error: unknown) => error instanceof ObservabilityAdapterError && error.code === "UNSAFE_QUERY",
    );
  });

  it("requires vendor evidence before accepting telecom synthetic fixtures", () => {
    const approved = validateTelecomReadOnlyContract({
      schemaVersion: "telecom-observation/v1",
      provider: "pcrf",
      contractId: "telecom-contract-fixture-pcrf",
      status: "approved",
      collectionMethod: "read_only_export",
      signalFamilies: ["policy"],
      vendorEvidenceRef: "vendor-change:fixture-only",
    });
    assert.equal(validateTelecomObservation(TELECOM_SYNTHETIC_FIXTURES[0], approved).metric, "policy_authorization_success_ratio");
    assert.throws(() => validateTelecomReadOnlyContract({
      ...approved,
      vendorEvidenceRef: undefined,
    }));
  });
});