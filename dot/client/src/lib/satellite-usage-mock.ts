// =============================================================================
// MOCK / PLACEHOLDER DATA — Direct-to-Cell Satellite (D2C) usage
// -----------------------------------------------------------------------------
// This is front-end mock data ONLY. It powers the Satellite usage stats shown in
// the WNOC and Admin dashboards until the real reporting API is connected.
// Swap `SATELLITE_USAGE_MOCK` for the live reporting API response when available.
//
// NOTE: Satellite identifiers and labels are intentionally generic and
// provider-agnostic (e.g. "SAT-001"). Do not introduce any real-world
// satellite, constellation, or partner names here.
// =============================================================================

/**
 * Lifecycle status of a satellite.
 *  - "active": launched and online — carries real usage figures.
 *  - "pending": planned slot, not launched yet — always 0% data usage.
 */
export type SatelliteStatus = "active" | "pending";

export interface SatelliteEntry {
  /** Generic, non-identifying satellite ID, e.g. "SAT-001". */
  id: string;
  /** Human-readable orbital position over ground (lat/long). */
  position: string;
  /** Latitude over ground (degrees). */
  latitude: number;
  /** Longitude over ground (degrees). */
  longitude: number;
  /** Approximate orbital altitude in km (LEO descriptor). */
  altitudeKm: number;
  /** Share of total satellite-served time attributed to this satellite (%). */
  timeSharePct: number;
  /** Share of total satellite-served data attributed to this satellite (%). */
  dataSharePct: number;
  /** Sessions served by this satellite in the reporting window. */
  sessions: number;
  /** Launched/online vs. planned-but-not-launched. Defaults to "active". */
  status?: SatelliteStatus;
}

export interface SatelliteBenchmark {
  avgSpeed: number;
  avgLatency: number;
  avgPacketLoss: number;
  peakSpeed: number;
  availabilityRate: number;
  avgDisconnections: number;
}

export interface SatelliteUsageMock {
  /** Flag so consumers can clearly label this as placeholder data. */
  isMock: true;
  /** Generic display labels. */
  label: string;
  shortLabel: string;
  fullLabel: string;
  /** Overall satellite share of time relative to terrestrial access types (%). */
  overallTimeSharePct: number;
  /** Overall satellite share of data relative to terrestrial access types (%). */
  overallDataSharePct: number;
  /** Total satellite-served sessions in the reporting window. */
  totalSessions: number;
  /** Total satellite-served data in GB in the reporting window. */
  totalDataGb: number;
  /** Industry benchmark reference for satellite (D2C) performance. */
  industryBenchmark: SatelliteBenchmark;
  /** Current measured-style figures (mock) for benchmark cards. */
  current: SatelliteBenchmark & { totalSessions: number; avgDataUsed: number };
  /** Mock download-speed trend (Mbps) across the reporting window. */
  downloadSpeedTrend: number[];
  /** Ranked list of top satellites by usage. */
  topSatellites: SatelliteEntry[];
}

/** Distinct visual treatment for Satellite across both dashboards. */
export const SATELLITE_THEME = {
  /** Tailwind text color for satellite accents. */
  text: "text-indigo-600",
  textDark: "text-indigo-700",
  /** Tailwind gradient + border for satellite summary cards. */
  gradient: "from-indigo-50 to-violet-50 border-indigo-200",
  /** Solid bar / dot color. */
  bar: "bg-indigo-500",
  /** Badge styling. */
  badge: "bg-indigo-50 text-indigo-700 border-indigo-200",
} as const;

