// server/sales-funnel-kpis.ts
//
// Task #672 — eSIM sales funnel KPI dashboard.
//
// Computes, from REAL production data in the subscriber acquisition flow:
//   - Funnel stages: Invited → Registered → OXIO-linked → eSIM activated →
//     Active subscriber, with per-stage counts, conversion %, drop-off %, and
//     median time-to-convert between adjacent stages.
//   - Daily eSIM activations (persisted oxio_lines rows, backfilled from
//     created_at) + cost series at a configurable unit cost (default $0.30,
//     stored in the sales_kpi_settings table — never hard-coded in the UI).
//   - Invitation lifecycle metrics from the invites table (created / accepted
//     / expired / retracted per day + acceptance rate).
//   - NPS score, promoter/passive/detractor split and trend, with real
//     responses separated from demo-seeded ones (wnoc-demo users / "[DEMO]"
//     comments per the unified demo-data convention).
//   - User status board: every real user classified into a funnel state.
//
// Follows the storage-subscriber-analytics pattern: raw db.execute() with
// ::text casts for timestamps (neon-http misparses timestamps/booleans), all
// classification math in pure JS functions that the automated tests exercise
// directly.

import { sql } from "drizzle-orm";
import { db } from "@shared/db";
import { DEMO_EMAIL_DOMAIN } from "./demo-kpi-seed";

export const DEFAULT_ESIM_UNIT_COST = 0.3;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type FunnelStage =
  | "invited"
  | "registered"
  | "oxio_linked"
  | "esim_activated"
  | "active_subscriber";

export const FUNNEL_STAGES: Array<{ key: FunnelStage; label: string }> = [
  { key: "invited", label: "Invited" },
  { key: "registered", label: "Registered" },
  { key: "oxio_linked", label: "Dot linked" },
  { key: "esim_activated", label: "eSIM activated" },
  { key: "active_subscriber", label: "Active subscriber" },
];

export interface FunnelUserRow {
  id: string; // user id, or "invite:<id>" for never-registered invites
  name: string;
  email: string;
  role: string;
  demo: boolean;
  invitedAt: Date | null;
  registeredAt: Date | null;
  oxioLinkedAt: Date | null; // has oxioEndUserId
  esimActivatedAt: Date | null; // earliest persisted oxio_lines.created_at
  activeSubscriberAt: Date | null; // earliest active subscription activated_at
  hasActiveSubscription: boolean;
  oxioSyncStatus: string | null; // 'failed' flags stalled users
  inviteStatus: string | null; // pending | accepted | retracted | expired
}

export interface FunnelStageResult {
  key: FunnelStage;
  label: string;
  count: number; // users who reached AT LEAST this stage
  conversionPct: number | null; // from previous stage (null for first)
  dropOffPct: number | null;
  medianHoursFromPrev: number | null;
}

export interface InviteRow {
  createdAt: Date | null;
  acceptedAt: Date | null;
  retractedAt: Date | null;
  expiresAt: Date | null;
  status: string;
}

export interface NpsRow {
  score: number;
  createdAt: Date | null;
  demo: boolean;
}

// ---------------------------------------------------------------------------
// Pure computation helpers (unit-tested directly)
// ---------------------------------------------------------------------------

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Highest funnel stage a user has reached. */
export function classifyStage(u: FunnelUserRow): FunnelStage {
  if (u.hasActiveSubscription && u.esimActivatedAt) return "active_subscriber";
  if (u.esimActivatedAt) return "esim_activated";
  if (u.oxioLinkedAt) return "oxio_linked";
  if (u.registeredAt) return "registered";
  return "invited";
}

/** Timestamp at which the user entered a given stage (null if never). */
export function stageTimestamp(u: FunnelUserRow, stage: FunnelStage): Date | null {
  switch (stage) {
    case "invited":
      return u.invitedAt ?? u.registeredAt; // organic users count from signup
    case "registered":
      return u.registeredAt;
    case "oxio_linked":
      return u.oxioLinkedAt;
    case "esim_activated":
      return u.esimActivatedAt;
    case "active_subscriber":
      return u.esimActivatedAt && u.hasActiveSubscription ? u.activeSubscriberAt ?? u.esimActivatedAt : null;
  }
}

