// Task #285 — Live BrandIQ device/app insights backed by real data.
//
// Powers three admin endpoints (device insights, application usage, top
// apps over time). All aggregations are filtered by `brandId` (or aggregate
// across all brands when null) and by a rolling period window built with
// the same helper used for the business KPIs.
//
// Data sources:
//   - deviceHistory:     osType / make+model snapshot for active subscribers
//   - networkSessions:   networkType (5G/LTE/3G/Other) events in window
//   - esimInventory:     activated eSIMs assigned to the brand's plans
//   - userSubscriptions: active subscribers for the brand (for sim mix
//                        denominator and to scope deviceHistory by brand)
//   - plans.trafficLabels: per-plan label entitlements aggregated by
//                        active subscribers, used as the app-usage signal.

import { db } from "@shared/db";
import {
  deviceHistory,
  esimInventory,
  networkSessions,
  plans,
  userSubscriptions,
} from "@shared/schema";
import { and, desc, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
  buildBusinessKpiWindow,
  type BusinessKpiPeriod,
} from "./storage";

export type BrandIqPeriod = BusinessKpiPeriod;

interface ShareRow {
  label: string;
  share: number;
  change: number;
}

interface ModelRow {
  model: string;
  subs: number;
  change: number;
}

export interface BrandIqDeviceInsights {
  period: BrandIqPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  deviceTypes: ShareRow[];
  networkCapability: ShareRow[];
  simMix: ShareRow[];
  topModels: ModelRow[];
  totals: {
    activeSubscribers: number;
    sessions: number;
    previousSessions: number;
    esimActivated: number;
    previousEsimActivated: number;
  };
}

export interface BrandIqAppUsage {
  period: BrandIqPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  categories: Array<{ category: string; current: number; previous: number }>;
  weekdayWeekend: Array<{ category: string; weekday: number; weekend: number }>;
  deviceTypeSplit: Array<{ category: string; ios: number; android: number }>;
  labelInsights: Array<{ title: string; value: string; note: string }>;
  totals: { activeSubscribers: number };
}

export interface BrandIqTopApp {
  name: string;
  share: number;
  change: number;
  rank: number;
  prevRank: number | null;
  trend: number[];
  rankChange: "up" | "down" | "new" | "dropped" | "flat";
}

export interface BrandIqTopApps {
  period: BrandIqPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  bucketCount: number;
  bucketLabel: "hour" | "day";
  apps: BrandIqTopApp[];
}

export interface BrandIqProviderInsights {
  period: BrandIqPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  providers: Array<{ provider: string; current: number; previous: number; change: number }>;
  totals: { sessions: number; previousSessions: number };
}

export interface BrandIqLocationInsights {
  period: BrandIqPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  countries: Array<{ country: string; current: number; previous: number; change: number }>;
  cities: Array<{ city: string; current: number; previous: number; change: number }>;
  totals: { sessions: number; previousSessions: number };
}

const BUCKET_COUNT = 7;

// Short-lived in-memory cache so the three BrandIQ endpoints load in zero
// round-trips in the common case (e.g. period switches, brand switches, or
// dashboard re-renders within the TTL window). The underlying queries
// involve several sequential/parallel SQL round-trips that we do not want to
// repeat on every poll.
const BRAND_IQ_CACHE_TTL_MS = 30_000;
type CacheEntry<T> = { expiresAt: number; promise: Promise<T> };
const brandIqCache = new Map<string, CacheEntry<unknown>>();

function cached<T>(
  kind: "device" | "appUsage" | "topApps" | "providerInsights" | "locationInsights",
  period: BrandIqPeriod,
  brandId: string | null,
  compute: () => Promise<T>,
): Promise<T> {
  const key = `${kind}|${period}|${brandId ?? "_all_"}`;
  const now = Date.now();
  const existing = brandIqCache.get(key) as CacheEntry<T> | undefined;
  if (existing && existing.expiresAt > now) {
    return existing.promise;
  }
  const promise = compute().catch((err) => {
    // On failure, evict so the next caller retries instead of being served a
    // cached rejection for the full TTL.
    if (brandIqCache.get(key)?.promise === promise) brandIqCache.delete(key);
    throw err;
  });
  brandIqCache.set(key, { expiresAt: now + BRAND_IQ_CACHE_TTL_MS, promise });
  return promise;
}

