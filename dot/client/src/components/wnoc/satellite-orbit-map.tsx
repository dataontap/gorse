import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { geoPath, geoNaturalEarth1, geoGraticule10 } from "d3-geo";
import { feature } from "topojson-client";
import landData from "world-atlas/land-110m.json";
import { Pause, Play, Orbit, Rocket, RotateCcw, Download, Settings2, Moon, Sun } from "lucide-react";
import type { SatelliteEntry, AltitudeType } from "@/lib/satellite-usage-mock";
import {
  formatAltitude,
  formatCoord,
  formatCount,
  formatCapacity,
  FULL_CONSTELLATION_SIZE,
  SATELLITE_COUNT_OPTIONS,
  DEFAULT_ARRAY_SIZE,
  ARRAY_SIZE_MIN,
  ARRAY_SIZE_MAX,
  DEFAULT_LEO_ALTITUDE_KM,
  LEO_MIN_KM,
  LEO_MAX_KM,
  GEO_ALTITUDE_KM,
  DEFAULT_PER_SAT_CAPACITY_GBPS,
  CAPACITY_MIN_GBPS,
  CAPACITY_MAX_GBPS,
  COVERAGE_BANDS,
} from "@/lib/satellite-usage-mock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sharedGroundTrack, sharedEasePhase, sharedTrainTrack, elapsedAt, anchorClock, storageKey, type OrbitClock, type OrbitSession } from "@/lib/satellite-session";

interface SatelliteOrbitMapProps {
  /** Launched/online satellites (used as the named fleet at the default count). */
  satellites: SatelliteEntry[];
  /**
   * Planned-but-not-launched satellites revealed by the "Full Constellation"
   * toggle (default count only). Rendered as static, greyed-out markers.
   */
  pendingSatellites?: SatelliteEntry[];
  /** IDs of satellites launched this session (brief highlight). */
  launchedIds?: Set<string>;
  /** Launch a single pending satellite (by id) into active service. */
  onLaunch?: (id: string) => void;
  /** Launch every remaining pending satellite at once. */
  onLaunchAll?: () => void;
  /** Return all launched satellites to their pending (not-launched) state. */
  onReset?: () => void;
  /**
   * Task #433 — subscriber portal "locked preset" mode. Hides the constellation
   * setup grid and reconfigure / speed / dark / launch controls, leaving only a
   * single Run button, then play/pause and download. The default preset
   * (10 satellites, array size 10) is used as-is and cannot be changed.
   */
  lockedPreset?: boolean;
  className?: string;
}

const WIDTH = 720;
const HEIGHT = 360;

// --- Orbit model -------------------------------------------------------------
// The default named LEO fleet rides ONE shared 53°-inclined ground track that
// is anchored at Cape Canaveral: a single monotonic master phase drives the
// whole train and each satellite holds a fixed along-track offset, so they keep
// their spacing and never overtake. Generated large fleets keep their own
// independent per-satellite orbits. GEO satellites are equatorial and
// effectively stationary over their sub-satellite point.
const R_EARTH_KM = 6371;
const MU = 398_600.4418; // Earth gravitational parameter (km^3/s^2)
const SIDEREAL_DAY_S = 86_164;
const DEG = 180 / Math.PI;

const INCLINATION_DEG = 53;
const INCLINATION_RAD = (INCLINATION_DEG * Math.PI) / 180;

// Reference altitude whose compressed orbit takes BASE_ORBIT_MS. Higher orbits
// take proportionally longer (Kepler), so they visibly drift slower.
const BASE_ALT_KM = 520;
const BASE_ORBIT_MS = 60_000;

// Golden-angle steps spread generated satellites' planes (RAAN) and phases (u0)
// evenly around the globe so coverage looks naturally varied, never gridded.
const GOLDEN_ANGLE_DEG = 137.50776405;
const GOLDEN_FRACTION = 0.6180339887498949;

// Strength of the turning-point "swing" easing (0 = uniform, <1 strictly
// forward). North-south momentum bleeds off near the ±53° peaks, so the ground
// track lingers there and speeds across the equator — constant sky pace, slower
// ground motion at the far north/south.
const SWING_EASING = 0.7;

const MARKER_RADIUS = 3.5;
const MARKER_BUBBLE_OPACITY = 0.25;

// Above this fleet size we drop per-satellite SVG markers/labels/tooltips and
// draw lightweight canvas dots instead, so 1K / 10K stays responsive.
const SVG_MARKER_LIMIT = 100;
// Per-satellite ID labels are only legible for the small default fleet.
const LABEL_LIMIT = 12;

// Playback speed presets.
const SPEED_OPTIONS = [0.25, 0.5, 1, 2] as const;
type Speed = (typeof SPEED_OPTIONS)[number];

// A single Play accumulates exactly this many orbital passes worth of coverage
// (measured in simulated time, not wall-clock) and then auto-stops, so every
// Play yields the same finished map regardless of the chosen playback speed.
const TARGET_PASSES = 10;

// --- Coverage heatmap --------------------------------------------------------
// Coverage accumulates into a coarse screen-space grid: each frame every
// satellite stamps delivered capacity (per-sat capacity x dwell time) into the
// cells under its footprint. The grid is rendered as deepening shades of blue,
// so spots with more passes / longer dwell paint darker.
const CELL = 4; // grid cell size in screen px
const GRID_W = WIDTH / CELL; // 180
const GRID_H = HEIGHT / CELL; // 90
// Saturation scale: a spot deepens toward navy after roughly this many
// dwell-seconds of default-capacity coverage (t = 1 - exp(-value / SCALE)).
// Higher = each satellite pass deposits a fainter trail, needing more passes/
// dwell before a spot reads solid. Only the saturation rate changes — the
// colour ramp, per-cell alpha mapping, and legend are all unchanged.
const COVERAGE_SCALE = 150;
// Cap total per-frame stamps so huge fleets stay smooth; excess fleets are
// covered by striding across frames (weight is compensated so the rate holds).
const STAMP_BUDGET = 180_000;
// Light -> deep blue ramp used to colour the accumulated coverage.
const RAMP: Array<[number, [number, number, number]]> = [
  [0.0, [186, 230, 253]], // sky-200
  [0.35, [96, 165, 250]], // blue-400
  [0.7, [37, 99, 235]], // blue-600
  [1.0, [30, 58, 138]], // blue-900
];

// --- Map rendering palettes --------------------------------------------------
// Two coverage rendering styles. In both, the continent outlines and the
// lat/long grid are drawn ABOVE the coverage so the world shape always reads.
// The dark style is a high-contrast field: light continents + grid over a dark
// background with the bright blue coverage glowing on top.
interface MapColors {
  /** Map container / export canvas background. */
  bg: string;
  /** Land fill drawn BELOW the coverage (gives the landmass body). */
  baseLand: string;
  baseLandOpacity: number;
  /** Continent outline drawn ABOVE the coverage. */
  topLand: string;
  topLandOpacity: number;
  topLandWidth: number;
  /** Lat/long graticule drawn ABOVE the coverage. */
  topGrid: string;
  topGridOpacity: number;
  topGridWidth: number;
  /** Export header + legend text colours. */
  headerTitle: string;
  headerSub: string;
  legendStroke: string;
  legendLabel: string;
  legendSub: string;
}

const LIGHT_MAP_COLORS: MapColors = {
  bg: "#f8fafc",
  baseLand: "#e2e8f0",
  baseLandOpacity: 1,
  topLand: "#475569",
  topLandOpacity: 0.5,
  topLandWidth: 0.5,
  topGrid: "#94a3b8",
  topGridOpacity: 0.35,
  topGridWidth: 0.5,
  headerTitle: "#0f172a",
  headerSub: "#64748b",
  legendStroke: "rgba(148,163,184,0.6)",
  legendLabel: "#0f172a",
  legendSub: "#64748b",
};

