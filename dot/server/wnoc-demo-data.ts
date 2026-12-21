// server/wnoc-demo-data.ts
//
// SINGLE SOURCE of demo/placeholder data for the WNOC network dashboard.
//
// Every generator here is deterministic (seeded), time-range aware and
// internally consistent so the dashboard "looks alive" for demos/sales while
// staying obviously placeholder — each payload carries `demo: true` so the
// client can render a "Demo data" badge.
//
// SWAP-READY: the routes/storage that call into this module only do so when
// there is NO real data. The moment a real feed lands, the caller returns the
// real payload and never touches this file. To retire the placeholders once
// real feeds exist, delete this file and its call sites (grep "wnoc-demo-data").

const DEMO_SEED = 0x5f3759df;

// mulberry32 — tiny deterministic PRNG. Same seed => same stream.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Build a PRNG seeded by the given parts (plus the module seed). Values are
// stable for a given (parts) tuple, so repeated polls with the same inputs
// return identical numbers.
function rngFor(...parts: (string | number)[]): () => number {
  return mulberry32((hashStr(parts.join("|")) ^ DEMO_SEED) >>> 0);
}

// Floor "now" to a 5-minute boundary so timestamps/values don't flicker on
// every 30s poll but still advance over time.
const POLL_FLOOR_MS = 5 * 60 * 1000;
function flooredNow(): number {
  return Math.floor(Date.now() / POLL_FLOOR_MS) * POLL_FLOOR_MS;
}

// The WNOC dashboard sends the raw hour count (1, 6, 24, 168, 720, ...) as the
// range. Business KPIs use "24h" / "7d" style periods handled separately.
function hoursFromRange(range: string | number | undefined): number {
  const n = typeof range === "number" ? range : parseInt(String(range ?? ""), 10);
  if (!isFinite(n) || n <= 0) return 24;
  return n;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Distribute a total across weighted buckets deterministically, guaranteeing
// the parts sum EXACTLY to `total` (remainder handed to the largest fractions).
function distribute(total: number, weights: number[]): number[] {
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (total * w) / wsum);
  const counts = raw.map((r) => Math.max(0, Math.floor(r)));
  let remainder = total - counts.reduce((a, b) => a + b, 0);
  const fracs = raw
    .map((r, i) => ({ i, f: r - Math.floor(r) }))
    .sort((a, b) => b.f - a.f);
  let k = 0;
  while (remainder > 0 && fracs.length) {
    counts[fracs[k % fracs.length].i] += 1;
    remainder--;
    k++;
  }
  return counts;
}

const REGIONS: { region: string; lat: number; lng: number; weight: number }[] = [
  { region: "Northeast US", lat: 41.0, lng: -74.0, weight: 22 },
  { region: "Southeast US", lat: 28.5, lng: -82.5, weight: 16 },
  { region: "Western US", lat: 37.8, lng: -122.4, weight: 18 },
  { region: "Central US", lat: 39.0, lng: -98.0, weight: 12 },
  { region: "Southwest US", lat: 33.4, lng: -112.0, weight: 10 },
  { region: "Central Mexico", lat: 20.7, lng: -103.3, weight: 8 },
  { region: "Northern Mexico", lat: 25.7, lng: -100.3, weight: 6 },
  { region: "Eastern Canada", lat: 46.8, lng: -71.2, weight: 5 },
  { region: "Western Canada", lat: 49.3, lng: -123.1, weight: 3 },
];

// ---------------------------------------------------------------------------
// Active users (feeds: total, byRegion, byDevice, byOS, byConnectionType, trend)
// ---------------------------------------------------------------------------

export interface DemoActiveUsers {
  demo: true;
  totalActive: number;
  byRegion: { region: string; count: number; lat: number; lng: number }[];
  byDevice: { device: string; count: number }[];
  byOS: { os: string; count: number }[];
  byConnectionType: { type: string; count: number }[];
  trend: { time: string; count: number }[];
}

