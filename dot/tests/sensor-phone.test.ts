import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createLocalPose,
  readNorth,
  rotateVecByQuat,
  drawWireframePhone,
  startBrowserMagnetometer,
  getEsimAuthTier,
  formatElapsedAuthTime,
  type MagnetometerLike,
  type MagnetometerStatus,
  type Quat,
} from "../client/src/lib/sensor-phone";

function top(q: Quat) {
  return rotateVecByQuat([0, -1, 0], q);
}
function close(actual: number[], expected: number[]) {
  actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-6, `${actual} vs ${expected}`));
}
test("first reading preserves physical tilt rather than compass direction", () => {
  for (const alpha of [0, 90, 181, 359]) {
    const pose = createLocalPose();
    assert.equal(pose(null, null), null);
    close(top(pose({ alpha, beta: 60, gamma: 0 }, null)!), [0, -Math.sqrt(3) / 2, 0.5]);
    close(top(pose({ alpha, beta: 90, gamma: 0 }, null)!), [0, -1, 0]);
    close(top(pose({ alpha, beta: 0, gamma: 0 }, null)!), [0, 0, 1]);
    close(top(pose({ alpha, beta: -90, gamma: 0 }, null)!), [0, 1, 0]);
  }
});
test("retains relative turns across north and resets when restarted", () => {
  const pose = createLocalPose();
  pose({ alpha: 350, beta: 90, gamma: 0 }, null);
  const turned = { alpha: 80, beta: 90, gamma: 0 };
  close(rotateVecByQuat([0, 0, -1], pose(turned, null)!), [1, 0, 0]);
  close(rotateVecByQuat([0, 0, -1], createLocalPose()(turned, null)!), [0, 0, -1]);
});
test("landscape, partial sensors and gravity fallback agree", () => {
  const pose = createLocalPose();
  assert.equal(pose(null, { x: 0, y: 0, z: 0 }), null);
  for (const sign of [-1, 1]) {
    const sideways = pose({ alpha: null, beta: 0, gamma: sign * 90 }, null)!;
    close(top(sideways), [sign, 0, 0]);
    close(top(pose(null, { x: -sign * 9.81, y: 0, z: 0 })!), top(sideways));
  }
  close(top(pose(null, { x: 0, y: 8, z: 8 })!), [0, -Math.SQRT1_2, Math.SQRT1_2]);
});
test("canvas stays transparent with contrasting edges and camera at the top", () => {
  for (const dark of [false, true]) {
    const lines: string[] = [];
    let cameraY = 0;
    const ctx = {
      strokeStyle: "",
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      stroke() {
        lines.push(this.strokeStyle);
      },
      arc(_x: number, y: number) {
        cameraY = y;
      },
    };
    drawWireframePhone(ctx as unknown as CanvasRenderingContext2D, 400, 400, [0, 0, 0, 1], dark);
    assert.ok(lines.includes(dark ? "#f1f5f9" : "#111827"));
    assert.ok(cameraY > 0 && cameraY < 200);
  }
});

test("north is opt-in and never replaces the starting reference", () => {
  const pose = createLocalPose();
  const reading = { alpha: 270, beta: 90, gamma: 0, absolute: false, type: "deviceorientation" };
  assert.equal(readNorth(reading), null);
  const north = readNorth({ ...reading, type: "deviceorientationabsolute" })!;
  assert.equal(north.heading, 90);
  const absoluteOnly = createLocalPose();
  for (const alpha of [10, 90, 180]) {
    const current = absoluteOnly({ ...reading, compassBased: true, alpha }, null)!;
    close(rotateVecByQuat([0, 0, -1], current), [0, 0, -1]);
  }
  close(rotateVecByQuat([0, 0, -1], pose(reading, null)!), [0, 0, -1]);
  close(rotateVecByQuat([0, 0, -1], pose(reading, null, north.orientation)!), [-1, 0, 0]);
  close(rotateVecByQuat([0, 0, -1], pose(reading, null)!), [0, 0, -1]);
  assert.equal(readNorth({ ...reading, webkitCompassHeading: 0 })?.heading, 0);
  assert.equal(readNorth({ ...reading, webkitCompassHeading: -1 }), null);
  assert.equal(readNorth({ ...reading, alpha: null, absolute: true }), null);
});

test("browser magnetometer streams real readings and reports unsupported or denied cleanly", () => {
  const statuses: MagnetometerStatus[] = [];
  const readings: { x: number; y: number; z: number }[] = [];

  startBrowserMagnetometer(undefined, (r) => readings.push(r), (s) => statuses.push(s));
  assert.deepEqual(statuses, ["unsupported"]);
  assert.deepEqual(readings, []);

  let stopped = false;
  const listeners = new Map<string, Set<(event?: any) => void>>();
  class FakeMagnetometer implements MagnetometerLike {
    x: number | null = null;
    y: number | null = null;
    z: number | null = null;
    start() {
      this.x = 12.5;
      this.y = -34.2;
      this.z = 41.0;
      listeners.get("reading")?.forEach((fn) => fn());
    }
    stop() {
      stopped = true;
    }
    addEventListener(type: string, fn: (event?: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }
    removeEventListener(type: string, fn: (event?: any) => void) {
      listeners.get(type)?.delete(fn);
    }
  }

  const cleanup = startBrowserMagnetometer(
    FakeMagnetometer,
    (r) => readings.push(r),
    (s) => statuses.push(s),
  );
  assert.deepEqual(readings, [{ x: 12.5, y: -34.2, z: 41.0 }]);
  assert.equal(statuses.at(-1), "active");
  listeners.get("error")?.forEach((fn) => fn({ error: { name: "NotAllowedError" } }));
  assert.equal(statuses.at(-1), "denied");
  cleanup();
  assert.equal(stopped, true);
  assert.equal(listeners.get("reading")?.size, 0);
  assert.equal(listeners.get("error")?.size, 0);

  class BlockedMagnetometer implements MagnetometerLike {
    constructor() {
      const err = new Error("blocked");
      err.name = "SecurityError";
      throw err;
    }
    start() {}
    stop() {}
    addEventListener() {}
    removeEventListener() {}
  }
  const blockedStatuses: MagnetometerStatus[] = [];
  startBrowserMagnetometer(BlockedMagnetometer, () => {}, (s) => blockedStatuses.push(s));
  assert.deepEqual(blockedStatuses, ["denied"]);
});

test("eSIM auth tier uses green <5m, yellow 5-10m, and red >10m", () => {
  assert.equal(getEsimAuthTier(0), "green");
  assert.equal(getEsimAuthTier(299), "green");
  assert.equal(getEsimAuthTier(300), "yellow");
  assert.equal(getEsimAuthTier(600), "yellow");
  assert.equal(getEsimAuthTier(601), "red");
  assert.equal(formatElapsedAuthTime(42), "42s ago");
  assert.equal(formatElapsedAuthTime(299), "4m 59s ago");
  assert.equal(formatElapsedAuthTime(605), "10m 05s ago");
  assert.equal(formatElapsedAuthTime(3720), "1h 2m ago");
});