const DARK_MAP_COLORS: MapColors = {
  bg: "#0b1120",
  baseLand: "#64748b",
  baseLandOpacity: 0.5,
  topLand: "#e2e8f0",
  topLandOpacity: 0.7,
  topLandWidth: 0.6,
  topGrid: "#94a3b8",
  topGridOpacity: 0.4,
  topGridWidth: 0.5,
  headerTitle: "#f1f5f9",
  headerSub: "#94a3b8",
  legendStroke: "rgba(148,163,184,0.5)",
  legendLabel: "#e2e8f0",
  legendSub: "#94a3b8",
};

interface FleetSat {
  id: string;
  named: boolean; // shown with marker + tooltip at small counts
  launched: boolean;
  geo: boolean;
  inclRad: number;
  raan: number; // ascending-node longitude (deg); for GEO this is the fixed lon
  u0: number; // argument of latitude at t=0 (radians)
  train?: boolean; // rides the shared Cape Canaveral trail (default LEO fleet)
  theta?: number; // fixed along-track offset on that shared trail (radians)
  trainIndex?: number; // 0 = lead (SAT-001); used to reveal the train in order
  trainSpacingRad?: number; // per-fleet along-track spacing (radians) for reveal ordering
  lonOffset?: number; // per-pass westward ascending-node offset (deg) for multi-pass fleets
}