export function computeFunnel(rows: FunnelUserRow[]): FunnelStageResult[] {
  const real = rows.filter((r) => !r.demo);
  const stageIndex = (s: FunnelStage) => FUNNEL_STAGES.findIndex((x) => x.key === s);
  const reached = FUNNEL_STAGES.map(({ key }, i) =>
    real.filter((u) => stageIndex(classifyStage(u)) >= i),
  );
  return FUNNEL_STAGES.map(({ key, label }, i) => {
    const count = reached[i].length;
    const prevCount = i === 0 ? null : reached[i - 1].length;
    const conversionPct =
      prevCount == null ? null : prevCount === 0 ? null : round1((count / prevCount) * 100);
    const dropOffPct = conversionPct == null ? null : round1(100 - conversionPct);
    // Median hours from the previous stage, over users who reached this stage
    // and have both timestamps.
    let medianHoursFromPrev: number | null = null;
    if (i > 0) {
      const durations: number[] = [];
      for (const u of reached[i]) {
        const from = stageTimestamp(u, FUNNEL_STAGES[i - 1].key);
        const to = stageTimestamp(u, key);
        if (from && to && to.getTime() >= from.getTime()) {
          durations.push((to.getTime() - from.getTime()) / 3_600_000);
        }
      }
      const m = median(durations);
      medianHoursFromPrev = m == null ? null : round2(m);
    }
    return { key, label, count, conversionPct, dropOffPct, medianHoursFromPrev };
  });
}

export interface DailyActivationPoint {
  date: string; // YYYY-MM-DD
  activations: number;
  cost: number;
  cumulativeActivations: number;
  cumulativeCost: number;
}

/**
 * Daily activation + cost series over the trailing `days` window (inclusive of
 * today, UTC). Cumulative figures include activations BEFORE the window so the
 * cumulative cost reflects all-time spend.
 */
export function computeDailyActivations(
  activationDates: Date[],
  unitCost: number,
  days: number,
  now: Date = new Date(),
): { series: DailyActivationPoint[]; totalActivations: number; totalCost: number } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 24 * 3_600_000);
  const start = new Date(end.getTime() - days * 24 * 3_600_000);
  const perDay = new Map<string, number>();
  let before = 0;
  for (const d of activationDates) {
    if (d < start) before++;
    else if (d < end) perDay.set(dayKey(d), (perDay.get(dayKey(d)) ?? 0) + 1);
  }
  const series: DailyActivationPoint[] = [];
  let cum = before;
  for (let t = start.getTime(); t < end.getTime(); t += 24 * 3_600_000) {
    const key = dayKey(new Date(t));
    const n = perDay.get(key) ?? 0;
    cum += n;
    series.push({
      date: key,
      activations: n,
      cost: round2(n * unitCost),
      cumulativeActivations: cum,
      cumulativeCost: round2(cum * unitCost),
    });
  }
  return {
    series,
    totalActivations: activationDates.length,
    totalCost: round2(activationDates.length * unitCost),
  };
}

export interface InviteMetrics {
  totals: { created: number; accepted: number; expired: number; retracted: number; pending: number };
  acceptanceRatePct: number | null;
  daily: Array<{ date: string; created: number; accepted: number; expired: number; retracted: number }>;
}

export function computeInviteMetrics(
  invites: InviteRow[],
  days: number,
  now: Date = new Date(),
): InviteMetrics {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 24 * 3_600_000);
  const start = new Date(end.getTime() - days * 24 * 3_600_000);
  const mkDay = () => ({ created: 0, accepted: 0, expired: 0, retracted: 0 });
  const perDay = new Map<string, ReturnType<typeof mkDay>>();
  for (let t = start.getTime(); t < end.getTime(); t += 24 * 3_600_000) {
    perDay.set(dayKey(new Date(t)), mkDay());
  }
  const bump = (d: Date | null, field: keyof ReturnType<typeof mkDay>) => {
    if (!d || d < start || d >= end) return;
    const e = perDay.get(dayKey(d));
    if (e) e[field]++;
  };
  const totals = { created: 0, accepted: 0, expired: 0, retracted: 0, pending: 0 };
  for (const inv of invites) {
    totals.created++;
    bump(inv.createdAt, "created");
    // Effective status: a pending invite past its expiry counts as expired
    // (matches the admin invites list convention — expiry is computed).
    const effExpired =
      inv.status === "expired" ||
      (inv.status === "pending" && !!inv.expiresAt && inv.expiresAt < now);
    if (inv.status === "accepted") {
      totals.accepted++;
      bump(inv.acceptedAt, "accepted");
    } else if (inv.status === "retracted") {
      totals.retracted++;
      bump(inv.retractedAt, "retracted");
    } else if (effExpired) {
      totals.expired++;
      bump(inv.expiresAt, "expired");
    } else {
      totals.pending++;
    }
  }
  const decided = totals.accepted + totals.expired + totals.retracted;
  const acceptanceRatePct = decided > 0 ? round1((totals.accepted / decided) * 100) : null;
  return {
    totals,
    acceptanceRatePct,
    daily: [...perDay.entries()].map(([date, v]) => ({ date, ...v })),
  };
}

