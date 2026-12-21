import {
  type Quat,
  type MagnetometerCtor,
  type MagnetometerStatus,
  quatFromEuler,
  quatAngleBetween,
  quatSlerp,
  drawWireframePhone,
  createLocalPose,
  readNorth,
  startBrowserMagnetometer,
  getEsimAuthTier,
  formatElapsedAuthTime,
} from "@/lib/sensor-phone";
import { useState, useEffect, useRef, useCallback } from "react";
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
  RefreshCw,
  Search,
  Play,
  Square,
  Compass,
  Thermometer,
  Gauge,
  Sun,
  CheckCircle,
  AlertCircle,
  Clock,
  Signal,
  Zap,
  Timer,
  MapPin,
  MonitorSmartphone,
  ShieldCheck,
  ShieldAlert,
  Activity,
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

type DataSource = "live" | "simulation" | "unknown";

interface SensorData {
  accelerometer: { x: number; y: number; z: number } | null;
  gyroscope: { x: number; y: number; z: number } | null;
  magnetometer: { x: number; y: number; z: number } | null;
  orientation: { alpha: number | null; beta: number; gamma: number; compassBased?: boolean } | null;
  barometer: number | null;
  light: number | null;
  temperature: number | null;
  timestamp: number;
  source?: DataSource;
  signalStrength?: number;
  averageSpeed?: number;
  averageLatency?: number;
  packetLoss?: number;
  dataUsed?: number;
  downloadSpeed?: number;
  uploadSpeed?: number;
  jitter?: number;
  networkType?: string;
  networkOperator?: string;
  location?: string;
  lastEsimAuthAt?: number | null;
  realtimeSpeedMbps?: number | null;
  realtimeDataUsedMb?: number | null;
}

type ConnectionStatus = "disconnected" | "waiting" | "receiving" | "reconnecting";

function SensorValue({ label, value, unit }: { label: string; value: number | null; unit?: string }) {
  return (
    <div className="flex justify-between items-center py-1 px-2 rounded hover:bg-muted/50 transition-colors">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-sm font-mono font-medium tabular-nums">
        {value !== null && value !== undefined ? value.toFixed(2) : "---"}
        {unit && value !== null && value !== undefined && (
          <span className="text-xs text-muted-foreground ml-1">{unit}</span>
        )}
      </span>
    </div>
  );
}

function AxisGroup({ title, x, y, z, unit }: { title: string; x: number | null; y: number | null; z: number | null; unit?: string }) {
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">{title}</h4>
      <SensorValue label="X" value={x} unit={unit} />
      <SensorValue label="Y" value={y} unit={unit} />
      <SensorValue label="Z" value={z} unit={unit} />
    </div>
  );
}

function MetricCard({ icon: Icon, label, value, unit, color }: { icon: typeof Compass; label: string; value: number | null; unit: string; color: string }) {
  return (
    <div className="flex items-center gap-3 p-3 rounded-lg border bg-card">
      <div className={`p-2 rounded-md ${color}`}>
        <Icon className="w-4 h-4" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-lg font-mono font-semibold tabular-nums">
          {value !== null && value !== undefined ? value.toFixed(1) : "---"}
          <span className="text-xs text-muted-foreground ml-1">{unit}</span>
        </p>
      </div>
    </div>
  );
}

function computeCompassHeading(mag: { x: number; y: number; z: number } | null): number | null {
  if (!mag) return null;
  let heading = Math.atan2(mag.y, mag.x) * (180 / Math.PI);
  if (heading < 0) heading += 360;
  return heading;
}

function getCompassDirection(heading: number | null): string {
  if (heading === null) return "---";
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round(heading / 45) % 8;
  return dirs[idx];
}

