import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ArrowLeft,
  Smartphone,
  Wifi,
  WifiOff,
  Search,
  Play,
  Square,
  X,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Shield,
  Activity,
  Compass,
  Thermometer,
  Gauge,
  Sun,
  CheckCircle2,
  XCircle,
  Clock,
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

const MAX_DEVICES = 12;
const NO_SIGNAL_TIMEOUT_MS = 8000;
const ROLLING_WINDOW_MS = 6000;
const ANALYSIS_TICK_MS = 750;

const ALPHA_TOL_DEG = 8;
const BETA_TOL_DEG = 6;
const GAMMA_TOL_DEG = 6;
const HEADING_TOL_DEG = 12;
const BAROMETER_TOL_HPA = 0.5;
const LIGHT_TOL_LX = 5;
const TEMPERATURE_TOL_C = 1.0;

const GYRO_STILL_THRESHOLD = 0.05;
const ACCEL_STD_STILL_THRESHOLD = 0.4;
const GRAVITY_MAGNITUDE_TOL = 1.5;

const PAIR_SIGNAL_MATCH_THRESHOLD = 4;
const SIGNAL_AGREEMENT_PASS_PCT = 0.75;

const LOW_THRESHOLD = 30;
const SUSPICIOUS_THRESHOLD = 60;

const CLUSTER_COLORS = [
  { border: "border-rose-500", bg: "bg-rose-500", text: "text-rose-700 dark:text-rose-300", chip: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200" },
  { border: "border-amber-500", bg: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", chip: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  { border: "border-violet-500", bg: "bg-violet-500", text: "text-violet-700 dark:text-violet-300", chip: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200" },
  { border: "border-emerald-500", bg: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-300", chip: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
];
const INDEPENDENT_COLOR = { border: "border-border", bg: "bg-muted", text: "text-muted-foreground", chip: "bg-muted text-muted-foreground" };

type ConnectionStatus = "connecting" | "waiting" | "receiving" | "no_signal" | "disconnected";

interface SensorReading {
  accelerometer: { x: number; y: number; z: number } | null;
  gyroscope: { x: number; y: number; z: number } | null;
  magnetometer: { x: number; y: number; z: number } | null;
  orientation: { alpha: number; beta: number; gamma: number } | null;
  barometer: number | null;
  light: number | null;
  temperature: number | null;
  timestamp: number;
  source?: "live" | "simulation" | "unknown";
}

interface DeviceState {
  id: string;
  status: ConnectionStatus;
  subscribedAt: number;
  lastUpdate: number | null;
  packetCount: number;
  source: "live" | "simulation" | "unknown";
  latest: SensorReading | null;
  simulating: boolean;
  history: SensorReading[];
}

interface DeviceFeatures {
  id: string;
  online: boolean;
  stationary: boolean;
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  heading: number | null;
  barometer: number | null;
  light: number | null;
  temperature: number | null;
  gravityMagnitude: number | null;
  gyroMag: number | null;
  accelStdDev: number | null;
}

interface SignalResult {
  key: string;
  label: string;
  pass: boolean;
  agreementPct: number;
  detail: string;
}

interface RigAnalysis {
  totalDevices: number;
  onlineDevices: number;
  stationaryDevices: number;
  signals: SignalResult[];
  clusters: { id: string; deviceIds: string[]; isRig: boolean }[];
  largestRigSize: number;
  likelihood: number;
  verdict: "Low" | "Suspicious" | "High";
}

function parseDeviceIds(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,;\n\r\t]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
  );
}

function computeCompassHeading(mag: { x: number; y: number; z: number } | null): number | null {
  if (!mag) return null;
  let h = Math.atan2(mag.y, mag.x) * (180 / Math.PI);
  if (h < 0) h += 360;
  return h;
}

