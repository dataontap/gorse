/**
 * Task #715 — Top-up carrier/local reconciliation.
 *
 * Detects lines where the live Dot user-plan count for the Global PAYG plan
 * exceeds the total number of non-cancelled local subscriptions scoped to
 * that SPECIFIC LINE:
 *
 *   localCount = (1 if the line's linked base subscription is non-cancelled)
 *              + (count of non-cancelled top-up subscriptions whose
 *                 metadata.lineId matches this line)
 *
 *   gap = liveCount − localCount
 *
 * A healthy line (base plan + N top-ups) has liveCount = 1+N and
 * localCount = 1+N → gap = 0.
 *
 * Resolution is serialized per subscriber line via:
 *  1. An in-process promise chain keyed by lineId (not actor).
 *  2. A Postgres advisory lock inside that chain, blocking concurrent
 *     instances resolving the same line.
 *  3. Orderless-subscription repair runs BEFORE the gap re-check so a
 *     previous interrupted write is always recovered — the fresh-count gate
 *     then sees the corrected local count.
 *
 * This module NEVER auto-mutates carrier state.
 */
import { db } from "@shared/db";
import { getDatabaseUrl } from "@shared/database-url";
import { oxioLines } from "@shared/schema";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getOxioConfig } from "./oxio-client";
import { getLineUserPlans } from "./oxio-client";
import * as storage from "./storage";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TopUpDriftEntry {
  rowId: string;
  lineId: string;
  userId: string;
  userEmail: string | null;
  /**
   * Total live Dot user-plans for the Global PAYG plan on this line.
   * Includes the base plan (1) plus any stacked top-ups.
   */
  liveCount: number;
  /**
   * Local non-cancelled subscriptions scoped to this line:
   * (1 if the linked base subscription is active) + (top-ups targeting this line).
   */
  localCount: number;
  /** liveCount − localCount; positive means carrier has more than local. */
  gap: number;
  planId: string;
  planName: string | null;
  /** ISO timestamp of the most recent local subscription for this line. */
  lastLocalSubAt: string | null;
  /** Error when the live Dot lookup failed (gap will be 0). */
  lookupError: string | null;
  /**
   * True when there is at least one active admin-reconcile top-up subscription
   * for this line that is missing its completed topup_activated order. The line
   * is included in the scan result regardless of gap so the operator can trigger
   * the order-repair resolve action.
   */
  needsOrderRepair: boolean;
  notes: ReconcileNote[];
}

export interface ReconcileNote {
  id: number;
  lineId: string;
  userId: string;
  acknowledgedBy: string;
  acknowledgedByEmail: string | null;
  liveCountAtNote: number;
  localCountAtNote: number;
  noteText: string | null;
  createdAt: string;
}

export type ResolveAction =
  | { action: "create_local_record"; note?: string }
  | { action: "note"; noteText: string };

