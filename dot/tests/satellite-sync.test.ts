import { test } from "node:test";
import assert from "node:assert/strict";
import { connectSession } from "../client/src/satellite-view/session";
import { elapsedAt, storageKey, type OrbitSession } from "../client/src/lib/satellite-session";

test("session recovery, sequence fences, isolation, reconnect, detach, and teardown", () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const other = "12345678-1234-4234-8234-123456789abd";
  const initial: OrbitSession = {
    version: 1, id, sequence: 1, updatedAt: Date.now(), altitudeKm: 520, periodMs: 60000,
    satellite: { id: "SAT-001", geo: false, inclRad: 0.9, raan: 0, u0: 0 },
    clock: { anchorMs: Date.now(), elapsedMs: 15000, running: true, speed: 1, durationMs: 600000 },
  };
  const listeners = new Map<string, Function>();
  let channel: FakeChannel;
  let interval: Function | null = null;
  let removed = false;
  class FakeChannel {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    sent: unknown[] = [];
    closed = false;
    constructor(public name: string) { channel = this; }
    postMessage(value: unknown) { this.sent.push(value); }
    close() { this.closed = true; }
  }
  const originals = {
    window: globalThis.window, localStorage: globalThis.localStorage, BroadcastChannel: globalThis.BroadcastChannel,
  };
  Object.assign(globalThis, {
    window: {
      addEventListener: (name: string, fn: Function) => listeners.set(name, fn),
      removeEventListener: (name: string) => { removed = listeners.delete(name); },
      setInterval: (fn: Function) => { interval = fn; return 1; },
      clearInterval: () => { interval = null; },
    },
    localStorage: { getItem: (key: string) => key === storageKey(id) ? JSON.stringify(initial) : null },
    BroadcastChannel: FakeChannel,
  });
  const accepted: OrbitSession[] = [];
  const connections: string[] = [];
  try {
    const stop = connectSession(id, s => accepted.push(s), s => connections.push(s));
    assert.equal(accepted.length, 1);
    assert.equal(channel!.name, `satellite-orbit:${id}`);
    assert.deepEqual(channel!.sent, [{ type: "hello" }]);
    const send = (state: unknown) => channel!.onmessage!({ data: { type: "state", state } });
    send({ ...initial, id: other, sequence: 100 });
    send({ ...initial, sequence: 0 });
    send({ ...initial, sequence: 1 });
    send({ ...initial, sequence: 2, satellite: { ...initial.satellite, id: "SAT-002" } });
    send({ ...initial, sequence: 2, satellite: { ...initial.satellite, raan: 1 } });
    assert.equal(accepted.length, 1, "stale, foreign and retargeted updates rejected");
    const pause = { ...initial, sequence: 2, clock: { ...initial.clock, running: false, elapsedMs: 30000 } };
    send(pause);
    assert.equal(accepted.length, 2);
    assert.equal(elapsedAt(accepted[1].clock, Date.now() + 10000), 30000);
    channel!.onmessage!({ data: { type: "closed" } });
    assert.equal(connections.at(-1), "detached");
    channel!.onmessage!({ data: { type: "alive" } });
    assert.equal(connections.at(-1), "connected");
    const reset = { ...initial, sequence: 3, clock: { ...initial.clock, elapsedMs: 0 } };
    listeners.get("storage")!({ key: storageKey(other), newValue: JSON.stringify(reset) });
    assert.equal(accepted.length, 2);
    listeners.get("storage")!({ key: storageKey(id), newValue: JSON.stringify(reset) });
    assert.equal(accepted.length, 3);
    stop();
    assert.ok(channel!.closed);
    assert.equal(channel!.onmessage, null);
    assert.equal(interval, null);
    assert.ok(removed);
  } finally {
    Object.assign(globalThis, originals);
  }
});
