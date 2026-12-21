import { test } from "node:test";
import assert from "node:assert/strict";
import { anchorClock, elapsedAt, orbitalPeriod, positionAt, sharedTrainTrack, validateSession, wrapLongitude, type OrbitSession } from "../client/src/lib/satellite-session";

function session(): OrbitSession {
  return { version: 1, id: "12345678-1234-4234-8234-123456789abc", sequence: 0, updatedAt: Date.now(),
    clock: { anchorMs: 1000, elapsedMs: 0, running: true, speed: 1, durationMs: 600000 },
    satellite: { id: "SAT-001", geo: false, inclRad: 53 * Math.PI / 180, raan: -100, u0: 0, train: true, theta: 0.4 },
    altitudeKm: 520, periodMs: 60000 };
}
test("wall clock advances while no frames render, pauses, changes speed and completes exactly", () => {
  let c = session().clock;
  assert.equal(elapsedAt(c, 31000), 30000);
  c = anchorClock(c, { running: false }, 31000);
  assert.equal(elapsedAt(c, 100000), 30000);
  c = anchorClock(c, { running: true, speed: 2 }, 100000);
  assert.equal(elapsedAt(c, 110000), 50000);
  assert.equal(elapsedAt(c, 10000000), 600000);
  c = anchorClock(c, { elapsedMs: 0, running: true }, 10000000);
  assert.equal(elapsedAt(c, 10001000), 2000);
  assert.equal(elapsedAt(c, 0), 0);
});
test("shared train and viewer coordinates match across time and wrap", () => {
  const s = session();
  for (const time of [0, 100, 15000, 30000, 59000, 60000, 599999, 600000]) {
    const pos = positionAt(s.satellite, time, s.periodMs, s.altitudeKm);
    const expected = sharedTrainTrack(0.4, time / 60000 * 2 * Math.PI);
    assert.ok(Math.abs(pos.lat - expected.lat) < 1e-10);
    assert.ok(Math.abs(pos.lon - expected.lon) < 1e-10);
    assert.ok(pos.lat >= -53.001 && pos.lat <= 53.001);
    assert.ok(pos.lon > -180 && pos.lon <= 180);
  }
  assert.notDeepEqual(positionAt(s.satellite, 0, 60000, 520), positionAt(s.satellite, 10000, 60000, 520));
  assert.equal(wrapLongitude(540), 180);
  assert.equal(wrapLongitude(-181), 179);
});
test("all synthetic geometry modes preserve configured altitude timing", () => {
  for (const altitude of [160, 520, 2000, 35786]) {
    const s = session();
    s.altitudeKm = altitude;
    s.periodMs = 60000 * orbitalPeriod(altitude) / orbitalPeriod(520);
    s.clock.durationMs = s.periodMs * 10;
    assert.ok(validateSession(s));
    s.satellite.geo = true;
    assert.deepEqual(positionAt(s.satellite, 12345, s.periodMs, altitude), { lat: 0, lon: -100 });
    s.satellite.geo = false;
    s.satellite.train = false;
    assert.notDeepEqual(positionAt(s.satellite, 0, s.periodMs, altitude), positionAt(s.satellite, 12345, s.periodMs, altitude));
  }
});
test("invalid, stale, nonfinite, impossible clock, and unbounded identities fail closed", () => {
  assert.ok(validateSession(session()));
  for (const modify of [
    (s: any) => s.version = 2,
    (s: any) => s.id = "../other",
    (s: any) => s.satellite.id = "subscriber@example.com",
    (s: any) => s.altitudeKm = Infinity,
    (s: any) => s.periodMs = 1,
    (s: any) => s.clock.speed = 100,
    (s: any) => s.clock.durationMs = 1,
    (s: any) => s.clock.elapsedMs = -1,
    (s: any) => s.satellite.theta = NaN,
    (s: any) => s.updatedAt = Date.now() - 86400001,
    (s: any) => s.sequence = -1,
  ]) {
    const s = session(); modify(s);
    assert.equal(validateSession(s), null);
  }
  assert.equal(validateSession(null), null);
  assert.equal(validateSession({}), null);
  const s: any = session(); s.secret = "not forwarded"; s.satellite.extra = "not forwarded";
  assert.equal("secret" in validateSession(s)!, false);
  assert.equal("extra" in validateSession(s)!.satellite, false);
});
