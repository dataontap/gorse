// Shared WNOC subscriber data builders. Used by both the live WNOC
// subscriber endpoints (server/routes.ts) and the investigation snapshot
// service (server/investigations-snapshot.ts) so that "Re-check now"
// captures a frozen copy of the same payload that staff see in the
// subscriber network panel.
//
// Today these builders are deterministic from the subscriber id (the
// network simulator that the WNOC product ships with). When the upstream
// telemetry source is wired up, replace the body of each function — every
// caller will get the real data automatically.

export interface WnocLocation {
  country: string;
  countryCode: string;
  city: string;
  region: string;
  lat: number;
  lng: number;
  mcc: string;
  mnc: string;
}

export interface WnocNetworkInfo {
  subscriberId: string;
  lastConnected: string;
  connectionStatus: "online" | "offline" | "roaming";
  currentNetwork: string;
  networkType: string;
  location: WnocLocation;
  homeNetwork: { operator: string; country: string; mcc: string; mnc: string };
  roaming: boolean;
  signalStrength: number;
  cellId: string;
  lac: string;
  rac: string;
}

export interface WnocConnectivityEvent {
  id: string;
  timestamp: string;
  eventType: string;
  description: string;
  networkType: string;
  cellId: string;
  location?: string;
  details?: string;
}

export interface WnocDataSession {
  id: string;
  startTime: string;
  endTime?: string;
  status: "active" | "closed";
  pgwAddress: string;
  sgwAddress: string;
  apn: string;
  ipv4Address: string;
  ipv6Address?: string;
  dataUsedMB: number;
  uplinkMB: number;
  downlinkMB: number;
  qci: number;
  bearerType: string;
  ratType: string;
}

export interface WnocCallEvent {
  id: string;
  timestamp: string;
  direction: "outgoing" | "incoming" | "missed";
  dialedNumber: string;
  otherParty: string;
  destinationCountry: string;
  destinationCountryCode: string;
  durationSeconds: number;
  accessType: string;
  status: string;
  callType: "voice" | "video";
  codec?: string;
}

