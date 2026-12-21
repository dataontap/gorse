import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  captureSubscriberSnapshot,
  diffSnapshots,
} from "../server/investigations-snapshot";
import {
  setSubscriberTelemetrySource,
  type SubscriberTelemetrySource,
  type SnapshotUser,
} from "../server/wnoc-telemetry-source";
import type { NetworkSession } from "../shared/schema";

// Investigation snapshots must reflect real upstream telemetry, not
// wall-clock noise from the demo generator. The canonical telemetry source
// is `server/wnoc-telemetry-source.ts`, which in production reads persisted
// `network_sessions` rows (written by the /api/data-sources/:id/ingest path
// via storage.createNetworkSession). Both the live WNOC subscriber endpoints
// and the snapshot service consume this source, so they always see the same
// data. These tests substitute an in-memory implementation of the same
// `SubscriberTelemetrySource` interface used in production.

const SUBSCRIBER_ID = "test-subscriber-snapshot-206";

interface InMemoryStore {
  sessions: NetworkSession[];
  user: SnapshotUser | undefined;
}

function makeSession(overrides: Partial<NetworkSession>): NetworkSession {
  const now = new Date();
  return {
    id: overrides.id ?? `sess-${Math.random().toString(36).slice(2, 10)}`,
    organizationId: null,
    brandId: null,
    userId: SUBSCRIBER_ID,
    dataSourceId: null,
    sessionId: overrides.sessionId ?? "test-ingest-session",
    networkType: overrides.networkType ?? "5G",
    networkOperator: overrides.networkOperator ?? "OXIO Mobile",
    startTime: overrides.startTime ?? now,
    endTime: overrides.endTime ?? null,
    duration: overrides.duration ?? 60,
    dataUsed: overrides.dataUsed ?? "12.5",
    averageSpeed: overrides.averageSpeed ?? "100.0",
    peakSpeed: overrides.peakSpeed ?? "200.0",
    averageLatency: overrides.averageLatency ?? "20.0",
    packetLoss: overrides.packetLoss ?? "0.1",
    signalStrength: overrides.signalStrength ?? -80,
    isAvailable: overrides.isAvailable ?? true,
    disconnectionCount: overrides.disconnectionCount ?? 0,
    location: overrides.location ?? "cell-001",
    createdAt: overrides.createdAt ?? now,
  };
}

function defaultUser(): SnapshotUser {
  return {
    id: SUBSCRIBER_ID,
    email: "subscriber@example.com",
    name: "Test Subscriber",
    role: "user",
    enabled: true,
    organizationId: null,
    lastSeenAt: null,
    lastIp: null,
    lastCountry: null,
    lastCity: null,
    lastIsp: null,
  };
}

function installStubSource(store: InMemoryStore): void {
  const source: SubscriberTelemetrySource = {
    async getRecentNetworkSessions(userId, limit) {
      if (userId !== SUBSCRIBER_ID) return [];
      return store.sessions.slice(0, limit);
    },
    async getUser(userId) {
      return userId === SUBSCRIBER_ID ? store.user : undefined;
    },
  };
  setSubscriberTelemetrySource(source);
}

function stripVolatile(payload: { capturedAt: string }) {
  const { capturedAt: _capturedAt, ...rest } = payload;
  return rest;
}

let store: InMemoryStore;

beforeEach(() => {
  store = { sessions: [], user: defaultUser() };
  installStubSource(store);
});

afterEach(() => {
  setSubscriberTelemetrySource(null);
});

