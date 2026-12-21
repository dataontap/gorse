// Synthetic geometry only. No carrier or subscriber data belongs in this protocol.
export interface OrbitSatellite {
  id: string;
  geo: boolean;
  inclRad: number;
  raan: number;
  u0: number;
  train?: boolean;
  theta?: number;
  lonOffset?: number;
}
export interface OrbitClock {
  anchorMs: number;
  elapsedMs: number;
  running: boolean;
  speed: number;
  durationMs: number;
}
export interface OrbitSession {
  version: 1;
  id: string;
  sequence: number;
  updatedAt: number;
  clock: OrbitClock;
  satellite: OrbitSatellite;
  altitudeKm: number;
  periodMs: number;
}
export const validSessionId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
export const storageKey = (id: string) => `satellite-orbit:v1:${id}`;
export function elapsedAt(clock: OrbitClock, now = Date.now()): number {
  return Math.min(clock.durationMs, Math.max(0, clock.elapsedMs +
    (clock.running ? Math.max(0, now - clock.anchorMs) * clock.speed : 0)));
}
export function anchorClock(clock: OrbitClock, changes: Partial<OrbitClock>, now = Date.now()): OrbitClock {
  return { ...clock, elapsedMs: elapsedAt(clock, now), anchorMs: now, ...changes };
}
const DEG = 180 / Math.PI;
const INCL = 53 / DEG;
const LAUNCH = Math.asin(Math.sin(28.5 / DEG) / Math.sin(INCL));
const RAAN = -80.6 - Math.atan2(Math.cos(INCL) * Math.sin(LAUNCH), Math.cos(LAUNCH)) * DEG;
export function wrapLongitude(lon: number): number {
  const l = ((lon + 180) % 360 + 360) % 360 - 180;
  return l === -180 ? 180 : l;
}
export function sharedGroundTrack(incl: number, raan: number, u0: number, phase: number, precession: number) {
  const u = u0 + phase;
  return {
    lat: Math.asin(Math.sin(incl) * Math.sin(u)) * DEG,
    lon: wrapLongitude(raan + Math.atan2(Math.cos(incl) * Math.sin(u), Math.cos(u)) * DEG - precession * phase / (2 * Math.PI)),
  };
}
export function sharedEasePhase(phase: number, u0: number) {
  return phase + 0.35 * (Math.sin(2 * (u0 + phase)) - Math.sin(2 * u0));
}
export function sharedTrainTrack(theta: number, phase: number, offset = 0) {
  const x = theta + phase;
  const u = x + 0.35 * Math.sin(2 * x);
  return sharedGroundTrack(INCL, RAAN + offset, u, 0, 0);
}
export function orbitalPeriod(altitudeKm: number) {
  return 2 * Math.PI * Math.sqrt((6371 + altitudeKm) ** 3 / 398600.4418);
}
export function positionAt(sat: OrbitSatellite, elapsed: number, period: number, altitude: number) {
  const phase = 2 * Math.PI * elapsed / period;
  if (sat.geo) return { lat: 0, lon: sat.raan };
  if (sat.train) return sharedTrainTrack(sat.theta ?? 0, phase, sat.lonOffset ?? 0);
  return sharedGroundTrack(sat.inclRad, sat.raan, sat.u0, sharedEasePhase(phase, sat.u0), 360 * orbitalPeriod(altitude) / 86164);
}
const finite = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
export function validateSession(value: unknown): OrbitSession | null {
  try {
    const s = value as OrbitSession;
    const c = s.clock, p = s.satellite;
    if (s.version !== 1 || !validSessionId(s.id) || !Number.isSafeInteger(s.sequence) || s.sequence < 0 ||
        !finite(s.updatedAt, 0, Date.now() + 60000) || Date.now() - s.updatedAt > 86400000 ||
        !finite(s.altitudeKm, 160, 35786) || !finite(s.periodMs, 50000, 1000000) ||
        Math.abs(s.periodMs - 60000 * orbitalPeriod(s.altitudeKm) / orbitalPeriod(520)) > 0.001 ||
        !finite(c.anchorMs, 0, Date.now() + 60000) || !finite(c.elapsedMs, 0, c.durationMs) ||
        c.durationMs !== s.periodMs * 10 || ![0.25, 0.5, 1, 2].includes(c.speed) ||
        typeof c.running !== "boolean" || !/^SAT-\d{3}$/.test(p.id) ||
        typeof p.geo !== "boolean" || !finite(p.inclRad, 0, Math.PI) ||
        !finite(p.raan, -360, 360) || !finite(p.u0, -10, 10) ||
        (p.train !== undefined && typeof p.train !== "boolean") ||
        (p.theta !== undefined && !finite(p.theta, -100, 100)) ||
        (p.lonOffset !== undefined && !finite(p.lonOffset, -360, 360))) return null;
    // Whitelist fields: never relay arbitrary storage/message properties.
    return { version: 1, id: s.id, sequence: s.sequence, updatedAt: s.updatedAt,
      altitudeKm: s.altitudeKm, periodMs: s.periodMs,
      clock: { anchorMs: c.anchorMs, elapsedMs: c.elapsedMs, running: c.running, speed: c.speed, durationMs: c.durationMs },
      satellite: { id: p.id, geo: p.geo, inclRad: p.inclRad, raan: p.raan, u0: p.u0,
        train: p.train, theta: p.theta, lonOffset: p.lonOffset } };
  } catch { return null; }
}
export function readSession(id: string): OrbitSession | null {
  if (!validSessionId(id)) return null;
  try {
    const raw = localStorage.getItem(storageKey(id));
    if (!raw || raw.length > 4096) return null;
    const result = validateSession(JSON.parse(raw));
    return result?.id === id ? result : null;
  } catch { return null; }
}
