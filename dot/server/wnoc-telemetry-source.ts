import * as storage from "./storage";
import type { NetworkSession, User } from "@shared/schema";
import {
  buildWnocNetworkInfo,
  buildWnocConnectivityEvents,
  buildWnocDataSessions,
  buildWnocCallEvents,
  buildWnocMessageEvents,
  type WnocNetworkInfo,
  type WnocConnectivityEvent,
  type WnocDataSession,
  type WnocCallEvent,
  type WnocMessageEvent,
} from "./wnoc-subscriber-data";

// Canonical WNOC subscriber telemetry source.
//
// Both the live WNOC subscriber endpoints (server/routes.ts) and the
// investigation snapshot service (server/investigations-snapshot.ts) read
// through this module. Persisted network sessions ingested via
// /api/data-sources/:id/ingest -> storage.createNetworkSession are the
// source of truth for connection status, signal strength, last cells, and
// data sessions; when present they are projected into the WNOC payload
// shape consumed by the staff UI and snapshots, and fed into a synthesized
// last-cell connectivity timeline.
//
// Calls and messages are not yet persisted, so those fall back to the
// deterministic demo builders pinned to a single per-process anchor time
// (so re-checks don't churn on wall-clock noise).

// Subset of the User row the snapshot service actually reads. Defining a
// narrow type keeps test fixtures honest without `any` casts.
export type SnapshotUser = Pick<
  User,
  | "id"
  | "email"
  | "name"
  | "role"
  | "enabled"
  | "organizationId"
  | "lastSeenAt"
  | "lastIp"
  | "lastCountry"
  | "lastCity"
  | "lastIsp"
>;

export interface SubscriberTelemetrySource {
  getRecentNetworkSessions(userId: string, limit: number): Promise<NetworkSession[]>;
  getUser(userId: string): Promise<SnapshotUser | undefined>;
}

const productionSource: SubscriberTelemetrySource = {
  getRecentNetworkSessions: (userId, limit) =>
    storage.getRecentNetworkSessionsForUser(userId, limit),
  getUser: async (userId) => (await storage.getUser(userId)) as SnapshotUser | undefined,
};

let activeSource: SubscriberTelemetrySource = productionSource;

// Test seam — production code does not call this.
export function setSubscriberTelemetrySource(
  source: SubscriberTelemetrySource | null,
): void {
  activeSource = source ?? productionSource;
}

export function getSubscriberTelemetrySource(): SubscriberTelemetrySource {
  return activeSource;
}

// Stable per-process anchor for the demo builders so repeated reads of the
// "synthetic" event streams (calls, messages) don't shift their timestamps.
const DEMO_ANCHOR = new Date();

interface ParsedCell {
  cellId?: string;
  lac?: string;
  rac?: string;
  mcc?: string;
  mnc?: string;
  label?: string;
}

// Task #246 — exported for storage.ts to reuse the same parser when tagging
// telemetry against a brand's RAN-exclusion index. Pure function; cheap.
export function parseCellPublic(raw: string | null | undefined): ParsedCell {
  return parseCell(raw);
}

// Devices ingest `location` either as a free-form string (e.g. "cell-001",
// "Sector A") or a JSON-encoded object with cellId/lac/rac. We accept both
// shapes so cell-level identity flows through end-to-end.
function parseCell(raw: string | null | undefined): ParsedCell {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const out: ParsedCell = {};
      if (typeof obj.cellId === "string") out.cellId = obj.cellId;
      if (typeof obj.lac === "string" || typeof obj.lac === "number") out.lac = String(obj.lac);
      if (typeof obj.rac === "string" || typeof obj.rac === "number") out.rac = String(obj.rac);
      if (typeof obj.mcc === "string" || typeof obj.mcc === "number") out.mcc = String(obj.mcc);
      if (typeof obj.mnc === "string" || typeof obj.mnc === "number") out.mnc = String(obj.mnc);
      if (typeof obj.label === "string") out.label = obj.label;
      return out;
    } catch {
      // fall through to string handling
    }
  }
  return { cellId: trimmed, label: trimmed };
}

function deriveStatus(latest: NetworkSession): WnocNetworkInfo["connectionStatus"] {
  if (latest.isAvailable === false) return "offline";
  return "online";
}

function projectNetworkInfo(
  userId: string,
  sessions: NetworkSession[],
): WnocNetworkInfo {
  const base = buildWnocNetworkInfo(userId, DEMO_ANCHOR);
  if (sessions.length === 0) return base;
  const latest = sessions[0];
  const lastConnectedAt = latest.endTime ?? latest.startTime ?? latest.createdAt;
  const cell = parseCell(latest.location);
  return {
    ...base,
    lastConnected: (lastConnectedAt ?? DEMO_ANCHOR).toISOString(),
    networkType: latest.networkType ?? base.networkType,
    currentNetwork: latest.networkOperator ?? base.currentNetwork,
    signalStrength:
      typeof latest.signalStrength === "number" ? latest.signalStrength : base.signalStrength,
    connectionStatus: deriveStatus(latest),
    cellId: cell.cellId ?? base.cellId,
    lac: cell.lac ?? base.lac,
    rac: cell.rac ?? base.rac,
    location: cell.label
      ? { ...base.location, city: cell.label, region: cell.label }
      : base.location,
  };
}

