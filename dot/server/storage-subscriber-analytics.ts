// server/storage-subscriber-analytics.ts
//
// Subscribers & Revenues analytics suite (Task #567).
//
// One dataset-driven module powering three surfaces: the WNOC
// "Subscribers & Revenues" tab, the Admin Dashboard section, and the BI page
// reports + BI agent tools. Metrics: gross adds, churn (cancellations +
// outbound port-outs), net adds, active-base breakdown (Base/Booster/add-on
// attach), churn cohorts by activation month, service-profile & add-on usage
// with user-level add/cancel activity, and ARPU trend + cohorts (org and per
// brand).
//
// Follows the WNOC demo-fallback pattern: when there is NO real subscription
// data at all, a deterministic seeded demo payload is returned with
// `demo: true` so the client renders a "Demo data" badge. The moment real
// subscriptions exist, only real data is served.
//
// neon-http gotchas honoured throughout: every timestamp/boolean/decimal is
// fetched via db.execute() with ::text casts and parsed in JS.

import { sql } from "drizzle-orm";
import { db } from "@shared/db";
import { buildBusinessKpiWindow, type BusinessKpiPeriod } from "./storage";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SubscriberKpiCard {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null;
}

export interface SubscriberAnalyticsResult {
  demo?: boolean;
  period: BusinessKpiPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  grossAdds: SubscriberKpiCard;
  churn: SubscriberKpiCard & { cancellations: number; portOuts: number; ratePct: number };
  netAdds: SubscriberKpiCard;
  activeBase: {
    total: number;
    basePlans: number;
    boosters: number;
    addOnUsers: number;
    attachRatePct: number;
  };
  churnCohorts: Array<{
    cohort: string; // "YYYY-MM" activation month
    started: number;
    churned: number;
    churnRatePct: number;
    stillActive: number;
  }>;
  serviceProfiles: Array<{
    name: string;
    category: string;
    activeSubscribers: number;
    sharePct: number;
  }>;
  addOns: Array<{ title: string; category: string; accepted: number; cancelled: number }>;
  recentActivity: Array<{
    at: string;
    user: string;
    email: string;
    action: "added" | "cancelled";
    item: string;
    kind: "base" | "booster" | "addon";
  }>;
  arpu: {
    current: number;
    previous: number;
    delta: number;
    deltaPct: number | null;
    mrr: number;
    trend: Array<{ start: string; end: string; arpu: number; mrr: number; active: number }>;
    cohorts: Array<{ cohort: string; activeSubscribers: number; arpu: number }>;
    byBrand: Array<{ brandId: string; brand: string; activeSubscribers: number; mrr: number; arpu: number }>;
  };
}

