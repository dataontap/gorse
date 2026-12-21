import {
  type WnocNetworkInfo,
  type WnocConnectivityEvent,
  type WnocDataSession,
  type WnocCallEvent,
  type WnocMessageEvent,
} from "./wnoc-subscriber-data";
import {
  loadSubscriberTelemetry,
  getSubscriberTelemetrySource,
} from "./wnoc-telemetry-source";

export interface SubscriberSnapshotPayload {
  subscriberId: string | null;
  capturedAt: string;
  user: {
    id: string;
    email: string | null;
    name: string | null;
    role: string | null;
    enabled: boolean | null;
    organizationId: string | null;
    lastSeenAt: string | null;
    lastIp: string | null;
    lastCountry: string | null;
    lastCity: string | null;
    lastIsp: string | null;
  } | null;
  networkInfo: WnocNetworkInfo | null;
  connectivityEvents: WnocConnectivityEvent[];
  dataSessions: WnocDataSession[];
  callEvents: WnocCallEvent[];
  messageEvents: WnocMessageEvent[];
  alerts: { count: number; items: { id: string; type: string; severity: string }[] };
}

function buildAlertSummary(
  calls: WnocCallEvent[],
  messages: WnocMessageEvent[],
) {
  // Derive a small alert summary from the call/message status fields of
  // the already-loaded telemetry payload.
  const items: { id: string; type: string; severity: string }[] = [];
  for (const c of calls) {
    if (c.status === "failed") items.push({ id: c.id, type: "call_failure", severity: "warning" });
  }
  for (const m of messages) {
    if (m.status === "failed") items.push({ id: m.id, type: "message_failure", severity: "warning" });
  }
  return { count: items.length, items };
}

export async function captureSubscriberSnapshot(
  subscriberId: string | null | undefined,
): Promise<SubscriberSnapshotPayload> {
  const capturedAt = new Date().toISOString();
  if (!subscriberId) {
    return {
      subscriberId: null,
      capturedAt,
      user: null,
      networkInfo: null,
      connectivityEvents: [],
      dataSessions: [],
      callEvents: [],
      messageEvents: [],
      alerts: { count: 0, items: [] },
    };
  }
  const source = getSubscriberTelemetrySource();
  const [user, telemetry] = await Promise.all([
    source.getUser(subscriberId),
    loadSubscriberTelemetry(subscriberId),
  ]);
  const { networkInfo, connectivityEvents, dataSessions, callEvents, messageEvents } = telemetry;
  const alerts = buildAlertSummary(callEvents, messageEvents);
  return {
    subscriberId,
    capturedAt,
    user: user
      ? {
          id: user.id,
          email: user.email ?? null,
          name: user.name ?? null,
          role: user.role ?? null,
          enabled: user.enabled ?? null,
          organizationId: user.organizationId ?? null,
          lastSeenAt: user.lastSeenAt ? new Date(user.lastSeenAt).toISOString() : null,
          lastIp: user.lastIp ?? null,
          lastCountry: user.lastCountry ?? null,
          lastCity: user.lastCity ?? null,
          lastIsp: user.lastIsp ?? null,
        }
      : null,
    networkInfo,
    connectivityEvents,
    dataSessions,
    callEvents,
    messageEvents,
    alerts,
  };
}

export function summarizeSnapshot(p: SubscriberSnapshotPayload): string {
  const parts: string[] = [];
  if (p.networkInfo) {
    parts.push(`status=${p.networkInfo.connectionStatus}`);
    parts.push(`net=${p.networkInfo.currentNetwork}`);
    if (p.networkInfo.roaming) parts.push("roaming");
  }
  parts.push(`sessions=${p.dataSessions.length}`);
  parts.push(`events=${p.connectivityEvents.length}`);
  parts.push(`calls=${p.callEvents.length}`);
  parts.push(`messages=${p.messageEvents.length}`);
  parts.push(`alerts=${p.alerts.count}`);
  return parts.join(" · ");
}

function flatten(obj: unknown, prefix = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (obj === null || obj === undefined) {
    out[prefix || "$"] = obj;
    return out;
  }
  if (Array.isArray(obj)) {
    out[`${prefix}.length`] = obj.length;
    for (let i = 0; i < obj.length; i++) {
      const child = obj[i];
      if (child && typeof child === "object" && "id" in (child as Record<string, unknown>)) {
        Object.assign(out, flatten(child, `${prefix}[${(child as { id: unknown }).id}]`));
      } else {
        Object.assign(out, flatten(child, `${prefix}[${i}]`));
      }
    }
    return out;
  }
  if (typeof obj === "object") {
    for (const k of Object.keys(obj as Record<string, unknown>)) {
      Object.assign(out, flatten((obj as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k));
    }
    return out;
  }
  out[prefix || "$"] = obj;
  return out;
}

export interface SnapshotDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
  kind: "added" | "removed" | "changed";
}

export function diffSnapshots(before: unknown, after: unknown): SnapshotDiffEntry[] {
  const a = flatten(before ?? {});
  const b = flatten(after ?? {});
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
  const out: SnapshotDiffEntry[] = [];
  for (const k of keys) {
    const inA = k in a;
    const inB = k in b;
    if (inA && !inB) {
      out.push({ path: k, before: a[k], after: undefined, kind: "removed" });
    } else if (!inA && inB) {
      out.push({ path: k, before: undefined, after: b[k], kind: "added" });
    } else if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
      out.push({ path: k, before: a[k], after: b[k], kind: "changed" });
    }
  }
  out.sort((x, y) => x.path.localeCompare(y.path));
  return out;
}