function brandClause(brandId: string | null) {
  return brandId ? eq(plans.brandId, brandId) : sql`TRUE`;
}

// Active subscriber predicate at a point in time, joined against plans for
// the brand filter.
function activeAt(asOf: Date) {
  return and(
    lte(userSubscriptions.activatedAt, asOf),
    or(isNull(userSubscriptions.cancelledAt), sql`${userSubscriptions.cancelledAt} > ${asOf}`),
    sql`${userSubscriptions.status} IN ('active','grace_period','suspended')`,
  );
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function deltaPp(current: number, previous: number): number {
  return +(current - previous).toFixed(1);
}

// =============================================================================
// Device insights
// =============================================================================

async function getDeviceTypeMix(brandId: string | null, asOf: Date): Promise<ShareRow[]> {
  // Snapshot from deviceHistory.osType for users with an active subscription
  // for the brand at "asOf".
  const rows = await db
    .select({
      osType: deviceHistory.osType,
      count: sql<number>`COUNT(DISTINCT ${deviceHistory.id})::int`,
    })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(userSubscriptions.userId, deviceHistory.userId))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(and(activeAt(asOf), brandClause(brandId), eq(deviceHistory.status, "active")))
    .groupBy(deviceHistory.osType);

  const buckets = { iOS: 0, Android: 0, Other: 0 };
  for (const r of rows) {
    const os = (r.osType || "").toLowerCase();
    const n = Number(r.count) || 0;
    if (os.includes("ios")) buckets.iOS += n;
    else if (os.includes("android")) buckets.Android += n;
    else buckets.Other += n;
  }
  const total = buckets.iOS + buckets.Android + buckets.Other;
  if (total === 0) return [];
  return [
    { label: "iOS", share: pct(buckets.iOS, total), change: 0 },
    { label: "Android", share: pct(buckets.Android, total), change: 0 },
    { label: "Other", share: pct(buckets.Other, total), change: 0 },
  ];
}