export function demoActiveUsers(range: string | number | undefined): DemoActiveUsers {
  const hours = hoursFromRange(range);
  const rng = rngFor("active-users", hours);
  // Longer windows read as busier, but the number is stable per window.
  const base = 4200 + Math.round(rng() * 800);
  const scale = 1 + Math.min(hours, 720) / 900; // up to ~1.8x for 30d
  const totalActive = Math.round(base * scale);

  const regionCounts = distribute(totalActive, REGIONS.map((r) => r.weight));
  const byRegion = REGIONS.map((r, i) => ({
    region: r.region,
    count: regionCounts[i],
    lat: r.lat,
    lng: r.lng,
  }));

  const deviceDefs: [string, number][] = [
    ["iPhone", 34],
    ["Samsung Galaxy", 22],
    ["Google Pixel", 11],
    ["iPad", 8],
    ["Motorola", 7],
    ["OnePlus", 5],
    ["Other", 13],
  ];
  const devCounts = distribute(totalActive, deviceDefs.map(([, w]) => w));
  const byDevice = deviceDefs.map(([device], i) => ({ device, count: devCounts[i] }));

  const osDefs: [string, number][] = [
    ["iOS 17", 28],
    ["iOS 16", 14],
    ["Android 14", 26],
    ["Android 13", 18],
    ["Android 12", 9],
    ["Other", 5],
  ];
  const osCounts = distribute(totalActive, osDefs.map(([, w]) => w));
  const byOS = osDefs.map(([os], i) => ({ os, count: osCounts[i] }));

  const connDefs: [string, number][] = [
    ["5G", 46],
    ["4G LTE", 38],
    ["WiFi", 13],
    ["3G", 3],
  ];
  const connCounts = distribute(totalActive, connDefs.map(([, w]) => w));
  const byConnectionType = connDefs.map(([type], i) => ({ type, count: connCounts[i] }));

  // Trend across the selected window, ending "now".
  const buckets = 24;
  const end = flooredNow();
  const span = hours * 3600 * 1000;
  const step = span / buckets;
  const trend = Array.from({ length: buckets }, (_, i) => {
    const t = end - span + (i + 1) * step; // bucket end
    const r = rngFor("active-users-trend", hours, i)();
    const wave = 0.85 + 0.15 * Math.sin((i / buckets) * Math.PI * 2 + 1);
    const noise = 0.94 + r * 0.12;
    return { time: new Date(t).toISOString(), count: Math.round(totalActive * wave * noise) };
  });

  return { demo: true, totalActive, byRegion, byDevice, byOS, byConnectionType, trend };
}

// ---------------------------------------------------------------------------
// Incident reports
// ---------------------------------------------------------------------------

export interface DemoIncident {
  id: string;
  title: string;
  region: string;
  severity: "critical" | "high" | "medium" | "low";
  status: "active" | "investigating" | "resolved";
  affectedUsers: number;
  reportedAt: string;
  resolvedAt?: string;
  carrier: string;
  type: string;
  description: string;
}

const CARRIERS = ["T-Mobile", "AT&T", "Verizon", "Telcel", "Rogers", "Bell", "Movistar"];
const INCIDENT_TYPES: { type: string; desc: (r: string) => string }[] = [
  { type: "Latency", desc: (r) => `Elevated round-trip latency observed across ${r}` },
  { type: "Outage", desc: (r) => `Intermittent connectivity loss reported in ${r}` },
  { type: "Congestion", desc: (r) => `Peak-hour congestion degrading throughput in ${r}` },
  { type: "Degradation", desc: (r) => `Reduced 5G speeds affecting subscribers in ${r}` },
  { type: "Maintenance", desc: (r) => `Scheduled tower maintenance window in ${r}` },
  { type: "Packet Loss", desc: (r) => `Increased packet loss on edge nodes in ${r}` },
];

