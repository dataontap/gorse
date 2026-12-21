export type Quat = [number, number, number, number];

function quatNormalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (n === 0) return [0, 0, 0, 1];
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function quatFromAxisAngle(axis: [number, number, number], angle: number): Quat {
  const h = angle / 2;
  const s = Math.sin(h);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}

export function quatFromEuler(pitch: number, roll: number, yaw: number): Quat {
  const qx = quatFromAxisAngle([1, 0, 0], pitch);
  const qy = quatFromAxisAngle([0, 1, 0], roll);
  const qz = quatFromAxisAngle([0, 0, 1], yaw);
  return quatNormalize(quatMul(quatMul(qz, qy), qx));
}

export function quatSlerp(qa: Quat, qb: Quat, t: number): Quat {
  let [ax, ay, az, aw] = qa;
  let [bx, by, bz, bw] = qb;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    dot = -dot;
  }
  if (dot > 0.9995) {
    return quatNormalize([ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, aw + (bw - aw) * t]);
  }
  const theta0 = Math.acos(dot);
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return quatNormalize([ax * s0 + bx * s1, ay * s0 + by * s1, az * s0 + bz * s1, aw * s0 + bw * s1]);
}

export function quatAngleBetween(qa: Quat, qb: Quat): number {
  const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
  return 2 * Math.acos(Math.min(1, dot));
}

export function rotateVecByQuat(v: [number, number, number], q: Quat): [number, number, number] {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

const radians = Math.PI / 180;
const pitch = (angle: number) => quatFromAxisAngle([1, 0, 0], angle);
const turn = (angle: number) => quatFromAxisAngle([0, 0, 1], angle);

// Browser axes use +Y toward the camera hole, +Z out of the screen.
// The model uses canvas Y down and positive depth away from the viewer.
function toCanvas([x, y, z, w]: Quat): Quat {
  return quatNormalize([x, -y, -z, w]);
}

type Reading = { alpha: number | null; beta: number; gamma: number; compassBased?: boolean };

function deviceTilt({ beta, gamma }: Reading) {
  return quatMul(pitch(beta * radians), quatFromAxisAngle([0, 1, 0], gamma * radians));
}

function horizontalOffset(tilt: Quat) {
  const [x, y] = rotateVecByQuat([0, 0, 1], tilt);
  return Math.hypot(x, y) < 0.01 ? 0 : Math.atan2(x, -y);
}

// Relative alpha is not a compass measurement. Only trust earth-referenced
// orientation events or the explicit Safari compass reading.
export function readNorth(event: {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  absolute: boolean;
  type: string;
  webkitCompassHeading?: number;
}) {
  const { alpha, beta, gamma, webkitCompassHeading } = event;
  if (beta == null || gamma == null || !Number.isFinite(beta) || !Number.isFinite(gamma)) return null;
  const offset = horizontalOffset(deviceTilt({ alpha, beta, gamma })) / radians;
  const safari =
    webkitCompassHeading != null &&
    Number.isFinite(webkitCompassHeading) &&
    webkitCompassHeading >= 0 &&
    webkitCompassHeading <= 360;
  const absolute = event.absolute || event.type === "deviceorientationabsolute";
  if (!safari && (!absolute || alpha == null || !Number.isFinite(alpha))) return null;
  const yaw = safari ? -webkitCompassHeading - offset : alpha!;
  return { orientation: { alpha: yaw, beta, gamma }, heading: (((-yaw - offset) % 360) + 360) % 360 };
}

export type MagnetometerStatus = "idle" | "active" | "unsupported" | "denied" | "unavailable";

export type EsimAuthTier = "green" | "yellow" | "red";

export function getEsimAuthTier(elapsedSeconds: number): EsimAuthTier {
  const safe = Math.max(0, elapsedSeconds);
  if (safe < 5 * 60) return "green";
  if (safe <= 10 * 60) return "yellow";
  return "red";
}

export function formatElapsedAuthTime(elapsedSeconds: number): string {
  const safe = Math.max(0, Math.floor(elapsedSeconds));
  if (safe < 60) return `${safe}s ago`;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) return `${hours}h ${minutes}m ago`;
  return `${minutes}m ${seconds.toString().padStart(2, "0")}s ago`;
}

