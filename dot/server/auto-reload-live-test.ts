import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { applicationPool } from "@shared/db";
import { getLiveReloadCarrierSnapshot, getOxioConfig } from "./oxio-client";
import { isVerifiedOxioPlanId } from "./oxio-plan-attach";
import { performGlobalPaygTopUp, TopUpError, type TopUpOptions } from "./topup";
import { topUpPriceSnapshot } from "./topup-submission";
import { periodStart, priceMinor, limitReason } from "./auto-reload-decision";
import {
  canRearmLiveReload, liveReloadBalanceProof, liveReloadCallback, liveReloadConfiguration,
  LiveReloadBlocked, type LiveReloadConfig, type BalanceProof,
} from "./auto-reload-live-test-decision";

type Source = "startup" | "manual" | "callback";
type Snapshot = {
  lineId: string; brandId: string; endUserId: string; userId: string;
  baseSubscriptionId: number; planId: string; amount: string; currency: string;
};
interface Item {
  id: string; test_key: string; line_id: string; user_id: string; carrier_line_id: string;
  snapshot: Snapshot; state: string; reason: string | null; episode: number; armed: boolean;
  requested_seq: number; processed_seq: number; last_source: Source;
}
interface Dependencies {
  pool: Pool; env: () => NodeJS.ProcessEnv;
  readCarrier: typeof getLiveReloadCarrierSnapshot;
  purchase: typeof performGlobalPaygTopUp;
  verifiedPlan: (planId: string) => boolean;
  carrierReady: () => boolean;
  configuration?: () => { config: LiveReloadConfig | null; reason: string | null };
  assertPolicy?: (q: PoolClient, config: LiveReloadConfig) => Promise<void>;
}
const unavailable = (reason: string) => ({
  available: false, state: "unavailable", reason, thresholdRemainingPercent: 10,
  maxTopUpsPerLine: null, paymentMode: "mock", carrierMode: "live", expiresAt: null,
  cohortCount: 0, eligibleCount: 0, completedCount: 0, pendingCount: 0, blockedCount: 0,
  lastCallbackAt: null, lastEvaluationAt: null, canEvaluate: false, canCancel: false,
  globalAutomaticPurchasesEnabled: false, items: [] as any[],
});
const iso = (value: unknown) => value ? new Date(value as string).toISOString() : null;

/** Dependency injection is for offline tests; no env switch can install a
 * fixture carrier or a fixture executor in the production runtime. */
