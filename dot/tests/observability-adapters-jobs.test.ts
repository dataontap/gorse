import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import {
  ExternalKafkaCollectorBridge,
  InMemoryKafkaCollectorBridgeStore,
  OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
} from "../server/observability-adapters";
import {
  registerKafkaCollectorRoute,
  SqlKafkaCollectorBridgeStore,
  type KafkaCollectorConnectionManager,
  type KafkaCollectorInboundRequest,
} from "../server/observability-adapters-jobs";

describe("durable observability collector bridge", () => {
  it("commits nonce, monotonic checkpoint, and structured events in one transaction", async () => {
    const statements: string[] = [];
    let storedPayload: string | undefined;
    const client = {
      async query(sql: string, args?: unknown[]) {
        statements.push(sql);
        if (sql.includes("INSERT INTO observability_collector_events")) storedPayload = String(args?.[7]);
        if (sql.includes("observability_collector_nonces") && sql.includes("RETURNING")) return { rows: [{ nonce: "n-1" }] };
        if (sql.includes("observability_collector_checkpoints") && sql.includes("RETURNING")) return { rows: [{ offset: "1" }] };
        return { rows: [] };
      },
      release() {},
    };
    const store = new SqlKafkaCollectorBridgeStore({
      query: async () => ({ rows: [] }),
      connect: async () => client,
    } as any);
    const bridge = new ExternalKafkaCollectorBridge(store);
    const accepted = await bridge.accept({
      contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
      sourceId: "source-1",
      collectorId: "collector-1",
      collectedAt: "2026-01-01T00:00:00.000Z",
      nonce: "nonce-fixture-0001",
      checkpoint: { topic: "network.events", partition: 0, offset: "1" },
      events: [{
        eventId: "event-1",
        occurredAt: "2026-01-01T00:00:00.000Z",
        signalFamily: "sessions",
        payload: { category: "operational_event", count: 1, dimensions: { region: "mx", caller: "private@example.test" } },
      }],
    }, {
      authenticatedSourceId: "source-1",
      approvedContractId: "telecom-contract-source-1",
      sourceEnabled: true,
    });
    assert.equal(accepted.acceptedEvents.length, 1);
    assert.equal(statements[0], "BEGIN");
    assert.ok(statements.some((sql) => sql.includes("observability_collector_events")));
    assert.equal(storedPayload?.includes("private@example.test"), false);
    assert.deepEqual(accepted.acceptedEvents[0].payload.dimensions, { region: "mx" });
    assert.equal(statements.at(-1), "COMMIT");
  });

  it("rolls back bridge state when normalized projection fails, then commits both on retry", async () => {
    type State = { nonces: Set<string>; checkpoints: Map<string, string>; events: Set<string>; normalized: Set<string> };
    let committed: State = { nonces: new Set(), checkpoints: new Map(), events: new Set(), normalized: new Set() };
    let working: State | undefined;
    const copy = (state: State): State => ({
      nonces: new Set(state.nonces), checkpoints: new Map(state.checkpoints),
      events: new Set(state.events), normalized: new Set(state.normalized),
    });
    const state = () => working ?? committed;
    const client = {
      async query(sql: string, args: any[] = []) {
        if (sql === "BEGIN") { working = copy(committed); return { rows: [] }; }
        if (sql === "COMMIT") { committed = working!; working = undefined; return { rows: [] }; }
        if (sql === "ROLLBACK") { working = undefined; return { rows: [] }; }
        if (sql.includes("SELECT 1 FROM observability_collector_nonces")) {
          return { rows: state().nonces.has(`${args[0]}:${args[1]}`) ? [{ exists: 1 }] : [] };
        }
        if (sql.includes("SELECT topic, partition, event_offset")) {
          const offset = state().checkpoints.get(`${args[0]}:${args[1]}:${args[2]}`);
          return { rows: offset ? [{ topic: args[1], partition: args[2], offset }] : [] };
        }
        if (sql.includes("INSERT INTO observability_collector_nonces")) {
          const key = `${args[0]}:${args[1]}`;
          if (state().nonces.has(key)) return { rows: [] };
          state().nonces.add(key);
          return { rows: [{ nonce: args[1] }] };
        }
        if (sql.includes("INSERT INTO observability_collector_checkpoints")) {
          const key = `${args[0]}:${args[1]}:${args[2]}`;
          const previous = state().checkpoints.get(key);
          if (previous && BigInt(args[3]) <= BigInt(previous)) return { rows: [] };
          state().checkpoints.set(key, args[3]);
          return { rows: [{ event_offset: args[3] }] };
        }
        if (sql.includes("INSERT INTO observability_collector_events")) {
          state().events.add(String(args[4]));
          return { rows: [] };
        }
        if (sql === "INSERT normalized projection") {
          state().normalized.add("event-atomic");
          return { rows: [] };
        }
        return { rows: [] };
      },
      release() {},
    };
    const store = new SqlKafkaCollectorBridgeStore({
      query: (...args: any[]) => client.query(...args),
      async connect() { return client; },
    } as any);
    const bridge = new ExternalKafkaCollectorBridge(store);
    const envelope = {
      contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
      sourceId: "source-atomic", collectorId: "collector-atomic", nonce: "atomic-projection-nonce",
      collectedAt: "2026-01-01T00:00:00.000Z",
      checkpoint: { topic: "network.events", partition: 0, offset: "1" },
      events: [{
        eventId: "event-atomic", occurredAt: "2026-01-01T00:00:00.000Z", signalFamily: "sessions" as const,
        payload: { category: "operational_event" as const, count: 1 },
      }],
    };
    const context = { authenticatedSourceId: envelope.sourceId, approvedContractId: "collector-contract-atomic", sourceEnabled: true };
    await assert.rejects(store.acceptAndProject(bridge, envelope, context, async (_accepted, transactionClient) => {
      assert.equal(transactionClient, client);
      await transactionClient.query("INSERT normalized projection");
      throw new Error("projection unavailable");
    }));
    assert.equal(committed.nonces.size, 0);
    assert.equal(committed.checkpoints.size, 0);
    assert.equal(committed.events.size, 0);
    assert.equal(committed.normalized.size, 0);

    await store.acceptAndProject(bridge, envelope, context, async (_accepted, transactionClient) => {
      assert.equal(transactionClient, client);
      await transactionClient.query("INSERT normalized projection");
    });
    assert.equal(committed.nonces.size, 1);
    assert.equal(committed.checkpoints.get("source-atomic:network.events:0"), "1");
    assert.equal(committed.events.has("event-atomic"), true);
    assert.equal(committed.normalized.has("event-atomic"), true);
  });
});