export interface ResolveResult {
  action: string;
  lineId: string;
  message: string;
  subscriptionId?: number;
  orderNumber?: string;
  noteId?: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function fetchGlobalPaygPlan(): Promise<{ id: string; name: string | null } | null> {
  const res = await db.execute(sql`
    SELECT id, name FROM plans
     WHERE plan_identifier = 'PLAN-PAYG-GLOBAL-001'
        OR UPPER(COALESCE(name,'')) = 'GLOBAL PAYG'
     ORDER BY (plan_identifier = 'PLAN-PAYG-GLOBAL-001') DESC
     LIMIT 1
  `);
  return (res.rows?.[0] as { id: string; name: string | null } | undefined) ?? null;
}

/**
 * Line-scoped local subscription count for the Global PAYG plan:
 *  - 1 if the line's linked base subscription (`subscriptionId`) is non-cancelled.
 *  - Plus count of non-cancelled top-up subs whose `metadata.lineId = lineId`.
 *
 * Returns counts and the base subscription id separately for eligibility checks.
 */
async function lineLocalCounts(
  lineId: string,
  linkedSubId: number | null,
  planId: string,
  userId: string,
): Promise<{ baseCount: number; topUpCount: number; totalCount: number; baseSubId: number | null; lastSubAt: string | null }> {
  // Base: the subscription this line row is linked to (subscriptionId column).
  let baseSubId: number | null = null;
  let baseCount = 0;
  if (linkedSubId != null) {
    const baseRes = await db.execute(sql`
      SELECT id FROM user_subscriptions
       WHERE id = ${linkedSubId} AND plan_id = ${planId}
         AND status NOT IN ('cancelled')
         AND (metadata->>'topUp') IS DISTINCT FROM 'true'
       LIMIT 1
    `);
    if ((baseRes.rows ?? []).length > 0) {
      baseSubId = linkedSubId;
      baseCount = 1;
    }
  }

  // Top-ups: subs with matching lineId in metadata, belonging to this user.
  const topUpRes = await db.execute(sql`
    SELECT COUNT(*)::int AS cnt,
           MAX(created_at)::text AS last_at
      FROM user_subscriptions
     WHERE user_id = ${userId} AND plan_id = ${planId}
       AND status NOT IN ('cancelled')
       AND (metadata->>'topUp') = 'true'
       AND (metadata->>'lineId') = ${lineId}
  `);
  const topUpRow = (topUpRes.rows?.[0] as any) ?? {};
  const topUpCount = Number(topUpRow.cnt ?? 0);
  const lastSubAt: string | null = topUpRow.last_at ?? null;

  return {
    baseCount,
    topUpCount,
    totalCount: baseCount + topUpCount,
    baseSubId,
    lastSubAt,
  };
}

// ── Detection ─────────────────────────────────────────────────────────────────

export async function detectTopUpDrift(opts: {
  includeLookupErrors?: boolean;
} = {}): Promise<TopUpDriftEntry[]> {
  const cfg = getOxioConfig();
  if (!cfg.configured) return [];

  const paygPlan = await fetchGlobalPaygPlan();
  if (!paygPlan) return [];

  // All current-environment, non-archived lines.
  const lines = await db
    .select({
      id: oxioLines.id,
      lineId: oxioLines.lineId,
      userId: oxioLines.userId,
      status: oxioLines.status,
      subscriptionId: oxioLines.subscriptionId,
    })
    .from(oxioLines)
    .where(
      and(
        isNull(oxioLines.archivedAt),
        cfg.environment === "staging"
          ? or(eq(oxioLines.oxioEnvironment, "staging"), isNull(oxioLines.oxioEnvironment))
          : eq(oxioLines.oxioEnvironment, cfg.environment),
      ),
    );

  if (lines.length === 0) return [];

  const userIds = [...new Set(lines.map((l) => l.userId).filter(Boolean))];
  const usersRes = await db.execute(sql`
    SELECT id, email FROM users WHERE id = ANY(${userIds}::text[])
  `);
  const emailById = new Map<string, string>(
    (usersRes.rows ?? []).map((r: any) => [r.id as string, r.email as string]),
  );

  const lineIds = lines.map((l) => l.lineId);
  const notesByLine = await fetchNotesByLine(lineIds);

  // Find all lines that have an active admin_reconcile top-up subscription
  // missing its completed order. These must appear in results even when
  // gap = 0 so the operator can trigger the order-repair path.
  const orderlessRes = await db.execute(sql`
    SELECT DISTINCT (s.metadata->>'lineId') AS line_id
      FROM user_subscriptions s
     WHERE s.plan_id = ${paygPlan.id}
       AND s.status = 'active'
       AND (s.metadata->>'topUp') = 'true'
       AND (s.metadata->>'source') = 'admin_reconcile'
       AND (s.metadata->>'lineId') = ANY(${lineIds}::text[])
       AND NOT EXISTS (
         SELECT 1 FROM orders o
          WHERE o.subscription_id = s.id
            AND o.order_type = 'topup_activated' AND o.status = 'completed'
       )
  `);
  const linesNeedingRepair = new Set<string>(
    (orderlessRes.rows ?? []).map((r: any) => r.line_id as string),
  );

  const results: TopUpDriftEntry[] = [];

  for (const line of lines) {
    const needsOrderRepair = linesNeedingRepair.has(line.lineId);

    let liveCount = 0;
    let lookupError: string | null = null;
    try {
      const live = await getLineUserPlans(line.lineId, { liveOnly: true });
      liveCount = live.filter((up) => up.planId === paygPlan.id).length;
    } catch (err) {
      lookupError = (err as Error).message;
    }

    const counts = await lineLocalCounts(
      line.lineId,
      line.subscriptionId ?? null,
      paygPlan.id,
      line.userId,
    );
    const gap = liveCount - counts.totalCount;
    const notes = notesByLine.get(line.lineId) ?? [];

    if (gap > 0 || needsOrderRepair || (opts.includeLookupErrors && lookupError)) {
      results.push({
        rowId: line.id,
        lineId: line.lineId,
        userId: line.userId,
        userEmail: emailById.get(line.userId) ?? null,
        liveCount,
        localCount: counts.totalCount,
        gap: Math.max(gap, 0),
        planId: paygPlan.id,
        planName: paygPlan.name,
        lastLocalSubAt: counts.lastSubAt,
        lookupError,
        needsOrderRepair,
        notes,
      });
    }
  }

  return results;
}

// ── Cross-instance advisory lock ──────────────────────────────────────────────

const RECONCILE_LOCK_NAMESPACE = 715;

let lockPool: import("pg").Pool | null | undefined;

async function getLockPool(): Promise<import("pg").Pool | null> {
  if (lockPool !== undefined) return lockPool;
  try {
    const { default: pg } = await import("pg");
    const url = getDatabaseUrl();
    lockPool = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000 });
    lockPool.on("error", (err) =>
      console.error("[topup-reconcile] lock pool error:", err.message),
    );
  } catch (err) {
    console.warn(
      `[topup-reconcile] advisory-lock pool unavailable (${(err as Error).message}) — in-process lock only`,
    );
    lockPool = null;
  }
  return lockPool;
}