export interface SubscriberMonthlyReport {
  month: string; // "YYYY-MM"
  brandId: string | null;
  demo: boolean;
  metrics: {
    grossAdds: number;
    cancellations: number;
    portOuts: number;
    churn: number;
    netAdds: number;
    endingActive: number;
    churnRatePct: number;
    mrr: number;
    arpu: number;
  };
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Raw dataset (fetched once, computed in JS)
// ---------------------------------------------------------------------------

interface SubRow {
  id: number;
  userId: string;
  userName: string;
  userEmail: string;
  status: string;
  activatedAt: Date | null;
  cancelledAt: Date | null;
  planName: string;
  planClass: string; // "Base" | "Booster"
  priceMonthly: number; // 0 for OneTime plans (excluded from MRR)
  brandId: string | null;
  brandName: string;
  profileName: string;
  profileCategory: string;
}

interface PortOutRow {
  at: Date | null;
  userId: string | null;
  status: string;
}

interface OfferRow {
  at: Date | null;
  response: string; // "interested" | "accepted" | "dismissed"
  title: string;
  category: string;
  userId: string;
  userName: string;
  userEmail: string;
  brandId: string | null;
}

interface Dataset {
  subs: SubRow[];
  portOuts: PortOutRow[];
  offers: OfferRow[];
}

function parseTs(v: unknown): Date | null {
  if (!v || typeof v !== "string") return null;
  const d = new Date(v.includes("T") ? v : v.replace(" ", "T") + "Z");
  return isNaN(d.getTime()) ? null : d;
}

// Tolerate environments where an analytics source table doesn't exist yet
// (42P01 undefined_table): treat that feed as empty instead of failing the
// whole endpoint — the demo fallback then kicks in when everything is empty.
// This mirrors the WNOC Business KPIs missing-table pattern.
async function executeOrEmpty(query: any, label: string): Promise<any> {
  try {
    return await db.execute(query);
  } catch (error: any) {
    const code = error?.code ?? error?.sourceError?.code;
    const msg = String(error?.message ?? "");
    if (code === "42P01" || /relation .* does not exist/i.test(msg)) {
      console.warn(`[subscriber-analytics] ${label} table missing — treating feed as empty`);
      return { rows: [] };
    }
    throw error;
  }
}

async function fetchDataset(): Promise<Dataset> {
  const [subsRes, portsRes, offersRes] = await Promise.all([
    executeOrEmpty(sql`
      SELECT us.id, us.user_id, us.status,
             us.activated_at::text AS activated_at,
             us.cancelled_at::text AS cancelled_at,
             COALESCE(u.name, u.email, '') AS user_name,
             COALESCE(u.email, '') AS user_email,
             p.name AS plan_name, p.plan_class, p.recurrence,
             p.price::text AS price,
             p.brand_id, COALESCE(b.name, 'Unbranded') AS brand_name,
             COALESCE(sp.name, 'Unassigned') AS profile_name,
             COALESCE(sp.category, 'consumer') AS profile_category
      FROM user_subscriptions us
      JOIN plans p ON p.id = us.plan_id
      LEFT JOIN users u ON u.id = us.user_id
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN service_profiles sp ON sp.id = p.service_profile_id
    `, "subscriptions"),
    executeOrEmpty(sql`
      SELECT COALESCE(pr.updated_at, pr.created_at)::text AS at,
             pr.submitted_by, pr.status
      FROM port_requests pr
      WHERE pr.direction = 'outbound' AND pr.status = 'completed'
    `, "port_requests"),
    executeOrEmpty(sql`
      SELECT COALESCE(vor.updated_at, vor.created_at)::text AS at,
             vor.response, vor.user_id,
             vo.title, vo.category, vo.brand_id,
             COALESCE(u.name, u.email, '') AS user_name,
             COALESCE(u.email, '') AS user_email
      FROM value_offer_responses vor
      JOIN value_offers vo ON vo.id = vor.offer_id
      LEFT JOIN users u ON u.id = vor.user_id
      WHERE vo.category = 'plan_addon' OR vo.category = 'perk' OR vo.category = 'insurance' OR vo.category = 'fintech' OR vo.category = 'other'
      ORDER BY COALESCE(vor.updated_at, vor.created_at) DESC
      LIMIT 500
    `, "value_offers"),
  ]);

  const subs: SubRow[] = ((subsRes as any).rows ?? []).map((r: any) => ({
    id: Number(r.id),
    userId: String(r.user_id ?? ""),
    userName: String(r.user_name ?? ""),
    userEmail: String(r.user_email ?? ""),
    status: String(r.status ?? ""),
    activatedAt: parseTs(r.activated_at),
    cancelledAt: parseTs(r.cancelled_at),
    planName: String(r.plan_name ?? ""),
    planClass: String(r.plan_class ?? "Base"),
    priceMonthly: r.recurrence === "Subscription" ? Number(r.price ?? 0) || 0 : 0,
    brandId: r.brand_id ? String(r.brand_id) : null,
    brandName: String(r.brand_name ?? "Unbranded"),
    profileName: String(r.profile_name ?? "Unassigned"),
    profileCategory: String(r.profile_category ?? "consumer"),
  }));

  const portOuts: PortOutRow[] = ((portsRes as any).rows ?? []).map((r: any) => ({
    at: parseTs(r.at),
    userId: r.submitted_by ? String(r.submitted_by) : null,
    status: String(r.status ?? ""),
  }));

  const offers: OfferRow[] = ((offersRes as any).rows ?? []).map((r: any) => ({
    at: parseTs(r.at),
    response: String(r.response ?? ""),
    title: String(r.title ?? ""),
    category: String(r.category ?? "perk"),
    userId: String(r.user_id ?? ""),
    userName: String(r.user_name ?? ""),
    userEmail: String(r.user_email ?? ""),
    brandId: r.brand_id ? String(r.brand_id) : null,
  }));

  return { subs, portOuts, offers };
}

// 30s promise cache (BrandIQ pattern) with error-evict so a transient DB
// failure never gets pinned for the TTL.
let datasetCache: { at: number; promise: Promise<Dataset> } | null = null;
const DATASET_TTL_MS = 30_000;

// Evict the dataset cache immediately (used by the WNOC demo seed/clear so
// the dashboard reflects the change without waiting out the 30s TTL).
export function invalidateSubscriberAnalyticsCache(): void {
  datasetCache = null;
}

function getDataset(): Promise<Dataset> {
  const now = Date.now();
  if (datasetCache && now - datasetCache.at < DATASET_TTL_MS) return datasetCache.promise;
  const promise = fetchDataset().catch((err) => {
    datasetCache = null;
    throw err;
  });
  datasetCache = { at: now, promise };
  return promise;
}

// ---------------------------------------------------------------------------
// Computation helpers
// ---------------------------------------------------------------------------

function card(current: number, previous: number): SubscriberKpiCard {
  const delta = round2(current - previous);
  const deltaPct = previous !== 0 ? round1(((current - previous) / Math.abs(previous)) * 100) : null;
  return { current: round2(current), previous: round2(previous), delta, deltaPct };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isActiveAt(s: SubRow, at: Date): boolean {
  if (!s.activatedAt || s.activatedAt > at) return false;
  if (s.cancelledAt && s.cancelledAt <= at) return false;
  if (!s.cancelledAt && s.status !== "active" && s.status !== "grace") return false;
  return true;
}

function inWindow(d: Date | null, start: Date, end: Date): boolean {
  return !!d && d >= start && d < end;
}

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Strip Dot brand prefixes/references from add-on, offer, and activity labels
 * so legacy or already-seeded [DEMO] records render cleanly without "Dot".
 */
export function stripOxioBrandName(label: string, fallback = "Plan"): string {
  const cleaned = String(label ?? "")
    .replace(/\boxio(?:'s|’s)?\b[\s]*[-–—:|/]?[\s]*/gi, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-–—:|/]+|[\s\-–—:|/]+$/g, "")
    .trim();
  return cleaned || fallback;
}

// ---------------------------------------------------------------------------
// Live analytics
// ---------------------------------------------------------------------------

export async function getSubscriberAnalytics(
  period: BusinessKpiPeriod,
  brandId: string | null = null,
): Promise<SubscriberAnalyticsResult> {
  const data = await getDataset();
  if (data.subs.length === 0) {
    return demoSubscriberAnalytics(period, brandId);
  }
  return computeAnalytics(data, period, brandId);
}

function computeAnalytics(
  data: Dataset,
  period: BusinessKpiPeriod,
  brandId: string | null,
): SubscriberAnalyticsResult {
  const win = buildBusinessKpiWindow(period);
  const subs = brandId ? data.subs.filter((s) => s.brandId === brandId) : data.subs;
  const offers = brandId ? data.offers.filter((o) => !o.brandId || o.brandId === brandId) : data.offers;

  // Port-outs attributed to a brand via the porting user's subscriptions.
  const brandUserIds = brandId ? new Set(subs.map((s) => s.userId)) : null;
  const portOuts = data.portOuts.filter((p) => !brandUserIds || (p.userId && brandUserIds.has(p.userId)));

  const grossCur = subs.filter((s) => inWindow(s.activatedAt, win.start, win.end)).length;
  const grossPrev = subs.filter((s) => inWindow(s.activatedAt, win.previousStart, win.previousEnd)).length;

  const cancelCur = subs.filter((s) => inWindow(s.cancelledAt, win.start, win.end)).length;
  const cancelPrev = subs.filter((s) => inWindow(s.cancelledAt, win.previousStart, win.previousEnd)).length;
  const portCur = portOuts.filter((p) => inWindow(p.at, win.start, win.end)).length;
  const portPrev = portOuts.filter((p) => inWindow(p.at, win.previousStart, win.previousEnd)).length;
  const churnCur = cancelCur + portCur;
  const churnPrev = cancelPrev + portPrev;

  const activeNowSubs = subs.filter((s) => isActiveAt(s, win.end));
  const activeAtStart = subs.filter((s) => isActiveAt(s, win.start)).length;
  const churnRate = activeAtStart > 0 ? round1((churnCur / activeAtStart) * 100) : 0;

  // Active-base breakdown. "Attach" = distinct active users who have accepted
  // at least one value offer (add-on intent signal — no billing in scope).
  const activeUserIds = new Set(activeNowSubs.map((s) => s.userId));
  const basePlans = activeNowSubs.filter((s) => s.planClass === "Base").length;
  const boosters = activeNowSubs.filter((s) => s.planClass === "Booster").length;
  const acceptedByUser = new Set(
    offers.filter((o) => o.response === "accepted" && activeUserIds.has(o.userId)).map((o) => o.userId),
  );
  const activeUsers = activeUserIds.size;
  const attachRatePct = activeUsers > 0 ? round1((acceptedByUser.size / activeUsers) * 100) : 0;

  // Churn cohorts by activation month (last 6 months incl. current).
  const now = win.end;
  const cohorts: SubscriberAnalyticsResult["churnCohorts"] = [];
  for (let i = 5; i >= 0; i--) {
    const mStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const mEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 1));
    const cohortSubs = subs.filter((s) => inWindow(s.activatedAt, mStart, mEnd));
    const started = cohortSubs.length;
    const churned = cohortSubs.filter((s) => !!s.cancelledAt || (s.status !== "active" && s.status !== "grace")).length;
    cohorts.push({
      cohort: monthKey(mStart),
      started,
      churned,
      churnRatePct: started > 0 ? round1((churned / started) * 100) : 0,
      stillActive: started - churned,
    });
  }

  // Service-profile usage across the active base.
  const profileMap = new Map<string, { name: string; category: string; count: number }>();
  for (const s of activeNowSubs) {
    const key = s.profileName;
    const entry = profileMap.get(key) ?? { name: s.profileName, category: s.profileCategory, count: 0 };
    entry.count += 1;
    profileMap.set(key, entry);
  }
  const totalActiveSubs = activeNowSubs.length;
  const serviceProfiles = [...profileMap.values()]
    .sort((a, b) => b.count - a.count)
    .map((p) => ({
      name: p.name,
      category: p.category,
      activeSubscribers: p.count,
      sharePct: totalActiveSubs > 0 ? round1((p.count / totalActiveSubs) * 100) : 0,
    }));

  // Add-on usage (accepted vs dismissed/cancelled) grouped by offer title.
  const addOnMap = new Map<string, { title: string; category: string; accepted: number; cancelled: number }>();
  for (const o of offers) {
    if (o.response !== "accepted" && o.response !== "dismissed") continue;
    const title = stripOxioBrandName(o.title, "Offer");
    const entry = addOnMap.get(title) ?? { title, category: o.category, accepted: 0, cancelled: 0 };
    if (o.response === "accepted") entry.accepted += 1;
    else entry.cancelled += 1;
    addOnMap.set(title, entry);
  }
  const addOns = [...addOnMap.values()].sort((a, b) => b.accepted - a.accepted).slice(0, 12);

  // User-level add/cancel activity: merge subscription activations,
  // cancellations, and add-on accepts/dismissals; newest first.
  type ActivityRow = SubscriberAnalyticsResult["recentActivity"][number];
  const activity: ActivityRow[] = [];
  for (const s of subs) {
    const planLabel = stripOxioBrandName(s.planName, "Plan");
    if (s.activatedAt) {
      activity.push({
        at: s.activatedAt.toISOString(),
        user: s.userName,
        email: maskEmail(s.userEmail),
        action: "added",
        item: planLabel,
        kind: s.planClass === "Booster" ? "booster" : "base",
      });
    }
    if (s.cancelledAt) {
      activity.push({
        at: s.cancelledAt.toISOString(),
        user: s.userName,
        email: maskEmail(s.userEmail),
        action: "cancelled",
        item: planLabel,
        kind: s.planClass === "Booster" ? "booster" : "base",
      });
    }
  }
  for (const o of offers) {
    if (!o.at || (o.response !== "accepted" && o.response !== "dismissed")) continue;
    activity.push({
      at: o.at.toISOString(),
      user: o.userName,
      email: maskEmail(o.userEmail),
      action: o.response === "accepted" ? "added" : "cancelled",
      item: stripOxioBrandName(o.title, "Offer"),
      kind: "addon",
    });
  }
  activity.sort((a, b) => b.at.localeCompare(a.at));
  const recentActivity = activity.slice(0, 20);

  // ARPU (MRR-based; only Subscription-recurrence plans carry monthly value).
  const mrrAt = (at: Date, rows: SubRow[]) =>
    rows.filter((s) => isActiveAt(s, at)).reduce((sum, s) => sum + s.priceMonthly, 0);
  const activeAt = (at: Date, rows: SubRow[]) => rows.filter((s) => isActiveAt(s, at)).length;

  const mrrNow = mrrAt(win.end, subs);
  const arpuCur = totalActiveSubs > 0 ? round2(mrrNow / totalActiveSubs) : 0;
  const activePrevCount = activeAt(win.previousEnd, subs);
  const mrrPrev = mrrAt(win.previousEnd, subs);
  const arpuPrev = activePrevCount > 0 ? round2(mrrPrev / activePrevCount) : 0;

  const BUCKETS = 12;
  const spanMs = win.end.getTime() - win.start.getTime();
  const trend = Array.from({ length: BUCKETS }, (_, i) => {
    const bStart = new Date(win.start.getTime() + (i * spanMs) / BUCKETS);
    const bEnd = new Date(win.start.getTime() + ((i + 1) * spanMs) / BUCKETS);
    const active = activeAt(bEnd, subs);
    const mrr = mrrAt(bEnd, subs);
    return {
      start: bStart.toISOString(),
      end: bEnd.toISOString(),
      active,
      mrr: round2(mrr),
      arpu: active > 0 ? round2(mrr / active) : 0,
    };
  });

  // ARPU cohorts: still-active subscribers grouped by activation month.
  const arpuCohortMap = new Map<string, { active: number; mrr: number }>();
  for (const s of activeNowSubs) {
    if (!s.activatedAt) continue;
    const key = monthKey(s.activatedAt);
    const entry = arpuCohortMap.get(key) ?? { active: 0, mrr: 0 };
    entry.active += 1;
    entry.mrr += s.priceMonthly;
    arpuCohortMap.set(key, entry);
  }
  const arpuCohorts = [...arpuCohortMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-6)
    .map(([cohort, v]) => ({
      cohort,
      activeSubscribers: v.active,
      arpu: v.active > 0 ? round2(v.mrr / v.active) : 0,
    }));

  // Per-brand ARPU (always org-wide so brand comparisons stay visible).
  const brandMap = new Map<string, { brandId: string; brand: string; active: number; mrr: number }>();
  for (const s of data.subs) {
    if (!isActiveAt(s, win.end)) continue;
    const key = s.brandId ?? "unbranded";
    const entry = brandMap.get(key) ?? { brandId: key, brand: s.brandName, active: 0, mrr: 0 };
    entry.active += 1;
    entry.mrr += s.priceMonthly;
    brandMap.set(key, entry);
  }
  const byBrand = [...brandMap.values()]
    .sort((a, b) => b.mrr - a.mrr)
    .map((b) => ({
      brandId: b.brandId,
      brand: b.brand,
      activeSubscribers: b.active,
      mrr: round2(b.mrr),
      arpu: b.active > 0 ? round2(b.mrr / b.active) : 0,
    }));

  const arpuDelta = round2(arpuCur - arpuPrev);
  // Flag the "Demo data" badge when seeded demo subscribers (Task #574 —
  // WNOC "Seed demo data" button) are contributing to these numbers.
  const hasSeededDemo = subs.some((s) => s.userEmail.endsWith("@wnoc-demo.example"));
  return {
    period,
    brandId,
    ...(hasSeededDemo ? { demo: true } : {}),
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    grossAdds: card(grossCur, grossPrev),
    churn: { ...card(churnCur, churnPrev), cancellations: cancelCur, portOuts: portCur, ratePct: churnRate },
    netAdds: card(grossCur - churnCur, grossPrev - churnPrev),
    activeBase: {
      total: totalActiveSubs,
      basePlans,
      boosters,
      addOnUsers: acceptedByUser.size,
      attachRatePct,
    },
    churnCohorts: cohorts,
    serviceProfiles,
    addOns,
    recentActivity,
    arpu: {
      current: arpuCur,
      previous: arpuPrev,
      delta: arpuDelta,
      deltaPct: arpuPrev !== 0 ? round1((arpuDelta / arpuPrev) * 100) : null,
      mrr: round2(mrrNow),
      trend,
      cohorts: arpuCohorts,
      byBrand,
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic demo fallback (WNOC pattern — seeded, stable per inputs)
// ---------------------------------------------------------------------------

const DEMO_SEED = 0x2545f491;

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
function rngFor(...parts: (string | number)[]): () => number {
  return mulberry32((hashStr(parts.join("|")) ^ DEMO_SEED) >>> 0);
}
const POLL_FLOOR_MS = 5 * 60 * 1000;
function flooredNow(): number {
  return Math.floor(Date.now() / POLL_FLOOR_MS) * POLL_FLOOR_MS;
}

const PERIOD_DAYS: Record<string, number> = {
  "1h": 1 / 24, "6h": 0.25, "12h": 0.5, "24h": 1, "48h": 2, "7d": 7, "30d": 30,
};

const DEMO_PROFILES = [
  { name: "Consumer Mobile USA", category: "consumer", w: 46 },
  { name: "Consumer Mobile Mexico", category: "consumer", w: 22 },
  { name: "Data-Only Tablets", category: "data_only", w: 14 },
  { name: "IoT / M2M Fleet", category: "m2m_iot", w: 11 },
  { name: "B2B Voice Lines", category: "b2b_voice", w: 7 },
];
const DEMO_ADDONS = [
  { title: "International Roaming Pass", category: "plan_addon" },
  { title: "Device Protection Plus", category: "insurance" },
  { title: "Hotspot Booster 10GB", category: "plan_addon" },
  { title: "Streaming Perk Bundle", category: "perk" },
  { title: "5G Priority Lane", category: "plan_addon" },
];
const DEMO_NAMES = [
  "Ava Martinez", "Liam Chen", "Sofia Reyes", "Noah Patel", "Maya Johnson",
  "Ethan Kim", "Isabella Gomez", "Lucas Brown", "Emma Wilson", "Diego Torres",
];
const DEMO_BRANDS = [
  { brandId: "demo-brand-atlas", brand: "Atlas Mobile" },
  { brandId: "demo-brand-nimbus", brand: "Nimbus Wireless" },
  { brandId: "demo-brand-vela", brand: "Vela Connect" },
];

export function demoSubscriberAnalytics(
  period: BusinessKpiPeriod,
  brandId: string | null,
): SubscriberAnalyticsResult {
  const key = brandId || "all";
  const rand = rngFor("subrev", period, key);
  const brandScale = brandId ? 0.3 + rngFor("subrev-brand", key)() * 0.55 : 1;
  const periodDays = PERIOD_DAYS[period] ?? 1;

  const end = flooredNow();
  const span = Math.round(periodDays * 24 * 3600 * 1000);
  const window = {
    start: new Date(end - span).toISOString(),
    end: new Date(end).toISOString(),
    previousStart: new Date(end - 2 * span).toISOString(),
    previousEnd: new Date(end - span).toISOString(),
  };

  const activeTotal = Math.max(10, Math.round((5200 + rand() * 1400) * brandScale));
  const churnRate = Math.min(0.2, (0.0035 + rand() * 0.005) * Math.max(1, periodDays));
  const cancelCur = Math.round(activeTotal * churnRate * 0.8);
  const portCur = Math.round(activeTotal * churnRate * 0.2);
  const churnCur = cancelCur + portCur;
  const churnPrev = Math.round(churnCur * (0.85 + rand() * 0.3));
  const grossCur = Math.round(churnCur * (1.35 + rand() * 0.8)) + 3;
  const grossPrev = Math.round(churnPrev * (1.3 + rand() * 0.8)) + 3;

  const basePlans = Math.round(activeTotal * (0.62 + rand() * 0.08));
  const boosters = Math.round(activeTotal * (0.18 + rand() * 0.06));
  const addOnUsers = Math.round(activeTotal * (0.24 + rand() * 0.1));

  const now = new Date(end);
  const churnCohorts = Array.from({ length: 6 }, (_, idx) => {
    const i = 5 - idx;
    const mStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const r = rngFor("subrev-cohort", key, monthKey(mStart));
    const started = Math.max(4, Math.round(activeTotal * (0.03 + r() * 0.05)));
    // Older cohorts have had more time to churn.
    const churned = Math.round(started * Math.min(0.5, (0.02 + r() * 0.04) * (i + 1)));
    return {
      cohort: monthKey(mStart),
      started,
      churned,
      churnRatePct: started > 0 ? round1((churned / started) * 100) : 0,
      stillActive: started - churned,
    };
  });

  const wsum = DEMO_PROFILES.reduce((a, p) => a + p.w, 0);
  const serviceProfiles = DEMO_PROFILES.map((p) => {
    const count = Math.round((activeTotal * p.w) / wsum);
    return {
      name: p.name,
      category: p.category,
      activeSubscribers: count,
      sharePct: round1((p.w / wsum) * 100),
    };
  });

  const addOns = DEMO_ADDONS.map((a, i) => {
    const r = rngFor("subrev-addon", key, i);
    const accepted = Math.round(addOnUsers * (0.15 + r() * 0.3));
    return { ...a, accepted, cancelled: Math.round(accepted * (0.08 + r() * 0.18)) };
  }).sort((a, b) => b.accepted - a.accepted);

  const recentActivity = Array.from({ length: 12 }, (_, i) => {
    const r = rngFor("subrev-activity", key, i);
    const name = DEMO_NAMES[Math.floor(r() * DEMO_NAMES.length)];
    const isAddon = r() > 0.55;
    const cancelled = r() > 0.7;
    const addon = DEMO_ADDONS[Math.floor(r() * DEMO_ADDONS.length)];
    return {
      at: new Date(end - i * Math.round(span / 14) - Math.round(r() * 3600_000)).toISOString(),
      user: name,
      email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
      action: (cancelled ? "cancelled" : "added") as "added" | "cancelled",
      item: isAddon ? addon.title : r() > 0.5 ? "Unlimited Plus" : "Data Booster 5GB",
      kind: (isAddon ? "addon" : r() > 0.5 ? "base" : "booster") as "base" | "booster" | "addon",
    };
  });

  const arpuCur = round2(28 + rand() * 14);
  const arpuPrev = round2(arpuCur * (0.96 + rand() * 0.07));
  const mrr = round2(activeTotal * arpuCur);
  const trend = Array.from({ length: 12 }, (_, i) => {
    const r = rngFor("subrev-trend", period, key, i);
    const wave = 0.94 + 0.06 * Math.sin((i / 12) * Math.PI * 2);
    const active = Math.round(activeTotal * (0.95 + (i / 12) * 0.05));
    const a = round2(arpuCur * wave * (0.97 + r() * 0.05));
    return {
      start: new Date(end - span + i * (span / 12)).toISOString(),
      end: new Date(end - span + (i + 1) * (span / 12)).toISOString(),
      active,
      mrr: round2(active * a),
      arpu: a,
    };
  });
  const cohorts = churnCohorts.map((c) => {
    const r = rngFor("subrev-arpu-cohort", key, c.cohort);
    return {
      cohort: c.cohort,
      activeSubscribers: c.stillActive,
      arpu: round2(arpuCur * (0.85 + r() * 0.3)),
    };
  });
  const byBrand = DEMO_BRANDS.map((b, i) => {
    const r = rngFor("subrev-brandline", b.brandId);
    const active = Math.round(activeTotal * (0.2 + r() * 0.25));
    const a = round2(arpuCur * (0.8 + r() * 0.4));
    return { ...b, activeSubscribers: active, mrr: round2(active * a), arpu: a };
  }).sort((a, b) => b.mrr - a.mrr);

  const arpuDelta = round2(arpuCur - arpuPrev);
  return {
    demo: true,
    period,
    brandId,
    window,
    grossAdds: card(grossCur, grossPrev),
    churn: {
      ...card(churnCur, churnPrev),
      cancellations: cancelCur,
      portOuts: portCur,
      ratePct: round1(churnRate * 100),
    },
    netAdds: card(grossCur - churnCur, grossPrev - churnPrev),
    activeBase: {
      total: activeTotal,
      basePlans,
      boosters,
      addOnUsers,
      attachRatePct: round1((addOnUsers / activeTotal) * 100),
    },
    churnCohorts,
    serviceProfiles,
    addOns,
    recentActivity,
    arpu: {
      current: arpuCur,
      previous: arpuPrev,
      delta: arpuDelta,
      deltaPct: arpuPrev !== 0 ? round1((arpuDelta / arpuPrev) * 100) : null,
      mrr,
      trend,
      cohorts,
      byBrand,
    },
  };
}

// ---------------------------------------------------------------------------
// Monthly reports (persisted snapshots served on the BI page + agent tools)
// ---------------------------------------------------------------------------

// Snapshot one calendar month from the dataset (real data) or the demo
// generator (empty platform). Persisted so month-end numbers stay stable even
// as rows are later mutated.
function computeMonthlyMetrics(data: Dataset, mStart: Date, mEnd: Date) {
  const subs = data.subs;
  const grossAdds = subs.filter((s) => inWindow(s.activatedAt, mStart, mEnd)).length;
  const cancellations = subs.filter((s) => inWindow(s.cancelledAt, mStart, mEnd)).length;
  const portOuts = data.portOuts.filter((p) => inWindow(p.at, mStart, mEnd)).length;
  const churn = cancellations + portOuts;
  const startActive = subs.filter((s) => isActiveAt(s, mStart)).length;
  const endingActive = subs.filter((s) => isActiveAt(s, mEnd)).length;
  const mrr = subs.filter((s) => isActiveAt(s, mEnd)).reduce((sum, s) => sum + s.priceMonthly, 0);
  return {
    grossAdds,
    cancellations,
    portOuts,
    churn,
    netAdds: grossAdds - churn,
    endingActive,
    churnRatePct: startActive > 0 ? round1((churn / startActive) * 100) : 0,
    mrr: round2(mrr),
    arpu: endingActive > 0 ? round2(mrr / endingActive) : 0,
  };
}

// Mask an email for display in analytics activity feeds (PII reduction):
// keeps the first character and the domain, e.g. "j***@example.com".
function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return email ? `${email[0] ?? ""}***` : "";
  return `${email[0]}***${email.slice(at)}`;
}

function demoMonthlyMetrics(month: string) {
  const r = rngFor("subrev-report", month);
  const endingActive = Math.round(4800 + r() * 1800);
  const churn = Math.round(endingActive * (0.015 + r() * 0.02));
  const portOuts = Math.round(churn * (0.15 + r() * 0.15));
  const grossAdds = Math.round(churn * (1.3 + r() * 0.8)) + 5;
  const arpu = round2(27 + r() * 15);
  return {
    grossAdds,
    cancellations: churn - portOuts,
    portOuts,
    churn,
    netAdds: grossAdds - churn,
    endingActive,
    churnRatePct: round1((churn / endingActive) * 100),
    mrr: round2(endingActive * arpu),
    arpu,
  };
}

export async function getSubscriberMonthlyReports(limit = 6): Promise<SubscriberMonthlyReport[]> {
  const data = await getDataset();
  const isDemo = data.subs.length === 0;

  // Ensure snapshots exist for the last `limit` COMPLETED months. Real
  // snapshots are never overwritten (numbers stay stable), but a demo
  // snapshot is replaced as soon as real subscription data exists so the
  // reports don't stay stuck on sample numbers forever.
  const now = new Date();
  for (let i = 1; i <= limit; i++) {
    const mStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const mEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 1));
    const month = monthKey(mStart);
    const metrics = isDemo ? demoMonthlyMetrics(month) : computeMonthlyMetrics(data, mStart, mEnd);
    await db.execute(sql`
      INSERT INTO subscriber_analytics_reports (month, brand_key, is_demo, metrics)
      VALUES (${month}, ${"all"}, ${isDemo ? 1 : 0}, ${JSON.stringify(metrics)})
      ON CONFLICT (month, brand_key) DO UPDATE
        SET is_demo = EXCLUDED.is_demo,
            metrics = EXCLUDED.metrics,
            generated_at = NOW()
        WHERE subscriber_analytics_reports.is_demo = 1
          AND EXCLUDED.is_demo = 0
    `);
  }

  const res = await db.execute(sql`
    SELECT month, brand_key, is_demo::int AS is_demo, metrics,
           generated_at::text AS generated_at
    FROM subscriber_analytics_reports
    WHERE brand_key = 'all'
    ORDER BY month DESC
    LIMIT ${limit}
  `);
  return ((res as any).rows ?? []).map((r: any) => {
    let metrics: any = {};
    try {
      metrics = typeof r.metrics === "string" ? JSON.parse(r.metrics) : r.metrics ?? {};
    } catch {
      metrics = {};
    }
    return {
      month: String(r.month),
      brandId: null,
      demo: Number(r.is_demo) === 1,
      metrics,
      generatedAt: String(r.generated_at ?? ""),
    };
  });
}
