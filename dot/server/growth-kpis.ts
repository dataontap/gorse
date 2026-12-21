// server/growth-kpis.ts
//
// Task #704 — First-attach, invite & role KPIs (Admin Dashboard + WNOC Network).
//
// Computes three KPI groups from REAL data, each with previous-equal-period
// deltas, for the standard BusinessKpi period tokens:
//   - firstDayAttaches: users whose FIRST Dot line was created inside the
//     window ("1st day on the network" — earliest non-archived line row is the
//     attach proxy; real core-network attach telemetry is out of scope), plus
//     a drill-in user list for the current window.
//   - invitations: invites sent / accepted inside the window + acceptance rate.
//   - roles: current user counts per role plus how many users of each role
//     were created inside the window (dynamics).
//
// Follows the sales-funnel-kpis pattern: raw db.execute() with ::text casts
// for timestamps (neon-http misparses timestamps/booleans), demo-seeded users
// (…@wnoc-demo.example) excluded, missing tables treated as empty feeds.

import { sql } from "drizzle-orm";
import { db } from "@shared/db";
import { getOxioConfig } from "./oxio-client";
import { DEMO_EMAIL_DOMAIN } from "./demo-kpi-seed";
import {
  buildBusinessKpiWindow,
  type BusinessKpiPeriod,
  type BusinessKpiCard,
} from "./storage";

export const GROWTH_KPI_ROLES = ["user", "tester", "admin", "owner", "agent", "partner", "curp"] as const;

export interface FirstDayAttachUser {
  id: string;
  name: string;
  email: string;
  role: string;
  firstAttachAt: string; // ISO
  phoneNumber: string | null;
  lineStatus: string | null;
}

export interface GrowthKpisResult {
  demo?: boolean;
  period: BusinessKpiPeriod;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  firstDayAttaches: BusinessKpiCard & { users: FirstDayAttachUser[] };
  invitations: {
    sent: BusinessKpiCard;
    accepted: BusinessKpiCard;
    acceptanceRate: number | null; // accepted/sent in current window, %
    previousAcceptanceRate: number | null;
  };
  roles: Array<{ role: string; total: number; added: number; previousAdded: number }>;
}

function card(current: number, previous: number): BusinessKpiCard {
  const delta = current - previous;
  const deltaPct = previous === 0 ? null : Math.round((delta / previous) * 1000) / 10;
  return { current, previous, delta, deltaPct };
}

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
      console.warn(`[growth-kpis] ${label} table missing — treating feed as empty`);
      return { rows: [] };
    }
    throw error;
  }
}

const demoEmailLike = "%@" + DEMO_EMAIL_DOMAIN;