function vecMagnitude(v: { x: number; y: number; z: number } | null): number | null {
  if (!v) return null;
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function stdDev(nums: number[]): number {
  if (nums.length === 0) return 0;
  const mean = nums.reduce((s, n) => s + n, 0) / nums.length;
  const sq = nums.reduce((s, n) => s + (n - mean) * (n - mean), 0) / nums.length;
  return Math.sqrt(sq);
}

function angleDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

function circularMean(angles: number[]): number {
  let sx = 0, sy = 0;
  for (const a of angles) {
    const r = (a * Math.PI) / 180;
    sx += Math.cos(r);
    sy += Math.sin(r);
  }
  let mean = (Math.atan2(sy / angles.length, sx / angles.length) * 180) / Math.PI;
  if (mean < 0) mean += 360;
  return mean;
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeFeatures(d: DeviceState, now: number): DeviceFeatures {
  const online = d.status === "receiving" || d.status === "waiting";
  const inWindow = d.history.filter((r) => now - r.timestamp <= ROLLING_WINDOW_MS);

  const gyroMags = inWindow
    .map((r) => vecMagnitude(r.gyroscope))
    .filter((v): v is number => v !== null);
  const accelMags = inWindow
    .map((r) => vecMagnitude(r.accelerometer))
    .filter((v): v is number => v !== null);

  const avgGyroMag = gyroMags.length ? gyroMags.reduce((s, n) => s + n, 0) / gyroMags.length : null;
  const accelStd = accelMags.length ? stdDev(accelMags) : null;
  const avgAccelMag = accelMags.length ? accelMags.reduce((s, n) => s + n, 0) / accelMags.length : null;

  const gravityOk = avgAccelMag !== null && Math.abs(avgAccelMag - 9.81) <= GRAVITY_MAGNITUDE_TOL;
  const gyroOk = avgGyroMag !== null && avgGyroMag <= GYRO_STILL_THRESHOLD;
  const accelOk = accelStd !== null && accelStd <= ACCEL_STD_STILL_THRESHOLD;
  const stationary = !!(online && d.latest && gyroOk && accelOk && gravityOk);

  return {
    id: d.id,
    online: !!(online && d.latest),
    stationary,
    alpha: d.latest?.orientation?.alpha ?? null,
    beta: d.latest?.orientation?.beta ?? null,
    gamma: d.latest?.orientation?.gamma ?? null,
    heading: computeCompassHeading(d.latest?.magnetometer ?? null),
    barometer: d.latest?.barometer ?? null,
    light: d.latest?.light ?? null,
    temperature: d.latest?.temperature ?? null,
    gravityMagnitude: avgAccelMag,
    gyroMag: avgGyroMag,
    accelStdDev: accelStd,
  };
}

function computeAgreementCircular(values: number[], tolerance: number): { agreementPct: number; centerValue: number | null } {
  if (values.length === 0) return { agreementPct: 0, centerValue: null };
  const center = circularMean(values);
  const matches = values.filter((v) => angleDiff(v, center) <= tolerance).length;
  return { agreementPct: matches / values.length, centerValue: center };
}

function computeAgreementLinear(values: number[], tolerance: number): { agreementPct: number; centerValue: number | null } {
  if (values.length === 0) return { agreementPct: 0, centerValue: null };
  const center = median(values);
  const matches = values.filter((v) => Math.abs(v - center) <= tolerance).length;
  return { agreementPct: matches / values.length, centerValue: center };
}

function pairSignalMatchCount(a: DeviceFeatures, b: DeviceFeatures): number {
  let count = 0;
  if (a.alpha !== null && b.alpha !== null && angleDiff(a.alpha, b.alpha) <= ALPHA_TOL_DEG &&
      a.beta !== null && b.beta !== null && Math.abs(a.beta - b.beta) <= BETA_TOL_DEG &&
      a.gamma !== null && b.gamma !== null && Math.abs(a.gamma - b.gamma) <= GAMMA_TOL_DEG) {
    count++;
  }
  if (a.heading !== null && b.heading !== null && angleDiff(a.heading, b.heading) <= HEADING_TOL_DEG) count++;
  if (a.barometer !== null && b.barometer !== null && Math.abs(a.barometer - b.barometer) <= BAROMETER_TOL_HPA) count++;
  if (a.light !== null && b.light !== null && Math.abs(a.light - b.light) <= LIGHT_TOL_LX) count++;
  if (a.temperature !== null && b.temperature !== null && Math.abs(a.temperature - b.temperature) <= TEMPERATURE_TOL_C) count++;
  if (a.stationary && b.stationary) count++;
  return count;
}

function computeRigAnalysis(features: DeviceFeatures[]): RigAnalysis {
  const online = features.filter((f) => f.online);
  const stationary = online.filter((f) => f.stationary);

  const alphas = online.map((f) => f.alpha).filter((v): v is number => v !== null);
  const betas = online.map((f) => f.beta).filter((v): v is number => v !== null);
  const gammas = online.map((f) => f.gamma).filter((v): v is number => v !== null);
  const headings = online.map((f) => f.heading).filter((v): v is number => v !== null);
  const baros = online.map((f) => f.barometer).filter((v): v is number => v !== null);
  const lights = online.map((f) => f.light).filter((v): v is number => v !== null);
  const temps = online.map((f) => f.temperature).filter((v): v is number => v !== null);

  const alphaAgree = computeAgreementCircular(alphas, ALPHA_TOL_DEG);
  const betaAgree = computeAgreementLinear(betas, BETA_TOL_DEG);
  const gammaAgree = computeAgreementLinear(gammas, GAMMA_TOL_DEG);
  const orientationAgreement = (alphaAgree.agreementPct + betaAgree.agreementPct + gammaAgree.agreementPct) / 3;
  const headingAgree = computeAgreementCircular(headings, HEADING_TOL_DEG);
  const baroAgree = computeAgreementLinear(baros, BAROMETER_TOL_HPA);
  const lightAgree = computeAgreementLinear(lights, LIGHT_TOL_LX);
  const tempAgree = computeAgreementLinear(temps, TEMPERATURE_TOL_C);

  const stationaryPct = online.length > 0 ? stationary.length / online.length : 0;

  const signals: SignalResult[] = [
    {
      key: "orientation",
      label: "Devices share orientation (α/β/γ)",
      pass: orientationAgreement >= SIGNAL_AGREEMENT_PASS_PCT && online.length >= 2,
      agreementPct: orientationAgreement,
      detail: alphaAgree.centerValue !== null
        ? `center α=${alphaAgree.centerValue.toFixed(0)}°, β=${(betaAgree.centerValue ?? 0).toFixed(0)}°, γ=${(gammaAgree.centerValue ?? 0).toFixed(0)}°`
        : "no orientation data",
    },
    {
      key: "stationary",
      label: "Devices are stationary on a flat surface",
      pass: stationaryPct >= SIGNAL_AGREEMENT_PASS_PCT && stationary.length >= 2,
      agreementPct: stationaryPct,
      detail: `${stationary.length} of ${online.length} devices still`,
    },
    {
      key: "heading",
      label: "Devices share magnetometer heading",
      pass: headingAgree.agreementPct >= SIGNAL_AGREEMENT_PASS_PCT && headings.length >= 2,
      agreementPct: headingAgree.agreementPct,
      detail: headingAgree.centerValue !== null ? `center ${headingAgree.centerValue.toFixed(0)}°` : "no heading data",
    },
    {
      key: "barometer",
      label: "Devices share barometric pressure",
      pass: baroAgree.agreementPct >= SIGNAL_AGREEMENT_PASS_PCT && baros.length >= 2,
      agreementPct: baroAgree.agreementPct,
      detail: baroAgree.centerValue !== null ? `center ${baroAgree.centerValue.toFixed(2)} hPa` : "no barometer data",
    },
    {
      key: "light",
      label: "Devices share ambient light level",
      pass: lightAgree.agreementPct >= SIGNAL_AGREEMENT_PASS_PCT && lights.length >= 2,
      agreementPct: lightAgree.agreementPct,
      detail: lightAgree.centerValue !== null ? `center ${lightAgree.centerValue.toFixed(1)} lx` : "no light data",
    },
    {
      key: "temperature",
      label: "Devices share temperature",
      pass: tempAgree.agreementPct >= SIGNAL_AGREEMENT_PASS_PCT && temps.length >= 2,
      agreementPct: tempAgree.agreementPct,
      detail: tempAgree.centerValue !== null ? `center ${tempAgree.centerValue.toFixed(2)} °C` : "no temperature data",
    },
  ];

  const adjacency = new Map<string, Set<string>>();
  for (const f of online) adjacency.set(f.id, new Set());
  for (let i = 0; i < online.length; i++) {
    for (let j = i + 1; j < online.length; j++) {
      const matches = pairSignalMatchCount(online[i], online[j]);
      if (matches >= PAIR_SIGNAL_MATCH_THRESHOLD) {
        adjacency.get(online[i].id)!.add(online[j].id);
        adjacency.get(online[j].id)!.add(online[i].id);
      }
    }
  }

  const visited = new Set<string>();
  const components: string[][] = [];
  for (const f of online) {
    if (visited.has(f.id)) continue;
    const stack = [f.id];
    const comp: string[] = [];
    while (stack.length) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      comp.push(cur);
      const neighbors = adjacency.get(cur);
      if (neighbors) {
        neighbors.forEach((nb) => {
          if (!visited.has(nb)) stack.push(nb);
        });
      }
    }
    components.push(comp);
  }
  components.sort((a, b) => b.length - a.length);

  let rigCounter = 0;
  const clusters = components.map((comp) => {
    const isRig = comp.length >= 2;
    if (isRig) rigCounter++;
    return {
      id: isRig ? `Rig ${rigCounter}` : "Independent",
      deviceIds: comp,
      isRig,
    };
  });

  const largestRigSize = clusters.find((c) => c.isRig)?.deviceIds.length ?? 0;

  const overallSignalAgreement =
    (orientationAgreement + headingAgree.agreementPct + baroAgree.agreementPct + lightAgree.agreementPct + tempAgree.agreementPct) / 5;
  const rigBoost = online.length > 0 ? largestRigSize / online.length : 0;
  const rawScore = (stationaryPct * 0.35 + overallSignalAgreement * 0.4 + rigBoost * 0.25) * 100;
  const likelihood = online.length < 2 ? 0 : Math.round(Math.max(0, Math.min(100, rawScore)));

  const verdict: RigAnalysis["verdict"] =
    likelihood >= SUSPICIOUS_THRESHOLD ? "High" : likelihood >= LOW_THRESHOLD ? "Suspicious" : "Low";

  return {
    totalDevices: features.length,
    onlineDevices: online.length,
    stationaryDevices: stationary.length,
    signals,
    clusters,
    largestRigSize,
    likelihood,
    verdict,
  };
}

function StatusBadge({ status }: { status: ConnectionStatus }) {
  switch (status) {
    case "receiving":
      return (
        <Badge className="bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200 hover:bg-green-100 flex items-center gap-1">
          <Wifi className="w-3 h-3" />Receiving
        </Badge>
      );
    case "waiting":
      return (
        <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 hover:bg-amber-100 flex items-center gap-1">
          <Wifi className="w-3 h-3" />Waiting
        </Badge>
      );
    case "connecting":
      return (
        <Badge className="bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-200 hover:bg-yellow-100 flex items-center gap-1">
          <Wifi className="w-3 h-3" />Connecting
        </Badge>
      );
    case "no_signal":
      return (
        <Badge className="bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200 hover:bg-red-100 flex items-center gap-1">
          <WifiOff className="w-3 h-3" />No signal
        </Badge>
      );
    default:
      return (
        <Badge className="bg-muted text-muted-foreground hover:bg-muted flex items-center gap-1">
          <WifiOff className="w-3 h-3" />Disconnected
        </Badge>
      );
  }
}

function timeSinceLabel(ts: number | null, now: number): string {
  if (!ts) return "—";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ${s % 60}s ago`;
}

function DeviceCard({
  device,
  cluster,
  clusterColor,
  onRemove,
  onToggleSim,
  now,
}: {
  device: DeviceState;
  cluster: string | null;
  clusterColor: typeof CLUSTER_COLORS[number] | typeof INDEPENDENT_COLOR | null;
  onRemove: () => void;
  onToggleSim: () => void;
  now: number;
}) {
  const heading = computeCompassHeading(device.latest?.magnetometer ?? null);
  const borderClass = clusterColor?.border ?? "border-border";

  return (
    <Card className={`border-2 ${borderClass} transition-colors`} data-testid={`device-card-${device.id}`}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Smartphone className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="font-mono text-sm font-medium truncate" title={device.id}>{device.id}</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0"
            onClick={onRemove}
            data-testid={`button-remove-${device.id}`}
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
        <div className="flex items-center justify-between gap-2 mt-1">
          <StatusBadge status={device.status} />
          {cluster && clusterColor && (
            <Badge className={`${clusterColor.chip} text-[10px] uppercase tracking-wide border-0`} data-testid={`cluster-${device.id}`}>
              {cluster}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-xs">
        <div className="flex items-center justify-between text-muted-foreground">
          <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{timeSinceLabel(device.lastUpdate, now)}</span>
          <span>{device.packetCount} pkts</span>
        </div>

        <div className="grid grid-cols-3 gap-1 pt-1 border-t">
          <div>
            <p className="text-[10px] text-muted-foreground uppercase">α</p>
            <p className="font-mono text-xs">{device.latest?.orientation?.alpha != null ? device.latest.orientation.alpha.toFixed(0) + "°" : "—"}</p>
          </div>
          <div>
            <p className="text-[10px] text-muted-foreground uppercase">β</p>
            <p className="font-mono text-xs">{device.latest?.orientation?.beta != null ? device.latest.orientation.beta.toFixed(0) + "°" : "—"}</p>
          </div>
          <div>
            <p className="text-[10px] text-muted-foreground uppercase">γ</p>
            <p className="font-mono text-xs">{device.latest?.orientation?.gamma != null ? device.latest.orientation.gamma.toFixed(0) + "°" : "—"}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1 border-t">
          <Activity className="w-3 h-3 text-muted-foreground" />
          <span className="text-[11px]">
            Motion:{" "}
            <span className={device.latest && (vecMagnitude(device.latest.gyroscope) ?? 0) <= GYRO_STILL_THRESHOLD ? "text-green-600 dark:text-green-400 font-medium" : "text-amber-600 dark:text-amber-400 font-medium"}>
              {device.latest ? ((vecMagnitude(device.latest.gyroscope) ?? 0) <= GYRO_STILL_THRESHOLD ? "still" : "moving") : "—"}
            </span>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1 text-[11px]">
          <div className="flex items-center gap-1">
            <Compass className="w-3 h-3 text-blue-500" />
            <span className="font-mono">{heading != null ? heading.toFixed(0) + "°" : "—"}</span>
          </div>
          <div className="flex items-center gap-1">
            <Sun className="w-3 h-3 text-yellow-500" />
            <span className="font-mono">{device.latest?.light != null ? device.latest.light.toFixed(1) + " lx" : "—"}</span>
          </div>
          <div className="flex items-center gap-1">
            <Gauge className="w-3 h-3 text-purple-500" />
            <span className="font-mono">{device.latest?.barometer != null ? device.latest.barometer.toFixed(1) : "—"}</span>
          </div>
          <div className="flex items-center gap-1">
            <Thermometer className="w-3 h-3 text-orange-500" />
            <span className="font-mono">{device.latest?.temperature != null ? device.latest.temperature.toFixed(1) + "°C" : "—"}</span>
          </div>
        </div>

        <Button
          variant={device.simulating ? "destructive" : "outline"}
          size="sm"
          className="w-full h-7 text-[11px] mt-1"
          onClick={onToggleSim}
          data-testid={`button-sim-${device.id}`}
        >
          {device.simulating ? (
            <><Square className="w-3 h-3 mr-1" />Stop Sim</>
          ) : (
            <><Play className="w-3 h-3 mr-1" />Start Sim</>
          )}
        </Button>
      </CardContent>
    </Card>
  );
}

export default function AdminSensorStreamMulti() {
  const [chipIds, setChipIds] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceState[]>([]);
  const [analysis, setAnalysis] = useState<RigAnalysis | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const { toast } = useToast();

  const chipIdsRef = useRef<string[]>([]);
  chipIdsRef.current = chipIds;

  const addChips = useCallback((rawValues: string[]) => {
    setInputError(null);
    setChipIds((prev) => {
      const seen = new Set(prev);
      const next = [...prev];
      let overflow = false;
      for (const v of rawValues) {
        const trimmed = v.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        if (next.length >= MAX_DEVICES) {
          overflow = true;
          break;
        }
        next.push(trimmed);
        seen.add(trimmed);
      }
      if (overflow) {
        setInputError(`The maximum allowed is ${MAX_DEVICES} device IDs. Extra entries were ignored.`);
      }
      return next;
    });
  }, []);

  const removeChip = useCallback((id: string) => {
    setInputError(null);
    setChipIds((prev) => prev.filter((v) => v !== id));
  }, []);

  const commitDraft = useCallback(() => {
    const parsed = parseDeviceIds(draft);
    if (parsed.length > 0) addChips(parsed);
    setDraft("");
  }, [draft, addChips]);

  const handleDraftKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === " " || e.key === "Tab") {
      if (draft.trim().length > 0) {
        e.preventDefault();
        commitDraft();
      }
    } else if (e.key === "Backspace" && draft.length === 0 && chipIdsRef.current.length > 0) {
      e.preventDefault();
      const last = chipIdsRef.current[chipIdsRef.current.length - 1];
      removeChip(last);
    }
  }, [draft, commitDraft, removeChip]);

  const handleDraftChange = useCallback((value: string) => {
    if (/[\s,;]/.test(value)) {
      const parsed = parseDeviceIds(value);
      if (parsed.length > 0) addChips(parsed);
      setDraft("");
    } else {
      setDraft(value);
    }
  }, [addChips]);

  const handleDraftPaste = useCallback((e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (/[\s,;\n]/.test(text)) {
      e.preventDefault();
      const parsed = parseDeviceIds(text);
      if (parsed.length > 0) addChips(parsed);
      setDraft("");
    }
  }, [addChips]);

  const wsMapRef = useRef<Map<string, WebSocket>>(new Map());
  const devicesRef = useRef<DeviceState[]>([]);
  devicesRef.current = devices;

  const updateDevice = useCallback((id: string, mutator: (d: DeviceState) => DeviceState) => {
    setDevices((prev) => prev.map((d) => (d.id === id ? mutator(d) : d)));
  }, []);

  const openSubscription = useCallback((deviceId: string) => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsMapRef.current.set(deviceId, ws);

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "subscribe", topic: `sensor:${deviceId}` }));
      updateDevice(deviceId, (d) => ({ ...d, status: "waiting" }));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "sensor_data") {
          const ts = Date.now();
          const reading: SensorReading = {
            accelerometer: msg.data.accelerometer ?? null,
            gyroscope: msg.data.gyroscope ?? null,
            magnetometer: msg.data.magnetometer ?? null,
            orientation: msg.data.orientation ?? null,
            barometer: msg.data.barometer ?? null,
            light: msg.data.light ?? null,
            temperature: msg.data.temperature ?? null,
            timestamp: ts,
            source: msg.data.source ?? "unknown",
          };
          updateDevice(deviceId, (d) => {
            const cutoff = ts - ROLLING_WINDOW_MS;
            const history = [...d.history, reading].filter((r) => r.timestamp >= cutoff);
            return {
              ...d,
              status: "receiving",
              lastUpdate: ts,
              packetCount: d.packetCount + 1,
              source: reading.source ?? d.source,
              latest: reading,
              history,
            };
          });
        }
      } catch {}
    };

    const handleDisconnect = () => {
      const target = devicesRef.current.find((d) => d.id === deviceId);
      if (target?.simulating) {
        apiRequest("POST", "/api/admin/simulate-sensor", { deviceId, action: "stop" }).catch(() => {});
      }
      updateDevice(deviceId, (d) => ({
        ...d,
        status: "disconnected",
        simulating: false,
      }));
    };

    ws.onclose = handleDisconnect;
    ws.onerror = handleDisconnect;
  }, [updateDevice]);

  const closeSubscription = useCallback((deviceId: string) => {
    const ws = wsMapRef.current.get(deviceId);
    if (ws) {
      try { ws.close(); } catch {}
      wsMapRef.current.delete(deviceId);
    }
  }, []);

  const stopSimulationFor = useCallback(async (deviceId: string) => {
    try {
      await apiRequest("POST", "/api/admin/simulate-sensor", { deviceId, action: "stop" });
    } catch {}
  }, []);

  const handleAnalyze = useCallback(() => {
    setInputError(null);
    let ids = [...chipIdsRef.current];
    const draftParsed = parseDeviceIds(draft);
    if (draftParsed.length > 0) {
      const seen = new Set(ids);
      for (const v of draftParsed) {
        if (!seen.has(v)) {
          if (ids.length >= MAX_DEVICES) {
            setInputError(`The maximum allowed is ${MAX_DEVICES} device IDs. Extra entries were ignored.`);
            break;
          }
          ids.push(v);
          seen.add(v);
        }
      }
      setChipIds(ids);
      setDraft("");
    }
    if (ids.length === 0) {
      setInputError("Add at least one device ID.");
      return;
    }
    if (ids.length > MAX_DEVICES) {
      setInputError(`You have ${ids.length} device IDs. The maximum allowed is ${MAX_DEVICES}.`);
      return;
    }

    const existingIds = new Set(devicesRef.current.map((d) => d.id));
    const incomingIds = new Set(ids);

    for (const d of devicesRef.current) {
      if (!incomingIds.has(d.id)) {
        closeSubscription(d.id);
        if (d.simulating) stopSimulationFor(d.id);
      }
    }

    const subscribedAt = Date.now();
    const next: DeviceState[] = ids.map((id) => {
      const existing = devicesRef.current.find((d) => d.id === id);
      if (existing) return existing;
      return {
        id,
        status: "connecting",
        subscribedAt,
        lastUpdate: null,
        packetCount: 0,
        source: "unknown",
        latest: null,
        simulating: false,
        history: [],
      };
    });
    setDevices(next);

    for (const id of ids) {
      if (!existingIds.has(id)) openSubscription(id);
    }
  }, [draft, openSubscription, closeSubscription, stopSimulationFor]);

  const handleRemoveDevice = useCallback((id: string) => {
    const target = devicesRef.current.find((d) => d.id === id);
    if (target?.simulating) stopSimulationFor(id);
    closeSubscription(id);
    setDevices((prev) => prev.filter((d) => d.id !== id));
  }, [closeSubscription, stopSimulationFor]);

  const handleClearAll = useCallback(() => {
    for (const d of devicesRef.current) {
      if (d.simulating) stopSimulationFor(d.id);
      closeSubscription(d.id);
    }
    setDevices([]);
    setChipIds([]);
    setDraft("");
    setInputError(null);
  }, [closeSubscription, stopSimulationFor]);

  const handleToggleSim = useCallback(async (id: string) => {
    const target = devicesRef.current.find((d) => d.id === id);
    if (!target) return;
    try {
      if (target.simulating) {
        await apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: id, action: "stop" });
        updateDevice(id, (d) => ({ ...d, simulating: false }));
      } else {
        await apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: id, action: "start" });
        updateDevice(id, (d) => ({ ...d, simulating: true }));
      }
    } catch (err) {
      toast({
        title: "Simulation Error",
        description: err instanceof Error ? err.message : "Failed to toggle simulation",
        variant: "destructive",
      });
    }
  }, [toast, updateDevice]);

  useEffect(() => {
    return () => {
      wsMapRef.current.forEach((ws, id) => {
        try { ws.close(); } catch {}
        const target = devicesRef.current.find((d) => d.id === id);
        if (target?.simulating) {
          apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: id, action: "stop" }).catch(() => {});
        }
      });
      wsMapRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const tick = setInterval(() => {
      const t = Date.now();
      setNow(t);
      setDevices((prev) =>
        prev.map((d) => {
          if (d.status === "disconnected" || d.status === "no_signal") return d;
          const referenceTs = d.lastUpdate ?? d.subscribedAt;
          if (t - referenceTs >= NO_SIGNAL_TIMEOUT_MS) {
            return { ...d, status: "no_signal" };
          }
          return d;
        })
      );
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const tick = setInterval(() => {
      const t = Date.now();
      const features = devicesRef.current.map((d) => computeFeatures(d, t));
      setAnalysis(computeRigAnalysis(features));
    }, ANALYSIS_TICK_MS);
    return () => clearInterval(tick);
  }, []);

  const clusterByDevice = useMemo(() => {
    const map = new Map<string, { name: string; color: typeof CLUSTER_COLORS[number] | typeof INDEPENDENT_COLOR }>();
    if (!analysis) return map;
    let rigIdx = 0;
    for (const cluster of analysis.clusters) {
      if (cluster.isRig) {
        const color = CLUSTER_COLORS[rigIdx % CLUSTER_COLORS.length];
        for (const id of cluster.deviceIds) map.set(id, { name: cluster.id, color });
        rigIdx++;
      } else {
        for (const id of cluster.deviceIds) map.set(id, { name: "Independent", color: INDEPENDENT_COLOR });
      }
    }
    return map;
  }, [analysis]);

  const verdictBadge = () => {
    if (!analysis || analysis.onlineDevices < 2) {
      return (
        <Badge className="bg-muted text-muted-foreground hover:bg-muted text-sm px-3 py-1">
          <Shield className="w-4 h-4 mr-1" />Need 2+ devices
        </Badge>
      );
    }
    switch (analysis.verdict) {
      case "High":
        return (
          <Badge className="bg-red-600 text-white hover:bg-red-600 text-sm px-3 py-1" data-testid="verdict-badge">
            <ShieldAlert className="w-4 h-4 mr-1" />High Likelihood
          </Badge>
        );
      case "Suspicious":
        return (
          <Badge className="bg-amber-500 text-white hover:bg-amber-500 text-sm px-3 py-1" data-testid="verdict-badge">
            <AlertTriangle className="w-4 h-4 mr-1" />Suspicious
          </Badge>
        );
      default:
        return (
          <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 text-sm px-3 py-1" data-testid="verdict-badge">
            <ShieldCheck className="w-4 h-4 mr-1" />Low Likelihood
          </Badge>
        );
    }
  };

  return (
    <div className="min-h-screen bg-muted">
      <div className="container mx-auto p-6 max-w-7xl">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm" data-testid="link-back-admin">
              <ArrowLeft className="w-4 h-4 mr-2" />Back to Admin
            </Button>
          </Link>
          <Link href="/admin/sensor-stream">
            <Button variant="ghost" size="sm" data-testid="link-single-stream">
              <Smartphone className="w-4 h-4 mr-2" />Single-Device View
            </Button>
          </Link>
        </div>

        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
              <Shield className="w-8 h-8 text-cyan-600" />
              Multi-Device Click-Farm Lookup
            </h1>
            <p className="text-muted-foreground mt-1">
              Compare up to {MAX_DEVICES} devices side-by-side to spot rigs and click-farm patterns from live sensor signals.
            </p>
          </div>
          {verdictBadge()}
        </div>

        <Card className="mb-6">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Search className="w-4 h-4" />Device IDs
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              className="flex flex-wrap items-center gap-2 min-h-[44px] rounded-md border border-input bg-background px-2 py-2 text-sm focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-0"
              onClick={() => {
                const el = document.querySelector<HTMLInputElement>('[data-testid="input-device-id-draft"]');
                el?.focus();
              }}
              data-testid="chip-input-container"
            >
              {chipIds.map((id) => (
                <Badge
                  key={id}
                  variant="secondary"
                  className="font-mono text-xs gap-1 pr-1"
                  data-testid={`chip-${id}`}
                >
                  {id}
                  <button
                    type="button"
                    className="ml-1 rounded hover:bg-muted-foreground/20 p-0.5"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeChip(id);
                    }}
                    aria-label={`Remove ${id}`}
                    data-testid={`chip-remove-${id}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              ))}
              <input
                type="text"
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={handleDraftKeyDown}
                onPaste={handleDraftPaste}
                onBlur={() => { if (draft.trim()) commitDraft(); }}
                placeholder={
                  chipIds.length === 0
                    ? `Type or paste device IDs (Enter, comma, or space to add). Up to ${MAX_DEVICES}.`
                    : chipIds.length >= MAX_DEVICES
                    ? "Maximum reached"
                    : "Add another…"
                }
                disabled={chipIds.length >= MAX_DEVICES && draft.length === 0}
                className="flex-1 min-w-[180px] bg-transparent outline-none font-mono text-sm placeholder:text-muted-foreground"
                data-testid="input-device-id-draft"
              />
            </div>
            {inputError && (
              <p className="text-sm text-red-600 dark:text-red-400 flex items-center gap-1" data-testid="input-error">
                <XCircle className="w-4 h-4" />{inputError}
              </p>
            )}
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">
                {chipIds.length} / {MAX_DEVICES} device IDs
                {devices.length > 0 && ` · Active: ${devices.length}`}
              </p>
              <div className="flex items-center gap-2">
                {(devices.length > 0 || chipIds.length > 0) && (
                  <Button variant="outline" size="sm" onClick={handleClearAll} data-testid="button-clear-all">
                    Clear All
                  </Button>
                )}
                <Button size="sm" onClick={handleAnalyze} data-testid="button-analyze">
                  <Activity className="w-4 h-4 mr-1" />Analyze
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {devices.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center">
              <Smartphone className="w-16 h-16 mx-auto text-muted-foreground/30 mb-4" />
              <h3 className="text-lg font-semibold text-muted-foreground mb-2">No Devices Yet</h3>
              <p className="text-sm text-muted-foreground">
                Add device IDs above and press Analyze. Each device opens a live sensor subscription and feeds the rig analyzer.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" data-testid="device-grid">
                {devices.map((d) => {
                  const cluster = clusterByDevice.get(d.id);
                  return (
                    <DeviceCard
                      key={d.id}
                      device={d}
                      cluster={cluster?.name ?? null}
                      clusterColor={cluster?.color ?? null}
                      onRemove={() => handleRemoveDevice(d.id)}
                      onToggleSim={() => handleToggleSim(d.id)}
                      now={now}
                    />
                  );
                })}
              </div>
            </div>

            <div className="space-y-4">
              <Card data-testid="rig-analysis">
                <CardHeader className="pb-2">
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Shield className="w-5 h-5 text-cyan-600" />Rig Analysis
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-center py-3 border rounded-lg bg-card">
                    <p className="text-xs uppercase tracking-wider text-muted-foreground">Click-Farm Likelihood</p>
                    <p className="text-4xl font-bold tabular-nums mt-1" data-testid="likelihood-score">
                      {analysis?.likelihood ?? 0}
                      <span className="text-base text-muted-foreground font-normal">/100</span>
                    </p>
                    <div className="mt-2 flex justify-center">{verdictBadge()}</div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded p-2 bg-card border">
                      <p className="text-muted-foreground uppercase tracking-wider text-[10px]">Online</p>
                      <p className="text-lg font-semibold tabular-nums">{analysis?.onlineDevices ?? 0}</p>
                    </div>
                    <div className="rounded p-2 bg-card border">
                      <p className="text-muted-foreground uppercase tracking-wider text-[10px]">Stationary</p>
                      <p className="text-lg font-semibold tabular-nums">{analysis?.stationaryDevices ?? 0}</p>
                    </div>
                    <div className="rounded p-2 bg-card border">
                      <p className="text-muted-foreground uppercase tracking-wider text-[10px]">Largest Rig</p>
                      <p className="text-lg font-semibold tabular-nums">{analysis?.largestRigSize ?? 0}</p>
                    </div>
                  </div>

                  <div>
                    <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Contributing Signals</p>
                    <ul className="space-y-1">
                      {analysis?.signals.map((s) => (
                        <li
                          key={s.key}
                          className="flex items-start gap-2 text-xs p-2 rounded border bg-card"
                          data-testid={`signal-${s.key}`}
                        >
                          {s.pass ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                          )}
                          <div className="flex-1 min-w-0">
                            <p className={s.pass ? "font-medium" : "text-muted-foreground"}>{s.label}</p>
                            <p className="text-[10px] text-muted-foreground">
                              {Math.round(s.agreementPct * 100)}% agreement · {s.detail}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {analysis && analysis.clusters.length > 0 && (
                    <div>
                      <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Clusters</p>
                      <ul className="space-y-1">
                        {analysis.clusters.map((c, i) => {
                          const color = c.isRig ? CLUSTER_COLORS[analysis.clusters.filter((x, j) => j < i && x.isRig).length % CLUSTER_COLORS.length] : INDEPENDENT_COLOR;
                          return (
                            <li key={`${c.id}-${i}`} className="flex items-center gap-2 text-xs">
                              <span className={`w-2 h-2 rounded-full ${color.bg}`} />
                              <span className={`font-medium ${color.text}`}>{c.id}</span>
                              <span className="text-muted-foreground">— {c.deviceIds.length} device{c.deviceIds.length === 1 ? "" : "s"}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {analysis && analysis.onlineDevices < 2 && (
                    <p className="text-xs text-muted-foreground italic">
                      Add at least 2 online devices to begin rig analysis. Use Start Sim on each card to demo without hardware.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
