// server/demo-kpi-seed.ts
//
// Task #574 — Business KPI & Subscriber demo dataset for the WNOC
// "Seed demo data" button.
//
// The intelligence seed button used to only insert demo network alerts; the
// Business KPIs (gross adds, churn, net adds, ARPU/MRR, plan changes,
// CSAT/NPS) and the Subscribers & Revenues analytics read from real tables
// (user_subscriptions, payments, subscription_events, csat/nps responses,
// port_requests, value_offer_responses) which had too little recent activity
// to show anything. This module seeds a deterministic, demo-tagged dataset
// into those real tables so one button press lights up every KPI, and the
// clear button removes exactly those rows.
//
// Demo-tagging conventions (all removable, no schema changes):
//   - users:        email ends with "@wnoc-demo.example", name "[DEMO] …"
//   - value_offers: title starts with "[DEMO]", created_by "wnoc-demo-seed"
//   - csat/nps:     comment starts with "[DEMO]" (+ respondent is a demo user)
//   - port req.:    requestor_name starts with "[DEMO]"
//   - subs / payments / events / offer responses: owned by a demo user, so
//     they are identified (and deleted) through the demo-user join.
//
// Demo users NEVER touch Dot: rows are inserted directly with
// oxio_sync_status = 'skipped' and no oxio_end_user_id, so no provisioning,
// rebind sweep, or invite/roster logic ever picks them up.
//
// Idempotency: seeding always clears the previous demo dataset first, then
// re-inserts with fresh time offsets — pressing twice never doubles numbers.
//
// All timestamps are computed in JS relative to "now" and spread across the
// last ~30 days so every period window (1h…30d) shows activity with plausible
// prev-period comparisons. All reads/writes go through db.execute() raw SQL
// (neon-http quirks: booleans/timestamps misparse through drizzle selects).

import { sql } from "drizzle-orm";
import { db, sessionPool } from "@shared/db";

export const DEMO_EMAIL_DOMAIN = "wnoc-demo.example";

// Deterministic PRNG seed for the demo dataset generator.
const DEMO_KPI_SEED = 0x574c0ffe;

// ---------------------------------------------------------------------------
// Deterministic PRNG (same pattern as wnoc-demo-data.ts)
// ---------------------------------------------------------------------------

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

const FIRST_NAMES = ["Ava", "Liam", "Mia", "Noah", "Zoe", "Ethan", "Ivy", "Lucas", "Nora", "Owen", "Ruby", "Leo", "Elena", "Max", "Sofia", "Kai"];
const LAST_NAMES = ["Rivera", "Chen", "Patel", "Kim", "Lopez", "Novak", "Silva", "Haas", "Moreau", "Okafor", "Berg", "Tanaka"];

interface DemoUser {
  id: string;
  index: number;
}

export interface DemoKpiSeedResult {
  users: number;
  subscriptions: number;
  payments: number;
  planChangeEvents: number;
  csat: number;
  nps: number;
  portOuts: number;
  offers: number;
  offerResponses: number;
}

export interface DemoKpiClearResult {
  users: number;
  subscriptions: number;
  payments: number;
  events: number;
  csat: number;
  nps: number;
  portRequests: number;
  offers: number;
  offerResponses: number;
}

// ---------------------------------------------------------------------------
// hasDemoKpiData — used by the Business KPIs route to flag the demo badge.
// Cached briefly so the 30s dashboard poll doesn't add a query per hit.
// ---------------------------------------------------------------------------

let hasDemoCache: { at: number; key: string; value: boolean } | null = null;
const HAS_DEMO_TTL_MS = 15_000;

/**
 * Contribution-aware demo detection: true only when seeded demo rows actually
 * contribute to the requested KPI scope (time window + optional brand filter),
 * so the "Demo data" badge doesn't show as a false positive on filtered views.
 */