function projectDataSessions(
  userId: string,
  sessions: NetworkSession[],
): WnocDataSession[] {
  if (sessions.length === 0) return buildWnocDataSessions(userId, DEMO_ANCHOR);
  return sessions.map((s, i) => {
    const dataUsedMB = Number(s.dataUsed ?? 0);
    return {
      id: s.id ?? `sess-${userId.slice(0, 8)}-${i}`,
      startTime: (s.startTime ?? s.createdAt ?? DEMO_ANCHOR).toISOString(),
      endTime: s.endTime ? s.endTime.toISOString() : undefined,
      status: s.endTime ? "closed" : "active",
      pgwAddress: "—",
      sgwAddress: "—",
      apn: s.networkOperator ?? "internet",
      ipv4Address: "—",
      dataUsedMB,
      uplinkMB: 0,
      downlinkMB: dataUsedMB,
      qci: 9,
      bearerType: "Default",
      ratType: s.networkType ?? "Unknown",
    };
  });
}

// Synthesize a last-cell connectivity timeline from persisted sessions.
// Each ingested session contributes one event marking the cell the device
// attached to; cell handovers between successive sessions produce a
// "handover" event so re-check diffs surface the change.
function projectConnectivityEvents(
  userId: string,
  sessions: NetworkSession[],
): WnocConnectivityEvent[] {
  if (sessions.length === 0) return buildWnocConnectivityEvents(userId, DEMO_ANCHOR);
  const events: WnocConnectivityEvent[] = [];
  // sessions are newest-first; iterate so the produced timeline is also
  // newest-first to match the demo builder's ordering.
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const cell = parseCell(s.location);
    const prev = sessions[i + 1];
    const prevCell = prev ? parseCell(prev.location) : undefined;
    const handover = prev && prevCell?.cellId && cell.cellId && prevCell.cellId !== cell.cellId;
    events.push({
      id: `evt-${s.id}`,
      timestamp: (s.startTime ?? s.createdAt ?? DEMO_ANCHOR).toISOString(),
      eventType: handover ? "handover" : "attach",
      description: handover
        ? `Cell handover ${prevCell?.cellId} → ${cell.cellId ?? "unknown"}`
        : `Attached to cell ${cell.cellId ?? "unknown"}`,
      networkType: s.networkType ?? "Unknown",
      cellId: cell.cellId ?? "unknown",
      location: cell.label,
    });
  }
  return events;
}

async function loadSessions(userId: string, limit: number): Promise<NetworkSession[]> {
  return activeSource.getRecentNetworkSessions(userId, limit);
}

export async function getSubscriberNetworkInfo(userId: string): Promise<WnocNetworkInfo> {
  const sessions = await loadSessions(userId, 12);
  return projectNetworkInfo(userId, sessions);
}

export async function getSubscriberDataSessions(userId: string): Promise<WnocDataSession[]> {
  const sessions = await loadSessions(userId, 12);
  return projectDataSessions(userId, sessions);
}

export async function getSubscriberConnectivityEvents(
  userId: string,
): Promise<WnocConnectivityEvent[]> {
  const sessions = await loadSessions(userId, 12);
  return projectConnectivityEvents(userId, sessions);
}

export async function getSubscriberCallEvents(userId: string): Promise<WnocCallEvent[]> {
  // Calls are not yet modeled in persistence; pinned to the demo anchor.
  return buildWnocCallEvents(userId, DEMO_ANCHOR);
}

export async function getSubscriberMessageEvents(
  userId: string,
): Promise<WnocMessageEvent[]> {
  // Messages are not yet modeled in persistence; pinned to the demo anchor.
  return buildWnocMessageEvents(userId, DEMO_ANCHOR);
}

// Captures a single, internally-consistent telemetry payload for a
// subscriber by reading persisted sessions once and projecting every
// downstream view from that same array. Used by captureSubscriberSnapshot
// to avoid mixing slightly different session reads between networkInfo,
// dataSessions, and connectivityEvents under concurrent ingestion.
export interface SubscriberTelemetryPayload {
  networkInfo: WnocNetworkInfo;
  dataSessions: WnocDataSession[];
  connectivityEvents: WnocConnectivityEvent[];
  callEvents: WnocCallEvent[];
  messageEvents: WnocMessageEvent[];
}

export async function loadSubscriberTelemetry(
  userId: string,
): Promise<SubscriberTelemetryPayload> {
  const sessions = await loadSessions(userId, 12);
  return {
    networkInfo: projectNetworkInfo(userId, sessions),
    dataSessions: projectDataSessions(userId, sessions),
    connectivityEvents: projectConnectivityEvents(userId, sessions),
    callEvents: buildWnocCallEvents(userId, DEMO_ANCHOR),
    messageEvents: buildWnocMessageEvents(userId, DEMO_ANCHOR),
  };
}