export function createLiveReloadService(deps: Dependencies) {
  const configuration = () => deps.configuration?.() ?? liveReloadConfiguration(deps.env());
  const configured = () => {
    const result = configuration();
    if (!result.config) throw new LiveReloadBlocked(result.reason!);
    if (!deps.carrierReady()) throw new LiveReloadBlocked("Verified production carrier configuration is unavailable");
    return result.config;
  };
  async function transaction<T>(fn: (q: PoolClient) => Promise<T>): Promise<T> {
    const q = await deps.pool.connect();
    try {
      await q.query("BEGIN");
      await q.query("SET LOCAL lock_timeout='5s'");
      await q.query("SELECT pg_advisory_xact_lock(884,1)");
      const result = await fn(q);
      await q.query("COMMIT");
      return result;
    } catch (error) { await q.query("ROLLBACK").catch(() => {}); throw error; }
    finally { q.release(); }
  }
  async function schemaReady(): Promise<boolean> {
    const r = await deps.pool.query(`SELECT
      to_regclass('auto_reload_live_runs') IS NOT NULL AND
      to_regclass('auto_reload_live_items') IS NOT NULL AND
      to_regclass('auto_reload_live_attempts') IS NOT NULL AND
      to_regclass('auto_reload_live_wakeups') IS NOT NULL AND
      to_regclass('auto_reload_policies') IS NOT NULL AS ready`);
    if (r.rows[0]?.ready !== true) return false;
    if (configuration().config?.managed) {
      const guard = await deps.pool.query(`SELECT EXISTS(SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE p.proname='catalog_is_native_manual_reservation'
        AND n.nspname=current_schema() AND p.prosrc LIKE '%automatic_ok%') AS ready`);
      return guard.rows[0]?.ready === true;
    }
    return true;
  }
  async function activeRun(q: PoolClient, config = configured()) {
    const row = (await q.query("SELECT * FROM auto_reload_live_runs WHERE test_key=$1", [config.key])).rows[0];
    if (!row || row.test_key !== config.key || row.brand_id !== config.brandId ||
        row.trigger_id !== config.triggerId || row.usage_trigger_id !== config.usageTriggerId ||
        iso(row.expires_at) !== iso(config.expiresAt)) throw new LiveReloadBlocked("Approval configuration differs from its durable authorization; no replacement run was created");
    if (row.cancelled_at) throw new LiveReloadBlocked("Live automatic reload was cancelled; pending submissions remain tracked");
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) throw new LiveReloadBlocked("Live automatic reload authorization has expired");
    await deps.assertPolicy?.(q, config);
    return row;
  }
  // Current canonical attribution only. Read no customer names/contact details.
  async function candidates(q: PoolClient, config: LiveReloadConfig, rowId?: string) {
    return (await q.query(`SELECT l.id,l.line_id,l.user_id,l.brand_id,l.oxio_end_user_id,
        l.subscription_id,p.id AS plan_id,p.price,p.currency,
        CASE WHEN u.enabled IS NOT TRUE THEN 'Account is disabled'
          WHEN policy.enabled IS FALSE THEN 'Existing auto-reload opt-out is preserved'
          WHEN s.id IS NULL OR s.status <> 'active'
            OR coalesce(s.metadata->>'topUp','false')='true' THEN 'Active owned base subscription is required'
          WHEN p.plan_identifier IS DISTINCT FROM 'PLAN-PAYG-GLOBAL-001' OR p.status IS DISTINCT FROM 'active'
            OR p.general_data_amount IS DISTINCT FROM 1 OR upper(p.general_data_unit) IS DISTINCT FROM 'GB'
            THEN 'Verified 1 GB Global PAYG base catalog is required'
          ELSE NULL END AS exclusion
      FROM oxio_lines l JOIN users u ON u.id=l.user_id
      LEFT JOIN user_subscriptions s ON s.id=l.subscription_id AND s.user_id=l.user_id
      LEFT JOIN plans p ON p.id=s.plan_id
      LEFT JOIN auto_reload_policies policy ON policy.user_id=l.user_id
      WHERE l.oxio_environment='production' AND l.archived_at IS NULL AND l.brand_id=$1
        AND upper(l.status) IN ('ACTIVE','ACTIVATED') AND ($2::varchar IS NULL OR l.id=$2)
         AND l.line_id IS DISTINCT FROM $3
         AND ($4::boolean=false OR p.brand_id IS NOT DISTINCT FROM $5::varchar)`,
      [config.brandId, rowId ?? null, deps.env().OXIO_DEMO_REFERENCE_LINE_ID || null, !!config.managed, config.localBrandId ?? null])).rows;
  }
  function snapshot(row: any): Snapshot {
    if (row.exclusion) throw new LiveReloadBlocked(row.exclusion);
    if (!row.plan_id || !deps.verifiedPlan(row.plan_id)) throw new LiveReloadBlocked("Carrier plan mapping is not verified");
    let price: { amount: string; currency: string };
    try { price = topUpPriceSnapshot(row.price, row.currency); }
    catch { throw new LiveReloadBlocked("Verified catalog price is unavailable"); }
    return { lineId: row.line_id, brandId: row.brand_id, endUserId: row.oxio_end_user_id,
      userId: row.user_id, baseSubscriptionId: row.subscription_id, planId: row.plan_id, ...price };
  }
  async function enroll(q: PoolClient, config: LiveReloadConfig) {
    for (const row of await candidates(q, config)) {
      let frozen: Partial<Snapshot> = {}, reason: string | null = null;
      try { frozen = snapshot(row); } catch (error) { reason = safeReason(error); }
      if (config.managed) {
        // Adopt legacy items without resetting attempts, wakeups or episode state.
        // Never move an item away from another managed scope.
        await q.query(`UPDATE auto_reload_live_items i SET test_key=$1
          FROM auto_reload_live_runs r WHERE i.test_key=r.test_key AND i.line_id=$2
          AND r.brand_id=$3 AND r.slot=1 AND r.cancelled_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM auto_reload_brand_settings b WHERE b.run_key=r.test_key)
          AND NOT EXISTS(SELECT 1 FROM auto_reload_live_items other WHERE other.test_key=$1 AND other.line_id=$2)`,
          [config.key, row.id, config.brandId]);
        const prior = await q.query("SELECT 1 FROM auto_reload_live_items WHERE line_id=$1 AND test_key<>$2", [row.id, config.key]);
        if (prior.rowCount) continue; // another durable scope must never be reset
      }
      await q.query(`INSERT INTO auto_reload_live_items(id,test_key,line_id,user_id,carrier_line_id,snapshot,state,reason)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(test_key,line_id) DO NOTHING`,
      [randomUUID(), config.key, row.id, row.user_id, row.line_id, JSON.stringify(frozen), reason ? "excluded" : "eligible", reason]);
      // An initially excluded line may become eligible later, but previously
      // enrolled catalog/price/owner snapshots are immutable across episodes.
      if (!reason) await q.query(`UPDATE auto_reload_live_items SET snapshot=$2::jsonb,state='eligible',reason=NULL
        WHERE test_key=$3 AND line_id=$1 AND state='excluded' AND snapshot='{}'::jsonb`,
      [row.id, JSON.stringify(frozen), config.key]);
    }
  }
  async function bootstrap(source?: "manual" | "startup") {
    const config = configured();
    if (!await schemaReady()) throw new LiveReloadBlocked("Live automatic reload schema is unavailable; Publish the additive schema");
    await transaction(async q => {
      await q.query(`INSERT INTO auto_reload_live_runs(slot,test_key,brand_id,trigger_id,usage_trigger_id,expires_at)
        SELECT CASE WHEN $6::boolean THEN coalesce(max(slot),1)+1 ELSE 1 END,$1,$2,$3,$4,$5
        FROM auto_reload_live_runs ON CONFLICT DO NOTHING`,
      [config.key, config.brandId, config.triggerId, config.usageTriggerId, config.expiresAt, !!config.managed]);
      const run = await activeRun(q, config);
      await enroll(q, config);
      if (source === "manual" || (source === "startup" && config.evaluateOnStart && !run.startup_evaluated_at)) {
        await q.query(`UPDATE auto_reload_live_items SET requested_seq=requested_seq+1,last_source=$2
          WHERE test_key=$1 AND state<>'excluded'`, [config.key, source]);
        if (source === "startup") await q.query("UPDATE auto_reload_live_runs SET startup_evaluated_at=now() WHERE test_key=$1", [config.key]);
      }
    });
  }
  async function fresh(q: PoolClient, item: Item): Promise<BalanceProof> {
    const config = configured();
    await activeRun(q, config);
    const rows = await candidates(q, config, item.line_id);
    if (rows.length !== 1) throw new LiveReloadBlocked("Target line is no longer eligible");
    const current = snapshot(rows[0]);
    if (JSON.stringify(current) !== JSON.stringify(item.snapshot)) {
      // JSONB changes property ordering: compare values, not its serialization.
      if ((Object.keys(current) as (keyof Snapshot)[]).some(key => current[key] !== item.snapshot[key])) {
        throw new LiveReloadBlocked("Frozen owner, base subscription, catalog mapping or price changed");
      }
    }
    const carrier = await deps.readCarrier(current.lineId);
    const proof = liveReloadBalanceProof(carrier.line, carrier.plans, current);
    await policyThreshold(q, item, true);
    // GETs may span expiry/config changes; never authorize from the arrival gate.
    await activeRun(q, configured());
    return proof;
  }
  async function policyThreshold(q: PoolClient, item: Item, checkLimits = false): Promise<number> {
    const policy = (await q.query("SELECT * FROM auto_reload_policies WHERE user_id=$1", [item.user_id])).rows[0];
    if (policy?.enabled === false) throw new LiveReloadBlocked("Subscriber opted out");
    if (checkLimits && policy && (policy.max_reloads != null || policy.max_spend_minor != null)) {
      const totals = (await q.query(`SELECT count(*)::int AS count,coalesce(sum(round(a.amount::numeric*100)),0)::bigint AS spend,
        array_agg(DISTINCT a.currency) AS currencies FROM auto_reload_live_attempts a
        JOIN auto_reload_live_items i ON i.id=a.item_id WHERE i.user_id=$1 AND a.helper_started_at >= $2
        AND a.state<>'not_submitted' AND NOT (i.id=$3 AND a.episode=$4)`,
      [item.user_id, periodStart(policy.reset_period),item.id,item.episode])).rows[0];
      const amount = priceMinor(item.snapshot.amount);
      if (amount === null) throw new LiveReloadBlocked("Price unavailable");
      const reason = limitReason({maxReloads:policy.max_reloads,maxSpendMinor:policy.max_spend_minor} as any,
        {count:Number(totals.count),spend:Number(totals.spend),currencies:totals.currencies??[]},amount,item.snapshot.currency);
      if (reason) throw new LiveReloadBlocked(reason);
    }
    return policy?.threshold_percent ?? 10;
  }
  async function reconcile(q: PoolClient, attempt: any) {
    const result = await q.query(`SELECT s.id,s.status,s.metadata,o.id AS order_id,
      EXISTS(SELECT 1 FROM notifications n WHERE n.user_id=s.user_id
        AND n.metadata->>'subscriptionId'=s.id::text AND n.metadata->>'topUp'='true') AS notified
      FROM user_subscriptions s LEFT JOIN orders o ON o.subscription_id=s.id AND o.order_type='topup_activated'
        AND o.payment_mode='test' AND o.settlement_status='simulated' AND o.source='auto_reload'
      WHERE s.metadata->>'topUpIntentId'=$1 AND s.metadata->>'topUp'='true'`, [attempt.intent_id]);
    if (result.rows.length !== 1) return attempt;
    const row = result.rows[0];
    const confirmed = row.status === "active" && row.metadata?.attachOutcome === "attached" &&
      Number.isInteger(row.metadata?.attachBaseline) && row.metadata.attachBaseline >= 0 && !!row.order_id;
    // Only the shared helper's POST-boundary confirmed identities can rearm.
    // Never infer the purchased identity from arbitrary later carrier snapshots.
    const ids = row.metadata?._oxioPlanAttached?.userPlanIds;
    const purchased = Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === "string" && id)
      ? ids : [];
    await q.query(`UPDATE auto_reload_live_attempts SET subscription_id=$2,order_id=$3,
      notification_confirmed=$4,state=$5,purchased_ids=$6::jsonb,next_reconcile_at=now()+interval '1 minute' WHERE id=$1`,
    [attempt.id, row.id, row.order_id, row.notified, confirmed ? "completed" : "pending_reconciliation", JSON.stringify(purchased)]);
    return { ...attempt, state: confirmed ? "completed" : "pending_reconciliation", subscription_id: row.id,
      order_id: row.order_id, notification_confirmed: row.notified, purchased_ids: purchased };
  }
  const target = (item: Item) => ({ lineId: item.snapshot.lineId, baseSubscriptionId: item.snapshot.baseSubscriptionId });
  async function notSubmitted(q: PoolClient, item: Item, attemptId: string) {
    await q.query(`UPDATE auto_reload_live_attempts SET state='not_submitted',
      next_reconcile_at=now()+interval '1 minute' WHERE id=$1`, [attemptId]);
    await q.query(`UPDATE auto_reload_live_items SET armed=true,episode=greatest(episode,$2)+1,state='retry_wait',
      reason='Helper positively verified no carrier submission; the original cue will receive a fresh evaluation after backoff',
      processed_seq=requested_seq,last_evaluation_at=now() WHERE id=$1`, [item.id, item.episode]);
  }
  async function recover(q: PoolClient, item: Item, attempt: any) {
    // A read-only carrier recovery MAY repair local order/payment/notification
    // artifacts and retire an exact reservation ONLY with positive no-POST
    // proof. It can never reserve/replace or POST a carrier plan.
    try {
      await deps.purchase(item.user_id, { userId: item.user_id, role: "automation" }, "auto_reload",
        { intentId: attempt.intent_id, target: target(item), recoveryOnly: true, retireUnsubmitted: true });
    } catch (error) {
      if (error instanceof TopUpError && error.definitelyNotSubmitted) {
        await notSubmitted(q, item, attempt.id);
        return { ...attempt, state: "not_submitted" };
      }
    }
    await q.query(`UPDATE auto_reload_live_attempts SET state='pending_reconciliation',
      next_reconcile_at=now()+interval '1 minute' WHERE id=$1 AND state<>'completed'`, [attempt.id]);
    return reconcile(q, attempt);
  }
  async function recoverPending(id: string) {
    await transaction(async q => {
      const config = configured();
      // Cancellation cannot retract a POST. Recovery of this approved intent
      // stays local/read-only even after the run is cancelled.
      const run = (await q.query("SELECT test_key,brand_id FROM auto_reload_live_runs WHERE test_key=$1", [config.key])).rows[0];
      if (run?.test_key !== config.key || run.brand_id !== config.brandId) return;
      const item = (await q.query<Item>("SELECT * FROM auto_reload_live_items WHERE id=$1 AND test_key=$2", [id, config.key])).rows[0];
      if (!item) return;
      await q.query("SELECT pg_advisory_xact_lock(881,hashtext($1))", [item.user_id]);
      const attempt = (await q.query(`SELECT * FROM auto_reload_live_attempts WHERE item_id=$1
        AND (state IN ('helper_started','pending_reconciliation') OR (state='completed' AND NOT notification_confirmed))
        AND next_reconcile_at<=now() ORDER BY episode DESC LIMIT 1`, [id])).rows[0];
      if (!attempt) return;
      const outcome = await recover(q, item, attempt);
      if (outcome.state !== "not_submitted") await q.query(`UPDATE auto_reload_live_items SET state=$2,reason=$3 WHERE id=$1`,
        [id, outcome.state === "completed" ? "completed" : "pending_reconciliation",
          outcome.state === "completed" ? (outcome.notification_confirmed ?
            "Carrier delivery, mock-payment order and customer notification confirmed through same-intent recovery" :
            "Carrier delivery and mock-payment order confirmed; notification recovery pending") :
            "Same-intent read-only recovery remains pending; no replacement carrier submission is allowed"]);
    });
  }
  async function evaluateItem(id: string) {
    await transaction(async q => {
      const config = configured();
      await activeRun(q, config);
      const item = (await q.query<Item>("SELECT * FROM auto_reload_live_items WHERE id=$1 AND test_key=$2", [id, config.key])).rows[0];
      if (!item || item.requested_seq <= item.processed_seq || item.state === "excluded") return;
      // Same lock namespace as preference mutations: opting out linearizes
      // against the entire shared helper, not just an early eligibility read.
      await q.query("SELECT pg_advisory_xact_lock(881,hashtext($1))", [item.user_id]);
      let attempt = (await q.query("SELECT * FROM auto_reload_live_attempts WHERE item_id=$1 ORDER BY episode DESC LIMIT 1", [item.id])).rows[0];
      const finish = async (state: string, reason: string | null) => {
        await q.query(`UPDATE auto_reload_live_items SET state=$2,reason=$3,processed_seq=$4,last_evaluation_at=now()
          WHERE id=$1`, [item.id, state, reason, item.requested_seq]);
      };
      if (attempt && attempt.state !== "completed" && attempt.state !== "not_submitted") {
        attempt = await recover(q, item, attempt);
        if (attempt.state === "not_submitted") return;
        if (attempt.state !== "completed") {
          await finish("pending_reconciliation", "Submission outcome is uncertain; no helper retry or replacement is allowed");
          return;
        }
      }
      try {
        const proof = await fresh(q, item);
        const threshold = await policyThreshold(q,item);
        if (!item.armed || (attempt && attempt.episode === item.episode)) {
          if (!attempt || !canRearmLiveReload({ state: attempt.state, beforeIds: attempt.before_ids, purchasedIds: attempt.purchased_ids }, proof)) {
            await finish("waiting_replenishment", "Confirmed top-up awaits activation of its new allocation; queued or ambiguous allocations do not rearm");
            return;
          }
          await q.query("UPDATE auto_reload_live_items SET episode=episode+1,armed=true WHERE id=$1", [item.id]);
          // A 90%-consumed callback can be the first observation after the
          // purchased allocation activated. Its exact NEW identity proves the
          // cycle, even if no observer caught its earlier >10% state.
          if (proof.remainingPercent > threshold) await finish("armed", "Purchased allocation is now active; waiting for subsequent depletion");
          else await q.query(`UPDATE auto_reload_live_items SET state='armed',reason='Purchased allocation activation verified; fresh depletion evaluation queued',
            last_evaluation_at=now() WHERE id=$1`, [item.id]);
          return;
        }
        if (proof.remainingPercent > threshold) {
          await finish("above_threshold", "Fresh aggregate usable data is above the subscriber threshold");
          return;
        }
        const attemptId = randomUUID();
        const intentId = `live-test:${config.key}:${item.id}:${item.episode}`;
        // Separate committed connection while the pinned outer transaction
        // holds ONLY advisory locks. This monotonic marker survives ALL outer
        // rollback/crash paths. Never call the helper again for this episode.
        const marker = await deps.pool.query(`INSERT INTO auto_reload_live_attempts
          (id,item_id,episode,intent_id,source,before_ids,amount,currency)
          VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(item_id,episode) DO NOTHING RETURNING id`,
        [attemptId, item.id, item.episode, intentId, item.last_source, JSON.stringify(proof.allIds), item.snapshot.amount, item.snapshot.currency]);
        if (!marker.rowCount) { await finish("pending_reconciliation", "An existing helper-start fence prevents another attempt"); return; }
        const beforeSubmit: NonNullable<TopUpOptions["beforeSubmit"]> = async context => {
          // context.subscriptionId is the NEW reservation, never the base.
          if (context.lineId !== item.snapshot.lineId || context.planId !== item.snapshot.planId ||
              context.amount !== item.snapshot.amount || context.currency !== item.snapshot.currency) {
            throw new LiveReloadBlocked("Shared helper target or price differs from the approved snapshot");
          }
          const final = await fresh(q, item);
          if (final.remainingPercent > await policyThreshold(q,item)) throw new LiveReloadBlocked("Fresh final balance is above the authorized threshold");
          await deps.pool.query("UPDATE auto_reload_live_attempts SET subscription_id=$2 WHERE id=$1", [attemptId, context.subscriptionId]);
        };
        try {
          const result = await deps.purchase(item.user_id, { userId: item.user_id, role: "automation" }, "auto_reload",
            { intentId, beforeSubmit, target: target(item) });
          if (result.oxioPlan.outcome !== "attached") throw new LiveReloadBlocked("Positive carrier top-up confirmation is unavailable");
        } catch (error) {
          if (error instanceof TopUpError && error.definitelyNotSubmitted) {
            await notSubmitted(q, item, attemptId);
            return;
          }
          // Even errors before reservation may be ambiguous. The shared helper
          // can void-and-replace; NEVER invoke it for this intent a second time.
        }
        attempt = await reconcile(q, { id: attemptId, intent_id: intentId, state: "pending_reconciliation" });
        await q.query("UPDATE auto_reload_live_items SET armed=false WHERE id=$1", [item.id]);
        await q.query("UPDATE auto_reload_live_attempts SET state='pending_reconciliation' WHERE id=$1 AND state='helper_started'", [attemptId]);
        await finish(attempt.state === "completed" ? "completed" : "pending_reconciliation",
          attempt.state === "completed" ? (attempt.notification_confirmed ?
            "Carrier count increase, mock-payment order and customer notification confirmed" :
            "Carrier count increase and mock-payment order confirmed; customer notification not yet evidenced") :
            "Helper started; outcome requires read-only reconciliation. No replacement will be submitted");
      } catch (error) { await finish("blocked", safeReason(error)); }
    });
  }
  async function drain() {
    configured();
    if (!await schemaReady()) return;
    const config = configured();
    const pending = await deps.pool.query(`SELECT DISTINCT i.id FROM auto_reload_live_items i
      JOIN auto_reload_live_attempts a ON a.item_id=i.id WHERE i.test_key=$1
      AND (a.state IN ('helper_started','pending_reconciliation') OR (a.state='completed' AND NOT a.notification_confirmed))
      AND a.next_reconcile_at<=now() LIMIT 5`, [config.key]);
    for (const item of pending.rows) await recoverPending(item.id);
    const run = (await deps.pool.query("SELECT cancelled_at FROM auto_reload_live_runs WHERE test_key=$1", [config.key])).rows[0];
    if (run?.cancelled_at) return;
    // Resume only the original durable cue whose latest exact attempt has
    // positive no-POST evidence. This is not balance polling or a retry of an
    // unknown submission. Fresh ownership/consent/price/balance checks and a
    // NEW durable intent remain mandatory after the one-minute backoff.
    await transaction(async q => {
      await activeRun(q, configured());
      await q.query(`UPDATE auto_reload_live_items i SET requested_seq=requested_seq+1,state='eligible',
        reason='Original cue resumed after verified no-submission backoff'
        WHERE i.test_key=$1 AND i.state='retry_wait'
          AND EXISTS(SELECT 1 FROM auto_reload_live_attempts a
            WHERE a.id=(SELECT latest.id FROM auto_reload_live_attempts latest
              WHERE latest.item_id=i.id ORDER BY latest.episode DESC LIMIT 1)
            AND a.state='not_submitted' AND a.next_reconcile_at<=now())`, [config.key]);
    });
    const items = await deps.pool.query(`SELECT id FROM auto_reload_live_items
      WHERE test_key=$1 AND requested_seq>processed_seq AND state<>'excluded' ORDER BY last_callback_at NULLS FIRST,id LIMIT 5`, [config.key]);
    for (const item of items.rows) await evaluateItem(item.id);
  }
  async function observe(value: unknown): Promise<boolean> {
    const gate = configuration();
    if (!gate.config) return false;
    const event = liveReloadCallback(value, gate.config);
    if (!event) return false;
    // Enrollment happens only on startup/manual evaluation/authenticated cues,
    // never from a periodic balance scan. Scope comes from config, not payload.
    await bootstrap();
    return transaction(async q => {
      const config = configured();
      await activeRun(q, config);
      // Configuration may have changed while bootstrap/locks were awaited.
      // Never carry a cue authorized for old trigger/brand scope into a new run.
      if (!liveReloadCallback(value, config)) return false;
      const item = (await q.query(`SELECT id FROM auto_reload_live_items
        WHERE test_key=$1 AND carrier_line_id=$2 AND state<>'excluded'`, [config.key, event.lineId])).rows[0];
      if (!item) return false;
      const hash = createHash("sha256").update(`${config.key}:${event.eventId}`).digest("hex");
      const inserted = await q.query(`INSERT INTO auto_reload_live_wakeups(item_id,event_hash)
        VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING item_id`, [item.id, hash]);
      if (inserted.rowCount) await q.query(`UPDATE auto_reload_live_items SET requested_seq=requested_seq+1,
        last_source='callback',last_callback_at=now() WHERE id=$1`, [item.id]);
      return true; // Durable scoped cue only, not a general provider receipt claim.
    });
  }
  async function status(userId?: string) {
    const gate = configuration();
    if (!gate.config) return unavailable(gate.reason!);
    if (!deps.carrierReady()) return unavailable("Verified production carrier configuration is unavailable");
    try {
      if (!await schemaReady()) return unavailable("Live automatic reload schema is unavailable; Publish the additive schema");
      const run = (await deps.pool.query("SELECT * FROM auto_reload_live_runs WHERE test_key=$1", [gate.config.key])).rows[0];
      if (!run) return unavailable("Approved live automatic reload has not initialized");
      const c = gate.config;
      if (run.test_key !== c.key || run.brand_id !== c.brandId || run.trigger_id !== c.triggerId ||
          run.usage_trigger_id !== c.usageTriggerId || iso(run.expires_at) !== iso(c.expiresAt)) return unavailable("Durable authorization configuration mismatch");
      const rows = (await deps.pool.query(`SELECT i.id,i.state,i.reason,i.last_callback_at,i.last_evaluation_at,
        a.state AS attempt_state,a.amount,a.currency,a.order_id,
        (SELECT count(*)::int FROM auto_reload_live_attempts x WHERE x.item_id=i.id AND x.state='completed') AS completed
        FROM auto_reload_live_items i LEFT JOIN LATERAL
          (SELECT * FROM auto_reload_live_attempts x WHERE x.item_id=i.id ORDER BY episode DESC LIMIT 1) a ON true
        WHERE i.test_key=$1 AND ($2::varchar IS NULL OR i.user_id=$2) ORDER BY i.created_at,i.id`, [c.key, userId ?? null])).rows;
      const latest = (key: string) => rows.reduce<string | null>((acc, row) => {
        const value = iso(row[key]); return value && (!acc || value > acc) ? value : acc;
      }, null);
      const pending = rows.filter(r => ["helper_started", "pending_reconciliation"].includes(r.attempt_state)).length;
      const blocked = rows.filter(r => ["blocked", "excluded"].includes(r.state)).length;
      return { ...unavailable(""), available: true, state: run.cancelled_at ? "cancelled" : "active",
        reason: run.cancelled_at ? "Cancelled for future submissions; already-started purchases remain tracked" : null,
        expiresAt: iso(run.expires_at), cohortCount: rows.length,
        eligibleCount: rows.filter(r => r.state !== "excluded" && r.state !== "blocked").length,
        completedCount: rows.reduce((sum, r) => sum + r.completed, 0), pendingCount: pending, blockedCount: blocked,
        lastCallbackAt: latest("last_callback_at"), lastEvaluationAt: latest("last_evaluation_at"),
        canEvaluate: userId === undefined && !run.cancelled_at, canCancel: userId === undefined && !run.cancelled_at,
        items: rows.map(r => ({ reference: r.id,
          state: ["helper_started", "pending_reconciliation"].includes(r.attempt_state) ? "pending_reconciliation" : r.state,
          reason: r.reason, amount: r.amount ?? null, currency: r.currency ?? null,
          orderId: r.order_id ? String(r.order_id) : null, completedCount: r.completed })) };
    } catch { return unavailable("Live automatic reload status is unavailable; no purchase was authorized"); }
  }
  async function cancel() {
    configured();
    if (!await schemaReady()) throw new LiveReloadBlocked("Live automatic reload schema is unavailable");
    await transaction(async q => {
      await activeRun(q);
      await q.query("UPDATE auto_reload_live_runs SET cancelled_at=now() WHERE test_key=$1", [configured().key]);
    });
    return status();
  }
  return { bootstrap, drain, observe, status, cancel, evaluateItem,
    evaluate: async () => { await bootstrap("manual"); await drain(); return status(); } };
}
function safeReason(error: unknown) {
  return error instanceof LiveReloadBlocked ? error.message : "Fresh carrier or database evidence is unavailable; purchase blocked";
}
export const liveReloadService = createLiveReloadService({
  pool: applicationPool, env: () => process.env, readCarrier: getLiveReloadCarrierSnapshot,
  purchase: performGlobalPaygTopUp, verifiedPlan: isVerifiedOxioPlanId,
  carrierReady: () => {
    const config = getOxioConfig();
    return config.configured && config.environment === "production" && config.baseUrl === "https://api.brandvno.com";
  },
});
let started = false;
export async function startLiveReloadService(): Promise<void> {
  if (started || !liveReloadConfiguration(process.env).config) return;
  started = true;
  try { await liveReloadService.bootstrap("startup"); }
  catch { console.warn("[live-auto-reload] initialization blocked; no automatic purchase authorized"); return; }
  let busy = false;
  const tick = async () => {
    if (busy || !liveReloadConfiguration(process.env).config) return;
    busy = true;
    try { await liveReloadService.drain(); }
    catch { console.warn("[live-auto-reload] scoped queue drain blocked"); }
    finally { busy = false; }
  };
  // Poll ONLY durable cue work, never balances without a queued cue. No general
  // worker or fulfillment recovery is enabled by the scoped jobs-pause exception.
  const timer = setInterval(() => void tick(), 10_000);
  timer.unref();
  void tick();
}