export async function hasDemoKpiData(scope?: {
  since?: Date;
  until?: Date;
  brandId?: string | null;
}): Promise<boolean> {
  const now = Date.now();
  const since = scope?.since ?? new Date(now - 31 * 24 * 3600_000);
  const until = scope?.until ?? new Date(now);
  const brandId = scope?.brandId ?? null;
  const cacheKey = `${since.getTime()}:${until.getTime()}:${brandId ?? ""}`;
  if (
    hasDemoCache &&
    hasDemoCache.key === cacheKey &&
    now - hasDemoCache.at < HAS_DEMO_TTL_MS
  ) {
    return hasDemoCache.value;
  }
  try {
    const emailLike = "%@" + DEMO_EMAIL_DOMAIN;
    // Brand conditions built in JS: a parameterized JS null arrives as "" on
    // neon-http, so `${null} IS NULL` would be false.
    const subBrand = brandId ? sql`p.brand_id = ${brandId}` : sql`TRUE`;
    const csatBrand = brandId ? sql`c.brand_id = ${brandId}` : sql`TRUE`;
    const npsBrand = brandId ? sql`np.brand_id = ${brandId}` : sql`TRUE`;
    // Uses ::int (not bare EXISTS) because neon-http misparses booleans.
    const res: any = await db.execute(sql`
      SELECT (
        EXISTS (
          SELECT 1 FROM user_subscriptions s
          JOIN users u ON u.id = s.user_id
          JOIN plans p ON p.id = s.plan_id
          WHERE u.email LIKE ${emailLike}
            AND u.enabled = true
            AND ${subBrand}
            AND s.activated_at <= ${until}
            AND (s.cancelled_at IS NULL OR s.cancelled_at >= ${since})
        )
        OR EXISTS (
          SELECT 1 FROM csat_responses c
          JOIN users u ON u.id = c.respondent_id
          WHERE u.email LIKE ${emailLike}
            AND ${csatBrand}
            AND c.created_at >= ${since} AND c.created_at < ${until}
        )
        OR EXISTS (
          SELECT 1 FROM nps_responses np
          JOIN users u ON u.id = np.respondent_id
          WHERE u.email LIKE ${emailLike}
            AND ${npsBrand}
            AND np.created_at >= ${since} AND np.created_at < ${until}
        )
      )::int AS n
    `);
    const value = Number(res?.rows?.[0]?.n ?? 0) > 0;
    hasDemoCache = { at: now, key: cacheKey, value };
    return value;
  } catch {
    return false;
  }
}