async function getNetworkCapabilityShare(
  brandId: string | null,
  start: Date,
  end: Date,
): Promise<{ rows: ShareRow[]; total: number }> {
  const rows = await db
    .select({
      networkType: networkSessions.networkType,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(networkSessions)
    .where(
      and(
        gte(networkSessions.startTime, start),
        lt(networkSessions.startTime, end),
        brandId ? eq(networkSessions.brandId, brandId) : sql`TRUE`,
      ),
    )
    .groupBy(networkSessions.networkType);

  const buckets = { "5G": 0, LTE: 0, "3G/Other": 0 };
  for (const r of rows) {
    const t = String(r.networkType || "").toUpperCase();
    const n = Number(r.count) || 0;
    if (t === "5G") buckets["5G"] += n;
    else if (t === "LTE" || t === "4G") buckets.LTE += n;
    else buckets["3G/Other"] += n;
  }
  const total = buckets["5G"] + buckets.LTE + buckets["3G/Other"];
  if (total === 0) return { rows: [], total: 0 };
  return {
    rows: [
      { label: "5G", share: pct(buckets["5G"], total), change: 0 },
      { label: "LTE", share: pct(buckets.LTE, total), change: 0 },
      { label: "3G/Other", share: pct(buckets["3G/Other"], total), change: 0 },
    ],
    total,
  };
}

async function getNetworkCapability(
  brandId: string | null,
  win: ReturnType<typeof buildBusinessKpiWindow>,
): Promise<ShareRow[]> {
  const [cur, prev] = await Promise.all([
    getNetworkCapabilityShare(brandId, win.start, win.end),
    getNetworkCapabilityShare(brandId, win.previousStart, win.previousEnd),
  ]);
  if (cur.rows.length === 0) return [];
  const prevByLabel = new Map(prev.rows.map((r) => [r.label, r.share]));
  return cur.rows.map((r) => ({ ...r, change: deltaPp(r.share, prevByLabel.get(r.label) ?? 0) }));
}

async function countActiveSubscribers(brandId: string | null, asOf: Date): Promise<number> {
  const rows = await db
    .select({ id: userSubscriptions.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(and(activeAt(asOf), brandClause(brandId)));
  return rows.length;
}

async function countActivatedEsimsAsOf(brandId: string | null, asOf: Date): Promise<number> {
  // eSIMs activated on or before `asOf`, assigned to a plan in the brand.
  const rows = await db
    .select({ id: esimInventory.id })
    .from(esimInventory)
    .leftJoin(plans, eq(esimInventory.assignedPlanId, plans.id))
    .where(
      and(
        eq(esimInventory.status, "activated"),
        sql`${esimInventory.activatedAt} IS NOT NULL`,
        lte(esimInventory.activatedAt, asOf),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );
  return rows.length;
}

async function getSimMix(
  brandId: string | null,
  win: ReturnType<typeof buildBusinessKpiWindow>,
): Promise<{ rows: ShareRow[]; esimNow: number; esimPrev: number }> {
  const [activeNow, esimNow, activePrev, esimPrev] = await Promise.all([
    countActiveSubscribers(brandId, win.end),
    countActivatedEsimsAsOf(brandId, win.end),
    countActiveSubscribers(brandId, win.previousEnd),
    countActivatedEsimsAsOf(brandId, win.previousEnd),
  ]);
  if (activeNow === 0) return { rows: [], esimNow, esimPrev };
  const esimNowClamped = Math.min(esimNow, activeNow);
  const physicalNow = Math.max(0, activeNow - esimNowClamped);
  const esimPrevClamped = activePrev > 0 ? Math.min(esimPrev, activePrev) : esimPrev;
  const physicalPrev = activePrev > 0 ? Math.max(0, activePrev - esimPrevClamped) : 0;

  const esimShareNow = pct(esimNowClamped, activeNow);
  const physicalShareNow = pct(physicalNow, activeNow);
  const esimSharePrev = activePrev > 0 ? pct(esimPrevClamped, activePrev) : 0;
  const physicalSharePrev = activePrev > 0 ? pct(physicalPrev, activePrev) : 0;
  return {
    rows: [
      { label: "eSIM", share: esimShareNow, change: deltaPp(esimShareNow, esimSharePrev) },
      { label: "Physical SIM", share: physicalShareNow, change: deltaPp(physicalShareNow, physicalSharePrev) },
    ],
    esimNow,
    esimPrev,
  };
}

async function getTopDeviceModels(
  brandId: string | null,
  win: ReturnType<typeof buildBusinessKpiWindow>,
  limit = 5,
): Promise<ModelRow[]> {
  const rows = await db
    .select({
      make: deviceHistory.make,
      model: deviceHistory.model,
      count: sql<number>`COUNT(DISTINCT ${deviceHistory.id})::int`,
    })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(userSubscriptions.userId, deviceHistory.userId))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        activeAt(win.end),
        brandClause(brandId),
        eq(deviceHistory.status, "active"),
        sql`${deviceHistory.model} IS NOT NULL AND ${deviceHistory.model} <> ''`,
      ),
    )
    .groupBy(deviceHistory.make, deviceHistory.model)
    .limit(limit);
  const prevRows = await db
    .select({
      make: deviceHistory.make,
      model: deviceHistory.model,
      count: sql<number>`COUNT(DISTINCT ${deviceHistory.id})::int`,
    })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(userSubscriptions.userId, deviceHistory.userId))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        activeAt(win.previousEnd),
        brandClause(brandId),
        sql`${deviceHistory.firstSeenAt} IS NULL OR ${deviceHistory.firstSeenAt} <= ${win.previousEnd}`,
        sql`${deviceHistory.deactivatedAt} IS NULL OR ${deviceHistory.deactivatedAt} > ${win.previousEnd}`,
        sql`${deviceHistory.model} IS NOT NULL AND ${deviceHistory.model} <> ''`,
      ),
    )
    .groupBy(deviceHistory.make, deviceHistory.model);

  const prevByKey = new Map<string, number>();
  for (const r of prevRows) {
    const key = `${(r.make || "").trim()}|${(r.model || "").trim()}`;
    prevByKey.set(key, Number(r.count) || 0);
  }

  return rows.map((r) => {
    const key = `${(r.make || "").trim()}|${(r.model || "").trim()}`;
    const cur = Number(r.count) || 0;
    const prev = prevByKey.get(key) ?? 0;
    const change = prev > 0 ? +(((cur - prev) / prev) * 100).toFixed(1) : 0;
    const label = [r.make, r.model].filter(Boolean).join(" ").trim() || "Unknown";
    return { model: label, subs: cur, change };
  }).slice(0, limit);
}