export async function getGrowthKpis(period: BusinessKpiPeriod): Promise<GrowthKpisResult> {
  const win = buildBusinessKpiWindow(period);
  const prevStartIso = win.previousStart.toISOString();

  const [attachRes, invitesRes, rolesRes] = await Promise.all([
    // Earliest QUALIFYING line per real user — same predicate as the rest of
    // the line logic: current Dot environment, non-archived, and actually
    // activated (Dot reports "ACTIVATED"; accept legacy "ACTIVE" too). Only
    // users whose first such line landed after previousStart can count toward
    // either window.
    executeOrEmpty(sql`
      SELECT u.id,
             COALESCE(u.name, u.email, '') AS name,
             COALESCE(u.email, '') AS email,
             u.role,
             u.oxio_phone_number AS phone_number,
             u.oxio_line_status AS line_status,
             MIN(ol.created_at)::text AS first_attach_at
      FROM oxio_lines ol
      JOIN users u ON u.id = ol.user_id
      WHERE ol.archived_at IS NULL
        AND ol.oxio_environment = ${getOxioConfig().environment}
        AND UPPER(COALESCE(ol.status, '')) IN ('ACTIVATED', 'ACTIVE')
        AND u.email NOT LIKE ${demoEmailLike}
      GROUP BY u.id, u.name, u.email, u.role, u.oxio_phone_number, u.oxio_line_status
      HAVING MIN(ol.created_at) >= ${prevStartIso}::timestamp
    `, "oxio_lines"),
    // Cohort-based invite stats: an invite belongs to the window in which it
    // was SENT; "accepted" means that sent-in-window invite has since been
    // accepted. Rate can therefore never exceed 100%.
    executeOrEmpty(sql`
      SELECT i.status,
             i.created_at::text AS created_at,
             i.accepted_at::text AS accepted_at
      FROM invites i
      WHERE i.email NOT LIKE ${demoEmailLike}
        AND i.created_at >= ${prevStartIso}::timestamp
    `, "invites"),
    executeOrEmpty(sql`
      SELECT role,
             COUNT(*)::int AS total,
             (COUNT(*) FILTER (WHERE created_at >= ${win.start.toISOString()}::timestamp))::int AS added_current,
             (COUNT(*) FILTER (WHERE created_at >= ${prevStartIso}::timestamp
                                 AND created_at < ${win.previousEnd.toISOString()}::timestamp))::int AS added_previous
      FROM users
      WHERE email NOT LIKE ${demoEmailLike}
      GROUP BY role
    `, "users"),
  ]);

  // ---- First-day attaches -------------------------------------------------
  const currentUsers: FirstDayAttachUser[] = [];
  let attachCurrent = 0;
  let attachPrevious = 0;
  for (const r of attachRes.rows ?? []) {
    const at = parseTs(r.first_attach_at);
    if (!at) continue;
    if (at >= win.start && at <= win.end) {
      attachCurrent++;
      currentUsers.push({
        id: String(r.id),
        name: String(r.name || ""),
        email: String(r.email || ""),
        role: String(r.role || "user"),
        firstAttachAt: at.toISOString(),
        phoneNumber: (r.phone_number as string) || null,
        lineStatus: (r.line_status as string) || null,
      });
    } else if (at >= win.previousStart && at < win.previousEnd) {
      attachPrevious++;
    }
  }
  currentUsers.sort((a, b) => b.firstAttachAt.localeCompare(a.firstAttachAt));

  // ---- Invitations ----------------------------------------------------------
  // Cohort semantics: "accepted" counts invites SENT in the window that have
  // since been accepted (whenever that acceptance happened), so the rate is a
  // true per-cohort conversion and can never exceed 100%.
  let sentCur = 0, sentPrev = 0, accCur = 0, accPrev = 0;
  for (const r of invitesRes.rows ?? []) {
    const createdAt = parseTs(r.created_at);
    if (!createdAt) continue;
    const accepted = r.status === "accepted";
    if (createdAt >= win.start && createdAt <= win.end) {
      sentCur++;
      if (accepted) accCur++;
    } else if (createdAt >= win.previousStart && createdAt < win.previousEnd) {
      sentPrev++;
      if (accepted) accPrev++;
    }
  }
  const rate = (a: number, s: number) => (s > 0 ? Math.round((a / s) * 1000) / 10 : null);

  // ---- Roles ----------------------------------------------------------------
  const byRole = new Map<string, { total: number; added: number; previousAdded: number }>();
  for (const r of rolesRes.rows ?? []) {
    byRole.set(String(r.role || "user"), {
      total: Number(r.total) || 0,
      added: Number(r.added_current) || 0,
      previousAdded: Number(r.added_previous) || 0,
    });
  }
  const roles = [
    // Known roles first (stable order), then any unexpected roles appended.
    ...GROWTH_KPI_ROLES.map((role) => ({ role, ...(byRole.get(role) ?? { total: 0, added: 0, previousAdded: 0 }) })),
    ...[...byRole.entries()]
      .filter(([role]) => !(GROWTH_KPI_ROLES as readonly string[]).includes(role))
      .map(([role, v]) => ({ role, ...v })),
  ];

  return {
    period,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    firstDayAttaches: { ...card(attachCurrent, attachPrevious), users: currentUsers },
    invitations: {
      sent: card(sentCur, sentPrev),
      accepted: card(accCur, accPrev),
      acceptanceRate: rate(accCur, sentCur),
      previousAcceptanceRate: rate(accPrev, sentPrev),
    },
    roles,
  };
}