function invalidateHasDemoCache() {
  hasDemoCache = null;
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

const HOUR = 3600_000;

export async function seedDemoKpiData(): Promise<DemoKpiSeedResult> {
  // Idempotent: always remove the previous demo dataset first so a second
  // press refreshes timestamps instead of doubling numbers.
  await clearDemoKpiData();

  const rng = mulberry32(DEMO_KPI_SEED);
  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * HOUR);

  // Use only plans with a complete canonical lineage (price drives MRR/ARPU).
  // The database trigger independently enforces this rule, but selecting it
  // here prevents one quarantined legacy plan from turning the entire demo
  // lifecycle into an HTTP 500.
  const plansRes: any = await db.execute(sql`
    SELECT DISTINCT p.id, p.price::text AS price, p.brand_id
      FROM plans p
      JOIN catalog_plan_lineage l ON l.plan_id = p.id
      JOIN catalog_commercial_template_revisions cr
        ON cr.id = l.commercial_revision_id
      JOIN catalog_compatibility_mappings m
        ON m.id = l.compatibility_mapping_id
       AND m.commercial_revision_id = cr.id
       AND m.technical_revision_id = l.technical_revision_id
      JOIN catalog_technical_template_revisions tr
        ON tr.id = l.technical_revision_id
     WHERE p.recurrence = 'Subscription'
       AND p.status = 'active'
       AND p.name NOT ILIKE '%oxio%'
       AND (p.brand_id IS NULL OR NOT EXISTS (
         SELECT 1
           FROM brands b
          WHERE b.id = p.brand_id
            AND b.name ILIKE '%oxio%'
       ))
       AND cr.lifecycle_status = 'active'
       AND cr.orderable = true
       AND cr.effective_from <= NOW()
       AND (cr.effective_to IS NULL OR cr.effective_to > NOW())
       AND m.status = 'active'
       AND m.mapping_kind = 'PRIMARY'
       AND m.is_primary = true
       AND m.effective_from <= NOW()
       AND (m.effective_to IS NULL OR m.effective_to > NOW())
       AND tr.lifecycle_status = 'active'
       AND tr.effective_from <= NOW()
       AND (tr.effective_to IS NULL OR tr.effective_to > NOW())
       AND NOT EXISTS (
         SELECT 1
           FROM catalog_migration_reviews review
          WHERE review.source_table = 'plans'
            AND review.source_id = p.id
            AND review.status = 'pending'
            AND review.orderable = false
       )
     ORDER BY 2 ASC
  `);
  const planRows: Array<{ id: string; price: number; brandId: string | null }> = (plansRes?.rows ?? []).map((r: any) => ({
    id: String(r.id),
    price: Number(r.price) || 0,
    brandId: r.brand_id ? String(r.brand_id) : null,
  }));
  if (planRows.length === 0) {
    console.warn("[Demo KPI Seed] No canonical orderable Subscription plans found — skipping KPI/subscriber seed.");
    return { users: 0, subscriptions: 0, payments: 0, planChangeEvents: 0, csat: 0, nps: 0, portOuts: 0, offers: 0, offerResponses: 0 };
  }

  // --- Demo users -----------------------------------------------------------
  const USER_COUNT = 48;
  const users: DemoUser[] = [];
  for (let i = 0; i < USER_COUNT; i++) {
    const first = FIRST_NAMES[Math.floor(rng() * FIRST_NAMES.length)];
    const last = LAST_NAMES[Math.floor(rng() * LAST_NAMES.length)];
    const email = `demo.sub${String(i + 1).padStart(2, "0")}@${DEMO_EMAIL_DOMAIN}`;
    const res: any = await db.execute(sql`
      INSERT INTO users (email, name, first_name, last_name, role, enabled, oxio_sync_status)
      VALUES (${email}, ${`[DEMO] ${first} ${last}`}, ${first}, ${last}, 'user', true, 'skipped')
      ON CONFLICT (email) DO UPDATE
        SET name = EXCLUDED.name,
            first_name = EXCLUDED.first_name,
            last_name = EXCLUDED.last_name,
            enabled = true,
            oxio_sync_status = 'skipped'
      RETURNING id
    `);
    let id = res?.rows?.[0]?.id ? String(res.rows[0].id) : "";
    if (!id) {
      // neon-http can return empty RETURNING even when the row landed —
      // re-fetch by the unique email instead of trusting rows[0].
      const refetch: any = await db.execute(sql`SELECT id FROM users WHERE email = ${email}`);
      id = String(refetch?.rows?.[0]?.id ?? "");
    }
    if (id) users.push({ id, index: i });
  }

  // --- Subscriptions --------------------------------------------------------
  // Activation offsets (hours ago) chosen so every window shows gross adds
  // and the previous window has comparable (slightly smaller) activity:
  //   last 1h: 1 · last 24h: 6 · last 48h: 10 · last 7d: 20 · last 30d: 48.
  const activationHours = [
    0.5, 3, 7, 11, 16, 21,               // last 24h (6)
    27, 33, 40, 46,                      // 24–48h (4)
    54, 62, 74, 88, 100, 114, 128, 142, 155, 166,  // 2–7d (10)
    180, 200, 220, 245, 270, 295, 315, 335,        // 7–14d (8)
    360, 385, 410, 435, 460, 480, 500, 520, 540, 560, // 14–24d (10)
    590, 610, 630, 650, 665, 680, 695, 705, 712, 718,  // 24–30d (10)
  ];
  // Cancellation offsets (hours ago) — churn stays below gross in each window
  // (24h: 2 vs 6 · 48h: 4 vs 10 · 7d: 8 vs 20 · 30d: 14 vs 48). Only older
  // subscriptions get cancelled so cancelled_at > activated_at always holds.
  const cancelHours = [4, 18, 30, 42, 70, 96, 130, 160, 220, 300, 380, 470, 560, 640];

  const subs: Array<{ id: number; userId: string; planId: string; price: number; activatedH: number; cancelledH: number | null; brandId: string | null }> = [];
  for (let i = 0; i < activationHours.length; i++) {
    const user = users[i % users.length];
    const plan = planRows[Math.floor(rng() * planRows.length)];
    const activatedH = activationHours[i];
    // Assign cancellations to the oldest subscriptions (largest offsets) so
    // the cancel time is always after activation.
    const cancelIdx = i - (activationHours.length - cancelHours.length);
    const cancelledH = cancelIdx >= 0 && cancelHours[cancelIdx] < activatedH ? cancelHours[cancelIdx] : null;
    const status = cancelledH != null ? "cancelled" : "active";
    // neon-http serialises a null Date param as '' (invalid timestamp), so
    // the cancelled case uses a separate statement instead of a null param.
    const res: any = cancelledH != null
      ? await db.execute(sql`
          INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, cancelled_at, created_at, updated_at)
          VALUES (${user.id}, ${plan.id}, ${status}, ${hoursAgo(activatedH)}, ${hoursAgo(cancelledH)},
                  ${hoursAgo(activatedH)}, ${hoursAgo(cancelledH)})
          RETURNING id
        `)
      : await db.execute(sql`
          INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, created_at, updated_at)
          VALUES (${user.id}, ${plan.id}, ${status}, ${hoursAgo(activatedH)},
                  ${hoursAgo(activatedH)}, ${hoursAgo(activatedH)})
          RETURNING id
        `);
    let id = Number(res?.rows?.[0]?.id ?? 0);
    if (!id) {
      const refetch: any = await db.execute(sql`
        SELECT id FROM user_subscriptions WHERE user_id = ${user.id} ORDER BY id DESC LIMIT 1
      `);
      id = Number(refetch?.rows?.[0]?.id ?? 0);
    }
    if (id) subs.push({ id, userId: user.id, planId: plan.id, price: plan.price, activatedH, cancelledH, brandId: plan.brandId });
  }

  // Map each demo user to the brand of their subscription's plan so seeded
  // CSAT/NPS rows carry a brand_id and contribute under brand-filtered KPIs.
  const userBrand = new Map<string, string | null>();
  for (const s of subs) {
    if (!userBrand.has(s.userId) || (userBrand.get(s.userId) == null && s.brandId != null)) {
      userBrand.set(s.userId, s.brandId);
    }
  }
  // neon-http turns a parameterized JS null into "" (FK violation), so build
  // the brand value fragment in JS instead of passing null.
  const brandParam = (userId: string) => {
    const b = userBrand.get(userId) ?? null;
    return b ? sql`${b}` : sql`NULL`;
  };

  // --- Payments (drive ARPU + revenue) ---------------------------------------
  // Each subscription pays ~1/30 of its monthly price per day while active,
  // staggered by index so short windows (1h/6h) still catch payments and the
  // ARPU trend line moves. Batched into one multi-row INSERT.
  const paymentValues: any[] = [];
  for (const s of subs) {
    const endH = s.cancelledH ?? 0;
    const daily = Math.max(0.5, s.price / 30);
    // one payment every 24h from activation until cancel/now, offset per sub
    for (let h = s.activatedH - (s.id % 5); h > endH; h -= 24) {
      if (h < 0) break;
      const amount = Math.round(daily * (0.85 + mulberry32(s.id * 1000 + h)() * 0.3) * 100) / 100;
      paymentValues.push(sql`(${s.userId}, ${s.id}, ${amount}, 'USD', 'completed', 'card', ${"[DEMO] daily accrual"}, ${hoursAgo(h)}, ${hoursAgo(h)})`);
    }
    // a fresh payment in the last hour for a handful of active subs so even
    // the 1h window shows revenue
    if (s.cancelledH == null && s.id % 7 === 0) {
      paymentValues.push(sql`(${s.userId}, ${s.id}, ${Math.round(daily * 100) / 100}, 'USD', 'completed', 'card', ${"[DEMO] daily accrual"}, ${hoursAgo(0.4)}, ${hoursAgo(0.4)})`);
    }
  }
  let paymentsInserted = 0;
  for (let i = 0; i < paymentValues.length; i += 100) {
    const chunk = paymentValues.slice(i, i + 100);
    await db.execute(sql`
      INSERT INTO payments (user_id, subscription_id, amount, currency, status, payment_method, description, paid_at, created_at)
      VALUES ${sql.join(chunk, sql`, `)}
    `);
    paymentsInserted += chunk.length;
  }

  // --- Plan-change events -----------------------------------------------------
  // plan_changed events with before/after price snapshots so the upgrades /
  // downgrades split is classifiable. Spread across all windows.
  const planChangeHours = [1.5, 8, 20, 30, 44, 60, 90, 120, 150, 190, 240, 300, 380, 460, 540, 620, 690];
  let planChangeEvents = 0;
  for (let i = 0; i < planChangeHours.length; i++) {
    const h = planChangeHours[i];
    const candidates = subs.filter((s) => s.activatedH > h && (s.cancelledH == null || s.cancelledH < h));
    if (candidates.length === 0) continue;
    const s = candidates[i % candidates.length];
    const up = i % 3 !== 2; // ~2/3 upgrades
    const before = s.price;
    const after = up ? before + 10 + Math.round(rng() * 20) : Math.max(5, before - 10);
    await db.execute(sql`
      INSERT INTO subscription_events (subscription_id, user_id, event_type, from_state, to_state, actor_role, metadata, created_at)
      VALUES (${s.id}, ${s.userId}, 'plan_changed', 'active', 'active', 'system',
              ${JSON.stringify({ demo: true, beforeSnapshot: { price: String(before) }, afterSnapshot: { price: String(after) } })}::jsonb,
              ${hoursAgo(h)})
    `);
    planChangeEvents++;
  }

  // --- CSAT (1..5) ------------------------------------------------------------
  const csatValues: any[] = [];
  for (let i = 0; i < 80; i++) {
    const h = 0.3 + (i / 80) * 716 + rng() * 4; // spread across 30d incl. last hour
    const score = rng() < 0.72 ? 5 : rng() < 0.6 ? 4 : rng() < 0.5 ? 3 : 2;
    const user = users[i % users.length];
    csatValues.push(sql`(${score}, ${"[DEMO] seeded response"}, ${user.id}, ${brandParam(user.id)}, ${hoursAgo(h)})`);
  }
  for (let i = 0; i < csatValues.length; i += 100) {
    await db.execute(sql`
      INSERT INTO csat_responses (score, comment, respondent_id, brand_id, created_at)
      VALUES ${sql.join(csatValues.slice(i, i + 100), sql`, `)}
    `);
  }

  // --- NPS (0..10) --------------------------------------------------------------
  const npsValues: any[] = [];
  for (let i = 0; i < 120; i++) {
    const h = 0.4 + (i / 120) * 715 + rng() * 4;
    const roll = rng();
    const score = roll < 0.55 ? 9 + Math.round(rng()) : roll < 0.85 ? 7 + Math.round(rng()) : Math.floor(rng() * 7);
    const user = users[(i * 3) % users.length];
    npsValues.push(sql`(${score}, ${"[DEMO] seeded response"}, ${user.id}, ${brandParam(user.id)}, ${hoursAgo(h)})`);
  }
  for (let i = 0; i < npsValues.length; i += 100) {
    await db.execute(sql`
      INSERT INTO nps_responses (score, comment, respondent_id, brand_id, created_at)
      VALUES ${sql.join(npsValues.slice(i, i + 100), sql`, `)}
    `);
  }

  // --- Outbound port-outs (counted as churn in subscriber analytics) -----------
  const portHours = [12, 40, 100, 200, 320, 450, 580, 680];
  let portOuts = 0;
  for (let i = 0; i < portHours.length; i++) {
    const user = users[(i * 5 + 2) % users.length];
    await db.execute(sql`
      INSERT INTO port_requests (direction, phone_number, status, requestor_name, carrier_name, submitted_by, created_at, updated_at)
      VALUES ('outbound', ${`+1555010${String(1000 + i)}`}, 'completed', ${`[DEMO] Port-out ${i + 1}`},
              ${["T-Mobile", "AT&T", "Verizon"][i % 3]}, ${user.id}, ${hoursAgo(portHours[i] + 24)}, ${hoursAgo(portHours[i])})
    `);
    portOuts++;
  }

  // --- Value offers + responses (add-on attach) ---------------------------------
  const offerDefs = [
    { title: "[DEMO] Device Protection Plus", category: "insurance", desc: "Damage and loss coverage for demo subscribers." },
    { title: "[DEMO] International Day Pass", category: "plan_addon", desc: "Daily roaming bundle for demo subscribers." },
    { title: "[DEMO] Streaming Perk Bundle", category: "perk", desc: "Bundled streaming credit for demo subscribers." },
    { title: "[DEMO] Wallet Cashback Boost", category: "fintech", desc: "Cashback rewards pilot for demo subscribers." },
  ];
  const offerIds: string[] = [];
  for (const o of offerDefs) {
    const res: any = await db.execute(sql`
      INSERT INTO value_offers (title, description, category, status, created_by)
      VALUES (${o.title}, ${o.desc}, ${o.category}, 'active', 'wnoc-demo-seed')
      RETURNING id
    `);
    let id = res?.rows?.[0]?.id ? String(res.rows[0].id) : "";
    if (!id) {
      const refetch: any = await db.execute(sql`SELECT id FROM value_offers WHERE title = ${o.title} LIMIT 1`);
      id = String(refetch?.rows?.[0]?.id ?? "");
    }
    if (id) offerIds.push(id);
  }
  const responseValues: any[] = [];
  for (let i = 0; i < 70 && offerIds.length > 0; i++) {
    const h = 0.6 + (i / 70) * 714 + rng() * 3;
    // (offer_id, user_id) is UNIQUE — shift the offer index by the user-cycle
    // count so every generated pair is distinct.
    const user = users[i % users.length];
    const offerId = offerIds[(i + Math.floor(i / users.length)) % offerIds.length];
    const roll = rng();
    const response = roll < 0.6 ? "accepted" : roll < 0.85 ? "dismissed" : "interested";
    responseValues.push(sql`(${offerId}, ${user.id}, ${response}, ${hoursAgo(h)}, ${hoursAgo(h)})`);
  }
  for (let i = 0; i < responseValues.length; i += 100) {
    await db.execute(sql`
      INSERT INTO value_offer_responses (offer_id, user_id, response, created_at, updated_at)
      VALUES ${sql.join(responseValues.slice(i, i + 100), sql`, `)}
      ON CONFLICT (offer_id, user_id) DO NOTHING
    `);
  }

  invalidateHasDemoCache();
  // Evict the subscriber-analytics dataset cache so the dashboard reflects
  // the seed immediately instead of after the 30s TTL.
  const { invalidateSubscriberAnalyticsCache } = await import("./storage-subscriber-analytics");
  invalidateSubscriberAnalyticsCache();

  const result: DemoKpiSeedResult = {
    users: users.length,
    subscriptions: subs.length,
    payments: paymentsInserted,
    planChangeEvents,
    csat: csatValues.length,
    nps: npsValues.length,
    portOuts,
    offers: offerIds.length,
    offerResponses: responseValues.length,
  };
  console.log(`[Demo KPI Seed] Seeded KPI/subscriber demo dataset:`, result);
  return result;
}