async function withDbAdvisoryLock<T>(lineId: string, fn: () => Promise<T>): Promise<T> {
  const pool = await getLockPool();
  if (!pool) {
    throw new Error(
      "Cross-instance reconcile lock unavailable (no DB lock pool) — retry in a moment",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1, hashtext($2))", [
      RECONCILE_LOCK_NAMESPACE,
      lineId,
    ]);
    try {
      return await fn();
    } finally {
      await client
        .query("SELECT pg_advisory_unlock($1, hashtext($2))", [
          RECONCILE_LOCK_NAMESPACE,
          lineId,
        ])
        .catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

// ── In-process + cross-instance serialization ─────────────────────────────────

/** Keyed by lineId only — independent of which admin triggered the resolve. */
const resolveChains = new Map<string, Promise<unknown>>();

function withResolveChain<T>(lineId: string, fn: () => Promise<T>): Promise<T> {
  const prev = resolveChains.get(lineId) ?? Promise.resolve();
  const next: Promise<T> = prev.then(
    () => withDbAdvisoryLock(lineId, fn),
    () => withDbAdvisoryLock(lineId, fn),
  );
  const settled = next.then(() => {}, () => {});
  resolveChains.set(lineId, settled);
  void settled.then(() => {
    if (resolveChains.get(lineId) === settled) resolveChains.delete(lineId);
  });
  return next;
}

// ── Resolution ────────────────────────────────────────────────────────────────

export function resolveTopUpDrift(
  lineId: string,
  actor: { userId: string; role: string },
  resolveAction: ResolveAction,
): Promise<ResolveResult> {
  return withResolveChain(lineId, () => doResolveTopUpDrift(lineId, actor, resolveAction));
}

async function doResolveTopUpDrift(
  lineId: string,
  actor: { userId: string; role: string },
  resolveAction: ResolveAction,
): Promise<ResolveResult> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    throw new Error("Dot credentials not configured — cannot verify live plan counts");
  }

  // Fetch line row including the linked base subscription id.
  const lineRows = await db
    .select({ id: oxioLines.id, userId: oxioLines.userId, subscriptionId: oxioLines.subscriptionId })
    .from(oxioLines)
    .where(and(eq(oxioLines.lineId, lineId), isNull(oxioLines.archivedAt)))
    .limit(1);
  if (lineRows.length === 0) throw new Error(`Line ${lineId} not found or is archived`);
  const { userId, subscriptionId: linkedSubId } = lineRows[0];

  const paygPlan = await fetchGlobalPaygPlan();
  if (!paygPlan) throw new Error("Global PAYG plan not found in the catalog");

  // ── Note action (no subscription/order created) ─────────────────────────
  if (resolveAction.action === "note") {
    const live = await getLineUserPlans(lineId, { liveOnly: true });
    const liveCount = live.filter((up) => up.planId === paygPlan.id).length;
    const counts = await lineLocalCounts(lineId, linkedSubId ?? null, paygPlan.id, userId);
    const noteId = await insertReconcileNote(
      lineId, userId, actor.userId, liveCount, counts.totalCount, resolveAction.noteText,
    );
    return {
      action: "note",
      lineId,
      message: `Note recorded (live=${liveCount}, local=${counts.totalCount})`,
      noteId,
    };
  }

  // ── create_local_record ─────────────────────────────────────────────────
  // STEP 1 (inside lock): Repair any existing admin-reconcile subscriptions
  // that are missing their completed order. This MUST happen before the gap
  // re-check so a prior interrupted write is recovered even when it reduced
  // the apparent gap to zero.
  const orderlessRes = await db.execute(sql`
    SELECT s.id FROM user_subscriptions s
     WHERE s.user_id = ${userId} AND s.plan_id = ${paygPlan.id}
       AND s.status = 'active' AND (s.metadata->>'topUp') = 'true'
       AND (s.metadata->>'source') = 'admin_reconcile'
       AND (s.metadata->>'lineId') = ${lineId}
       AND NOT EXISTS (
         SELECT 1 FROM orders o
          WHERE o.subscription_id = s.id
            AND o.order_type = 'topup_activated' AND o.status = 'completed'
       )
     ORDER BY s.id ASC
  `);
  let lastRepairedSubId: number | undefined;
  let lastRepairedOrderNumber: string | undefined;
  for (const raw of (orderlessRes.rows ?? []) as Array<{ id: number }>) {
    console.warn(
      `[topup-reconcile] repairing missing order for reconcile sub ${raw.id} (line ${lineId})`,
    );
    const repairOrderNumber = await storage.generateOrderNumber();
    try {
      await storage.createOrder({
        orderNumber: repairOrderNumber,
        userId,
        subscriptionId: raw.id,
        planId: paygPlan.id,
        orderType: "topup_activated" as any,
        status: "completed" as any,
        source: "admin_reconcile" as any,
        actorId: actor.userId,
        actorRole: actor.role,
        previousState: "created",
        newState: "active",
        metadata: { topUp: true, repaired: true, reconciledBy: actor.userId },
        completedAt: new Date(),
      });
      lastRepairedSubId = raw.id;
      lastRepairedOrderNumber = repairOrderNumber;
    } catch (err) {
      if ((err as any)?.code !== "23505") throw err;
      // Another instance already repaired it — fine.
    }
  }

  // STEP 2: Fresh live count from Dot (inside lock — authoritative).
  let liveCount: number;
  try {
    const live = await getLineUserPlans(lineId, { liveOnly: true });
    liveCount = live.filter((up) => up.planId === paygPlan.id).length;
  } catch (err) {
    throw new Error(
      `Could not read live Dot plans for line ${lineId}: ${(err as Error).message}`,
    );
  }

  // STEP 3: Fresh line-scoped local count (sees any rows written by a prior
  // resolver or by the repair step above).
  const counts = await lineLocalCounts(lineId, linkedSubId ?? null, paygPlan.id, userId);

  // Refuse repair if there is no active base subscription linked to this line.
  // A gap with no base sub means the BASE plan is missing — that is a
  // different repair path not handled here.
  if (counts.baseSubId === null) {
    throw new Error(
      `Line ${lineId} has ${liveCount} live carrier plan(s) but no active local base subscription. ` +
        "Activate the Global PAYG plan for this user first, then re-scan for top-up drift.",
    );
  }

  const gap = liveCount - counts.totalCount;

  if (gap <= 0) {
    // Repairs accounted for all the gap, or a concurrent resolver beat us.
    const noteId = await insertReconcileNote(
      lineId, userId, actor.userId, liveCount, counts.totalCount,
      resolveAction.note ??
        (lastRepairedSubId != null
          ? "Repaired missing order for existing reconcile subscription"
          : "No gap detected on fresh read — nothing created"),
    );
    return {
      action: "create_local_record",
      lineId,
      message:
        lastRepairedSubId != null
          ? `Repaired missing order for subscription ${lastRepairedSubId} (live=${liveCount}, local=${counts.totalCount})`
          : `No gap on fresh read (live=${liveCount}, local=${counts.totalCount}) — nothing created`,
      subscriptionId: lastRepairedSubId,
      orderNumber: lastRepairedOrderNumber,
      noteId,
    };
  }

  // STEP 4: Create the missing top-up subscription (one per call; re-scan
  // and resolve again for larger gaps).
  const sub = await storage.createUserSubscription({
    userId,
    planId: paygPlan.id,
    status: "created",
    activatedAt: null,
    metadata: {
      topUp: true,
      topUpOf: counts.baseSubId,
      lineId,
      source: "admin_reconcile",
      reconciledBy: actor.userId,
      reconciledAt: new Date().toISOString(),
      attachOutcome: "attached",
      note: resolveAction.note ?? "Created by admin reconciliation — carrier plan confirmed live",
    } as any,
    serviceType: "wireless",
  });

  // Activate and create the completed order through the same catalog-gated
  // lifecycle transaction. This preserves the carrier-confirmed repair while
  // preventing a direct active row/order bypass.
  const activation = await storage.transitionSubscriptionState(
    sub.id,
    "active",
    { userId: actor.userId, role: actor.role },
    "topup_activated",
    { topUp: true, reconciledBy: actor.userId },
  );
  const orderNumber = activation.order.orderNumber;

  const noteId = await insertReconcileNote(
    lineId,
    userId,
    actor.userId,
    liveCount,
    counts.totalCount,
    resolveAction.note ?? "Local top-up record created by admin reconciliation",
  );

  console.log(
    `[topup-reconcile] line ${lineId}: created sub ${sub.id} + order ${orderNumber} ` +
      `(live=${liveCount}, local was ${counts.totalCount}) by ${actor.userId}`,
  );

  return {
    action: "create_local_record",
    lineId,
    message: `Created subscription ${sub.id} + order ${orderNumber} for user ${userId} (live=${liveCount}, local was ${counts.totalCount})`,
    subscriptionId: sub.id,
    orderNumber,
    noteId,
  };
}