function wrapLon(lon: number): number {
  let l = (((lon + 180) % 360) + 360) % 360 - 180;
  if (l === -180) l = 180;
  return l;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Orbital period (seconds) for a near-circular orbit at the given altitude. */
function orbitalPeriodS(altKm: number): number {
  const a = R_EARTH_KM + altKm;
  return 2 * Math.PI * Math.sqrt((a * a * a) / MU);
}

/** Sub-satellite point at a given orbital phase (radians advanced from u0). */
function groundTrack(
  inclRad: number,
  raan: number,
  u0: number,
  phase: number,
  precessionDeg: number
): { lat: number; lon: number } {
  return sharedGroundTrack(inclRad, raan, u0, phase, precessionDeg);
}

/**
 * Warp a linear (constant-pace) orbital phase into one that lingers at the ±53°
 * turning points (slow at the far north/south, quick across the equator) while
 * adding exactly 2π per orbit so longitude precession stays exact.
 */
function easeOrbitPhase(rawPhase: number, u0: number): number {
  return sharedEasePhase(rawPhase, u0);
}

// --- Shared "train" trail (default LEO fleet only) ---------------------------
// The default fleet rides ONE inclined ground track whose ascending pass runs
// over Cape Canaveral, Florida. A single monotonic master phase advances the
// whole train; each satellite holds a FIXED along-track offset (theta) and is
// mapped through the SAME swing-warp below. Because that warp is monotonic and
// the offsets are constant, spacing/order is preserved — no satellite can
// overtake another — and they all slow at the same ±53° turning points. The
// track is anchored (ground-repeating, no westward drift), so every satellite
// passes directly over the Cape on each lap.
const CAPE_CANAVERAL_LAT_DEG = 28.5;
const CAPE_CANAVERAL_LON_DEG = -80.6;
// Argument of latitude where the shared track crosses the Cape's latitude on the
// ascending (northbound) pass.
const TRAIN_LAUNCH_U = Math.asin(
  clamp(
    Math.sin((CAPE_CANAVERAL_LAT_DEG * Math.PI) / 180) / Math.sin(INCLINATION_RAD),
    -1,
    1
  )
);
// Shared ascending-node longitude chosen so the launch point sits over the Cape.
const TRAIN_RAAN =
  CAPE_CANAVERAL_LON_DEG -
  Math.atan2(
    Math.cos(INCLINATION_RAD) * Math.sin(TRAIN_LAUNCH_U),
    Math.cos(TRAIN_LAUNCH_U)
  ) *
    DEG;
// Fixed along-track spacing between consecutive train satellites (radians),
// per fleet size: 10 satellites fill the orbit evenly (360°/10 = 36°), while
// the 13-satellite train uses a specified 20° spacing.
const TRAIN_SPACING_10_RAD = (36 * Math.PI) / 180;
const TRAIN_SPACING_13_RAD = (20 * Math.PI) / 180;

// --- Multi-pass coverage fleet (60-satellite mode) --------------------------
// The 60-satellite option replicates the inclined Cape Canaveral ground track
// into 4 parallel passes of 15 satellites each. Within a pass the 15 sats are
// spread evenly around the FULL orbit (360°/15 = 24° along-track) so each pass
// is a complete ring rather than a clustered train. Successive passes drift
// WESTWARD in ascending-node longitude so the 4 tracks together sweep the US
// East→West coast and, being 53°-inclined, fill most of North America and
// Europe on the coverage heatmap.
const MULTI_PASS_FLEET_SIZE = 60;
const MULTI_PASS_COUNT = 4;
const MULTI_PASS_SATS_EACH = 15;
// Westward ascending-node offset (deg) between consecutive passes. With the
// lead pass anchored over Cape Canaveral (~-80.6°), four passes step out to
// ~-128° — Florida across to the US West coast.
const MULTI_PASS_LON_STEP_DEG = 16;

/**
 * Single shared swing-warp W(x) = x + (SWING/2)·sin(2x). Monotonic while
 * SWING < 1, advances exactly 2π per orbit, and lingers at the ±53° peaks.
 */
function swingWarp(x: number): number {
  return x + (SWING_EASING / 2) * Math.sin(2 * x);
}

/** Invert {@link swingWarp} (Newton) so the lead satellite starts exactly at a
 * desired argument of latitude. */
function invertSwingWarp(targetU: number): number {
  let x = targetU;
  for (let i = 0; i < 8; i++) {
    const f = swingWarp(x) - targetU;
    const df = 1 + SWING_EASING * Math.cos(2 * x);
    x -= f / df;
  }
  return x;
}

// theta of the lead satellite so that at master phase 0 it sits exactly at the
// Cape Canaveral launch point; trailing satellites subtract a fixed spacing.
const TRAIN_LEAD_THETA = invertSwingWarp(TRAIN_LAUNCH_U);

/**
 * Sub-satellite point for a train satellite at a given shared master phase.
 * `theta` is the satellite's fixed along-track offset; the warp is keyed to the
 * SHARED phase (theta + masterPhase), never to per-satellite state, so ordering
 * is preserved and the whole train decelerates together at the turning points.
 *
 * The track is ANCHORED (ground-repeating): there is no westward precession, so
 * the path retraces itself every lap and the ascending pass always crosses Cape
 * Canaveral. That guarantees every train satellite passes exactly over the Cape
 * each orbit — and so appears exactly over Florida the moment it is revealed.
 */
function trainGroundTrack(
  theta: number,
  masterPhase: number,
  lonOffset: number = 0
): { lat: number; lon: number } {
  return sharedTrainTrack(theta, masterPhase, lonOffset);
}

/**
 * A train satellite has "launched from Cape Canaveral" once the shared master
 * phase has advanced enough for it to swing up to the lead's launch point. Each
 * member reaches that point exactly when masterPhase = trainIndex · spacing, and
 * because the track is anchored (no westward drift) it appears EXACTLY over Cape
 * Canaveral, Florida, the moment it is revealed — they pop in one by one at the
 * launch point and then follow the train. Before that they stay hidden; at
 * master phase 0 only the lead (SAT-001) is visible, sitting on the Cape.
 */
function isTrainRevealed(sat: FleetSat, masterPhase: number): boolean {
  if (!sat.train) return true;
  return (
    masterPhase >=
    (sat.trainIndex ?? 0) * (sat.trainSpacingRad ?? TRAIN_SPACING_10_RAD)
  );
}

/** Interpolate the blue ramp at normalized intensity t (0..1). */
function rampColor(t: number): [number, number, number] {
  const x = clamp(t, 0, 1);
  for (let i = 1; i < RAMP.length; i++) {
    if (x <= RAMP[i][0]) {
      const [t0, c0] = RAMP[i - 1];
      const [t1, c1] = RAMP[i];
      const f = (x - t0) / (t1 - t0 || 1);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

interface StampOffset {
  dx: number;
  dy: number;
  fall: number;
}

/** Precompute a circular footprint kernel of the given cell radius. */
function buildKernel(radiusCells: number): StampOffset[] {
  const r = Math.max(0.6, radiusCells);
  const ri = Math.ceil(r);
  const offs: StampOffset[] = [];
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dx = -ri; dx <= ri; dx++) {
      const d = Math.hypot(dx, dy);
      if (d <= r) offs.push({ dx, dy, fall: 1 - (d / r) * 0.85 });
    }
  }
  return offs;
}

// SVG presentation properties copied inline when exporting the map to a raster
// image (Tailwind classes don't survive serialization).
const EXPORT_STYLE_PROPS = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "color",
  "font-size",
  "font-weight",
  "font-family",
  "text-anchor",
];

function inlineComputedStyles(source: Element, target: Element) {
  const computed = window.getComputedStyle(source);
  let style = "";
  for (const prop of EXPORT_STYLE_PROPS) {
    const value = computed.getPropertyValue(prop);
    if (value) style += `${prop}:${value};`;
  }
  target.setAttribute("style", style);
  const sourceChildren = source.children;
  const targetChildren = target.children;
  for (let i = 0; i < sourceChildren.length; i++) {
    const t = targetChildren[i];
    if (t) inlineComputedStyles(sourceChildren[i], t);
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const handler = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return reduced;
}

/** Speed + reliability legend mapping the blue coverage scale to bands. */
function CoverageLegend() {
  const gradient = `linear-gradient(to right, ${RAMP.map(
    ([t, c]) => `rgb(${c[0]},${c[1]},${c[2]}) ${Math.round(t * 100)}%`
  ).join(", ")})`;
  return (
    <div
      className="mt-2 rounded-md border bg-card/60 p-2"
      data-testid="coverage-legend"
    >
      <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-muted-foreground">
        <span>Lower speed / reliability</span>
        <span>Higher speed / reliability</span>
      </div>
      <div
        className="h-2.5 w-full rounded-sm"
        style={{ background: gradient }}
        aria-hidden
      />
      <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
        {COVERAGE_BANDS.map((b) => (
          <div key={b.label} className="flex items-center gap-1.5 text-[10px]">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
              style={{ backgroundColor: b.color }}
            />
            <span className="leading-tight">
              <span className="font-semibold text-foreground">{b.label}</span>
              <span className="block text-muted-foreground tabular-nums">
                {b.speed} · {b.reliability}
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Configurable satellite coverage simulation. A pre-PLAY setup panel lets an
 * operator choose array size (footprint width), altitude (LEO/GEO), fleet size
 * and per-satellite capacity before the animation begins. After PLAY each
 * satellite advances on its own orbit at a constant sky pace; ground coverage
 * accumulates into a capacity-weighted blue heatmap. Purely a front-end mock.
 */
export function SatelliteOrbitMap({
  satellites,
  pendingSatellites = [],
  launchedIds,
  onLaunch,
  onLaunchAll,
  onReset,
  lockedPreset = false,
  className = "",
}: SatelliteOrbitMapProps) {
  const reducedMotion = usePrefersReducedMotion();

  // --- Setup config (editable only while idle) ---
  const [arraySize, setArraySize] = useState(DEFAULT_ARRAY_SIZE);
  const [altitudeType, setAltitudeType] = useState<AltitudeType>("LEO");
  const [leoAltitude, setLeoAltitude] = useState(DEFAULT_LEO_ALTITUDE_KM);
  const [count, setCount] = useState<number>(SATELLITE_COUNT_OPTIONS[0]);
  const [perSatCapacity, setPerSatCapacity] = useState(
    DEFAULT_PER_SAT_CAPACITY_GBPS
  );

  // --- Playback state ---
  const [started, setStarted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [finished, setFinished] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [showFull, setShowFull] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [selected, setSelected] = useState<string | null>(null);
  const [liveLink, setLiveLink] = useState<string | null>(null);
  const [liveError, setLiveError] = useState("");
  const clockRef = useRef<OrbitClock>({ anchorMs: Date.now(), elapsedMs: 0, running: false, speed: 1, durationMs: 600000 });
  const sessionsRef = useRef(new Map<string, { state: OrbitSession; channel: BroadcastChannel }>());
  // Coverage rendering style. Defaults to follow the app's dark theme, but the
  // user can flip it with the explicit Dark/Light toggle in the controls.
  const [darkMap, setDarkMap] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark")
  );
  const mapColors = darkMap ? DARK_MAP_COLORS : LIGHT_MAP_COLORS;

  const rafRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const frameRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseSvgRef = useRef<SVGSVGElement | null>(null);
  const accumRef = useRef<Float32Array>(new Float32Array(GRID_W * GRID_H));
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const imageDataRef = useRef<ImageData | null>(null);

  const altKm = altitudeType === "GEO" ? GEO_ALTITUDE_KM : leoAltitude;
  const totalCapacity = count * perSatCapacity;
  const usePropFleet = count === SATELLITE_COUNT_OPTIONS[0];
  const useSvgMarkers = count <= SVG_MARKER_LIMIT;
  const showLabels = count <= LABEL_LIMIT;

  const { landPath, graticulePath, spherePath, project } = useMemo(() => {
    const projection = geoNaturalEarth1().fitSize([WIDTH, HEIGHT], {
      type: "Sphere",
    } as any);
    const path = geoPath(projection);
    const land = feature(landData as any, (landData as any).objects.land) as any;
    return {
      landPath: path(land) || "",
      graticulePath: path(geoGraticule10()) || "",
      spherePath: path({ type: "Sphere" } as any) || "",
      project: (lon: number, lat: number) => projection([lon, lat]) ?? null,
    };
  }, []);

  // Stable per-position signature so usage ticks (which swap the satellites
  // array reference) don't rebuild the orbit fleet.
  const geometryKey = useMemo(
    () =>
      usePropFleet
        ? satellites.map((s) => `${s.id}:${s.latitude}:${s.longitude}`).join("|")
        : `gen:${count}`,
    [usePropFleet, satellites, count]
  );

  // Tooltip data lookup (data share by id) — independent of orbit geometry.
  const dataShareById = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of satellites) m.set(s.id, s.dataSharePct);
    return m;
  }, [satellites]);

  const fleet = useMemo<FleetSat[]>(() => {
    const geo = altitudeType === "GEO";
    const out: FleetSat[] = [];
    if (usePropFleet) {
      satellites.forEach((s, i) => {
        if (geo) {
          out.push({
            id: s.id,
            named: true,
            launched: launchedIds?.has(s.id) ?? false,
            geo: true,
            inclRad: 0,
            raan: s.longitude,
            u0: 0,
          });
        } else {
          // Shared Cape Canaveral trail: every default LEO satellite rides the
          // one track, spaced evenly by index so they read as a single train
          // (SAT-001 at the launch point, the rest trailing behind it).
          out.push({
            id: s.id,
            named: true,
            launched: launchedIds?.has(s.id) ?? false,
            geo: false,
            inclRad: INCLINATION_RAD,
            raan: TRAIN_RAAN,
            u0: 0,
            train: true,
            theta: TRAIN_LEAD_THETA - i * TRAIN_SPACING_10_RAD,
            trainIndex: i,
            trainSpacingRad: TRAIN_SPACING_10_RAD,
          });
        }
      });
      return out;
    }
    // 13-satellite mode: same single Cape Canaveral train as the default 10,
    // just extended to 13 members with a tighter fixed 20° along-track spacing.
    // Satellites pop in one-by-one over Florida exactly like the default fleet.
    if (count === 13 && !geo) {
      for (let i = 0; i < 13; i++) {
        out.push({
          id: `SAT-${String(i + 1).padStart(3, "0")}`,
          named: false,
          launched: false,
          geo: false,
          inclRad: INCLINATION_RAD,
          raan: TRAIN_RAAN,
          u0: 0,
          train: true,
          theta: TRAIN_LEAD_THETA - i * TRAIN_SPACING_13_RAD,
          trainIndex: i,
          trainSpacingRad: TRAIN_SPACING_13_RAD,
        });
      }
      return out;
    }
    // 60-satellite mode: 4 westward-drifted passes of 15, each pass a full ring
    // of evenly-spaced satellites riding the inclined Cape Canaveral track shape.
    // (GEO at this count falls through to the generic equatorial spread below.)
    if (count === MULTI_PASS_FLEET_SIZE && !geo) {
      for (let p = 0; p < MULTI_PASS_COUNT; p++) {
        const lonOffset = -p * MULTI_PASS_LON_STEP_DEG;
        for (let j = 0; j < MULTI_PASS_SATS_EACH; j++) {
          const idx = p * MULTI_PASS_SATS_EACH + j;
          out.push({
            id: `SAT-${String(idx + 1).padStart(3, "0")}`,
            named: false,
            launched: false,
            geo: false,
            inclRad: INCLINATION_RAD,
            raan: TRAIN_RAAN,
            u0: 0,
            train: true,
            // Even full-orbit spacing within the pass (24° along-track); no
            // trainIndex so every pass is revealed immediately (no Cape stagger).
            theta: TRAIN_LEAD_THETA + (j * 2 * Math.PI) / MULTI_PASS_SATS_EACH,
            lonOffset,
          });
        }
      }
      return out;
    }
    for (let i = 0; i < count; i++) {
      const id = `SAT-${String(i + 1).padStart(3, "0")}`;
      if (geo) {
        const lon = wrapLon(((i + 0.5) / count) * 360 - 180);
        out.push({ id, named: false, launched: false, geo: true, inclRad: 0, raan: lon, u0: 0 });
      } else {
        const raan = wrapLon(i * GOLDEN_ANGLE_DEG);
        const u0 = ((i * GOLDEN_FRACTION) % 1) * 2 * Math.PI;
        out.push({
          id,
          named: false,
          launched: false,
          geo: false,
          inclRad: INCLINATION_RAD,
          raan,
          u0,
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geometryKey, altitudeType, count, launchedIds]);

  // Footprint: array size widens the cone; altitude scales it geometrically.
  const footprintKernel = useMemo(() => {
    const altScale = Math.sqrt((R_EARTH_KM + altKm) / (R_EARTH_KM + BASE_ALT_KM));
    const footprintDeg = arraySize * 1.4 * altScale;
    const footprintPx = footprintDeg * (HEIGHT / 180);
    return buildKernel(footprintPx / CELL);
  }, [arraySize, altKm]);

  const animPeriodMs = useMemo(
    () => BASE_ORBIT_MS * (orbitalPeriodS(altKm) / orbitalPeriodS(BASE_ALT_KM)),
    [altKm]
  );
  const precessionDeg = useMemo(
    () => 360 * (orbitalPeriodS(altKm) / SIDEREAL_DAY_S),
    [altKm]
  );
  const publishSessions = useCallback(() => {
    for (const { state, channel } of sessionsRef.current.values()) {
      state.clock = { ...clockRef.current };
      state.sequence++;
      state.updatedAt = Date.now();
      try { localStorage.setItem(storageKey(state.id), JSON.stringify(state)); } catch { /* connected viewers still receive state */ }
      channel.postMessage({ type: "state", state });
    }
  }, []);

  // Setup is editable before Play, including after a marker was selected.
  // Invalidate BEFORE publishing a changed period/duration into old sessions.
  const configurationKey = `${geometryKey}:${altitudeType}:${altKm}:${count}`;
  const sessionConfigurationRef = useRef(configurationKey);
  useEffect(() => {
    if (sessionConfigurationRef.current === configurationKey) return;
    sessionConfigurationRef.current = configurationKey;
    for (const { channel } of sessionsRef.current.values()) {
      channel.postMessage({ type: "closed" });
      channel.close();
    }
    sessionsRef.current.clear();
    setSelected(null);
    setLiveLink(null);
    setLiveError("");
  }, [configurationKey]);

  useEffect(() => {
    const change = () => {
      setVisible(!document.hidden);
      setHovered(null);
    };
    document.addEventListener("visibilitychange", change);
    const heartbeat = window.setInterval(() => {
      for (const { channel } of sessionsRef.current.values()) channel.postMessage({ type: "alive" });
    }, 2000);
    const close = () => {
      for (const { channel } of sessionsRef.current.values()) {
        channel.postMessage({ type: "closed" });
        channel.close();
      }
      sessionsRef.current.clear();
    };
    window.addEventListener("pagehide", close);
    return () => {
      close();
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", change);
      window.removeEventListener("pagehide", close);
    };
  }, []);

  // The logical clock belongs to the source map, not to animation frames.
  // Hover is presentation-only now that persistent details replace frozen tooltips.
  useEffect(() => {
    clockRef.current = anchorClock(clockRef.current, {
      running: started && !paused && !reducedMotion,
      speed, durationMs: TARGET_PASSES * animPeriodMs,
      ...(!started || reducedMotion ? { elapsedMs: 0 } : {}),
    });
    publishSessions();
  }, [started, paused, speed, reducedMotion, animPeriodMs, publishSessions]);

  const selectSatellite = (sat: FleetSat) => {
    setSelected(sat.id);
    setHovered(null);
    setLiveError("");
    try {
      if (!("BroadcastChannel" in window)) throw new Error("This browser cannot synchronize tabs.");
      let session = sessionsRef.current.get(sat.id);
      if (!session) {
        const id = crypto.randomUUID();
        const state: OrbitSession = { version: 1, id, sequence: 0, updatedAt: Date.now(),
          clock: { ...clockRef.current }, satellite: { id: sat.id, geo: sat.geo, inclRad: sat.inclRad,
            raan: sat.raan, u0: sat.u0, train: sat.train, theta: sat.theta, lonOffset: sat.lonOffset },
          altitudeKm: altKm, periodMs: animPeriodMs };
        const channel = new BroadcastChannel(`satellite-orbit:${id}`);
        session = { state, channel };
        sessionsRef.current.set(sat.id, session);
        channel.onmessage = (event) => {
          if (event.data?.type === "hello") {
            channel.postMessage({ type: "alive" });
            channel.postMessage({ type: "state", state });
          }
        };
      }
      localStorage.setItem(storageKey(session.state.id), JSON.stringify(session.state));
      setLiveLink(`/satellite-view.html#${session.state.id}`);
    } catch {
      setLiveLink(null);
      setLiveError("Live view needs browser storage and cross-tab messaging. Enable them and select the satellite again.");
    }
  };
  const capacityRatio = perSatCapacity / DEFAULT_PER_SAT_CAPACITY_GBPS;
  const stride = useMemo(
    () => Math.max(1, Math.ceil((fleet.length * footprintKernel.length) / STAMP_BUDGET)),
    [fleet.length, footprintKernel.length]
  );

  const computeGroundXY = useCallback(
    (sat: FleetSat, rawPhase: number): [number, number] | null => {
      if (sat.geo) return project(sat.raan, 0);
      if (sat.train) {
        const { lat, lon } = trainGroundTrack(sat.theta ?? 0, rawPhase, sat.lonOffset ?? 0);
        return project(lon, lat);
      }
      const eased = easeOrbitPhase(rawPhase, sat.u0);
      const { lat, lon } = groundTrack(sat.inclRad, sat.raan, sat.u0, eased, precessionDeg);
      return project(lon, lat);
    },
    [project, precessionDeg]
  );

  const stamp = useCallback(
    (accum: Float32Array, gx: number, gy: number, weight: number) => {
      const kernel = footprintKernel;
      for (let k = 0; k < kernel.length; k++) {
        const x = gx + kernel[k].dx;
        const y = gy + kernel[k].dy;
        if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) continue;
        accum[y * GRID_W + x] += weight * kernel[k].fall;
      }
    },
    [footprintKernel]
  );

  const accumulate = useCallback(
    (rawPhase: number, dtMs: number) => {
      const accum = accumRef.current;
      const f = fleet;
      const n = f.length;
      const start = frameRef.current % stride;
      frameRef.current++;
      const weight = capacityRatio * (dtMs / 1000) * stride;
      for (let i = start; i < n; i += stride) {
        // Skip train members that haven't reached Florida yet — they're hidden,
        // so they shouldn't paint coverage either.
        if (!isTrainRevealed(f[i], rawPhase)) continue;
        const xy = computeGroundXY(f[i], rawPhase);
        if (!xy) continue;
        const gx = (xy[0] / CELL) | 0;
        const gy = (xy[1] / CELL) | 0;
        stamp(accum, gx, gy, weight);
      }
    },
    [fleet, stride, capacityRatio, computeGroundXY, stamp]
  );

  const paintOffscreen = useCallback(() => {
    let off = offscreenRef.current;
    if (!off) {
      off = document.createElement("canvas");
      off.width = GRID_W;
      off.height = GRID_H;
      offscreenRef.current = off;
    }
    const octx = off.getContext("2d");
    if (!octx) return null;
    let img = imageDataRef.current;
    if (!img) {
      img = octx.createImageData(GRID_W, GRID_H);
      imageDataRef.current = img;
    }
    const data = img.data;
    const accum = accumRef.current;
    for (let i = 0; i < accum.length; i++) {
      const v = accum[i];
      const o = i * 4;
      if (v > 1e-4) {
        const t = 1 - Math.exp(-v / COVERAGE_SCALE);
        const [r, g, b] = rampColor(t);
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = Math.round(clamp(0.14 + 0.78 * t, 0, 0.92) * 255);
      } else {
        data[o + 3] = 0;
      }
    }
    octx.putImageData(img, 0, 0);
    return off;
  }, []);

  const drawDots = useCallback(
    (ctx: CanvasRenderingContext2D, rawPhase: number) => {
      ctx.fillStyle = "rgba(79, 70, 229, 0.85)";
      const f = fleet;
      for (let i = 0; i < f.length; i++) {
        const xy = computeGroundXY(f[i], rawPhase);
        if (!xy) continue;
        ctx.fillRect(xy[0] - 0.75, xy[1] - 0.75, 1.5, 1.5);
      }
    },
    [fleet, computeGroundXY]
  );

  const renderLive = useCallback(
    (rawPhase: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const off = paintOffscreen();
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      if (off) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(off, 0, 0, GRID_W, GRID_H, 0, 0, WIDTH, HEIGHT);
      }
      if (!useSvgMarkers) drawDots(ctx, rawPhase);
    },
    [paintOffscreen, useSvgMarkers, drawDots]
  );

  // Static (reduced-motion) coverage: integrate the SAME per-frame accumulation
  // the live loop uses, stepped across exactly TARGET_PASSES orbits. Because it
  // shares `accumulate`, reduced-motion users get a coverage map consistent with
  // the ~10 passes the animated Play settles on.
  const buildStaticAccum = useCallback(() => {
    accumRef.current.fill(0);
    frameRef.current = 0;
    // Finer sampling for small fleets (sparse footprints need more steps to keep
    // the ground track continuous); coarser for huge fleets that already overlap.
    const stepsPerOrbit = useSvgMarkers ? 360 : 120;
    const totalSteps = TARGET_PASSES * stepsPerOrbit;
    const dt = animPeriodMs / stepsPerOrbit;
    for (let i = 1; i <= totalSteps; i++) {
      const rawPhase = (2 * Math.PI * (i * dt)) / animPeriodMs;
      accumulate(rawPhase, dt);
    }
  }, [accumulate, animPeriodMs, useSvgMarkers]);

  // Idle / reset: clear coverage and draw the constellation preview (no heat).
  useEffect(() => {
    if (started) return;
    accumRef.current.fill(0);
    elapsedRef.current = 0;
    frameRef.current = 0;
    setElapsed(0);
    renderLive(0);
  }, [started, fleet, useSvgMarkers, renderLive]);

  // Running animation loop.
  useEffect(() => {
    if (!started) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!visible) return;
    if (reducedMotion) {
      buildStaticAccum();
      renderLive(0);
      setElapsed(0);
      return;
    }
    if (paused) return;

    let last = performance.now();
    // Auto-stop target measured in SIMULATED time so the finished map is the
    // same at every playback speed — speed only changes how fast we get there.
    const targetElapsed = TARGET_PASSES * animPeriodMs;
    const loop = (now: number) => {
      if (now - last < 1000 / 30) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }
      last = now;
      const nextElapsed = elapsedAt(clockRef.current);
      // Bound catch-up work after a hidden period; coverage is a sampled preview,
      // never a huge stamp at the current location for all the missing time.
      const dt = Math.min(100, Math.max(0, nextElapsed - elapsedRef.current));
      const done = nextElapsed >= targetElapsed;
      if (dt > 0) {
        elapsedRef.current = nextElapsed;
        const rawPhase = (2 * Math.PI * elapsedRef.current) / animPeriodMs;
        accumulate(rawPhase, dt);
        renderLive(rawPhase);
        if (useSvgMarkers) setElapsed(elapsedRef.current);
      }
      if (done) {
        // Settle into the paused/finished state with the full coverage shown;
        // the Download button keys off `paused` and so appears automatically.
        setFinished(true);
        setPaused(true);
        return;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [
    started,
    paused,
    visible,
    speed,
    reducedMotion,
    animPeriodMs,
    accumulate,
    renderLive,
    buildStaticAccum,
    useSvgMarkers,
  ]);

  // SVG marker positions (small counts only).
  const rawPhaseForMarkers =
    started && !reducedMotion ? (2 * Math.PI * elapsed) / animPeriodMs : 0;
  const markers = useMemo(() => {
    if (!useSvgMarkers) return [];
    return fleet
      .map((sat) => {
        // Train members stay hidden until they reach the Florida launch point.
        // Checked before projecting so hidden sats cost nothing. Skipped under
        // reduced motion, where the phase never advances past 0.
        if (!reducedMotion && !isTrainRevealed(sat, rawPhaseForMarkers)) return null;
        const xy = computeGroundXY(sat, rawPhaseForMarkers);
        if (!xy) return null;
        const ll = sat.geo
          ? { lat: 0, lon: sat.raan }
          : sat.train
          ? trainGroundTrack(sat.theta ?? 0, rawPhaseForMarkers, sat.lonOffset ?? 0)
          : groundTrack(
              sat.inclRad,
              sat.raan,
              sat.u0,
              easeOrbitPhase(rawPhaseForMarkers, sat.u0),
              precessionDeg
            );
        return {
          sat,
          x: xy[0],
          y: xy[1],
          lat: ll.lat,
          lon: ll.lon,
          dataShare: dataShareById.get(sat.id) ?? 0,
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
  }, [useSvgMarkers, fleet, computeGroundXY, rawPhaseForMarkers, precessionDeg, dataShareById, reducedMotion]);

  const pendingMarkers = useMemo(() => {
    if (!usePropFleet) return [];
    return pendingSatellites
      .map((s) => {
        const xy = project(s.longitude, s.latitude);
        if (!xy) return null;
        return { sat: s, x: xy[0], y: xy[1], lat: s.latitude, lon: s.longitude };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
  }, [usePropFleet, pendingSatellites, project]);

  const hasPending = usePropFleet && pendingSatellites.length > 0;
  const hasLaunched = (launchedIds?.size ?? 0) > 0;
  const canLaunch = typeof onLaunch === "function";
  const totalShown = fleet.length + (showFull ? pendingMarkers.length : 0);

  const handlePlay = () => {
    clockRef.current = anchorClock(clockRef.current, { elapsedMs: 0, running: !reducedMotion, speed, durationMs: TARGET_PASSES * animPeriodMs });
    publishSessions();
    accumRef.current.fill(0);
    elapsedRef.current = 0;
    frameRef.current = 0;
    setElapsed(0);
    setFinished(false);
    setPaused(false);
    setStarted(true);
  };

  const handleReconfigure = () => {
    // A new configuration is a different orbit, never silently retarget viewers.
    for (const { channel } of sessionsRef.current.values()) {
      channel.postMessage({ type: "closed" });
      channel.close();
    }
    sessionsRef.current.clear();
    setSelected(null);
    setLiveLink(null);
    setStarted(false);
    setPaused(false);
    setFinished(false);
    setShowFull(false);
  };

  const setCountTier = (n: number) => {
    setShowFull(false);
    setCount(n);
  };

  const commitLeoAltitude = (raw: string) => {
    const n = Number(raw);
    if (Number.isFinite(n)) setLeoAltitude(clamp(Math.round(n), LEO_MIN_KM, LEO_MAX_KM));
  };
  const commitArraySize = (raw: string) => {
    const n = Number(raw);
    if (Number.isFinite(n)) setArraySize(clamp(Math.round(n), ARRAY_SIZE_MIN, ARRAY_SIZE_MAX));
  };
  const commitCapacity = (raw: string) => {
    const n = Number(raw);
    if (Number.isFinite(n))
      setPerSatCapacity(clamp(Math.round(n), CAPACITY_MIN_GBPS, CAPACITY_MAX_GBPS));
  };

  // Export the current coverage map to a PNG (clean: world + heatmap + legend).
  const handleDownload = () => {
    const baseSvg = baseSvgRef.current;
    if (!baseSvg) return;
    const clone = baseSvg.cloneNode(true) as SVGSVGElement;
    inlineComputedStyles(baseSvg, clone);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(WIDTH));
    clone.setAttribute("height", String(HEIGHT));
    const background = mapColors.bg;
    const serialized = new XMLSerializer().serializeToString(clone);
    const svgUrl = URL.createObjectURL(
      new Blob([serialized], { type: "image/svg+xml;charset=utf-8" })
    );
    const heatmap = paintOffscreen();
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const headerH = 56;
      const legendH = 70;
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH * scale;
      canvas.height = (HEIGHT + headerH + legendH) * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(svgUrl);
        return;
      }
      ctx.scale(scale, scale);
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, WIDTH, HEIGHT + headerH + legendH);

      // Header.
      const stamped = new Date().toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      ctx.fillStyle = mapColors.headerTitle;
      ctx.font = "600 18px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText("Satellite coverage", 16, 26);
      ctx.fillStyle = mapColors.headerSub;
      ctx.font = "400 12px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(
        `${formatCount(count)} sats · ${altitudeType} ${formatAltitude(
          altKm
        )} · ${formatCapacity(totalCapacity)} total · Captured ${stamped}`,
        16,
        45
      );

      // Map (land fill) + heatmap behind the land outlines.
      ctx.drawImage(img, 0, headerH, WIDTH, HEIGHT);
      if (heatmap) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(heatmap, 0, 0, GRID_W, GRID_H, 0, headerH, WIDTH, HEIGHT);
      }

      // Continent outlines + graticule ON TOP of the coverage so the world
      // shape and grid stay legible instead of being painted over.
      ctx.save();
      ctx.translate(0, headerH);
      ctx.clip(new Path2D(spherePath));
      ctx.lineJoin = "round";
      ctx.globalAlpha = mapColors.topGridOpacity;
      ctx.strokeStyle = mapColors.topGrid;
      ctx.lineWidth = mapColors.topGridWidth;
      ctx.stroke(new Path2D(graticulePath));
      ctx.globalAlpha = mapColors.topLandOpacity;
      ctx.strokeStyle = mapColors.topLand;
      ctx.lineWidth = mapColors.topLandWidth;
      ctx.stroke(new Path2D(landPath));
      ctx.restore();
      ctx.globalAlpha = 1;

      // Legend: blue scale -> speed / reliability bands.
      const legendY = headerH + HEIGHT + 12;
      const barX = 16;
      const barW = WIDTH - 32;
      const barH = 12;
      const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
      for (const [t, c] of RAMP) grad.addColorStop(t, `rgb(${c[0]},${c[1]},${c[2]})`);
      ctx.fillStyle = grad;
      ctx.fillRect(barX, legendY, barW, barH);
      ctx.strokeStyle = mapColors.legendStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(barX + 0.5, legendY + 0.5, barW - 1, barH - 1);
      ctx.fillStyle = mapColors.legendSub;
      ctx.font = "400 11px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText("Lower speed / reliability", barX, legendY - 4);
      ctx.textAlign = "right";
      ctx.fillText("Higher speed / reliability", barX + barW, legendY - 4);
      ctx.textAlign = "left";
      const colW = barW / COVERAGE_BANDS.length;
      COVERAGE_BANDS.forEach((b, i) => {
        const cx = barX + colW * i + 2;
        const ty = legendY + barH + 16;
        ctx.fillStyle = mapColors.legendLabel;
        ctx.font = "600 11px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
        ctx.fillText(b.label, cx, ty);
        ctx.fillStyle = mapColors.legendSub;
        ctx.font = "400 10px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
        ctx.fillText(`${b.speed} · ${b.reliability}`, cx, ty + 13);
      });

      URL.revokeObjectURL(svgUrl);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `satellite-coverage-map-${new Date().toISOString().slice(0, 10)}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }, "image/png");
    };
    img.onerror = () => URL.revokeObjectURL(svgUrl);
    img.src = svgUrl;
  };

  return (
    <div className={`relative ${className}`} data-testid="satellite-orbit-map">
      {/* Setup panel (pre-PLAY) */}
      {!started && lockedPreset && (
        <div
          className="mb-3 flex flex-wrap items-center gap-2"
          data-testid="satellite-setup-panel-locked"
        >
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={handlePlay}
            data-testid="button-play-simulation"
          >
            <Play className="h-4 w-4" />
            Run simulation
          </Button>
          <span className="text-[11px] text-muted-foreground">
            Press Run to watch the satellite coverage simulation.
          </span>
        </div>
      )}
      {!started && !lockedPreset && (
        <div
          className="mb-3 rounded-lg border bg-card/60 p-3"
          data-testid="satellite-setup-panel"
        >
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <Settings2 className="h-4 w-4 text-indigo-600" />
            Constellation setup
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {/* Array size */}
            <div className="space-y-1.5">
              <Label htmlFor="sat-array-size" className="text-xs">
                Array size (footprint width)
              </Label>
              <Input
                id="sat-array-size"
                type="number"
                min={ARRAY_SIZE_MIN}
                max={ARRAY_SIZE_MAX}
                value={arraySize}
                onChange={(e) => setArraySize(Number(e.target.value))}
                onBlur={(e) => commitArraySize(e.target.value)}
                data-testid="input-array-size"
              />
              <p className="text-[10px] text-muted-foreground">
                {ARRAY_SIZE_MIN}–{ARRAY_SIZE_MAX}: larger fans a wider cone
              </p>
            </div>

            {/* Altitude */}
            <div className="space-y-1.5">
              <Label className="text-xs">Altitude</Label>
              <div className="flex gap-1">
                {(["LEO", "GEO"] as AltitudeType[]).map((t) => (
                  <Button
                    key={t}
                    type="button"
                    size="sm"
                    variant={altitudeType === t ? "default" : "outline"}
                    className="flex-1"
                    onClick={() => setAltitudeType(t)}
                    aria-pressed={altitudeType === t}
                    data-testid={`button-altitude-${t.toLowerCase()}`}
                  >
                    {t}
                  </Button>
                ))}
              </div>
              <Input
                type="number"
                min={LEO_MIN_KM}
                max={LEO_MAX_KM}
                value={altKm}
                disabled={altitudeType === "GEO"}
                onChange={(e) => setLeoAltitude(Number(e.target.value))}
                onBlur={(e) => commitLeoAltitude(e.target.value)}
                data-testid="input-altitude-km"
              />
              <p className="text-[10px] text-muted-foreground">
                {altitudeType === "GEO"
                  ? "Fixed 35,786 km (geostationary)"
                  : `${LEO_MIN_KM}–${LEO_MAX_KM} km`}
              </p>
            </div>

            {/* Satellite count */}
            <div className="space-y-1.5">
              <Label className="text-xs">Satellite count</Label>
              <div className="grid grid-cols-6 gap-1">
                {SATELLITE_COUNT_OPTIONS.map((n) => (
                  <Button
                    key={n}
                    type="button"
                    size="sm"
                    variant={count === n ? "default" : "outline"}
                    className="px-0 tabular-nums"
                    onClick={() => setCountTier(n)}
                    aria-pressed={count === n}
                    data-testid={`button-count-${n}`}
                  >
                    {formatCount(n)}
                  </Button>
                ))}
              </div>
              <p className="text-[10px] text-muted-foreground">
                {formatCount(count)} satellites
              </p>
            </div>

            {/* Capacity */}
            <div className="space-y-1.5">
              <Label htmlFor="sat-capacity" className="text-xs">
                Capacity / satellite (Gbps)
              </Label>
              <Input
                id="sat-capacity"
                type="number"
                min={CAPACITY_MIN_GBPS}
                max={CAPACITY_MAX_GBPS}
                value={perSatCapacity}
                onChange={(e) => setPerSatCapacity(Number(e.target.value))}
                onBlur={(e) => commitCapacity(e.target.value)}
                data-testid="input-capacity"
              />
              <p className="text-[10px] text-muted-foreground">
                Total:{" "}
                <span className="font-semibold text-foreground tabular-nums">
                  {formatCapacity(totalCapacity)}
                </span>
              </p>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              onClick={handlePlay}
              data-testid="button-play-simulation"
            >
              <Play className="h-4 w-4" />
              Play
            </Button>
            <span className="text-[11px] text-muted-foreground">
              Pick options, then press Play to run the coverage simulation.
            </span>
          </div>
        </div>
      )}

      {/* Playback controls (running) */}
      {started && (
        <div
          className="mb-2 flex flex-wrap items-center gap-2"
          data-testid="satellite-orbit-controls"
        >
          {!reducedMotion && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={finished ? handlePlay : () => setPaused((p) => !p)}
                aria-pressed={!finished && paused}
                aria-label={
                  finished
                    ? "Replay satellite animation"
                    : paused
                      ? "Play satellite animation"
                      : "Pause satellite animation"
                }
                data-testid="button-satellite-playpause"
              >
                {finished ? (
                  <RotateCcw className="h-4 w-4" />
                ) : paused ? (
                  <Play className="h-4 w-4" />
                ) : (
                  <Pause className="h-4 w-4" />
                )}
                {finished ? "Replay" : paused ? "Play" : "Pause"}
              </Button>
              {!lockedPreset && (
                <div className="flex items-center gap-1" role="group" aria-label="Animation speed">
                  {SPEED_OPTIONS.map((opt) => (
                    <Button
                      key={opt}
                      type="button"
                      size="sm"
                      variant={speed === opt ? "default" : "outline"}
                      className="px-2 tabular-nums"
                      onClick={() => setSpeed(opt)}
                      aria-pressed={speed === opt}
                      data-testid={`button-satellite-speed-${opt}`}
                    >
                      {opt}×
                    </Button>
                  ))}
                </div>
              )}
              {paused && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={handleDownload}
                  aria-label="Download coverage map image"
                  data-testid="button-download-map"
                >
                  <Download className="h-4 w-4" />
                  Download map
                </Button>
              )}
            </>
          )}
          {!lockedPreset && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => setDarkMap((d) => !d)}
              aria-pressed={darkMap}
              aria-label={darkMap ? "Switch to light coverage map" : "Switch to dark coverage map"}
              data-testid="button-toggle-dark-map"
            >
              {darkMap ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              {darkMap ? "Light" : "Dark"}
            </Button>
          )}
          {!lockedPreset && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5 text-muted-foreground"
              onClick={handleReconfigure}
              data-testid="button-reconfigure"
            >
              <Settings2 className="h-4 w-4" />
              Reconfigure
            </Button>
          )}
          {!lockedPreset && (hasPending || hasLaunched) && (
            <Button
              type="button"
              size="sm"
              variant={showFull ? "default" : "outline"}
              className="gap-1.5 sm:ml-auto"
              onClick={() => setShowFull((v) => !v)}
              aria-pressed={showFull}
              data-testid="button-full-constellation"
            >
              <Orbit className="h-4 w-4" />
              {showFull ? `Show Active ${fleet.length}` : `Full Constellation (${FULL_CONSTELLATION_SIZE})`}
            </Button>
          )}
          {showFull && onLaunchAll && hasPending && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="gap-1.5 border-indigo-300 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500 dark:text-indigo-300"
              onClick={onLaunchAll}
              data-testid="button-launch-all"
            >
              <Rocket className="h-4 w-4" />
              Launch all ({pendingSatellites.length})
            </Button>
          )}
          {showFull && onReset && hasLaunched && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5 text-muted-foreground"
              onClick={onReset}
              data-testid="button-reset-launches"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
        </div>
      )}

      {started && (
        <div
          className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground"
          data-testid="satellite-orbit-legend"
        >
          <span className="tabular-nums">
            {formatCount(count)} satellites · {altitudeType} {formatAltitude(altKm)}
          </span>
          <span className="tabular-nums">
            {formatCapacity(perSatCapacity)}/sat · {formatCapacity(totalCapacity)} total
          </span>
          {showFull && hasPending && (
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-slate-400 bg-slate-300 dark:border-slate-500 dark:bg-slate-600" />
              Not launched yet ({pendingSatellites.length})
            </span>
          )}
          <span className="tabular-nums">Showing {totalShown}</span>
        </div>
      )}

      {/* Map stack: base SVG (land fill) + coverage canvas + marker SVG overlay
          (continent outlines + grid drawn ABOVE the coverage, then markers). */}
      <div
        className="relative w-full overflow-hidden rounded-md border"
        style={{ aspectRatio: `${WIDTH} / ${HEIGHT}`, backgroundColor: mapColors.bg }}
      >
        <svg
          ref={baseSvgRef}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="absolute inset-0 h-full w-full"
          role="img"
          aria-label="Map of satellite ground positions"
          style={{ backgroundColor: mapColors.bg }}
        >
          <defs>
            <clipPath id="globe-clip">
              <path d={spherePath} />
            </clipPath>
          </defs>
          {/* Land BODY only — sits below the coverage heatmap. Outlines + grid
              are drawn on top in the marker overlay so the world stays legible. */}
          <path
            d={landPath}
            fill={mapColors.baseLand}
            fillOpacity={mapColors.baseLandOpacity}
            stroke="none"
            clipPath="url(#globe-clip)"
          />
        </svg>

        <canvas
          ref={canvasRef}
          width={WIDTH}
          height={HEIGHT}
          className="pointer-events-none absolute inset-0 h-full w-full"
          data-testid="satellite-coverage-canvas"
        />

        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="absolute inset-0 h-full w-full"
          aria-hidden
        >
          {/* Continent outlines + lat/long grid ABOVE the coverage. */}
          <g clipPath="url(#globe-clip)" className="pointer-events-none">
            <path
              d={graticulePath}
              fill="none"
              stroke={mapColors.topGrid}
              strokeOpacity={mapColors.topGridOpacity}
              strokeWidth={mapColors.topGridWidth}
            />
            <path
              d={landPath}
              fill="none"
              stroke={mapColors.topLand}
              strokeOpacity={mapColors.topLandOpacity}
              strokeWidth={mapColors.topLandWidth}
              strokeLinejoin="round"
            />
          </g>

          {showFull && (
            <g clipPath="url(#globe-clip)">
              {pendingMarkers.map(({ sat, x, y }) => {
                const isHovered = hovered === sat.id;
                return (
                  <g
                    key={sat.id}
                    transform={`translate(${x}, ${y})`}
                    className={canLaunch ? "cursor-pointer" : "cursor-default"}
                    onMouseEnter={() => setHovered(sat.id)}
                    onMouseLeave={() => setHovered(null)}
                    onClick={canLaunch ? () => onLaunch?.(sat.id) : undefined}
                    onKeyDown={
                      canLaunch
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onLaunch?.(sat.id);
                            }
                          }
                        : undefined
                    }
                    role={canLaunch ? "button" : undefined}
                    tabIndex={canLaunch ? 0 : undefined}
                    aria-label={canLaunch ? `Launch ${sat.id}` : undefined}
                    data-testid={`satellite-marker-${sat.id}`}
                  >
                    {canLaunch && isHovered && (
                      <circle r={7} className="fill-indigo-400" opacity={0.25} />
                    )}
                    <circle
                      r={3.5}
                      className="fill-slate-300 stroke-slate-400 dark:fill-slate-600 dark:stroke-slate-500"
                      strokeWidth={1}
                      strokeDasharray="1.5 1.5"
                      opacity={isHovered ? 0.95 : 0.6}
                    />
                  </g>
                );
              })}
            </g>
          )}

          <g clipPath="url(#globe-clip)">
            {markers.map(({ sat, x, y }) => {
              const isActive = hovered === sat.id;
              return (
                <g
                  key={sat.id}
                  transform={`translate(${x}, ${y})`}
                  className="cursor-pointer"
                  role="button"
                  tabIndex={0}
                  aria-label={`Select ${sat.id} simulated satellite`}
                  aria-pressed={selected === sat.id}
                  onClick={() => selectSatellite(sat)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      selectSatellite(sat);
                    }
                  }}
                  onMouseEnter={() => setHovered(sat.id)}
                  onMouseLeave={() => setHovered(null)}
                  data-testid={`satellite-marker-${sat.id}`}
                >
                  {sat.launched && (
                    <circle
                      r={MARKER_RADIUS + 4}
                      fill="none"
                      className="stroke-indigo-400 animate-pulse"
                      strokeWidth={1.5}
                      opacity={0.8}
                    />
                  )}
                  <circle
                    r={MARKER_RADIUS + 6}
                    className="fill-indigo-500"
                    opacity={isActive ? MARKER_BUBBLE_OPACITY : 0.12}
                  />
                  <circle
                    r={MARKER_RADIUS}
                    className="fill-indigo-500 stroke-white dark:stroke-slate-900"
                    strokeWidth={1.5}
                    opacity={0.95}
                  />
                  {showLabels && isActive && (
                    <text
                      y={-MARKER_RADIUS - 5}
                      textAnchor="middle"
                      className="fill-indigo-700 dark:fill-indigo-300 font-semibold"
                      style={{ fontSize: 11 }}
                    >
                      {sat.id}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        {selected && (
          <section aria-label="Selected simulated satellite" className="relative z-10 m-2 rounded-md border bg-card p-3 text-sm">
            <strong>{selected}</strong>
            <p>Simulated orbit — not live satellite video.</p>
            <p>{formatAltitude(altKm)} above the reference ellipsoid. Coordinates follow simulation time.</p>
            <p className="text-xs text-muted-foreground">Controls stay in this map. Hidden tabs keep orbital time; coverage sampling pauses while hidden.</p>
            {liveLink && <a className="inline-block py-2 underline font-medium" href={liveLink} target="_blank" rel="noopener noreferrer"
              onClick={() => { setHovered(null); publishSessions(); }}>Live view · Simulated<span className="sr-only"> (opens in a new tab)</span></a>}
            {liveError && <p role="alert">{liveError}</p>}
            <button className="ml-4 underline" onClick={() => { setSelected(null); setLiveLink(null); }}>Close details</button>
          </section>
        )}

        {/* Tooltips (small counts only) */}
        {markers.map(({ sat, x, y, lat, lon, dataShare }) =>
          hovered === sat.id ? (
            <div
              key={`tip-${sat.id}`}
              className="pointer-events-none absolute z-10 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
              style={{
                left: `${(x / WIDTH) * 100}%`,
                top: `${(y / HEIGHT) * 100}%`,
                transform: "translate(-50%, calc(-100% - 14px))",
              }}
              data-testid={`satellite-tooltip-${sat.id}`}
            >
              <div className="font-semibold text-indigo-600">{sat.id}</div>
              <div className="text-muted-foreground tabular-nums">{formatCoord(lat, lon)}</div>
              <div className="text-muted-foreground tabular-nums">
                {formatAltitude(altKm)}
                {sat.named ? ` · ${dataShare}% data` : ""}
              </div>
            </div>
          ) : null
        )}

        {showFull &&
          pendingMarkers.map(({ sat, x, y, lat, lon }) =>
            hovered === sat.id ? (
              <div
                key={`tip-${sat.id}`}
                className="pointer-events-none absolute z-10 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
                style={{
                  left: `${(x / WIDTH) * 100}%`,
                  top: `${(y / HEIGHT) * 100}%`,
                  transform: "translate(-50%, calc(-100% - 12px))",
                }}
                data-testid={`satellite-tooltip-${sat.id}`}
              >
                <div className="font-semibold text-slate-500 dark:text-slate-400">{sat.id}</div>
                <div className="text-muted-foreground tabular-nums">{formatCoord(lat, lon)}</div>
                <div className="text-muted-foreground">Not launched yet · 0% data</div>
                {canLaunch && (
                  <div className="mt-0.5 font-medium text-indigo-600 dark:text-indigo-400">
                    Click to launch
                  </div>
                )}
              </div>
            ) : null
          )}
      </div>

      <CoverageLegend />
    </div>
  );
}