export interface NpsSummary {
  responses: number;
  score: number | null; // -100..100
  promoters: number;
  passives: number;
  detractors: number;
  demoResponses: number; // count of demo-seeded rows (excluded from the above)
  trend: Array<{ date: string; score: number | null; responses: number }>;
}

export function npsSegment(score: number): "promoter" | "passive" | "detractor" {
  if (score >= 9) return "promoter";
  if (score >= 7) return "passive";
  return "detractor";
}

export function computeNpsScore(rows: Array<{ score: number }>): number | null {
  if (rows.length === 0) return null;
  let promoters = 0;
  let detractors = 0;
  for (const r of rows) {
    const seg = npsSegment(r.score);
    if (seg === "promoter") promoters++;
    else if (seg === "detractor") detractors++;
  }
  return Math.round(((promoters - detractors) / rows.length) * 100);
}

export function computeNps(rows: NpsRow[], days: number, now: Date = new Date()): NpsSummary {
  const real = rows.filter((r) => !r.demo);
  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  for (const r of real) {
    const seg = npsSegment(r.score);
    if (seg === "promoter") promoters++;
    else if (seg === "passive") passives++;
    else detractors++;
  }
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 24 * 3_600_000);
  const start = new Date(end.getTime() - days * 24 * 3_600_000);
  const perDay = new Map<string, NpsRow[]>();
  for (const r of real) {
    if (!r.createdAt || r.createdAt < start || r.createdAt >= end) continue;
    const k = dayKey(r.createdAt);
    (perDay.get(k) ?? perDay.set(k, []).get(k)!).push(r);
  }
  const trend: NpsSummary["trend"] = [];
  for (let t = start.getTime(); t < end.getTime(); t += 24 * 3_600_000) {
    const k = dayKey(new Date(t));
    const dayRows = perDay.get(k) ?? [];
    trend.push({ date: k, score: computeNpsScore(dayRows), responses: dayRows.length });
  }
  return {
    responses: real.length,
    score: computeNpsScore(real),
    promoters,
    passives,
    detractors,
    demoResponses: rows.length - real.length,
    trend,
  };
}

export interface StatusBoardUser {
  id: string;
  name: string;
  email: string;
  stage: FunnelStage | "failed";
  stageAt: string | null;
  inviteStatus: string | null;
}

export interface StatusBoardColumn {
  key: FunnelStage | "failed";
  label: string;
  count: number;
  users: StatusBoardUser[];
}

/**
 * Groups real users by their CURRENT stage (not cumulative). Users whose Dot
 * sync failed are pulled into a separate "failed / stalled" column so stuck
 * users are visible.
 */
export function computeStatusBoard(rows: FunnelUserRow[], perColumnLimit = 50): StatusBoardColumn[] {
  const real = rows.filter((r) => !r.demo);
  const columns: StatusBoardColumn[] = [
    ...FUNNEL_STAGES.map(({ key, label }) => ({ key: key as FunnelStage | "failed", label, count: 0, users: [] as StatusBoardUser[] })),
    { key: "failed", label: "Failed / stalled", count: 0, users: [] },
  ];
  const byKey = new Map(columns.map((c) => [c.key, c]));
  for (const u of real) {
    const stage = classifyStage(u);
    const failed = u.oxioSyncStatus === "failed" && stage !== "esim_activated" && stage !== "active_subscriber";
    const col = byKey.get(failed ? "failed" : stage)!;
    col.count++;
    const at = stageTimestamp(u, stage);
    col.users.push({
      id: u.id,
      name: u.name,
      email: u.email,
      stage: failed ? "failed" : stage,
      stageAt: at ? at.toISOString() : null,
      inviteStatus: u.inviteStatus,
    });
  }
  for (const c of columns) {
    c.users.sort((a, b) => (b.stageAt ?? "").localeCompare(a.stageAt ?? ""));
    c.users = c.users.slice(0, perColumnLimit);
  }
  return columns;
}

// ---------------------------------------------------------------------------
// Configurable eSIM unit cost (sales_kpi_settings)
// ---------------------------------------------------------------------------