describe("captureSubscriberSnapshot — canonical telemetry source", () => {
  it("returns no telemetry diff when persisted state is unchanged", async () => {
    store.sessions = [
      makeSession({ id: "real-1", signalStrength: -75, networkType: "5G", location: "cell-001" }),
    ];

    const a = await captureSubscriberSnapshot(SUBSCRIBER_ID);
    const b = await captureSubscriberSnapshot(SUBSCRIBER_ID);

    assert.equal(a.networkInfo?.signalStrength, -75);
    assert.equal(a.networkInfo?.networkType, "5G");
    assert.equal(a.networkInfo?.cellId, "cell-001");
    assert.equal(a.dataSessions[0].id, "real-1");
    assert.equal(a.connectivityEvents[0].cellId, "cell-001");
    assert.equal(a.user?.email, "subscriber@example.com");

    assert.deepEqual(stripVolatile(b), stripVolatile(a));

    const diff = diffSnapshots(a, b).filter((d) => d.path !== "capturedAt");
    assert.deepEqual(
      diff,
      [],
      `expected empty telemetry diff but got ${JSON.stringify(diff, null, 2)}`,
    );
  });

  it("reflects ingested signal/data changes between captures", async () => {
    store.sessions = [
      makeSession({
        id: "real-1",
        signalStrength: -75,
        networkType: "5G",
        isAvailable: true,
        networkOperator: "OXIO Mobile",
        location: "cell-001",
      }),
    ];
    const before = await captureSubscriberSnapshot(SUBSCRIBER_ID);
    assert.equal(before.networkInfo?.signalStrength, -75);
    assert.equal(before.networkInfo?.connectionStatus, "online");
    assert.equal(before.dataSessions.length, 1);

    store.sessions = [
      makeSession({
        id: "real-2",
        signalStrength: -118,
        networkType: "LTE",
        isAvailable: false,
        networkOperator: "Roaming Partner",
        location: "cell-001",
      }),
      store.sessions[0],
    ];

    const after = await captureSubscriberSnapshot(SUBSCRIBER_ID);

    assert.equal(after.networkInfo?.signalStrength, -118);
    assert.equal(after.networkInfo?.connectionStatus, "offline");
    assert.equal(after.networkInfo?.networkType, "LTE");
    assert.equal(after.networkInfo?.currentNetwork, "Roaming Partner");
    assert.equal(after.dataSessions.length, 2);
    assert.equal(after.dataSessions[0].id, "real-2");

    const diff = diffSnapshots(before, after).filter((d) => d.path !== "capturedAt");
    const paths = diff.map((d) => d.path);

    for (const expected of [
      "networkInfo.connectionStatus",
      "networkInfo.signalStrength",
      "networkInfo.networkType",
      "networkInfo.currentNetwork",
    ]) {
      assert.ok(
        paths.includes(expected),
        `expected diff path ${expected}, got: ${paths.join(", ")}`,
      );
    }
    assert.ok(
      paths.some((p) => p.startsWith("dataSessions")),
      `expected diff to include dataSessions changes, got: ${paths.join(", ")}`,
    );
  });

  it("reflects last-cell changes (cell handover) between captures", async () => {
    // Initial check-in attached to cell-A with explicit lac/rac.
    store.sessions = [
      makeSession({
        id: "real-1",
        location: JSON.stringify({ cellId: "A100", lac: "1001", rac: "5", label: "Sector A" }),
      }),
    ];
    const before = await captureSubscriberSnapshot(SUBSCRIBER_ID);
    assert.equal(before.networkInfo?.cellId, "A100");
    assert.equal(before.networkInfo?.lac, "1001");
    assert.equal(before.networkInfo?.rac, "5");
    assert.equal(before.connectivityEvents.length, 1);
    assert.equal(before.connectivityEvents[0].eventType, "attach");
    assert.equal(before.connectivityEvents[0].cellId, "A100");

    // The subscriber moves to a different cell — a fresh ingested session
    // arrives carrying the new cell identity.
    store.sessions = [
      makeSession({
        id: "real-2",
        location: JSON.stringify({ cellId: "B200", lac: "1002", rac: "6", label: "Sector B" }),
      }),
      store.sessions[0],
    ];

    const after = await captureSubscriberSnapshot(SUBSCRIBER_ID);

    assert.equal(after.networkInfo?.cellId, "B200");
    assert.equal(after.networkInfo?.lac, "1002");
    assert.equal(after.networkInfo?.rac, "6");
    assert.equal(after.connectivityEvents.length, 2);
    // Newest event is the handover into B200.
    assert.equal(after.connectivityEvents[0].eventType, "handover");
    assert.equal(after.connectivityEvents[0].cellId, "B200");
    assert.match(after.connectivityEvents[0].description, /A100.*B200/);

    const diff = diffSnapshots(before, after).filter((d) => d.path !== "capturedAt");
    const paths = diff.map((d) => d.path);
    for (const expected of ["networkInfo.cellId", "networkInfo.lac", "networkInfo.rac"]) {
      assert.ok(
        paths.includes(expected),
        `expected diff path ${expected}, got: ${paths.join(", ")}`,
      );
    }
    assert.ok(
      paths.some((p) => p.startsWith("connectivityEvents")),
      `expected diff to include connectivityEvents changes, got: ${paths.join(", ")}`,
    );
  });
});