export function demoIncidents(
  range: string | number | undefined,
): { demo: true; incidents: DemoIncident[] } {
  const hours = hoursFromRange(range);
  // More incidents surface over longer windows (log-scaled, clamped 6..14).
  const n = Math.min(14, Math.max(6, Math.round(6 + Math.log2(hours + 1))));
  const end = flooredNow();
  const span = hours * 3600 * 1000;
  const severities: DemoIncident["severity"][] = ["critical", "high", "medium", "low"];
  const incidents: DemoIncident[] = [];

  for (let i = 0; i < n; i++) {
    const rng = rngFor("incident", hours, i);
    const region = REGIONS[Math.floor(rng() * REGIONS.length)].region;
    const carrier = CARRIERS[Math.floor(rng() * CARRIERS.length)];
    const t = INCIDENT_TYPES[Math.floor(rng() * INCIDENT_TYPES.length)];
    const severity = severities[Math.floor(rng() * severities.length)];
    const statusRoll = rng();
    const status: DemoIncident["status"] =
      statusRoll < 0.5 ? "resolved" : statusRoll < 0.75 ? "investigating" : "active";
    const reportedOffset = span * (0.05 + rng() * 0.9);
    const reportedAt = new Date(end - reportedOffset);
    const affectedBase =
      severity === "critical" ? 8000 : severity === "high" ? 4000 : severity === "medium" ? 1800 : 600;
    const affectedUsers = Math.round(affectedBase * (0.6 + rng() * 0.8));

    const inc: DemoIncident = {
      id: `INC-${1000 + i}`,
      title: `${t.type} in ${region}`,
      region,
      severity,
      status,
      affectedUsers,
      reportedAt: reportedAt.toISOString(),
      carrier,
      type: t.type,
      description: t.desc(region),
    };
    if (status === "resolved") {
      const resolveAfter = Math.min(span, reportedOffset * (0.3 + rng() * 0.5));
      inc.resolvedAt = new Date(reportedAt.getTime() + resolveAfter).toISOString();
    }
    incidents.push(inc);
  }

  incidents.sort((a, b) => +new Date(b.reportedAt) - +new Date(a.reportedAt));
  return { demo: true, incidents };
}

// ---------------------------------------------------------------------------
// Regional network performance (feeds the location-insights fallback)
// ---------------------------------------------------------------------------

export interface DemoRegionPerf {
  region: string;
  latency: number;
  packetLoss: number;
  uptime: number;
  signalStrength: number;
  trend: "improving" | "stable" | "degrading";
}

export function demoRegionalPerformance(
  range: string | number | undefined,
): { demo: true; regions: DemoRegionPerf[] } {
  const hours = hoursFromRange(range);
  const trends: DemoRegionPerf["trend"][] = ["improving", "stable", "degrading"];
  const regions = REGIONS.map((r) => {
    const rng = rngFor("region-perf", r.region, hours);
    return {
      region: r.region,
      latency: Math.round(22 + rng() * 32), // 22-54 ms
      packetLoss: Math.round(rng() * 60) / 100, // 0-0.60 %
      uptime: Math.round((99.6 + rng() * 0.39) * 100) / 100, // 99.60-99.99 %
      signalStrength: Math.round(74 + rng() * 20), // 74-94
      trend: trends[Math.floor(rng() * trends.length)],
    };
  });
  return { demo: true, regions };
}

// ---------------------------------------------------------------------------
// Business KPIs (mirrors BusinessKpisResult + new gross/net additions cards)
// ---------------------------------------------------------------------------

const PERIOD_DAYS: Record<string, number> = {
  "1h": 1 / 24,
  "6h": 0.25,
  "12h": 0.5,
  "24h": 1,
  "48h": 2,
  "7d": 7,
  "30d": 30,
};

function card(current: number, previous: number) {
  const delta = round2(current - previous);
  const deltaPct = previous === 0 ? null : Math.round((delta / previous) * 1000) / 10;
  return { current, previous, delta, deltaPct };
}

