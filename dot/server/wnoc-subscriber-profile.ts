// Full subscriber network-profile builder for the WNOC User Lookup full-reveal
// endpoint (Task #420).
//
// Combines three sources into the shape the lookup card consumes
// (`SubscriberNetworkProfile`):
//   - the existing deterministic network-info builder (location, network type,
//     roaming, connection status, last-connected),
//   - the user record (real MSISDN/ICCID/IP when provisioned via Dot),
//   - the subscriber's most recent device-history row (make/model/OS/IMEI).
//
// IMSI is not stored on the user or device rows in this environment, so it is
// derived deterministically from the subscriber's home MCC/MNC plus a stable
// hash of the id — consistent with the rest of the WNOC simulator.

import { storage } from "./storage";
import { getSubscriberNetworkInfo } from "./wnoc-telemetry-source";
import { buildWnocNetworkInfo } from "./wnoc-subscriber-data";

export interface SubscriberNetworkProfile {
  id: string;
  name: string;
  email?: string;
  status: string;
  lastSeenAt?: string;
  currentLocation?: string;
  roaming: boolean;
  connectedNetwork?: string;
  networkType?: string;
  imei?: string;
  iccid?: string;
  imsi?: string;
  msisdn?: string;
  deviceMake?: string;
  deviceModel?: string;
  os?: string;
  ipAddress?: string;
}

function stableHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function deriveImsi(userId: string, mcc: string, mnc: string): string {
  const msinLen = Math.max(15 - mcc.length - mnc.length, 0);
  const seed = String(stableHash(`imsi:${userId}`)).padStart(msinLen, "0");
  return `${mcc}${mnc}${seed.slice(0, msinLen)}`;
}

export async function buildSubscriberNetworkProfile(
  userId: string,
): Promise<SubscriberNetworkProfile> {
  const [user, info, devices] = await Promise.all([
    storage.getUser(userId).catch(() => null),
    getSubscriberNetworkInfo(userId).catch(() => buildWnocNetworkInfo(userId)),
    storage.getDeviceHistoryByUser(userId).catch(() => [] as any[]),
  ]);

  const device =
    (devices as any[]).find((d) => d?.status === "active") ?? (devices as any[])[0] ?? null;

  // Task #655: env-gate the denormalized line fields — never show archived or
  // other-environment ICCID/MSISDN as the subscriber's live identifiers.
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const safeLine = user ? await getEnvSafeUserLineFields(user as any) : null;

  const osText = device
    ? [device.osType, device.osVersion].filter(Boolean).join(" ") || undefined
    : undefined;

  return {
    id: userId,
    name: (user as any)?.name || (user as any)?.email || "Unknown User",
    email: (user as any)?.email ?? undefined,
    status: info.connectionStatus,
    lastSeenAt: (user as any)?.lastSeenAt
      ? new Date((user as any).lastSeenAt).toISOString()
      : info.lastConnected,
    currentLocation: `${info.location.city}, ${info.location.country}`,
    roaming: info.roaming,
    connectedNetwork: info.currentNetwork,
    networkType: info.networkType,
    imei: device?.imei ?? undefined,
    iccid: safeLine?.iccid ?? device?.iccid ?? undefined,
    imsi: deriveImsi(userId, info.location.mcc, info.location.mnc),
    msisdn: safeLine?.phoneNumber ?? device?.msisdn ?? undefined,
    deviceMake: device?.make ?? undefined,
    deviceModel: device?.model ?? undefined,
    os: osText,
    ipAddress: (user as any)?.lastIp ?? undefined,
  };
}