// ---------------------------------------------------------------------------
// Clear — removes display/KPI fixture rows and retires canonical audit rows,
// never touching real data.
// ---------------------------------------------------------------------------

export async function clearDemoKpiData(): Promise<DemoKpiClearResult> {
  const demoUserFilter = sql`SELECT id FROM users WHERE email LIKE ${"%@" + DEMO_EMAIL_DOMAIN}`;

  const count = (res: any) => Number(res?.rows?.[0]?.n ?? 0);

  const payments = count(await db.execute(sql`
    WITH del AS (DELETE FROM payments WHERE user_id IN (${demoUserFilter}) RETURNING 1)
    SELECT COUNT(*)::int AS n FROM del
  `));
  const events = count(await db.execute(sql`
    WITH del AS (DELETE FROM subscription_events WHERE user_id IN (${demoUserFilter}) RETURNING 1)
    SELECT COUNT(*)::int AS n FROM del
  `));
  // Canonical assignment history is immutable evidence.  The assignment
  // history created for a demo subscription deliberately blocks a cascading
  // subscription delete, so lifecycle clear must retire (not erase) that
  // history.  All display/KPI inputs above are removed and demo users are
  // disabled below; a later seed re-enables the same fixture identities.
  const client = await sessionPool.connect();
  let subscriptions = 0;
  try {
    await client.query("BEGIN");
    const retiredSubscriptions = await client.query(
      `UPDATE user_subscriptions
          SET status = 'cancelled',
              cancelled_at = COALESCE(cancelled_at, NOW()),
              updated_at = NOW()
        WHERE user_id IN (
          SELECT id FROM users WHERE email LIKE $1
        )
          AND status <> 'cancelled'
        RETURNING id`,
      ["%@" + DEMO_EMAIL_DOMAIN],
    );
    subscriptions = retiredSubscriptions.rowCount || 0;
    await client.query(
      `WITH retired AS (
         UPDATE catalog_assignments assignment
            SET status = 'ended',
                effective_to = COALESCE(assignment.effective_to, NOW()),
                revision = assignment.revision + 1,
                snapshot = jsonb_set(
                  assignment.snapshot,
                  '{lifecycleStatus}',
                  to_jsonb('cancelled'::text),
                  true
                ),
                updated_at = NOW()
          WHERE assignment.subscription_id IN (
            SELECT id
              FROM user_subscriptions
             WHERE user_id IN (
               SELECT id FROM users WHERE email LIKE $1
             )
          )
            AND assignment.status <> 'ended'
          RETURNING assignment.id, assignment.revision, assignment.snapshot
       )
       INSERT INTO catalog_assignment_history
         (assignment_id, revision, action, snapshot, effective_at)
       SELECT id, revision, 'ended', snapshot, NOW()
         FROM retired`,
      ["%@" + DEMO_EMAIL_DOMAIN],
    );
    await client.query(
      `UPDATE users
          SET enabled = false,
              oxio_sync_status = 'skipped'
        WHERE email LIKE $1`,
      ["%@" + DEMO_EMAIL_DOMAIN],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  const offerResponses = count(await db.execute(sql`
    WITH del AS (
      DELETE FROM value_offer_responses
      WHERE user_id IN (${demoUserFilter})
         OR offer_id IN (SELECT id FROM value_offers WHERE title LIKE '[DEMO]%' AND created_by = 'wnoc-demo-seed')
      RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM del
  `));
  const offers = count(await db.execute(sql`
    WITH del AS (
      DELETE FROM value_offers WHERE title LIKE '[DEMO]%' AND created_by = 'wnoc-demo-seed' RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM del
  `));
  const csat = count(await db.execute(sql`
    WITH del AS (
      DELETE FROM csat_responses
      WHERE respondent_id IN (${demoUserFilter})
      RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM del
  `));
  const nps = count(await db.execute(sql`
    WITH del AS (
      DELETE FROM nps_responses
      WHERE respondent_id IN (${demoUserFilter})
      RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM del
  `));
  const portRequests = count(await db.execute(sql`
    WITH del AS (
      DELETE FROM port_requests
      WHERE requestor_name LIKE '[DEMO]%' AND submitted_by IN (${demoUserFilter})
      RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM del
  `));
  const usersDisabled = count(await db.execute(sql`
    SELECT COUNT(*)::int AS n
      FROM users
     WHERE email LIKE ${"%@" + DEMO_EMAIL_DOMAIN}
       AND enabled = false
  `));

  invalidateHasDemoCache();
  const { invalidateSubscriberAnalyticsCache } = await import("./storage-subscriber-analytics");
  invalidateSubscriberAnalyticsCache();

  const result: DemoKpiClearResult = {
    users: usersDisabled,
    subscriptions,
    payments,
    events,
    csat,
    nps,
    portRequests,
    offers,
    offerResponses,
  };
  if (Object.values(result).some((n) => n > 0)) {
    console.log(`[Demo KPI Seed] Cleared KPI/subscriber demo dataset:`, result);
  }
  return result;
}