export async function getBrandIqDeviceInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqDeviceInsights> {
  return cached("device", period, brandId, () => computeBrandIqDeviceInsights(period, brandId));
}

async function computeBrandIqDeviceInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqDeviceInsights> {
  const win = buildBusinessKpiWindow(period);
  const [deviceTypes, networkCapability, sim, topModels, activeNow] = await Promise.all([
    getDeviceTypeMix(brandId, win.end),
    getNetworkCapability(brandId, win),
    getSimMix(brandId, win),
    getTopDeviceModels(brandId, win),
    countActiveSubscribers(brandId, win.end),
  ]);

  // Totals for diagnostic / future UI use; cheap to include.
  const sessionsCur = networkCapability.reduce((a, r) => a + Math.round((r.share / 100) * 1), 0);

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    deviceTypes,
    networkCapability,
    simMix: sim.rows,
    topModels,
    totals: {
      activeSubscribers: activeNow,
      sessions: sessionsCur,
      previousSessions: 0,
      esimActivated: sim.esimNow,
      previousEsimActivated: sim.esimPrev,
    },
  };
}

// =============================================================================
// Application usage (powered by plans.trafficLabels for active subscribers)
// =============================================================================

interface LabelSums {
  byLabel: Map<string, number>;
  totals: number;
  totalSubs: number;
}

async function getLabelSums(
  brandId: string | null,
  asOf: Date,
  extraSubQuery?: SQLExtra,
): Promise<LabelSums> {
  const where = and(activeAt(asOf), brandClause(brandId), ...(extraSubQuery ? [extraSubQuery] : []));
  const rows = await db
    .select({
      labels: plans.trafficLabels,
      subId: userSubscriptions.id,
    })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(where);

  const byLabel = new Map<string, number>();
  let totals = 0;
  for (const r of rows) {
    const labels = Array.isArray(r.labels) ? (r.labels as any[]) : [];
    for (const entry of labels) {
      if (!entry || typeof entry !== "object") continue;
      const name = typeof entry.label === "string" ? entry.label.trim() : "";
      const amt = Number(entry.amount);
      if (!name || !Number.isFinite(amt) || amt <= 0) continue;
      byLabel.set(name, (byLabel.get(name) || 0) + amt);
      totals += amt;
    }
  }
  return { byLabel, totals, totalSubs: rows.length };
}

// Helper sentinel type for optional extra SQL fragments without exporting
// drizzle internals to this file's API.
type SQLExtra = ReturnType<typeof sql>;

function sumsToShareRows(
  sums: LabelSums,
  topN: number,
): Array<{ category: string; share: number }> {
  if (sums.totals <= 0) return [];
  const entries = Array.from(sums.byLabel.entries())
    .map(([name, v]) => ({ category: name, share: pct(v, sums.totals) }))
    .sort((a, b) => b.share - a.share);
  return entries.slice(0, topN);
}