export interface MagnetometerLike {
  x?: number | null;
  y?: number | null;
  z?: number | null;
  start(): void;
  stop(): void;
  addEventListener(type: string, listener: (event?: any) => void): void;
  removeEventListener(type: string, listener: (event?: any) => void): void;
}

export type MagnetometerCtor = new (options?: { frequency?: number }) => MagnetometerLike;

function magnetometerErrorStatus(err: unknown): MagnetometerStatus {
  const name = (err as { name?: string } | null)?.name;
  return name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unavailable";
}

// Reads real raw magnetic field values (uT) when the browser exposes the
// Generic Sensor Magnetometer API. Never fabricates uT values from compass heading.
export function startBrowserMagnetometer(
  ctor: MagnetometerCtor | undefined,
  onReading: (reading: { x: number; y: number; z: number }) => void,
  onStatus: (status: MagnetometerStatus) => void,
): () => void {
  if (typeof ctor !== "function") {
    onStatus("unsupported");
    return () => {};
  }

  let sensor: MagnetometerLike;
  try {
    sensor = new ctor({ frequency: 10 });
  } catch (err) {
    onStatus(magnetometerErrorStatus(err));
    return () => {};
  }

  const handleReading = () => {
    if (
      typeof sensor.x === "number" &&
      Number.isFinite(sensor.x) &&
      typeof sensor.y === "number" &&
      Number.isFinite(sensor.y) &&
      typeof sensor.z === "number" &&
      Number.isFinite(sensor.z)
    ) {
      onStatus("active");
      onReading({ x: sensor.x, y: sensor.y, z: sensor.z });
    }
  };

  const handleError = (event?: { error?: unknown }) => {
    onStatus(magnetometerErrorStatus(event?.error));
  };

  sensor.addEventListener("reading", handleReading);
  sensor.addEventListener("error", handleError);

  try {
    sensor.start();
  } catch (err) {
    sensor.removeEventListener("reading", handleReading);
    sensor.removeEventListener("error", handleError);
    onStatus(magnetometerErrorStatus(err));
    return () => {};
  }

  return () => {
    sensor.removeEventListener("reading", handleReading);
    sensor.removeEventListener("error", handleError);
    try {
      sensor.stop();
    } catch {
      // Ignore stop errors if the sensor never started cleanly.
    }
  };
}

export function createLocalPose() {
  let heading: number | undefined;
  let previousYaw = 0;
  return (
    orientation: Reading | null,
    gravity: { x: number; y: number; z: number } | null,
    north?: Reading | null,
  ): Quat | null => {
    if (orientation && Number.isFinite(orientation.beta) && Number.isFinite(orientation.gamma)) {
      const alpha = orientation.compassBased ? null : orientation.alpha;
      // W3C intrinsic Z-X'-Y'' order. Align only the initial horizontal
      // screen normal with the viewer; never zero out measured tilt or roll.
      const tilt = deviceTilt(orientation);
      const offset = horizontalOffset(tilt);
      if (Number.isFinite(alpha)) {
        const yaw = alpha! * radians;
        heading ??= yaw + offset;
        previousYaw = yaw - heading;
      } else if (heading === undefined) previousYaw = -offset;
      // Keep the relative frame updated even while north is selected.
      const pose =
        north && north.alpha != null
          ? quatMul(turn(north.alpha * radians), deviceTilt(north))
          : quatMul(turn(previousYaw), tilt);
      return toCanvas(quatMul(pitch(-Math.PI / 2), pose));
    }
    // Gravity gives inclination and roll but cannot measure compass heading.
    if (!gravity) return null;
    const { x, y, z } = gravity;
    if (![x, y, z].every(Number.isFinite) || Math.hypot(x, y, z) < 0.1) return null;
    const upright = Math.hypot(x, y);
    return toCanvas(quatMul(pitch(-Math.atan2(z, upright)), turn(upright < 0.1 ? 0 : Math.atan2(x, y))));
  };
}

