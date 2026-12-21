// Task #547: Storage sidecar for the consented data monetization & value
// exchange feature (consent registry + offers catalog + analytics).
//
// All reads go through raw `db.execute` with explicit `::text` casts on
// timestamps — neon-http misparses timestamp/boolean scalars when read via
// the typed drizzle select path, so the codebase convention is per-query
// casts. Inserts/updates never trust `.returning()` (can be empty on
// neon-http); we re-fetch by key instead.
import crypto from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@shared/db";
import { isConsentCategory } from "@shared/consent-categories";

export interface ConsentRow {
  category: string;
  status: "granted" | "revoked";
  purposeText: string | null;
  grantedAt: string | null;
  revokedAt: string | null;
}

export interface ConsentEventRow {
  id: number;
  category: string;
  action: string;
  purposeText: string | null;
  createdAt: string | null;
}

export interface OfferRow {
  id: string;
  brandId: string | null;
  brandName?: string | null;
  title: string;
  description: string;
  category: string;
  requiredConsentCategory: string | null;
  eligiblePlanIds: string[];
  status: string;
  createdAt: string | null;
}

function tsToIso(v: unknown): string | null {
  if (!v) return null;
  const s = String(v);
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parsePlanIds(raw: unknown): string[] {
  try {
    const arr = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// neon-http coerces null text params to '' in some insert paths, which then
// trips FK constraints (brand_id = ''). Route every nullable text param
// through NULLIF(param, '') so empty-or-null always lands as SQL NULL.
function nullableText(v: string | null | undefined) {
  return sql`NULLIF(${v ?? ""}, '')`;
}

// ---------------------------------------------------------------------------
// Consent registry
// ---------------------------------------------------------------------------

export async function getConsentsForUser(userId: string): Promise<ConsentRow[]> {
  const result = await db.execute(sql`
    SELECT category, status, purpose_text,
           granted_at::text AS granted_at_txt,
           revoked_at::text AS revoked_at_txt
    FROM data_consents
    WHERE user_id = ${userId}
  `);
  return (result.rows as any[]).map((r) => ({
    category: r.category,
    status: r.status === "granted" ? "granted" : "revoked",
    purposeText: r.purpose_text ?? null,
    grantedAt: tsToIso(r.granted_at_txt),
    revokedAt: tsToIso(r.revoked_at_txt),
  }));
}

export async function hasActiveConsent(userId: string, category: string): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT COUNT(*)::int AS n
    FROM data_consents
    WHERE user_id = ${userId} AND category = ${category} AND status = 'granted'
  `);
  return Number((result.rows as any[])[0]?.n ?? 0) > 0;
}

export async function setConsent(opts: {
  userId: string;
  category: string;
  action: "granted" | "revoked";
  purposeText: string | null;
  actorUserId: string;
}): Promise<void> {
  const { userId, category, action, purposeText, actorUserId } = opts;
  if (!isConsentCategory(category)) throw new Error(`Unknown consent category: ${category}`);
  if (action === "granted") {
    await db.execute(sql`
      INSERT INTO data_consents (user_id, category, status, purpose_text, granted_at, revoked_at, updated_at)
      VALUES (${userId}, ${category}, 'granted', ${nullableText(purposeText)}, NOW(), NULL, NOW())
      ON CONFLICT (user_id, category)
      DO UPDATE SET status = 'granted', purpose_text = ${nullableText(purposeText)},
                    granted_at = NOW(), revoked_at = NULL, updated_at = NOW()
    `);
  } else {
    await db.execute(sql`
      INSERT INTO data_consents (user_id, category, status, purpose_text, granted_at, revoked_at, updated_at)
      VALUES (${userId}, ${category}, 'revoked', ${nullableText(purposeText)}, NULL, NOW(), NOW())
      ON CONFLICT (user_id, category)
      DO UPDATE SET status = 'revoked', revoked_at = NOW(), updated_at = NOW()
    `);
  }
  await db.execute(sql`
    INSERT INTO data_consent_events (user_id, category, action, purpose_text, actor_user_id)
    VALUES (${userId}, ${category}, ${action}, ${nullableText(purposeText)}, ${actorUserId})
  `);
}

export async function getConsentEventsForUser(userId: string, limit = 50): Promise<ConsentEventRow[]> {
  const result = await db.execute(sql`
    SELECT id, category, action, purpose_text, created_at::text AS created_at_txt
    FROM data_consent_events
    WHERE user_id = ${userId}
    ORDER BY id DESC
    LIMIT ${limit}
  `);
  return (result.rows as any[]).map((r) => ({
    id: Number(r.id),
    category: r.category,
    action: r.action,
    purposeText: r.purpose_text ?? null,
    createdAt: tsToIso(r.created_at_txt),
  }));
}

// ---------------------------------------------------------------------------
// Offers catalog
// ---------------------------------------------------------------------------

function mapOffer(r: any): OfferRow {
  return {
    id: r.id,
    brandId: r.brand_id ?? null,
    brandName: r.brand_name ?? null,
    title: r.title,
    description: r.description,
    category: r.category,
    requiredConsentCategory: r.required_consent_category ?? null,
    eligiblePlanIds: parsePlanIds(r.eligible_plan_ids),
    status: r.status,
    createdAt: tsToIso(r.created_at_txt),
  };
}

export async function listOffers(opts?: { brandId?: string | null; includeArchived?: boolean }): Promise<OfferRow[]> {
  const brandFilter = opts?.brandId
    ? sql` AND (o.brand_id = ${opts.brandId} OR o.brand_id IS NULL)`
    : sql``;
  const statusFilter = opts?.includeArchived ? sql`` : sql` AND o.status <> 'archived'`;
  const result = await db.execute(sql`
    SELECT o.id, o.brand_id, b.name AS brand_name, o.title, o.description, o.category,
           o.required_consent_category, o.eligible_plan_ids, o.status,
           o.created_at::text AS created_at_txt
    FROM value_offers o
    LEFT JOIN brands b ON b.id = o.brand_id
    WHERE TRUE${brandFilter}${statusFilter}
    ORDER BY o.created_at DESC
  `);
  return (result.rows as any[]).map(mapOffer);
}

export async function getOffer(id: string): Promise<OfferRow | null> {
  const result = await db.execute(sql`
    SELECT o.id, o.brand_id, b.name AS brand_name, o.title, o.description, o.category,
           o.required_consent_category, o.eligible_plan_ids, o.status,
           o.created_at::text AS created_at_txt
    FROM value_offers o
    LEFT JOIN brands b ON b.id = o.brand_id
    WHERE o.id = ${id}
  `);
  const row = (result.rows as any[])[0];
  return row ? mapOffer(row) : null;
}

export async function createOffer(data: {
  brandId: string | null;
  title: string;
  description: string;
  category: string;
  requiredConsentCategory: string | null;
  eligiblePlanIds: string[];
  status: string;
  createdBy: string;
}): Promise<OfferRow> {
  const id = crypto.randomUUID();
  await db.execute(sql`
    INSERT INTO value_offers (id, brand_id, title, description, category,
                              required_consent_category, eligible_plan_ids, status, created_by)
    VALUES (${id}, ${nullableText(data.brandId)}, ${data.title}, ${data.description}, ${data.category},
            ${nullableText(data.requiredConsentCategory)}, ${JSON.stringify(data.eligiblePlanIds)},
            ${data.status}, ${data.createdBy})
  `);
  const created = await getOffer(id);
  if (!created) throw new Error("Offer insert failed");
  return created;
}

export async function updateOffer(
  id: string,
  data: Partial<{
    brandId: string | null;
    title: string;
    description: string;
    category: string;
    requiredConsentCategory: string | null;
    eligiblePlanIds: string[];
    status: string;
  }>
): Promise<OfferRow | null> {
  const existing = await getOffer(id);
  if (!existing) return null;
  const next = { ...existing, ...data };
  await db.execute(sql`
    UPDATE value_offers
    SET brand_id = ${nullableText(next.brandId)}, title = ${next.title}, description = ${next.description},
        category = ${next.category}, required_consent_category = ${nullableText(next.requiredConsentCategory)},
        eligible_plan_ids = ${JSON.stringify(next.eligiblePlanIds)}, status = ${next.status},
        updated_at = NOW()
    WHERE id = ${id}
  `);
  return getOffer(id);
}

export async function deleteOffer(id: string): Promise<void> {
  await db.execute(sql`DELETE FROM value_offers WHERE id = ${id}`);
}

// ---------------------------------------------------------------------------
// Subscriber-facing eligibility + responses
// ---------------------------------------------------------------------------

export interface EligibleOffer extends OfferRow {
  myResponse: string | null;
}

// An offer is eligible when: active; brand matches the user's plan brand (or
// is global); plan list empty or includes the user's plan; and any required
// consent category is currently granted by this user.
export async function listEligibleOffersForUser(userId: string): Promise<EligibleOffer[]> {
  const subResult = await db.execute(sql`
    SELECT us.plan_id, p.brand_id
    FROM user_subscriptions us
    LEFT JOIN plans p ON p.id = us.plan_id
    WHERE us.user_id = ${userId} AND us.status IN ('active', 'created')
  `);
  const planIds = new Set<string>();
  const brandIds = new Set<string>();
  for (const r of subResult.rows as any[]) {
    if (r.plan_id) planIds.add(String(r.plan_id));
    if (r.brand_id) brandIds.add(String(r.brand_id));
  }
  const consents = await getConsentsForUser(userId);
  const granted = new Set(consents.filter((c) => c.status === "granted").map((c) => c.category));

  const offers = await listOffers({ includeArchived: false });
  const respResult = await db.execute(sql`
    SELECT offer_id, response FROM value_offer_responses WHERE user_id = ${userId}
  `);
  const responses = new Map<string, string>(
    (respResult.rows as any[]).map((r) => [String(r.offer_id), String(r.response)])
  );

  return offers
    .filter((o) => o.status === "active")
    .filter((o) => !o.brandId || brandIds.has(o.brandId))
    .filter((o) => o.eligiblePlanIds.length === 0 || o.eligiblePlanIds.some((p) => planIds.has(p)))
    .filter((o) => !o.requiredConsentCategory || granted.has(o.requiredConsentCategory))
    .map((o) => ({ ...o, myResponse: responses.get(o.id) ?? null }));
}

export async function recordOfferResponse(opts: {
  offerId: string;
  userId: string;
  response: "interested" | "accepted" | "dismissed";
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO value_offer_responses (offer_id, user_id, response, updated_at)
    VALUES (${opts.offerId}, ${opts.userId}, ${opts.response}, NOW())
    ON CONFLICT (offer_id, user_id)
    DO UPDATE SET response = ${opts.response}, updated_at = NOW()
  `);
}

// ---------------------------------------------------------------------------
// Brand-scoped analytics
// ---------------------------------------------------------------------------

export interface ConsentAnalytics {
  totalSubscribers: number;
  categories: { category: string; granted: number; revoked: number; rate: number }[];
  offers: {
    offerId: string;
    title: string;
    status: string;
    brandName: string | null;
    interested: number;
    accepted: number;
    dismissed: number;
  }[];
}

export async function getConsentAnalytics(brandId?: string | null): Promise<ConsentAnalytics> {
  // Subscriber universe: users with a subscription on a plan of this brand,
  // or all users with role 'user'/'curp' when unscoped.
  const universe = brandId
    ? sql`
        SELECT DISTINCT us.user_id AS id
        FROM user_subscriptions us
        JOIN plans p ON p.id = us.plan_id
        WHERE p.brand_id = ${brandId}
      `
    : sql`SELECT id FROM users WHERE role IN ('user', 'curp')`;

  const totalResult = await db.execute(sql`SELECT COUNT(*)::int AS n FROM (${universe}) u`);
  const totalSubscribers = Number((totalResult.rows as any[])[0]?.n ?? 0);

  const catResult = await db.execute(sql`
    SELECT dc.category,
           COUNT(*) FILTER (WHERE dc.status = 'granted')::int AS granted,
           COUNT(*) FILTER (WHERE dc.status = 'revoked')::int AS revoked
    FROM data_consents dc
    WHERE dc.user_id IN (SELECT id FROM (${universe}) u)
    GROUP BY dc.category
  `);
  const byCat = new Map<string, { granted: number; revoked: number }>(
    (catResult.rows as any[]).map((r) => [
      String(r.category),
      { granted: Number(r.granted), revoked: Number(r.revoked) },
    ])
  );

  const offerFilter = brandId ? sql` AND (o.brand_id = ${brandId} OR o.brand_id IS NULL)` : sql``;
  // When scoped to a brand, only count responses from that brand's subscriber
  // universe — otherwise global (brand_id IS NULL) offers would show
  // engagement from other brands' subscribers in a brand-scoped view.
  const responseScope = brandId
    ? sql` AND r.user_id IN (SELECT id FROM (${universe}) ru)`
    : sql``;
  const offerResult = await db.execute(sql`
    SELECT o.id, o.title, o.status, b.name AS brand_name,
           COUNT(r.id) FILTER (WHERE r.response = 'interested')::int AS interested,
           COUNT(r.id) FILTER (WHERE r.response = 'accepted')::int AS accepted,
           COUNT(r.id) FILTER (WHERE r.response = 'dismissed')::int AS dismissed
    FROM value_offers o
    LEFT JOIN brands b ON b.id = o.brand_id
    LEFT JOIN value_offer_responses r ON r.offer_id = o.id${responseScope}
    WHERE TRUE${offerFilter}
    GROUP BY o.id, o.title, o.status, b.name
    ORDER BY MAX(o.created_at) DESC
  `);

  const { CONSENT_CATEGORIES } = await import("@shared/consent-categories");
  return {
    totalSubscribers,
    categories: CONSENT_CATEGORIES.map((c) => {
      const s = byCat.get(c.id) ?? { granted: 0, revoked: 0 };
      return {
        category: c.id,
        granted: s.granted,
        revoked: s.revoked,
        rate: totalSubscribers > 0 ? Math.round((s.granted / totalSubscribers) * 1000) / 10 : 0,
      };
    }),
    offers: (offerResult.rows as any[]).map((r) => ({
      offerId: String(r.id),
      title: String(r.title),
      status: String(r.status),
      brandName: r.brand_name ?? null,
      interested: Number(r.interested),
      accepted: Number(r.accepted),
      dismissed: Number(r.dismissed),
    })),
  };
}

// ---------------------------------------------------------------------------
// Diagnostics payload (the "value exchange" for support). Only called after
// the diagnostics consent gate has passed.
// ---------------------------------------------------------------------------

export interface DiagnosticsSummary {
  lineStatus: string | null;
  oxioSyncStatus: string | null;
  subscriptionStatus: string | null;
  planName: string | null;
  recentNetworkEvents: { kind: string; detail: string | null; at: string | null }[];
}

export async function getDiagnosticsSummary(userId: string): Promise<DiagnosticsSummary> {
  const userResult = await db.execute(sql`
    SELECT oxio_line_status, oxio_sync_status FROM users WHERE id = ${userId}
  `);
  const u = (userResult.rows as any[])[0] ?? {};
  const subResult = await db.execute(sql`
    SELECT us.status, p.name AS plan_name
    FROM user_subscriptions us
    LEFT JOIN plans p ON p.id = us.plan_id
    WHERE us.user_id = ${userId}
    ORDER BY us.id DESC
    LIMIT 1
  `);
  const s = (subResult.rows as any[])[0] ?? {};
  // Recent line-affecting activity from the user's own activity log.
  const eventsResult = await db.execute(sql`
    SELECT action, description, created_at::text AS created_at_txt
    FROM user_activity_logs
    WHERE user_id = ${userId}
      AND action_category IN ('network', 'subscription', 'esim', 'line', 'oxio')
    ORDER BY id DESC
    LIMIT 10
  `);
  return {
    lineStatus: u.oxio_line_status ?? null,
    oxioSyncStatus: u.oxio_sync_status ?? null,
    subscriptionStatus: s.status ?? null,
    planName: s.plan_name ?? null,
    recentNetworkEvents: (eventsResult.rows as any[]).map((r) => ({
      kind: String(r.action),
      detail: r.description ?? null,
      at: tsToIso(r.created_at_txt),
    })),
  };
}