export const SATELLITE_USAGE_MOCK: SatelliteUsageMock = {
  isMock: true,
  label: "Satellite",
  shortLabel: "SAT",
  fullLabel: "Direct-to-Cell Satellite",
  overallTimeSharePct: 2.4,
  overallDataSharePct: 0.9,
  totalSessions: 1842,
  totalDataGb: 37.6,
  industryBenchmark: {
    avgSpeed: 28,
    avgLatency: 40,
    avgPacketLoss: 2.5,
    peakSpeed: 140,
    availabilityRate: 96.0,
    avgDisconnections: 1.4,
  },
  current: {
    avgSpeed: 30,
    avgLatency: 35,
    avgPacketLoss: 2.8,
    peakSpeed: 150,
    availabilityRate: 95.2,
    avgDisconnections: 1.6,
    totalSessions: 1842,
    avgDataUsed: 20.9,
  },
  // Mock download-speed samples (Mbps) across the reporting window, trending up
  // toward the current 30 Mbps headline. Purely illustrative until the reporting
  // API is wired.
  downloadSpeedTrend: [22, 24, 23, 26, 25, 28, 27, 29, 28, 31, 30, 30],
  // The active 10 form a single coherent "train": every one rides the SAME
  // 53°-inclined orbital plane, with SAT-001 anchored over Florida and
  // SAT-002..010 trailing it at a fixed 25° along-track spacing — twice the
  // previous ~12.5° gap, so the train spreads roughly halfway around the orbit.
  // The map now places each trailing satellite by argument-of-latitude offset
  // from the lead (see `deriveOrbit`), so the chain is no longer limited by the
  // asin [-90°, 90°] range and can wrap past the southern turning point and back
  // up the far side of the globe while staying on one coherent ground track.
  // The lat/long below are the resulting baseline sub-satellite points (kept in
  // sync with that placement so the table/tooltip match the map). Usage
  // figures/IDs are unchanged; only the lat/long changed.
  topSatellites: [
    { id: "SAT-001", position: "28.0°N, 82.0°W", latitude: 28.0, longitude: -82.0, altitudeKm: 521, timeSharePct: 18.5, dataSharePct: 20.2, sessions: 372, status: "active" },
    { id: "SAT-002", position: "8.8°N, 98.9°W", latitude: 8.8, longitude: -98.9, altitudeKm: 519, timeSharePct: 15.1, dataSharePct: 14.0, sessions: 258, status: "active" },
    { id: "SAT-003", position: "11.1°S, 114.2°W", latitude: -11.1, longitude: -114.2, altitudeKm: 523, timeSharePct: 12.3, dataSharePct: 12.8, sessions: 236, status: "active" },
    { id: "SAT-004", position: "30.2°S, 131.6°W", latitude: -30.2, longitude: -131.6, altitudeKm: 518, timeSharePct: 11.0, dataSharePct: 10.4, sessions: 192, status: "active" },
    { id: "SAT-005", position: "45.9°S, 156.6°W", latitude: -45.9, longitude: -156.6, altitudeKm: 522, timeSharePct: 9.8, dataSharePct: 9.1, sessions: 168, status: "active" },
    { id: "SAT-006", position: "53.0°S, 166.0°E", latitude: -53.0, longitude: 166.0, altitudeKm: 520, timeSharePct: 8.4, dataSharePct: 8.0, sessions: 147, status: "active" },
    { id: "SAT-007", position: "46.9°S, 127.9°E", latitude: -46.9, longitude: 127.9, altitudeKm: 517, timeSharePct: 7.1, dataSharePct: 7.3, sessions: 134, status: "active" },
    { id: "SAT-008", position: "31.6°S, 102.0°E", latitude: -31.6, longitude: 102.0, altitudeKm: 524, timeSharePct: 6.2, dataSharePct: 6.0, sessions: 110, status: "active" },
    { id: "SAT-009", position: "12.7°S, 84.2°E", latitude: -12.7, longitude: 84.2, altitudeKm: 516, timeSharePct: 6.0, dataSharePct: 6.4, sessions: 118, status: "active" },
    { id: "SAT-010", position: "7.2°N, 68.9°E", latitude: 7.2, longitude: 68.9, altitudeKm: 525, timeSharePct: 5.6, dataSharePct: 5.8, sessions: 107, status: "active" },
  ],
};

// -----------------------------------------------------------------------------
// Display helpers (shared between the orbit map and the usage table)
// -----------------------------------------------------------------------------

/** Convert kilometers to miles (1 km ≈ 0.621 mi). */
export function kmToMiles(km: number): number {
  return km * 0.621;
}

/**
 * Format an altitude as kilometers with the miles equivalent in parentheses,
 * e.g. "~520 km (323 mi)". `decimals` controls the km precision (0 for the
 * static table, 1 for the live, fluctuating tooltip readout).
 */
export function formatAltitude(km: number, decimals = 0): string {
  return `~${km.toFixed(decimals)} km (${Math.round(kmToMiles(km))} mi)`;
}