export default function AdminSensorStream() {
  const [deviceId, setDeviceId] = useState("");
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [sensorData, setSensorData] = useState<SensorData | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [packetCount, setPacketCount] = useState(0);
  const [lastPacketOk, setLastPacketOk] = useState<boolean | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [timeSince, setTimeSince] = useState<number | null>(null);
  const [dataSource, setDataSource] = useState<DataSource>("unknown");
  const [northMode, setNorthMode] = useState(false);
  const [north, setNorth] = useState<ReturnType<typeof readNorth>>(null);
  const northRef = useRef<ReturnType<typeof readNorth>>(null);
  useEffect(() => { northRef.current = northMode ? north : null; }, [northMode, north]);
  const [localSensorsActive, setLocalSensorsActive] = useState(false);
  const [localSensorsSupported, setLocalSensorsSupported] = useState<boolean | null>(null);
  const [magnetometerStatus, setMagnetometerStatus] = useState<MagnetometerStatus>("idle");
  const [simClockNow, setSimClockNow] = useState(() => Date.now());
  const [simEsimAuthAt, setSimEsimAuthAt] = useState(() => Date.now() - 95_000);
  const [simSpeedMbps, setSimSpeedMbps] = useState(38.4);
  const [simDataUsedMb, setSimDataUsedMb] = useState(142.6);
  const { toast } = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const animFrameRef = useRef<number>(0);
  const lastFrameTimeRef = useRef<number | null>(null);
  const sensorDataRef = useRef<SensorData | null>(null);
  const localSensorDataRef = useRef<Partial<SensorData>>({});

  const DEFAULT_PITCH = -0.15;
  const DEFAULT_QUAT: Quat = quatFromEuler(DEFAULT_PITCH, 0, 0);
  const smoothQuat = useRef<Quat>(DEFAULT_QUAT);
  const ORIENTATION_TIME_CONSTANT_MS = 90;
  const SNAP_THRESHOLD_RAD = (0.3 * Math.PI) / 180;

  useEffect(() => {
    const hasOrientation = "DeviceOrientationEvent" in window;
    const hasMotion = "DeviceMotionEvent" in window;
    setLocalSensorsSupported(hasOrientation || hasMotion);
  }, []);

  useEffect(() => {
    if (!activeDeviceId) return;
    setSimEsimAuthAt(Date.now() - 95_000);
    setSimClockNow(Date.now());
    const timer = setInterval(() => {
      setSimClockNow(Date.now());
      setSimSpeedMbps((prev) => {
        const next = Math.max(4.2, Math.min(185, prev + (Math.random() - 0.48) * 9.5));
        setSimDataUsedMb((used) => used + next / 8 / 8);
        return Math.round(next * 10) / 10;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [activeDeviceId]);

  const cycleSimEsimAuth = useCallback(() => {
    const now = Date.now();
    const currentElapsed = Math.max(0, (now - simEsimAuthAt) / 1000);
    const tier = getEsimAuthTier(currentElapsed);
    const nextOffsetSec = tier === "green" ? 7 * 60 + 15 : tier === "yellow" ? 12 * 60 + 30 : 95;
    setSimEsimAuthAt(now - nextOffsetSec * 1000);
    setSimClockNow(now);
  }, [simEsimAuthAt]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (lastUpdate) {
        const elapsed = Math.round((Date.now() - lastUpdate) / 1000);
        setTimeSince(elapsed);
        if (elapsed >= 10 && connectionStatus === "receiving" && !localSensorsActive && wsRef.current?.readyState === WebSocket.OPEN) {
          setConnectionStatus("waiting");
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lastUpdate, connectionStatus, localSensorsActive]);

  const connectToDevice = useCallback(() => {
    if (!deviceId.trim()) return;

    if (wsRef.current) {
      wsRef.current.close();
    }

    setActiveDeviceId(deviceId.trim());
    setConnectionStatus("reconnecting");
    setSensorData(null);
    setPacketCount(0);
    setLastPacketOk(null);
    smoothQuat.current = DEFAULT_QUAT;
    lastFrameTimeRef.current = null;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnectionStatus("waiting");
      ws.send(JSON.stringify({ type: "subscribe", topic: `sensor:${deviceId.trim()}` }));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "sensor_data") {
          setSensorData(msg.data);
          setLastUpdate(Date.now());
          setPacketCount((c) => c + 1);
          setLastPacketOk(true);
          setConnectionStatus("receiving");
          if (msg.data.source) {
            setDataSource(msg.data.source);
          }
        }
      } catch {
        setLastPacketOk(false);
      }
    };

    ws.onclose = () => {
      setConnectionStatus("disconnected");
    };

    ws.onerror = () => {
      setConnectionStatus("disconnected");
    };
  }, [deviceId]);

  const disconnect = useCallback(() => {
    if (localSensorsActive) {
      setLocalSensorsActive(false);
      localSensorDataRef.current = {};
    }
    if (simulating && activeDeviceId) {
      apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: activeDeviceId, action: "stop" }).catch(() => {});
      setSimulating(false);
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setActiveDeviceId(null);
    setConnectionStatus("disconnected");
    setSensorData(null);
    setLastUpdate(null);
    setPacketCount(0);
    setLastPacketOk(null);
    setTimeSince(null);
    setDataSource("unknown");
  }, [simulating, activeDeviceId, localSensorsActive]);

  const toggleSimulation = useCallback(async () => {
    if (!activeDeviceId) return;

    try {
      if (simulating) {
        await apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: activeDeviceId, action: "stop" });
        setSimulating(false);
      } else {
        await apiRequest("POST", "/api/admin/simulate-sensor", { deviceId: activeDeviceId, action: "start" });
        setSimulating(true);
      }
    } catch (err) {
      toast({
        title: "Simulation Error",
        description: err instanceof Error ? err.message : "Failed to toggle simulation",
        variant: "destructive",
      });
    }
  }, [activeDeviceId, simulating, toast]);

  const startLocalSensors = useCallback(async () => {
    if (activeDeviceId) {
      disconnect();
    }

    // Both permission requests must start during the same user gesture.
    const request = async (sensor: unknown) => {
      if (!sensor) return false;
      const api = sensor as { requestPermission?: () => Promise<string> };
      try { return !api.requestPermission || await api.requestPermission() === "granted"; }
      catch { return false; }
    };
    const [orientGranted, motionGranted] = await Promise.all([
      request(window.DeviceOrientationEvent), request(window.DeviceMotionEvent),
    ]);

    if (!orientGranted && !motionGranted) {
      toast({
        title: "Permission Denied",
        description: "Sensor access was denied. Please allow motion & orientation access in your browser settings.",
        variant: "destructive",
      });
      return;
    }

    localSensorDataRef.current = {};
    setNorth(null);
    setNorthMode(false);
    setMagnetometerStatus("idle");
    setLocalSensorsActive(true);
    setActiveDeviceId("this-device");
    setConnectionStatus("receiving");
    setDataSource("live");
    setPacketCount(0);
    setSensorData(null);
    smoothQuat.current = DEFAULT_QUAT;
    lastFrameTimeRef.current = null;

    toast({
      title: "Local Sensors Active",
      description: "Streaming data from this device's sensors.",
    });
  }, [activeDeviceId, disconnect, toast]);

  const stopLocalSensors = useCallback(() => {
    setLocalSensorsActive(false);
    setMagnetometerStatus("idle");
    setActiveDeviceId(null);
    setConnectionStatus("disconnected");
    setSensorData(null);
    setLastUpdate(null);
    setPacketCount(0);
    setLastPacketOk(null);
    setTimeSince(null);
    setDataSource("unknown");
    localSensorDataRef.current = {};
  }, []);

  useEffect(() => {
    if (!localSensorsActive) return;

    let orientationReceived = false;
    let motionReceived = false;
    let magnetometerReceived = false;

    const publishLocalSensors = () => {
      const merged: SensorData = {
        accelerometer: localSensorDataRef.current.accelerometer ?? null,
        gyroscope: localSensorDataRef.current.gyroscope ?? null,
        magnetometer: localSensorDataRef.current.magnetometer ?? null,
        orientation: localSensorDataRef.current.orientation ?? null,
        barometer: localSensorDataRef.current.barometer ?? null,
        light: localSensorDataRef.current.light ?? null,
        temperature: localSensorDataRef.current.temperature ?? null,
        timestamp: Date.now(),
        source: "live",
      };

      setSensorData(merged);
      setLastUpdate(Date.now());
      setPacketCount((c) => c + 1);
      setLastPacketOk(true);
      setConnectionStatus("receiving");
    };

    let relativeReceived = false;
    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.beta == null || e.gamma == null || !Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
      const compass = readNorth(e);
      const absolute = e.absolute || e.type === "deviceorientationabsolute";
      if (absolute || "webkitCompassHeading" in e) setNorth(compass);
      // Do not mix the absolute stream into the viewer-relative frame.
      if (absolute && relativeReceived) return;
      if (!absolute) relativeReceived = true;
      orientationReceived = true;
      localSensorDataRef.current.orientation = {
        alpha: e.alpha ?? null,
        compassBased: absolute || "webkitCompassHeading" in e,
        beta: e.beta,
        gamma: e.gamma,
      };
      publishLocalSensors();
    };

    const handleMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      if (g && g.x != null && g.y != null && g.z != null && Math.hypot(g.x,g.y,g.z) >= 0.1) {
        localSensorDataRef.current.accelerometer = {x:g.x,y:g.y,z:g.z};
        motionReceived = true;
      }
      if (!motionReceived && !e.rotationRate) return;
      if (e.rotationRate) {
        localSensorDataRef.current.gyroscope = {
          x: (e.rotationRate.beta ?? 0) * (Math.PI / 180),
          y: (e.rotationRate.gamma ?? 0) * (Math.PI / 180),
          z: (e.rotationRate.alpha ?? 0) * (Math.PI / 180),
        };
      }
      publishLocalSensors();
    };

    const stopMagnetometer = startBrowserMagnetometer(
      (window as unknown as { Magnetometer?: MagnetometerCtor }).Magnetometer,
      (reading) => {
        magnetometerReceived = true;
        localSensorDataRef.current.magnetometer = reading;
        publishLocalSensors();
      },
      setMagnetometerStatus,
    );

    window.addEventListener("deviceorientationabsolute", handleOrientation as EventListener, true);
    window.addEventListener("deviceorientation", handleOrientation, true);
    window.addEventListener("devicemotion", handleMotion, true);

    const fallbackTimer = setTimeout(() => {
      if (!orientationReceived && !motionReceived && !magnetometerReceived) {
        toast({
          title: "No Sensor Data",
          description: "This device doesn't appear to have accessible motion sensors. Try on a mobile device or enable sensors in your browser.",
          variant: "destructive",
        });
        setConnectionStatus("waiting");
      }
    }, 3000);

    return () => {
      stopMagnetometer();
      window.removeEventListener("deviceorientationabsolute", handleOrientation as EventListener, true);
      window.removeEventListener("deviceorientation", handleOrientation, true);
      window.removeEventListener("devicemotion", handleMotion, true);
      clearTimeout(fallbackTimer);
    };
  }, [localSensorsActive, toast]);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    sensorDataRef.current = sensorData;
  }, [sensorData]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const localPose = createLocalPose();
    const render = (now: number) => {
      const current = sensorDataRef.current;
      const targetQuat = localSensorsActive
        ? localPose(current?.orientation ?? null, current?.accelerometer ?? null, northRef.current?.orientation)
        : current?.orientation
        ? quatFromEuler(
            (current.orientation.beta * Math.PI) / 180,
            (current.orientation.gamma * Math.PI) / 180,
            ((current.orientation.alpha ?? 0) * Math.PI) / 180
          )
        : DEFAULT_QUAT;

      if (!targetQuat) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        animFrameRef.current = requestAnimationFrame(render);
        return;
      }
      const last = lastFrameTimeRef.current;
      const dtMs = last == null ? 16 : Math.min(100, Math.max(0, now - last));
      lastFrameTimeRef.current = now;

      const angle = quatAngleBetween(smoothQuat.current, targetQuat);
      if (localSensorsActive || angle < SNAP_THRESHOLD_RAD) {
        smoothQuat.current = targetQuat;
      } else {
        const t = 1 - Math.exp(-dtMs / ORIENTATION_TIME_CONSTANT_MS);
        smoothQuat.current = quatSlerp(smoothQuat.current, targetQuat, t);
      }

      drawWireframePhone(ctx, canvas.width, canvas.height, smoothQuat.current, !!canvas.closest(".dark"));

      animFrameRef.current = requestAnimationFrame(render);
    };

    lastFrameTimeRef.current = null;
    animFrameRef.current = requestAnimationFrame(render);

    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, [activeDeviceId, localSensorsActive]);

  const statusBadge = () => {
    switch (connectionStatus) {
      case "receiving":
        return (
          <Badge className="bg-green-100 text-green-800 hover:bg-green-100 flex items-center gap-1">
            <Wifi className="w-3 h-3" />
            Receiving
          </Badge>
        );
      case "waiting":
        return (
          <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 flex items-center gap-1">
            <Wifi className="w-3 h-3" />
            Waiting for data
          </Badge>
        );
      case "reconnecting":
        return (
          <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100 flex items-center gap-1">
            <RefreshCw className="w-3 h-3 animate-spin" />
            Reconnecting
          </Badge>
        );
      default:
        return (
          <Badge className="bg-muted text-muted-foreground hover:bg-muted flex items-center gap-1">
            <WifiOff className="w-3 h-3" />
            Disconnected
          </Badge>
        );
    }
  };

  const compassHeading = localSensorsActive
    ? north?.heading ?? computeCompassHeading(sensorData?.magnetometer ?? null)
    : computeCompassHeading(sensorData?.magnetometer ?? null);
  const compassDir = getCompassDirection(compassHeading);
  const hasKpiData = sensorData != null && (sensorData.signalStrength != null || sensorData.averageSpeed != null || sensorData.averageLatency != null);
  const hasSensorFields = sensorData != null && (sensorData.accelerometer != null || sensorData.gyroscope != null || sensorData.magnetometer != null);

  return (
    <div className="min-h-screen bg-muted">
      <div className="container mx-auto p-6 max-w-7xl">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to Admin
            </Button>
          </Link>
          <Link href="/admin/sensor-stream/multi">
            <Button variant="ghost" size="sm" data-testid="link-multi-device">
              <MonitorSmartphone className="w-4 h-4 mr-2" />
              Multi-Device Lookup
            </Button>
          </Link>
        </div>

        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
              <Smartphone className="w-8 h-8 text-blue-600" />
              Real-Time Sensor Stream
            </h1>
            <p className="text-muted-foreground mt-1">
              Live 3D visualization of device sensor data
            </p>
          </div>
          {statusBadge()}
        </div>

        <Card className="mb-6">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <Search className="w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Enter Device ID to monitor..."
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && connectToDevice()}
                className="flex-1"
              />
              {activeDeviceId ? (
                <>
                  {!localSensorsActive && (
                    <Button
                      variant={simulating ? "destructive" : "outline"}
                      size="sm"
                      onClick={toggleSimulation}
                    >
                      {simulating ? (
                        <>
                          <Square className="w-3 h-3 mr-1" />
                          Stop Simulation
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3 mr-1" />
                          Start Simulation
                        </>
                      )}
                    </Button>
                  )}
                  <Button variant="destructive" size="sm" onClick={localSensorsActive ? stopLocalSensors : disconnect}>
                    {localSensorsActive ? "Stop Sensors" : "Disconnect"}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={connectToDevice} disabled={!deviceId.trim()}>
                  Connect
                </Button>
              )}
            </div>
            {activeDeviceId && (
              <div className="flex items-center justify-between mt-2">
                <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                  {localSensorsActive ? (
                    <>
                      Streaming from: <span className="font-mono font-medium">This Device</span>
                      <Badge className="ml-1 bg-blue-100 text-blue-800 hover:bg-blue-100 border border-blue-300 text-[10px] py-0 uppercase tracking-wide">
                        Local
                      </Badge>
                    </>
                  ) : (
                    <>
                      Monitoring device: <span className="font-mono font-medium">{activeDeviceId}</span>
                      {packetCount > 0 && dataSource === "simulation" && (
                        <Badge className="ml-1 bg-amber-100 text-amber-800 hover:bg-amber-100 border border-amber-300 text-[10px] py-0 uppercase tracking-wide">
                          Simulated
                        </Badge>
                      )}
                      {packetCount > 0 && dataSource === "live" && (
                        <Badge className="ml-1 bg-green-100 text-green-800 hover:bg-green-100 border border-green-300 text-[10px] py-0 uppercase tracking-wide">
                          Live
                        </Badge>
                      )}
                    </>
                  )}
                </p>
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  {lastPacketOk !== null && (
                    <span className="flex items-center gap-1">
                      {lastPacketOk ? (
                        <CheckCircle className="w-3 h-3 text-green-600" />
                      ) : (
                        <AlertCircle className="w-3 h-3 text-red-500" />
                      )}
                      {lastPacketOk ? "OK" : "Error"}
                    </span>
                  )}
                  {packetCount > 0 && (
                    <span className="font-mono">{packetCount} pkts</span>
                  )}
                  {timeSince !== null && (
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {timeSince}s ago
                    </span>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {!activeDeviceId ? (
          <Card>
            <CardContent className="py-16 text-center">
              <Smartphone className="w-16 h-16 mx-auto text-muted-foreground/30 mb-4" />
              <h3 className="text-lg font-semibold text-muted-foreground mb-2">No Device Selected</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Enter a Device ID above and click Connect to start monitoring sensor data in real time.
              </p>
              {localSensorsSupported && (
                <div className="border-t pt-4 mt-4 max-w-md mx-auto">
                  <p className="text-sm text-muted-foreground mb-3">
                    Or use your own device's sensors for a live demo — tilt and rotate to see the 3D model respond in real time.
                  </p>
                  <Button
                    variant="outline"
                    onClick={startLocalSensors}
                    className="border-blue-300 text-blue-700 hover:bg-blue-50"
                  >
                    <MonitorSmartphone className="w-4 h-4 mr-2" />
                    Use This Device
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {hasKpiData ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <MetricCard
                  icon={Signal}
                  label="Signal Strength"
                  value={sensorData?.signalStrength ?? null}
                  unit="dBm"
                  color="bg-blue-100 text-blue-700"
                />
                <MetricCard
                  icon={Zap}
                  label="Avg Speed"
                  value={sensorData?.averageSpeed ?? null}
                  unit="Mbps"
                  color="bg-green-100 text-green-700"
                />
                <MetricCard
                  icon={Timer}
                  label="Latency"
                  value={sensorData?.averageLatency ?? null}
                  unit="ms"
                  color="bg-orange-100 text-orange-700"
                />
                <MetricCard
                  icon={Gauge}
                  label="Data Used"
                  value={sensorData?.dataUsed != null ? Math.round(sensorData.dataUsed * 10) / 10 : null}
                  unit="MB"
                  color="bg-purple-100 text-purple-700"
                />
              </div>
            ) : (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <MetricCard
                  icon={Compass}
                  label={`Compass Heading ${compassDir}`}
                  value={compassHeading}
                  unit="°"
                  color="bg-blue-100 text-blue-700"
                />
                <MetricCard
                  icon={Thermometer}
                  label="Temperature"
                  value={sensorData?.temperature ?? null}
                  unit="°C"
                  color="bg-orange-100 text-orange-700"
                />
                <MetricCard
                  icon={Gauge}
                  label="Barometric Pressure"
                  value={sensorData?.barometer ?? null}
                  unit="hPa"
                  color="bg-purple-100 text-purple-700"
                />
                <MetricCard
                  icon={Sun}
                  label="Ambient Light"
                  value={sensorData?.light ?? null}
                  unit="lx"
                  color="bg-yellow-100 text-yellow-700"
                />
              </div>
            )}

            {hasKpiData && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Signal className="w-5 h-5 text-blue-600" />
                    Network KPI Stream
                    {sensorData?.location && (
                      <span className="ml-auto text-sm font-normal text-muted-foreground flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" />
                        {sensorData.location}
                      </span>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Signal Strength</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.signalStrength != null ? `${sensorData.signalStrength} dBm` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Avg Speed</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.averageSpeed != null ? `${sensorData.averageSpeed.toFixed(1)} Mbps` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Latency</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.averageLatency != null ? `${sensorData.averageLatency.toFixed(1)} ms` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Packet Loss</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.packetLoss != null ? `${sensorData.packetLoss.toFixed(2)}%` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Download</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.downloadSpeed != null ? `${sensorData.downloadSpeed.toFixed(1)} Mbps` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Upload</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.uploadSpeed != null ? `${sensorData.uploadSpeed.toFixed(1)} Mbps` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Jitter</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.jitter != null ? `${sensorData.jitter.toFixed(2)} ms` : "---"}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">Data Used</p>
                      <p className="text-lg font-mono font-semibold">{sensorData?.dataUsed != null ? `${sensorData.dataUsed.toFixed(1)} MB` : "---"}</p>
                    </div>
                  </div>
                  {(sensorData?.networkType || sensorData?.networkOperator) && (
                    <div className="mt-4 pt-4 border-t flex gap-6 text-sm text-muted-foreground">
                      {sensorData?.networkType && (
                        <span>Network: <span className="font-medium text-foreground">{sensorData.networkType}</span></span>
                      )}
                      {sensorData?.networkOperator && (
                        <span>Operator: <span className="font-medium text-foreground">{sensorData.networkOperator}</span></span>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {(() => {
              const hasLiveEsimAuth = typeof sensorData?.lastEsimAuthAt === "number";
              const esimAuthAt = hasLiveEsimAuth ? sensorData!.lastEsimAuthAt! : simEsimAuthAt;
              const esimElapsedSec = Math.max(0, (simClockNow - esimAuthAt) / 1000);
              const esimTier = getEsimAuthTier(esimElapsedSec);
              const esimStyles = {
                green: {
                  iconWrap: "bg-emerald-500/15 text-emerald-500",
                  value: "text-emerald-600 dark:text-emerald-400",
                  pill: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                  label: "< 5m · Fresh",
                },
                yellow: {
                  iconWrap: "bg-yellow-500/15 text-yellow-500",
                  value: "text-yellow-600 dark:text-yellow-400",
                  pill: "border-yellow-500/30 bg-yellow-500/10 text-yellow-600 dark:text-yellow-400",
                  label: "5–10m · Aging",
                },
                red: {
                  iconWrap: "bg-red-500/15 text-red-500",
                  value: "text-red-600 dark:text-red-400",
                  pill: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
                  label: "> 10m · Stale",
                },
              }[esimTier];
              const EsimIcon = esimTier === "red" ? ShieldAlert : ShieldCheck;

              const liveSpeed = sensorData?.realtimeSpeedMbps ?? sensorData?.downloadSpeed ?? sensorData?.averageSpeed ?? null;
              const liveDataUsed = sensorData?.realtimeDataUsedMb ?? sensorData?.dataUsed ?? null;
              const displaySpeed = liveSpeed ?? simSpeedMbps;
              const displayDataUsed = liveDataUsed ?? simDataUsedMb;

              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-testid="human-security-signals">
                  <div className="flex items-center gap-3 p-3.5 rounded-lg border bg-card" data-testid="esim-auth-card" data-tier={esimTier}>
                    <div className={`p-2.5 rounded-md shrink-0 ${esimStyles.iconWrap}`}>
                      <EsimIcon className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-muted-foreground">eSIM Network Auth</p>
                      <div className="flex items-baseline gap-2 mt-0.5 flex-wrap">
                        <p className={`text-lg font-mono font-semibold tabular-nums ${esimStyles.value}`} data-testid="esim-auth-elapsed">
                          {formatElapsedAuthTime(esimElapsedSec)}
                        </p>
                        <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${esimStyles.pill}`}>
                          {esimStyles.label}
                        </span>
                      </div>
                    </div>
                    {!hasLiveEsimAuth && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={cycleSimEsimAuth}
                        className="shrink-0 text-xs h-7 px-2 text-muted-foreground"
                        title="Preview <5m, 5-10m, and >10m eSIM auth states"
                        data-testid="button-cycle-esim-auth"
                      >
                        Demo
                      </Button>
                    )}
                  </div>

                  <div className="flex items-center gap-3 p-3.5 rounded-lg border bg-card" data-testid="realtime-data-card">
                    <div className="p-2.5 rounded-md shrink-0 bg-cyan-500/15 text-cyan-500">
                      <Activity className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-muted-foreground">Real-Time Data Speed / Usage</p>
                      <div className="flex items-baseline gap-3 mt-0.5 flex-wrap">
                        <p className="text-lg font-mono font-semibold tabular-nums" data-testid="realtime-speed-value">
                          {displaySpeed.toFixed(1)}
                          <span className="text-xs text-muted-foreground ml-1">Mbps</span>
                        </p>
                        <p className="text-sm font-mono text-muted-foreground tabular-nums" data-testid="realtime-usage-value">
                          {displayDataUsed.toFixed(1)} MB
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-lg">3D Orientation</CardTitle>
                    {localSensorsActive && <Button type="button" size="icon" className="rounded-full shrink-0 font-semibold" variant={northMode ? "default" : "outline"}
                      aria-label="Use compass north" aria-pressed={northMode} onClick={() => setNorthMode(on => !on)}>N</Button>}
                  </div>
                  {localSensorsActive && sensorData?.orientation && <p className="text-xs text-muted-foreground" role="status">
                    {northMode ? north ? "North reference on. Tap N to return to device view." : "Compass unavailable. Showing device view. Tap N to cancel."
                      : "Device view. Tap N to use compass north."}
                  </p>}
                  {localSensorsActive && !sensorData?.orientation && (
                    <p className="text-xs text-muted-foreground">{sensorData?.accelerometer
                      ? "Showing tilt from gravity. Heading unavailable."
                      : "Waiting for an orientation reading…"}</p>
                  )}
                </CardHeader>
                <CardContent className="flex items-center justify-center">
                  <canvas
                    ref={canvasRef}
                    width={400}
                    height={400}
                    className="border border-border rounded-lg bg-transparent"
                    style={{ maxWidth: "100%", height: "auto" }}
                  />
                </CardContent>
              </Card>

              <div className="space-y-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-lg">Sensor Readouts</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <AxisGroup
                      title="Accelerometer"
                      x={sensorData?.accelerometer?.x ?? null}
                      y={sensorData?.accelerometer?.y ?? null}
                      z={sensorData?.accelerometer?.z ?? null}
                      unit="m/s²"
                    />
                    <div className="border-t" />
                    <AxisGroup
                      title="Gyroscope"
                      x={sensorData?.gyroscope?.x ?? null}
                      y={sensorData?.gyroscope?.y ?? null}
                      z={sensorData?.gyroscope?.z ?? null}
                      unit="rad/s"
                    />
                    <div className="border-t" />
                    <AxisGroup
                      title="Magnetometer"
                      x={sensorData?.magnetometer?.x ?? null}
                      y={sensorData?.magnetometer?.y ?? null}
                      z={sensorData?.magnetometer?.z ?? null}
                      unit="μT"
                    />
                    {localSensorsActive && !sensorData?.magnetometer && magnetometerStatus !== "idle" && (
                      <p className="text-xs text-muted-foreground px-2" role="status" data-testid="magnetometer-status">
                        {magnetometerStatus === "denied"
                          ? "Raw magnetometer access was blocked by browser permissions."
                          : magnetometerStatus === "unsupported"
                            ? "This browser exposes compass heading, but withholds raw μT magnetometer X/Y/Z readings for privacy. In Chrome on Android, raw Magnetometer requires enabling chrome://flags/#enable-generic-sensor-extra-classes."
                            : "Raw magnetometer sensor is unavailable on this device."}
                      </p>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-lg">Orientation & Environment</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Orientation</h4>
                      <SensorValue label="Alpha (Yaw)" value={sensorData?.orientation?.alpha ?? null} unit="°" />
                      <SensorValue label="Beta (Pitch)" value={sensorData?.orientation?.beta ?? null} unit="°" />
                      <SensorValue label="Gamma (Roll)" value={sensorData?.orientation?.gamma ?? null} unit="°" />
                    </div>
                    <div className="border-t" />
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Environment</h4>
                      <SensorValue label="Barometer" value={sensorData?.barometer ?? null} unit="hPa" />
                      <SensorValue label="Light Level" value={sensorData?.light ?? null} unit="lx" />
                      <SensorValue label="Temperature" value={sensorData?.temperature ?? null} unit="°C" />
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