describe("source-specific Kafka collector callback authentication", { concurrency: false }, () => {
  const sourceA = "11111111-1111-4111-8111-111111111111";
  const sourceB = "22222222-2222-4222-8222-222222222222";
  const secrets = new Map([[sourceA, "source-a-only-test-credential"], [sourceB, "source-b-only-test-credential"]]);
  let server: Server;
  let baseUrl: string;

  const canonicalPath = (sourceId: string) => `/api/data-sources/${sourceId}/observability/kafka-collector`;
  const verify = (secret: string, request: KafkaCollectorInboundRequest): boolean => {
    const bodyHash = createHash("sha256").update(request.body, "utf8").digest("hex");
    const expected = createHmac("sha256", secret)
      .update(`${request.method}\n${request.path}\n${request.timestamp}\n${request.nonce}\n${bodyHash}`, "utf8")
      .digest();
    const received = Buffer.from(request.signature, "hex");
    return received.length === expected.length && timingSafeEqual(received, expected);
  };
  const manager: KafkaCollectorConnectionManager = {
    async resolveApprovedKafkaCollector(sourceId) {
      const secret = secrets.get(sourceId);
      return secret ? {
        approvedContractId: `collector-contract-${sourceId}`,
        sourceEnabled: true,
        verifyInboundRequest: (request) => verify(secret, request),
      } : null;
    },
  };

  before(async () => {
    const app = express();
    app.use(express.json());
    const bridgeStore = new InMemoryKafkaCollectorBridgeStore();
    // The endpoint fixtures submit no events, so the test-only atomic wrapper
    // has no persistence work. Production always uses SqlKafkaCollectorBridgeStore.
    const atomicBridgeStore = Object.assign(bridgeStore, {
      async acceptAndProject(bridge: ExternalKafkaCollectorBridge, envelope: any, context: any, project: any) {
        const accepted = await bridge.accept(envelope, context);
        await project(accepted, { query: async () => ({ rows: [] }) });
        return accepted;
      },
    });
    registerKafkaCollectorRoute(app, manager, atomicBridgeStore);
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  async function send(sourceId: string, signingSecret: string, nonce: string, timestamp = Date.now()): Promise<Response> {
    const path = canonicalPath(sourceId);
    const envelope = {
      contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
      sourceId,
      collectorId: "approved-collector",
      nonce,
      collectedAt: new Date().toISOString(),
      checkpoint: { topic: "network.events", partition: 0, offset: "1" },
      events: [],
    };
    const body = JSON.stringify(envelope);
    const timestampValue = String(timestamp);
    const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
    const signature = createHmac("sha256", signingSecret)
      .update(`POST\n${path}\n${timestampValue}\n${nonce}\n${bodyHash}`, "utf8").digest("hex");
    return fetch(baseUrl + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `HMAC-SHA256 ${signature}`,
        "x-timestamp": timestampValue,
        "x-nonce": nonce,
      },
      body,
    });
  }

  it("rejects a different source's credential at the actual callback endpoint", async () => {
    const rejected = await send(sourceB, secrets.get(sourceA)!, "cross-source-nonce-01");
    assert.equal(rejected.status, 401);
    const accepted = await send(sourceB, secrets.get(sourceB)!, "source-b-valid-nonce");
    assert.equal(accepted.status, 202);
  });

  it("rejects stale signed timestamps before the bridge accepts a batch", async () => {
    const response = await send(sourceA, secrets.get(sourceA)!, "stale-timestamp-001", Date.now() - 5 * 60 * 1_000 - 1);
    assert.equal(response.status, 401);
  });

  it("rejects a replayed signed nonce after the first accepted callback", async () => {
    const nonce = "replayed-signed-nonce";
    assert.equal((await send(sourceA, secrets.get(sourceA)!, nonce)).status, 202);
    assert.equal((await send(sourceA, secrets.get(sourceA)!, nonce)).status, 409);
  });
});