export function demoBusinessKpis(period: string, brandId: string | null) {
  const key = brandId || "all";
  const rand = rngFor("bkpi", period, key);
  // A brand looks smaller than the all-brands aggregate; stable per brand.
  const brandScale = brandId ? 0.3 + rngFor("bkpi-brand", key)() * 0.55 : 1;
  const periodDays = PERIOD_DAYS[period] ?? 1;

  const activeSubscribers = Math.max(1, Math.round((4200 + rand() * 1600) * brandScale));
  const prevActive = Math.max(1, Math.round(activeSubscribers * (0.93 + rand() * 0.06)));

  const avgMonthly = 26 + rand() * 18; // $26-44 / subscriber / month
  const mrrCur = round2(activeSubscribers * avgMonthly);
  const mrrPrev = round2(prevActive * avgMonthly * (0.98 + rand() * 0.03));

  const churnRate = Math.min(0.25, (0.004 + rand() * 0.006) * Math.max(1, periodDays));
  const churnCur = Math.round(activeSubscribers * churnRate);
  const churnPrev = Math.round(prevActive * churnRate * (0.9 + rand() * 0.2));
  const churnRatePrev = prevActive > 0 ? round1((churnPrev / prevActive) * 100) : 0;

  // Gross additions run ahead of churn so the network keeps growing.
  const grossCur = Math.round(churnCur * (1.3 + rand() * 0.9)) + 2;
  const grossPrev = Math.round(churnPrev * (1.25 + rand() * 0.9)) + 2;
  const netCur = grossCur - churnCur;
  const netPrev = grossPrev - churnPrev;

  const arpuCur = round2(periodDays * (0.9 + rand() * 0.7)); // daily rev/user ~ $0.9-1.6
  const arpuPrev = round2(arpuCur * (0.95 + rand() * 0.08));

  const planCur = Math.round((grossCur + churnCur) * (0.4 + rand() * 0.5));
  const planPrev = Math.round((grossPrev + churnPrev) * (0.4 + rand() * 0.5));
  const upgrades = Math.round(planCur * (0.5 + rand() * 0.2));
  const downgrades = Math.max(0, planCur - upgrades);

  const csatCur = round1(72 + rand() * 20);
  const csatPrev = round1(72 + rand() * 20);
  const csatCount = Math.round(50 + rand() * 150);
  const csatPrevCount = Math.round(50 + rand() * 150);

  const npsCur = Math.round(20 + rand() * 45);
  const npsPrev = Math.round(20 + rand() * 45);
  const npsCount = Math.round(80 + rand() * 220);
  const npsPrevCount = Math.round(80 + rand() * 220);
  const promoters = Math.round(npsCount * (0.4 + npsCur / 300));
  const detractors = Math.round(npsCount * Math.max(0.05, 0.4 - npsCur / 300));
  const passives = Math.max(0, npsCount - promoters - detractors);

  const end = flooredNow();
  const span = periodDays * 24 * 3600 * 1000;
  const window = {
    start: new Date(end - span).toISOString(),
    end: new Date(end).toISOString(),
    previousStart: new Date(end - 2 * span).toISOString(),
    previousEnd: new Date(end - span).toISOString(),
  };

  const buckets = 14;
  const series = Array.from({ length: buckets }, (_, i) => {
    const r = rngFor("bkpi-series", period, key, i);
    const wave = 0.9 + 0.1 * Math.sin((i / buckets) * Math.PI * 2);
    return {
      start: new Date(end - span + i * (span / buckets)).toISOString(),
      end: new Date(end - span + (i + 1) * (span / buckets)).toISOString(),
      mrr: round2(mrrCur * (0.96 + r() * 0.08)),
      churn: Math.max(0, Math.round((churnCur / buckets) * (0.5 + r() * 1.2))),
      churnRate: round1(churnRate * 100),
      planChanges: Math.max(0, Math.round((planCur / buckets) * (0.5 + r() * 1.2))),
      arpu: round2(arpuCur * wave * (0.95 + r() * 0.1)),
      csat: round1(csatCur * (0.97 + r() * 0.06)),
      nps: Math.round(npsCur * (0.95 + r() * 0.12)),
    };
  });

  return {
    demo: true,
    period,
    brandId,
    window,
    series,
    mrr: { ...card(mrrCur, mrrPrev), currency: "USD" },
    churn: { ...card(churnCur, churnPrev), rate: round1(churnRate * 100), previousRate: churnRatePrev },
    planChanges: { ...card(planCur, planPrev), upgrades, downgrades, net: upgrades - downgrades },
    arpu: { ...card(arpuCur, arpuPrev), activeSubscribers },
    csat: { ...card(csatCur, csatPrev), responseCount: csatCount, previousResponseCount: csatPrevCount },
    nps: {
      ...card(npsCur, npsPrev),
      promoters,
      passives,
      detractors,
      responseCount: npsCount,
      previousResponseCount: npsPrevCount,
    },
    grossAdditions: card(grossCur, grossPrev),
    netAdditions: card(netCur, netPrev),
  };
}