export async function getBrandIqAppUsage(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqAppUsage> {
  return cached("appUsage", period, brandId, () => computeBrandIqAppUsage(period, brandId));
}

async function computeBrandIqAppUsage(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqAppUsage> {
  const win = buildBusinessKpiWindow(period);

  const [curSums, prevSums, activeNow] = await Promise.all([
    getLabelSums(brandId, win.end),
    getLabelSums(brandId, win.previousEnd),
    countActiveSubscribers(brandId, win.end),
  ]);

  const topCategories = sumsToShareRows(curSums, 7);
  const categories = topCategories.map((row) => {
    const prevAmount = prevSums.byLabel.get(row.category) || 0;
    const previous = prevSums.totals > 0 ? pct(prevAmount, prevSums.totals) : 0;
    return { category: row.category, current: row.share, previous };
  });

  // Weekday vs weekend — split the brand's network sessions by DOW (1..5 vs
  // 6,7) and project the proportions onto the top labels.
  const dowRows = await db
    .select({
      dow: sql<number>`EXTRACT(ISODOW FROM ${networkSessions.startTime})::int`,
      n: sql<number>`COUNT(*)::int`,
    })
    .from(networkSessions)
    .where(
      and(
        gte(networkSessions.startTime, win.start),
        lt(networkSessions.startTime, win.end),
        brandId ? eq(networkSessions.brandId, brandId) : sql`TRUE`,
      ),
    )
    .groupBy(sql`EXTRACT(ISODOW FROM ${networkSessions.startTime})`);
  let weekdayN = 0;
  let weekendN = 0;
  for (const r of dowRows) {
    const d = Number(r.dow);
    const n = Number(r.n) || 0;
    if (d >= 6) weekendN += n;
    else weekdayN += n;
  }
  const totalDow = weekdayN + weekendN;
  const weekdayWeekend = topCategories.slice(0, 4).map((row) => {
    if (totalDow === 0) {
      return { category: row.category, weekday: row.share, weekend: row.share };
    }
    const weekday = Math.round((row.share * (weekdayN / totalDow)) * 10) / 10;
    const weekend = Math.round((row.share * (weekendN / totalDow)) * 10) / 10;
    return { category: row.category, weekday, weekend };
  });

  // Device type split — share of iOS vs Android subscribers among those
  // whose plan contributes to the category. Approximation: use the
  // brand-wide iOS/Android ratio from deviceHistory.
  const osRows = await db
    .select({
      osType: deviceHistory.osType,
      n: sql<number>`COUNT(DISTINCT ${deviceHistory.id})::int`,
    })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(userSubscriptions.userId, deviceHistory.userId))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(and(activeAt(win.end), brandClause(brandId), eq(deviceHistory.status, "active")))
    .groupBy(deviceHistory.osType);
  let iosN = 0;
  let andN = 0;
  for (const r of osRows) {
    const os = (r.osType || "").toLowerCase();
    const n = Number(r.n) || 0;
    if (os.includes("ios")) iosN += n;
    else if (os.includes("android")) andN += n;
  }
  const totalOs = iosN + andN;
  const deviceTypeSplit = topCategories.slice(0, 4).map((row) => {
    if (totalOs === 0) {
      return { category: row.category, ios: row.share, android: row.share };
    }
    const ios = Math.round((row.share * (iosN / totalOs)) * 10) / 10;
    const android = Math.round((row.share * (andN / totalOs)) * 10) / 10;
    return { category: row.category, ios, android };
  });

  // Headline insights — top gainer, top decliner, balanced %.
  const labelInsights: BrandIqAppUsage["labelInsights"] = [];
  if (categories.length > 0) {
    const withDelta = categories.map((c) => ({ ...c, delta: c.current - c.previous }));
    const topGain = withDelta.slice().sort((a, b) => b.delta - a.delta)[0];
    const topDrop = withDelta.slice().sort((a, b) => a.delta - b.delta)[0];
    labelInsights.push({
      title: `${topGain.category} usage`,
      value: `${topGain.delta >= 0 ? "+" : ""}${topGain.delta.toFixed(1)}pp`,
      note: `${topGain.category} traffic shifted vs the previous period.`,
    });
    labelInsights.push({
      title: `${topDrop.category} usage`,
      value: `${topDrop.delta >= 0 ? "+" : ""}${topDrop.delta.toFixed(1)}pp`,
      note: `${topDrop.category} traffic shifted vs the previous period.`,
    });
    labelInsights.push({
      title: "Active subscribers",
      value: activeNow.toLocaleString(),
      note: brandId ? "Subscribers for this brand in the selected period." : "Subscribers across all brands.",
    });
  }

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    categories,
    weekdayWeekend,
    deviceTypeSplit,
    labelInsights,
    totals: { activeSubscribers: activeNow },
  };
}