export function drawWireframePhone(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  q: Quat,
  dark: boolean,
) {
  const cx = width / 2;
  const cy = height / 2;

  const pw = 56;
  const ph = 118;
  const pd = 10;

  const vertices: [number, number, number][] = [
    [-pw, -ph, -pd],
    [pw, -ph, -pd],
    [pw, ph, -pd],
    [-pw, ph, -pd],
    [-pw, -ph, pd],
    [pw, -ph, pd],
    [pw, ph, pd],
    [-pw, ph, pd],
  ];

  function rotate(x: number, y: number, z: number): [number, number, number] {
    return rotateVecByQuat([x, y, z], q);
  }

  function project(x: number, y: number, z: number): [number, number] {
    const fov = 500;
    const scale = fov / (fov + z + 200);
    return [cx + x * scale, cy + y * scale];
  }

  const projected = vertices.map(([x, y, z]) => {
    const [rx, ry, rz] = rotate(x, y, z);
    return { pos: project(rx, ry, rz), z: rz };
  });

  const faces = [
    { indices: [0, 1, 2, 3], label: "front" },
    { indices: [4, 5, 6, 7], label: "back" },
    { indices: [0, 1, 5, 4], label: "top" },
    { indices: [2, 3, 7, 6], label: "bottom" },
    { indices: [0, 3, 7, 4], label: "left" },
    { indices: [1, 2, 6, 5], label: "right" },
  ];

  const faceDepths = faces.map((face) => {
    const avgZ = face.indices.reduce((sum, i) => sum + projected[i].z, 0) / 4;
    return { ...face, avgZ };
  });
  faceDepths.sort((a, b) => b.avgZ - a.avgZ);

  ctx.clearRect(0, 0, width, height);

  const outline = dark ? "#f1f5f9" : "#111827";
  ctx.lineJoin = "round";

  for (const face of faceDepths) {
    const pts = face.indices.map((i) => projected[i].pos);

    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();

    const isFront = face.label === "front";
    ctx.fillStyle = dark ? (isFront ? "#171d28" : "#475569") : isFront ? "#f8f8f8" : "#e8e8e8";
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2;
    ctx.stroke();

    if (isFront) {
      const m = 0.1;
      const mTop = 0.14;
      const mBot = 0.08;

      const lerp2 = (a: number[], b: number[], t: number): [number, number] => {
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };

      const tl = lerp2(lerp2(pts[0], pts[3], mTop), lerp2(pts[1], pts[2], mTop), m);
      const tr = lerp2(lerp2(pts[0], pts[3], mTop), lerp2(pts[1], pts[2], mTop), 1 - m);
      const br = lerp2(lerp2(pts[0], pts[3], 1 - mBot), lerp2(pts[1], pts[2], 1 - mBot), 1 - m);
      const bl = lerp2(lerp2(pts[0], pts[3], 1 - mBot), lerp2(pts[1], pts[2], 1 - mBot), m);

      ctx.beginPath();
      ctx.moveTo(tl[0], tl[1]);
      ctx.lineTo(tr[0], tr[1]);
      ctx.lineTo(br[0], br[1]);
      ctx.lineTo(bl[0], bl[1]);
      ctx.closePath();
      ctx.strokeStyle = dark ? "#cbd5e1" : "#333333";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const [camX, camY, camZ] = rotate(0, -ph * 0.86, -pd);
      const [u, v] = project(camX, camY, camZ);
      ctx.beginPath();
      ctx.arc(u, v, 3, 0, Math.PI * 2);
      ctx.fillStyle = outline;
      ctx.fill();
    }
  }
}
