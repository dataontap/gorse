import { readSession, validateSession, storageKey, type OrbitSession } from "../lib/satellite-session";

export type ConnectionState = "connecting" | "connected" | "detached";

/** This tab is a read-only consumer. Only hello is ever sent to the authority. */
export function connectSession(
  id: string,
  onState: (state: OrbitSession) => void,
  onConnection: (state: ConnectionState) => void,
): () => void {
  let current: OrbitSession | null = null;
  let channel: BroadcastChannel | null = null;
  let lastHeartbeat = 0;
  let connection: ConnectionState = "connecting";
  const started = Date.now();
  const setConnection = (next: ConnectionState) => {
    if (connection !== next) { connection = next; onConnection(next); }
  };
  const accept = (value: unknown, authoritative: boolean) => {
    let next: OrbitSession | null = null;
    try { next = validateSession(value); } catch { return; }
    if (!next || next.id !== id || (current && next.sequence <= current.sequence)) return;
    // A clock update can restart time, but can never retarget this tab.
    if (current && (next.altitudeKm !== current.altitudeKm || next.periodMs !== current.periodMs ||
        JSON.stringify(next.satellite) !== JSON.stringify(current.satellite))) return;
    current = next;
    if (authoritative) { lastHeartbeat = Date.now(); setConnection("connected"); }
    onState(next);
  };
  // Storage is recovery state, not proof that a source is still alive.
  try { accept(readSession(id), false); } catch { /* Private mode/storage denial: channel may still recover. */ }
  try {
    channel = new BroadcastChannel(`satellite-orbit:${id}`);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const message = data as Record<string, unknown>;
      if (message.type === "state") accept(message.state, true);
      else if (message.type === "alive" && current) {
        lastHeartbeat = Date.now();
        setConnection("connected");
      } else if (message.type === "closed") {
        lastHeartbeat = 0;
        setConnection("detached");
      }
    };
    channel.postMessage({ type: "hello" });
  } catch { channel?.close(); channel = null; setConnection("detached"); }
  const storage = (event: StorageEvent) => {
    if (event.key !== storageKey(id) || !event.newValue || event.newValue.length > 4096) return;
    try { accept(JSON.parse(event.newValue), false); } catch { /* Ignore malformed/unrelated storage. */ }
  };
  window.addEventListener("storage", storage);
  const interval = window.setInterval(() => {
    if (Date.now() - (lastHeartbeat || started) > 7000) setConnection("detached");
    // Repeated handshakes allow a re-opened source to reconnect this viewer.
    if (connection !== "connected") {
      try { channel?.postMessage({ type: "hello" }); } catch { /* Continue locally. */ }
    }
  }, 1500);
  return () => {
    window.clearInterval(interval);
    window.removeEventListener("storage", storage);
    if (channel) { channel.onmessage = null; channel.close(); }
  };
}