// ── Note helpers ──────────────────────────────────────────────────────────────

async function insertReconcileNote(
  lineId: string,
  userId: string,
  acknowledgedBy: string,
  liveCount: number,
  localCount: number,
  noteText: string | null,
): Promise<number> {
  const res = await db.execute(sql`
    INSERT INTO topup_reconcile_notes
      (line_id, user_id, acknowledged_by, live_count_at_note, local_count_at_note, note_text)
    VALUES (${lineId}, ${userId}, ${acknowledgedBy}, ${liveCount}::int, ${localCount}::int, ${noteText})
    RETURNING id
  `);
  const id = (res.rows?.[0] as any)?.id;
  if (id != null) return Number(id);
  const refetch = await db.execute(sql`
    SELECT id FROM topup_reconcile_notes
     WHERE line_id = ${lineId} AND acknowledged_by = ${acknowledgedBy}
     ORDER BY id DESC LIMIT 1
  `);
  return Number((refetch.rows?.[0] as any)?.id ?? 0);
}

async function fetchNotesByLine(lineIds: string[]): Promise<Map<string, ReconcileNote[]>> {
  if (lineIds.length === 0) return new Map();
  const notesRes = await db.execute(sql`
    SELECT n.id, n.line_id, n.user_id, n.acknowledged_by, u.email AS acknowledged_by_email,
           n.live_count_at_note, n.local_count_at_note, n.note_text, n.created_at::text AS created_at
      FROM topup_reconcile_notes n
      LEFT JOIN users u ON u.id = n.acknowledged_by
     WHERE n.line_id = ANY(${lineIds}::text[])
     ORDER BY n.created_at DESC
  `);
  const map = new Map<string, ReconcileNote[]>();
  for (const r of (notesRes.rows ?? []) as any[]) {
    const arr = map.get(r.line_id) ?? [];
    arr.push({
      id: Number(r.id),
      lineId: r.line_id,
      userId: r.user_id,
      acknowledgedBy: r.acknowledged_by,
      acknowledgedByEmail: r.acknowledged_by_email ?? null,
      liveCountAtNote: Number(r.live_count_at_note),
      localCountAtNote: Number(r.local_count_at_note),
      noteText: r.note_text ?? null,
      createdAt: r.created_at,
    });
    map.set(r.line_id, arr);
  }
  return map;
}