export interface WnocMessageEvent {
  id: string;
  timestamp: string;
  direction: "sent" | "received";
  otherParty: string;
  destinationCountry: string;
  destinationCountryCode: string;
  messageType: "SMS" | "MMS" | "RCS";
  accessType: string;
  status: string;
  sizeBytesOrChars?: number;
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const COUNTRIES = [
  { country: "United States", code: "US", cities: ["New York", "Los Angeles", "Chicago", "Houston", "Phoenix"], regions: ["NY", "CA", "IL", "TX", "AZ"], lats: [40.71, 34.05, 41.88, 29.76, 33.45], lngs: [-74.01, -118.24, -87.63, -95.37, -112.07] },
  { country: "Canada", code: "CA", cities: ["Toronto", "Vancouver", "Montreal", "Calgary", "Ottawa"], regions: ["ON", "BC", "QC", "AB", "ON"], lats: [43.65, 49.28, 45.50, 51.05, 45.42], lngs: [-79.38, -123.12, -73.57, -114.07, -75.70] },
  { country: "Mexico", code: "MX", cities: ["Mexico City", "Guadalajara", "Monterrey", "Cancun", "Puebla"], regions: ["CDMX", "JAL", "NL", "QROO", "PUE"], lats: [19.43, 20.67, 25.69, 21.16, 19.04], lngs: [-99.13, -103.35, -100.31, -86.85, -98.21] },
];

export function buildWnocNetworkInfo(userId: string, now: Date = new Date()): WnocNetworkInfo {
  const h = hash(userId);
  const ci = h % COUNTRIES.length;
  const cti = h % 5;
  const c = COUNTRIES[ci];
  const statuses = ["online", "offline", "roaming"] as const;
  const networkTypes = ["5G NR", "LTE", "LTE-A", "UMTS"] as const;
  const networks = ["T-Mobile", "AT&T", "Verizon", "Rogers", "Telcel", "Bell"] as const;
  const lastConnected = new Date(now.getTime() - (h % 3600) * 1000);
  return {
    subscriberId: userId,
    lastConnected: lastConnected.toISOString(),
    connectionStatus: statuses[h % 3],
    currentNetwork: networks[h % networks.length],
    networkType: networkTypes[h % networkTypes.length],
    location: {
      country: c.country,
      countryCode: c.code,
      city: c.cities[cti],
      region: c.regions[cti],
      lat: c.lats[cti] + (h % 100) / 1000,
      lng: c.lngs[cti] + (h % 100) / 1000,
      mcc: ci === 0 ? "310" : ci === 1 ? "302" : "334",
      mnc: String(260 + (h % 40)).padStart(3, "0"),
    },
    homeNetwork: { operator: "Dot Mobile", country: "Canada", mcc: "302", mnc: "720" },
    roaming: ci !== 1,
    signalStrength: -60 - (h % 50),
    cellId: `${(h % 65535).toString(16).toUpperCase().padStart(4, "0")}`,
    lac: String(1000 + (h % 9000)),
    rac: String(1 + (h % 255)),
  };
}

export function buildWnocConnectivityEvents(userId: string, now: Date = new Date()): WnocConnectivityEvent[] {
  const h = hash(userId);
  const eventTypes = ["registration", "attach", "handover", "tau", "service_request", "paging", "handover", "attach"] as const;
  const networks = ["5G NR", "LTE", "LTE-A", "UMTS"];
  const descriptions: Record<string, string[]> = {
    registration: ["Initial network registration", "Re-registration after idle", "Periodic registration update"],
    attach: ["EPS attach to network", "Combined attach (EPS + IMSI)", "Re-attach after detach"],
    handover: ["Inter-cell handover", "Inter-RAT handover (4G→5G)", "Intra-frequency handover", "S1 handover complete"],
    tau: ["Tracking Area Update", "Periodic TAU", "TAU with S1 release"],
    service_request: ["Service request for data", "Service request for voice", "Extended service request"],
    paging: ["Paging for MT call", "Paging for SMS delivery", "Paging response"],
    detach: ["UE-initiated detach", "Network-initiated detach"],
    deregistration: ["5G deregistration", "Deregistration due to mobility"],
  };
  const events: WnocConnectivityEvent[] = [];
  for (let i = 0; i < 12; i++) {
    const et = eventTypes[(h + i) % eventTypes.length];
    const descs = descriptions[et] || ["Network event"];
    events.push({
      id: `evt-${userId.slice(0, 8)}-${i}`,
      timestamp: new Date(now.getTime() - i * (300000 + (h % 600000))).toISOString(),
      eventType: et,
      description: descs[(h + i) % descs.length],
      networkType: networks[(h + i) % networks.length],
      cellId: `${((h + i * 13) % 65535).toString(16).toUpperCase().padStart(4, "0")}`,
      location: i % 3 === 0 ? ["Sector A", "Sector B", "Sector C", "Downtown", "Suburban", "Highway"][(h + i) % 6] : undefined,
      details: i % 4 === 0 ? ["Cause: Normal", "Cause: Load balancing", "Cause: Better cell available", "Cause: S-TMSI reallocation"][(h + i) % 4] : undefined,
    });
  }
  return events;
}

export function buildWnocDataSessions(userId: string, now: Date = new Date()): WnocDataSession[] {
  const h = hash(userId);
  const apns = ["internet.oxio.com", "mms.oxio.com", "ims", "sos"];
  const bearers = ["Default", "Dedicated", "Emergency"];
  const rats = ["E-UTRAN (4G)", "NR (5G)", "UTRAN (3G)"];
  const sessions: WnocDataSession[] = [];
  for (let i = 0; i < 3; i++) {
    const startOffset = i * 3600000 + (h % 1800000);
    const dataUsed = 10 + (h % 500) + i * 50;
    const upRatio = 0.2 + ((h + i) % 30) / 100;
    sessions.push({
      id: `sess-${userId.slice(0, 8)}-${i}`,
      startTime: new Date(now.getTime() - startOffset).toISOString(),
      endTime: i > 0 ? new Date(now.getTime() - startOffset + 2400000 + (h % 1200000)).toISOString() : undefined,
      status: i === 0 ? "active" : "closed",
      pgwAddress: `10.${100 + (h % 50)}.${(h + i) % 255}.${1 + (h + i * 7) % 254}`,
      sgwAddress: `10.${200 + (h % 50)}.${(h + i * 3) % 255}.${1 + (h + i * 11) % 254}`,
      apn: apns[i % apns.length],
      ipv4Address: `100.${64 + (h % 64)}.${(h + i * 17) % 255}.${1 + (h + i * 23) % 254}`,
      ipv6Address: i === 0 ? `2001:db8:${((h + i) % 0xffff).toString(16)}::1` : undefined,
      dataUsedMB: dataUsed,
      uplinkMB: Math.round(dataUsed * upRatio * 10) / 10,
      downlinkMB: Math.round(dataUsed * (1 - upRatio) * 10) / 10,
      qci: [9, 6, 5, 1][(h + i) % 4],
      bearerType: bearers[i % bearers.length],
      ratType: rats[(h + i) % rats.length],
    });
  }
  return sessions;
}

export function buildWnocCallEvents(userId: string, now: Date = new Date()): WnocCallEvent[] {
  const h = hash(userId);
  const destinations = [
    { country: "United States", code: "US", prefix: "+1" },
    { country: "Canada", code: "CA", prefix: "+1" },
    { country: "Mexico", code: "MX", prefix: "+52" },
    { country: "United Kingdom", code: "GB", prefix: "+44" },
    { country: "Germany", code: "DE", prefix: "+49" },
    { country: "France", code: "FR", prefix: "+33" },
    { country: "India", code: "IN", prefix: "+91" },
    { country: "Japan", code: "JP", prefix: "+81" },
  ];
  const directions = ["outgoing", "incoming", "outgoing", "incoming", "missed", "outgoing"] as const;
  const statuses = ["completed", "completed", "completed", "missed", "failed", "completed", "busy", "rejected"] as const;
  const accessTypes = ["WiFi", "4G", "4G", "VoLTE", "5G", "WiFi", "4G"] as const;
  const calls: WnocCallEvent[] = [];
  for (let i = 0; i < 15; i++) {
    const dest = destinations[(h + i) % destinations.length];
    const dir = directions[(h + i) % directions.length];
    const status = dir === "missed" ? "missed" : statuses[(h + i) % statuses.length];
    const num = `${dest.prefix}${String(2000000000 + ((h + i * 1337) % 8000000000)).slice(0, 10)}`;
    calls.push({
      id: `call-${userId.slice(0, 8)}-${i}`,
      timestamp: new Date(now.getTime() - i * (1800000 + (h % 3600000))).toISOString(),
      direction: dir,
      dialedNumber: num,
      otherParty: num,
      destinationCountry: dest.country,
      destinationCountryCode: dest.code,
      durationSeconds: status === "completed" ? 10 + ((h + i * 7) % 1800) : 0,
      accessType: accessTypes[(h + i) % accessTypes.length],
      status,
      callType: (h + i) % 8 === 0 ? "video" : "voice",
      codec: ["AMR-WB", "EVS", "AMR-NB"][(h + i) % 3],
    });
  }
  return calls;
}

export function buildWnocMessageEvents(userId: string, now: Date = new Date()): WnocMessageEvent[] {
  const h = hash(userId);
  const destinations = [
    { country: "United States", code: "US", prefix: "+1" },
    { country: "Canada", code: "CA", prefix: "+1" },
    { country: "Mexico", code: "MX", prefix: "+52" },
    { country: "United Kingdom", code: "GB", prefix: "+44" },
    { country: "Brazil", code: "BR", prefix: "+55" },
  ];
  const directions = ["sent", "received", "sent", "received", "sent"] as const;
  const msgTypes = ["SMS", "SMS", "MMS", "SMS", "RCS"] as const;
  const statuses = ["delivered", "delivered", "read", "delivered", "pending", "failed"] as const;
  const accessTypes = ["4G", "WiFi", "4G", "5G", "WiFi"] as const;
  const messages: WnocMessageEvent[] = [];
  for (let i = 0; i < 12; i++) {
    const dest = destinations[(h + i) % destinations.length];
    const num = `${dest.prefix}${String(3000000000 + ((h + i * 997) % 7000000000)).slice(0, 10)}`;
    const messageType = msgTypes[(h + i) % msgTypes.length];
    messages.push({
      id: `msg-${userId.slice(0, 8)}-${i}`,
      timestamp: new Date(now.getTime() - i * (900000 + (h % 1800000))).toISOString(),
      direction: directions[(h + i) % directions.length],
      otherParty: num,
      destinationCountry: dest.country,
      destinationCountryCode: dest.code,
      messageType,
      accessType: accessTypes[(h + i) % accessTypes.length],
      status: statuses[(h + i) % statuses.length],
      sizeBytesOrChars: messageType === "MMS" ? 50000 + (h % 200000) : 20 + (h % 140),
    });
  }
  return messages;
}