// ---------------------------------------------------------------------------
// Growth KPIs (Task #704 — first-day attaches, invitations, role dynamics)
// ---------------------------------------------------------------------------

const DEMO_GROWTH_ROLES = ["user", "tester", "admin", "owner", "agent", "partner", "curp"] as const;
const DEMO_FIRST_NAMES = ["Ava", "Liam", "Maya", "Noah", "Zoe", "Ethan", "Lucia", "Mateo", "Ivy", "Omar", "Nina", "Kai"];
const DEMO_LAST_NAMES = ["Reyes", "Chen", "Okafor", "Novak", "Silva", "Haddad", "Kim", "Moreau", "Patel", "Larsen"];

export function demoGrowthKpis(period: string) {
  const rand = rngFor("growth-kpi", period);
  const periodDays = PERIOD_DAYS[period] ?? 1;
  const scale = Math.max(1, Math.round(periodDays * 6));

  const attachCur = Math.max(1, Math.round(scale * (0.6 + rand() * 0.8)));
  const attachPrev = Math.max(0, Math.round(attachCur * (0.7 + rand() * 0.5)));

  const end = flooredNow();
  const span = periodDays * 24 * 3600 * 1000;
  const users = Array.from({ length: Math.min(attachCur, 12) }, (_, i) => {
    const r = rngFor("growth-user", period, i);
    const first = DEMO_FIRST_NAMES[Math.floor(r() * DEMO_FIRST_NAMES.length)];
    const last = DEMO_LAST_NAMES[Math.floor(r() * DEMO_LAST_NAMES.length)];
    return {
      id: `demo-attach-${i}`,
      name: `${first} ${last}`,
      email: `${first}.${last}@wnoc-demo.example`.toLowerCase(),
      role: "user",
      firstAttachAt: new Date(end - span * (0.05 + r() * 0.9)).toISOString(),
      phoneNumber: `+1555${String(1000000 + Math.floor(r() * 8999999))}`,
      lineStatus: "ACTIVATED",
    };
  }).sort((a, b) => b.firstAttachAt.localeCompare(a.firstAttachAt));

  const sentCur = attachCur + Math.round(rand() * scale);
  const sentPrev = Math.max(0, Math.round(sentCur * (0.7 + rand() * 0.5)));
  const accCur = Math.min(sentCur, Math.round(sentCur * (0.45 + rand() * 0.35)));
  const accPrev = Math.min(sentPrev, Math.round(sentPrev * (0.4 + rand() * 0.35)));
  const rate = (a: number, s: number) => (s > 0 ? Math.round((a / s) * 1000) / 10 : null);

  const roleTotals: Record<string, number> = {
    user: 1800 + Math.round(rand() * 900),
    tester: 120 + Math.round(rand() * 80),
    admin: 6 + Math.round(rand() * 5),
    owner: 2,
    agent: 10 + Math.round(rand() * 8),
    partner: 4 + Math.round(rand() * 4),
    curp: 40 + Math.round(rand() * 40),
  };
  const roles = DEMO_GROWTH_ROLES.map((role) => {
    const r = rngFor("growth-role", period, role);
    const base =
      role === "user" || role === "tester"
        ? scale
        : role === "curp"
          ? Math.round(scale / 4)
          : rand() < 0.4
            ? 1
            : 0;
    const added = Math.max(0, Math.round(base * (0.5 + r())));
    const previousAdded = Math.max(0, Math.round(added * (0.6 + r() * 0.7)));
    return { role, total: roleTotals[role], added, previousAdded };
  });

  return {
    demo: true as const,
    period,
    window: {
      start: new Date(end - span).toISOString(),
      end: new Date(end).toISOString(),
      previousStart: new Date(end - 2 * span).toISOString(),
      previousEnd: new Date(end - span).toISOString(),
    },
    firstDayAttaches: { ...card(attachCur, attachPrev), users },
    invitations: {
      sent: card(sentCur, sentPrev),
      accepted: card(accCur, accPrev),
      acceptanceRate: rate(accCur, sentCur),
      previousAcceptanceRate: rate(accPrev, sentPrev),
    },
    roles,
  };
}