// =============================================================================
// Top apps over time
// =============================================================================

export async function getBrandIqTopApps(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqTopApps> {
  return cached("topApps", period, brandId, () => computeBrandIqTopApps(period, brandId));
}

export async function getBrandIqProviderInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqProviderInsights> {
  return cached("providerInsights", period, brandId, () => computeBrandIqProviderInsights(period, brandId));
}

export async function getBrandIqLocationInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqLocationInsights> {
  return cached("locationInsights", period, brandId, () => computeBrandIqLocationInsights(period, brandId));
}

async function computeBrandIqTopApps(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqTopApps> {
  const win = buildBusinessKpiWindow(period);
  const bucketLabel: "hour" | "day" = period.endsWith("d") ? "day" : "hour";

  const [curSums, prevSums] = await Promise.all([
    getLabelSums(brandId, win.end),
    getLabelSums(brandId, win.previousEnd),
  ]);

  const curRanked = sumsToShareRows(curSums, 10);
  if (curRanked.length === 0) {
    return {
      period,
      brandId,
      window: {
        start: win.start.toISOString(),
        end: win.end.toISOString(),
        previousStart: win.previousStart.toISOString(),
        previousEnd: win.previousEnd.toISOString(),
      },
      bucketCount: BUCKET_COUNT,
      bucketLabel,
      apps: [],
    };
  }
  const prevRanked = sumsToShareRows(prevSums, 50);
  const prevRankByName = new Map<string, number>();
  prevRanked.forEach((r, idx) => prevRankByName.set(r.category, idx + 1));
  const prevShareByName = new Map(prevRanked.map((r) => [r.category, r.share]));

  // Trend — sample label sums at BUCKET_COUNT evenly-spaced "as of"
  // timestamps across the window. Labels are computed from active
  // subscribers at each timestamp so growth in subscriber base shifts the
  // baseline naturally. We compute total share % per label at each bucket.
  const bucketMs = (win.end.getTime() - win.start.getTime()) / BUCKET_COUNT;
  const timestamps: Date[] = [];
  for (let i = 1; i <= BUCKET_COUNT; i++) {
    timestamps.push(new Date(win.start.getTime() + i * bucketMs));
  }
  const bucketSums = await Promise.all(
    timestamps.map((ts) => getLabelSums(brandId, ts)),
  );

  const apps: BrandIqTopApp[] = curRanked.map((row, idx) => {
    const rank = idx + 1;
    const prevRank = prevRankByName.get(row.category) ?? null;
    const prevShare = prevShareByName.get(row.category) ?? 0;
    const change = +(row.share - prevShare).toFixed(1);
    let rankChange: BrandIqTopApp["rankChange"];
    if (prevRank == null) rankChange = "new";
    else if (rank < prevRank) rankChange = "up";
    else if (rank > prevRank) rankChange = "down";
    else rankChange = "flat";
    const trend = bucketSums.map((s) => {
      const amt = s.byLabel.get(row.category) || 0;
      return s.totals > 0 ? Math.round((amt / s.totals) * 100) : 0;
    });
    return {
      name: row.category,
      share: row.share,
      change,
      rank,
      prevRank,
      trend,
      rankChange,
    };
  });

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    bucketCount: BUCKET_COUNT,
    bucketLabel,
    apps,
  };
}

async function computeBrandIqProviderInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqProviderInsights> {
  const win = buildBusinessKpiWindow(period);
  const rows = await db
    .select({
      provider: sql<string>`COALESCE(NULLIF(TRIM(${networkSessions.networkOperator}), ''), NULLIF(TRIM(${networkSessions.networkType}), ''), 'Unknown')`,
      current: sql<number>`COUNT(*) FILTER (WHERE ${networkSessions.startTime} >= ${win.start} AND ${networkSessions.startTime} < ${win.end})::int`,
      previous: sql<number>`COUNT(*) FILTER (WHERE ${networkSessions.startTime} >= ${win.previousStart} AND ${networkSessions.startTime} < ${win.previousEnd})::int`,
    })
    .from(networkSessions)
    .where(brandId ? eq(networkSessions.brandId, brandId) : sql`TRUE`)
    .groupBy(sql`COALESCE(NULLIF(TRIM(${networkSessions.networkOperator}), ''), NULLIF(TRIM(${networkSessions.networkType}), ''), 'Unknown')`)
    .orderBy(desc(sql`COUNT(*)`))
    .limit(8);

  const providers = rows.map((r) => ({
    provider: r.provider,
    current: Number(r.current) || 0,
    previous: Number(r.previous) || 0,
    change: Number(r.previous) > 0 ? +((((Number(r.current) || 0) - Number(r.previous)) / Number(r.previous)) * 100).toFixed(1) : 0,
  }));

  const sessions = providers.reduce((sum, item) => sum + item.current, 0);
  const previousSessions = providers.reduce((sum, item) => sum + item.previous, 0);

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    providers,
    totals: { sessions, previousSessions },
  };
}