/** Format a lat/long pair as a human-readable sub-satellite point. */
export function formatCoord(lat: number, lon: number): string {
  const latDir = lat >= 0 ? "N" : "S";
  const lonDir = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${latDir}, ${Math.abs(lon).toFixed(1)}°${lonDir}`;
}

// -----------------------------------------------------------------------------
// Full Constellation — planned-but-not-launched satellites
// -----------------------------------------------------------------------------

/** Total satellites in the full planned constellation (active + pending). */
export const FULL_CONSTELLATION_SIZE = 100;

function normalizeLon(lon: number): number {
  let l = ((lon + 180) % 360 + 360) % 360 - 180;
  if (l === -180) l = 180;
  return l;
}

/**
 * Generate the planned-but-not-launched satellites that scale the visible fleet
 * from the active 10 up to a full {@link FULL_CONSTELLATION_SIZE}-satellite
 * constellation. Positions use a Fibonacci-sphere (golden-angle) spiral so the
 * slots are spread evenly across the globe — naturally varied, never gridded or
 * clustered. These are mock placeholder slots only: status is always "pending"
 * and every usage figure is 0 so they never inflate totals or the usage table.
 *
 * @param count       how many pending satellites to produce (default 90).
 * @param startIndex  first SAT-### number to assign (default 11, after SAT-010).
 */
export function generatePendingSatellites(
  count = FULL_CONSTELLATION_SIZE - 10,
  startIndex = 11
): SatelliteEntry[] {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5)); // ~2.39996 rad
  // Compress the full ±90° spread toward the populated orbital band so pending
  // slots line up believably with the launched fleet while still covering the
  // whole map north-to-south.
  const LAT_RANGE_DEG = 56;
  const sats: SatelliteEntry[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count; // 0..1
    const y = 1 - 2 * t; // 1..-1, even spacing in sin(lat)
    const latitude = Math.asin(y) * (180 / Math.PI) * (LAT_RANGE_DEG / 90);
    const longitude = normalizeLon((i * goldenAngle * 180) / Math.PI);
    const num = startIndex + i;
    const id = `SAT-${String(num).padStart(3, "0")}`;
    sats.push({
      id,
      position: formatCoord(latitude, longitude),
      latitude: Number(latitude.toFixed(1)),
      longitude: Number(longitude.toFixed(1)),
      altitudeKm: 520,
      timeSharePct: 0,
      dataSharePct: 0,
      sessions: 0,
      status: "pending",
    });
  }
  return sats;
}

/** Pre-generated 90 pending satellites for the full constellation view. */
export const PENDING_SATELLITES: SatelliteEntry[] = generatePendingSatellites();

// -----------------------------------------------------------------------------
// Configurable coverage simulation — setup options + derived readouts
// -----------------------------------------------------------------------------
// The orbit map exposes a pre-PLAY setup panel so an operator can model
// different constellation designs (array size, altitude, count, capacity)
// before the animation begins. These constants + helpers back that panel and
// the coverage heatmap legend. All illustrative / front-end mock only.

/** Selectable fleet sizes for the simulation (default = first entry). */
export const SATELLITE_COUNT_OPTIONS = [10, 13, 60, 100, 1000, 10000] as const;
export type SatelliteCountOption = (typeof SATELLITE_COUNT_OPTIONS)[number];

/** Altitude regimes. LEO drifts across the map; GEO stays fixed overhead. */
export type AltitudeType = "LEO" | "GEO";

/** Default + bounds for the LEO altitude input (km). */
export const DEFAULT_LEO_ALTITUDE_KM = 520;
export const LEO_MIN_KM = 160;
export const LEO_MAX_KM = 2000;
/** Fixed geostationary altitude (km) — input is locked to this when GEO. */
export const GEO_ALTITUDE_KM = 35786;

/** Default + bounds for the "array size" footprint-width control. */
export const DEFAULT_ARRAY_SIZE = 10;
export const ARRAY_SIZE_MIN = 1;
export const ARRAY_SIZE_MAX = 10;

/** Default per-satellite capacity (Gbps). */
export const DEFAULT_PER_SAT_CAPACITY_GBPS = 96;
export const CAPACITY_MIN_GBPS = 1;
export const CAPACITY_MAX_GBPS = 1000;

/** Compact label for a fleet size, e.g. 1000 -> "1K", 10000 -> "10K". */
export function formatCount(n: number): string {
  if (n >= 1000) {
    const k = n / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return String(n);
}

/**
 * Format a capacity in Gbps, rolling up to Tbps once it reaches 1000 Gbps.
 * Used for both the per-satellite input echo and the aggregate readout.
 */
export function formatCapacity(gbps: number): string {
  if (gbps >= 1000) {
    const tbps = gbps / 1000;
    const rounded = Number(tbps.toFixed(tbps >= 100 ? 0 : tbps >= 10 ? 1 : 2));
    return `${rounded.toLocaleString()} Tbps`;
  }
  const rounded = Number(gbps.toFixed(gbps >= 10 ? 0 : 1));
  return `${rounded.toLocaleString()} Gbps`;
}

/**
 * A coverage-intensity band shown in the heatmap legend. The simulation paints
 * deepening shades of blue as a location accumulates more delivered capacity
 * (passes x dwell time x per-satellite capacity). Each band maps a slice of
 * that blue scale to an illustrative effective speed + reliability — lighter =
 * lower, deeper = higher. These figures are a derived approximation for the
 * what-if visualization, NOT a validated link budget.
 */
export interface CoverageBand {
  /** Short name for the band. */
  label: string;
  /** Lower edge of the band on the normalized 0..1 intensity scale. */
  from: number;
  /** Illustrative effective downlink speed for the band. */
  speed: string;
  /** Illustrative reliability for the band. */
  reliability: string;
  /** Representative blue swatch (hex) for the legend. */
  color: string;
}

/** Light -> deep blue intensity bands for the coverage heatmap legend. */
export const COVERAGE_BANDS: CoverageBand[] = [
  { label: "Marginal", from: 0.0, speed: "5–15 Mbps", reliability: "~90%", color: "#bae6fd" },
  { label: "Standard", from: 0.25, speed: "15–40 Mbps", reliability: "~95%", color: "#60a5fa" },
  { label: "Strong", from: 0.55, speed: "40–90 Mbps", reliability: "~98%", color: "#2563eb" },
  { label: "Peak", from: 0.8, speed: "90+ Mbps", reliability: "~99.5%", color: "#1e3a8a" },
];

// -----------------------------------------------------------------------------
// Launch simulation — turning a pending slot into a live, traffic-carrying sat
// -----------------------------------------------------------------------------

/** Average data per session (MB) used to convert sessions → GB for totals. */
export const SAT_AVG_DATA_MB_PER_SESSION = SATELLITE_USAGE_MOCK.current.avgDataUsed;

/**
 * Deterministic pseudo-random number in [0, 1) from a string seed and an integer
 * tick. Using a hash keeps the simulated usage stable for a given (id, tick) so
 * React re-renders within the same tick don't make numbers jitter, while a new
 * tick produces fresh, plausible variation.
 */
function seededUnit(seed: string, tick: number): number {
  let h = (2166136261 ^ tick) >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h << 13;
  h ^= h >>> 17;
  h ^= h << 5;
  return ((h >>> 0) % 100000) / 100000;
}

/**
 * Produce plausible, clearly-mock live usage for a launched (formerly pending)
 * satellite. A freshly launched bird carries comparatively light traffic, so the
 * figures stay modest — they never overshadow the established fleet — but they
 * drift over time via `tick` so the rollout looks alive. Deterministic per
 * (id, tick); the returned entry is marked "active" so it gains an orbit track,
 * coverage band, animated drift, and a row in the usage table.
 */
export function simulateLaunchedUsage(sat: SatelliteEntry, tick: number): SatelliteEntry {
  const base = seededUnit(sat.id, 0); // stable per-satellite baseline
  const wobble = seededUnit(sat.id, tick + 1); // per-tick variation
  const dataSharePct = Number((0.6 + base * 2.6 + wobble * 0.8).toFixed(1)); // ~0.6–4.0%
  const timeSharePct = Number((0.5 + base * 2.2 + wobble * 0.7).toFixed(1)); // ~0.5–3.4%
  const sessions = Math.round(14 + base * 70 + wobble * 26); // ~14–110
  return {
    ...sat,
    status: "active",
    timeSharePct,
    dataSharePct,
    sessions,
  };
}