let settingsTableReady = false;
async function ensureSettingsTable(): Promise<void> {
  if (settingsTableReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS sales_kpi_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  settingsTableReady = true;
}

export async function getEsimUnitCost(): Promise<number> {
  try {
    await ensureSettingsTable();
    const res: any = await db.execute(
      sql`SELECT value FROM sales_kpi_settings WHERE key = 'esim_unit_cost'`,
    );
    const v = Number(res?.rows?.[0]?.value);
    return Number.isFinite(v) && v >= 0 ? v : DEFAULT_ESIM_UNIT_COST;
  } catch {
    return DEFAULT_ESIM_UNIT_COST;
  }
}

export async function setEsimUnitCost(value: number): Promise<number> {
  if (!Number.isFinite(value) || value < 0 || value > 1000) {
    throw new Error("Unit cost must be a number between 0 and 1000");
  }
  await ensureSettingsTable();
  await db.execute(sql`
    INSERT INTO sales_kpi_settings (key, value, updated_at)
    VALUES ('esim_unit_cost', ${String(value)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `);
  return value;
}

// ---------------------------------------------------------------------------
// Dataset fetch (raw SQL, ::text casts — neon-http quirks)
// ---------------------------------------------------------------------------

function parseTs(v: unknown): Date | null {
  if (!v || typeof v !== "string") return null;
  const d = new Date(v.includes("T") ? v : v.replace(" ", "T") + "Z");
  return isNaN(d.getTime()) ? null : d;
}

async function executeOrEmpty(query: any, label: string): Promise<any> {
  try {
    return await db.execute(query);
  } catch (error: any) {
    const code = error?.code ?? error?.sourceError?.code;
    if (code === "42P01" || /relation .* does not exist/i.test(String(error?.message ?? ""))) {
      console.warn(`[sales-kpis] ${label} table missing — treating feed as empty`);
      return { rows: [] };
    }
    throw error;
  }
}

export interface SalesFunnelDataset {
  users: FunnelUserRow[];
  invites: InviteRow[];
  nps: NpsRow[];
  activationDates: Date[]; // real users' line activations only
}

const STAFF_ROLES = new Set(["partner"]);
const demoEmailLike = "%@" + DEMO_EMAIL_DOMAIN;

export async function fetchSalesFunnelDataset(): Promise<SalesFunnelDataset> {
  const [usersRes, invitesRes, npsRes] = await Promise.all([
    executeOrEmpty(sql`
      SELECT u.id, COALESCE(u.name, u.email, '') AS name, COALESCE(u.email, '') AS email,
             u.role, u.oxio_end_user_id, u.oxio_sync_status,
             u.created_at::text AS created_at,
             u.oxio_last_sync_at::text AS oxio_last_sync_at,
             inv.status AS invite_status,
             inv.created_at::text AS invited_at,
             line.first_line_at,
             sub.first_active_at,
             sub.has_active
      FROM users u
      LEFT JOIN LATERAL (
        SELECT i.status, i.created_at FROM invites i
        WHERE lower(i.email) = lower(u.email)
        ORDER BY i.created_at ASC LIMIT 1
      ) inv ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(ol.created_at)::text AS first_line_at FROM oxio_lines ol
        WHERE ol.user_id = u.id
      ) line ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(us.activated_at)::text AS first_active_at,
               (COUNT(*) FILTER (WHERE us.status IN ('active','grace')))::int AS has_active
        FROM user_subscriptions us WHERE us.user_id = u.id
      ) sub ON TRUE
    `, "users"),
    executeOrEmpty(sql`
      SELECT i.status, i.created_at::text AS created_at, i.accepted_at::text AS accepted_at,
             i.retracted_at::text AS retracted_at, i.expires_at::text AS expires_at, i.email
      FROM invites i
    `, "invites"),
    executeOrEmpty(sql`
      SELECT np.score, np.created_at::text AS created_at,
             (CASE WHEN (u.email LIKE ${demoEmailLike}) OR (np.comment LIKE '[DEMO]%') THEN 1 ELSE 0 END) AS is_demo
      FROM nps_responses np
      LEFT JOIN users u ON u.id = np.respondent_id
    `, "nps_responses"),
  ]);

  const userRows: FunnelUserRow[] = [];
  const invitedEmails = new Set<string>();
  for (const r of (usersRes.rows ?? []) as any[]) {
    const email = String(r.email ?? "");
    const role = String(r.role ?? "user");
    // Staff/partner accounts aren't part of the subscriber acquisition funnel
    // only when they're partners; admins/owners often double as test
    // subscribers here, so keep them but flag demo users out.
    if (STAFF_ROLES.has(role)) continue;
    invitedEmails.add(email.toLowerCase());
    userRows.push({
      id: String(r.id),
      name: String(r.name ?? ""),
      email,
      role,
      demo: email.toLowerCase().endsWith("@" + DEMO_EMAIL_DOMAIN),
      invitedAt: parseTs(r.invited_at),
      registeredAt: parseTs(r.created_at),
      oxioLinkedAt: r.oxio_end_user_id ? parseTs(r.oxio_last_sync_at) ?? parseTs(r.created_at) : null,
      esimActivatedAt: parseTs(r.first_line_at),
      activeSubscriberAt: parseTs(r.first_active_at),
      hasActiveSubscription: Number(r.has_active ?? 0) > 0,
      oxioSyncStatus: r.oxio_sync_status ? String(r.oxio_sync_status) : null,
      inviteStatus: r.invite_status ? String(r.invite_status) : null,
    });
  }

  const invites: InviteRow[] = [];
  for (const r of (invitesRes.rows ?? []) as any[]) {
    invites.push({
      status: String(r.status ?? "pending"),
      createdAt: parseTs(r.created_at),
      acceptedAt: parseTs(r.accepted_at),
      retractedAt: parseTs(r.retracted_at),
      expiresAt: parseTs(r.expires_at),
    });
    // Invited-but-never-registered people become funnel rows at the
    // "invited" stage so the top of the funnel reflects real invites.
    const email = String(r.email ?? "").toLowerCase();
    if (email && !invitedEmails.has(email) && String(r.status) !== "accepted") {
      invitedEmails.add(email);
      userRows.push({
        id: "invite:" + email,
        name: email,
        email,
        role: "invitee",
        demo: email.endsWith("@" + DEMO_EMAIL_DOMAIN),
        invitedAt: parseTs(r.created_at),
        registeredAt: null,
        oxioLinkedAt: null,
        esimActivatedAt: null,
        activeSubscriberAt: null,
        hasActiveSubscription: false,
        oxioSyncStatus: null,
        inviteStatus: String(r.status ?? "pending"),
      });
    }
  }

  const nps: NpsRow[] = ((npsRes.rows ?? []) as any[]).map((r) => ({
    score: Number(r.score ?? 0),
    createdAt: parseTs(r.created_at),
    demo: Number(r.is_demo ?? 0) > 0,
  }));

  // All per-line activation events for real (non-demo) users — a forced
  // replacement line is still a provisioned (and billed) eSIM.
  const linesRes = await executeOrEmpty(sql`
    SELECT ol.created_at::text AS created_at
    FROM oxio_lines ol
    JOIN users u ON u.id = ol.user_id
    WHERE u.email NOT LIKE ${demoEmailLike}
  `, "oxio_lines");
  const activationDates = ((linesRes.rows ?? []) as any[])
    .map((r) => parseTs(r.created_at))
    .filter((d): d is Date => !!d);

  return { users: userRows, invites, nps, activationDates };
}

// ---------------------------------------------------------------------------
// Top-level payload (computed on request; 30s promise cache)
// ---------------------------------------------------------------------------

export interface SalesFunnelKpisResult {
  generatedAt: string;
  days: number;
  esimUnitCost: number;
  funnel: FunnelStageResult[];
  activations: ReturnType<typeof computeDailyActivations>;
  invites: InviteMetrics;
  nps: NpsSummary;
  board: StatusBoardColumn[];
  demo: boolean; // true when demo-seeded rows exist alongside (badge hint)
}

let cache: { at: number; promise: Promise<SalesFunnelDataset> } | null = null;
const TTL_MS = 30_000;

function getDataset(): Promise<SalesFunnelDataset> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.promise;
  const promise = fetchSalesFunnelDataset().catch((err) => {
    cache = null;
    throw err;
  });
  cache = { at: now, promise };
  return promise;
}

export function invalidateSalesFunnelCache(): void {
  cache = null;
}

export async function getSalesFunnelKpis(days = 30): Promise<SalesFunnelKpisResult> {
  const [data, unitCost] = await Promise.all([getDataset(), getEsimUnitCost()]);
  const hasDemo = data.users.some((u) => u.demo) || data.nps.some((n) => n.demo);
  return {
    generatedAt: new Date().toISOString(),
    days,
    esimUnitCost: unitCost,
    funnel: computeFunnel(data.users),
    activations: computeDailyActivations(data.activationDates, unitCost, days),
    invites: computeInviteMetrics(data.invites, days),
    nps: computeNps(data.nps, days),
    board: computeStatusBoard(data.users),
    demo: hasDemo,
  };
}