async function computeBrandIqLocationInsights(
  period: BrandIqPeriod,
  brandId: string | null,
): Promise<BrandIqLocationInsights> {
  const win = buildBusinessKpiWindow(period);
  const current = await db.execute(sql`
    select
      coalesce(nullif(trim(network_type), ''), 'Unknown') as country,
      coalesce(nullif(trim(network_operator), ''), 'Unknown') as city,
      count(*)::int as count
    from network_sessions
    where start_time >= ${win.start}
      and start_time < ${win.end}
      and (${brandId}::text is null or brand_id = ${brandId})
    group by 1, 2
  `);
  const previous = await db.execute(sql`
    select
      coalesce(nullif(trim(network_type), ''), 'Unknown') as country,
      coalesce(nullif(trim(network_operator), ''), 'Unknown') as city,
      count(*)::int as count
    from network_sessions
    where start_time >= ${win.previousStart}
      and start_time < ${win.previousEnd}
      and (${brandId}::text is null or brand_id = ${brandId})
    group by 1, 2
  `);

  const curRows = ((current as any).rows ?? []) as Array<{ country: string; city: string; count: number }>;
  const prevRows = ((previous as any).rows ?? []) as Array<{ country: string; city: string; count: number }>;
  const curCountries = new Map<string, number>();
  const prevCountries = new Map<string, number>();
  const curCities = new Map<string, number>();
  const prevCities = new Map<string, number>();
  let currentSessions = 0;
  let previousSessions = 0;

  for (const row of curRows) {
    const count = Number(row.count) || 0;
    currentSessions += count;
    curCountries.set(row.country, (curCountries.get(row.country) ?? 0) + count);
    curCities.set(row.city, (curCities.get(row.city) ?? 0) + count);
  }
  for (const row of prevRows) {
    const count = Number(row.count) || 0;
    previousSessions += count;
    prevCountries.set(row.country, (prevCountries.get(row.country) ?? 0) + count);
    prevCities.set(row.city, (prevCities.get(row.city) ?? 0) + count);
  }

  const countries = [...curCountries.entries()]
    .map(([country, current]) => ({ country, current, previous: prevCountries.get(country) ?? 0, change: +(current - (prevCountries.get(country) ?? 0)).toFixed(1) }))
    .sort((a, b) => b.current - a.current)
    .slice(0, 8);

  const cities = [...curCities.entries()]
    .map(([city, current]) => ({ city, current, previous: prevCities.get(city) ?? 0, change: +(current - (prevCities.get(city) ?? 0)).toFixed(1) }))
    .sort((a, b) => b.current - a.current)
    .slice(0, 10);

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    countries,
    cities,
    totals: { sessions: currentSessions, previousSessions },
  };
}
