import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { applicationPool } from "@shared/db";
import type { AutoReloadPolicy, AutoReloadPolicyEdit, AutoReloadState, AutoReloadHistory } from "@shared/auto-reload";
import { getOxioConfig } from "./oxio-client";
import { decideEpisode, fixtureModeEnabled, limitReason, periodStart, priceMinor, type FixtureObservation } from "./auto-reload-decision";
import { notifyOperational, notifyUser } from "./notification-targeting";
import { usageReceiverReadiness } from "./oxio-usage-receiver";

export class AutoReloadError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
type Queryable = Pick<PoolClient, "query">;
interface PolicyRow {
  user_id: string; version: number; enabled: boolean; threshold_percent: 10 | 20 | 30;
  max_reloads: number | null; max_spend_minor: number | null; reset_period: "day" | "month"; updated_at: Date;
}
interface Line {
  id: string; line_id: string; brand_id: string; user_id: string; oxio_environment: string;
  plan_id: string; price: string; currency: string;
}
function policyView(row: PolicyRow): AutoReloadPolicy {
  return {
    version: row.version, enabled: row.enabled, thresholdPercent: row.threshold_percent, reloadGB: 1,
    maxReloads: row.max_reloads, maxSpendMinor: row.max_spend_minor,
    resetPeriod: row.reset_period, updatedAt: new Date(row.updated_at).toISOString(),
  };
}
export async function inAutoReloadTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await applicationPool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}
async function ensurePolicy(q: Queryable, userId: string): Promise<void> {
  // Defaults are insert-only. Never resets opt-outs or explicit edits.
  await q.query("INSERT INTO auto_reload_policies(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
}
async function lockedPolicy(q: Queryable, userId: string): Promise<AutoReloadPolicy> {
  await ensurePolicy(q, userId);
  const result = await q.query<PolicyRow>("SELECT * FROM auto_reload_policies WHERE user_id=$1 FOR UPDATE", [userId]);
  return policyView(result.rows[0]);
}
async function lockPolicyMutation(q: Queryable, userId: string): Promise<void> {
  // Preferences/fixture balances linearize against the ENTIRE irreversible
  // boundary, not an early read. Never return "disabled" while a new submit
  // can still begin under a previously checked preference.
  await q.query("SET LOCAL lock_timeout='5s'");
  await q.query("SELECT pg_advisory_xact_lock(881,hashtext($1))", [userId]);
}
async function withSubmissionLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const client = await applicationPool.connect();
  let locked = false;
  try {
    const result = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(881,hashtext($1)) AS acquired", [userId]);
    locked = result.rows[0].acquired;
    if (!locked) throw new AutoReloadError("Automatic submission is already being modified", 409);
    return await fn();
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(881,hashtext($1))", [userId]).catch(() => {});
    client.release();
  }
}
async function eligibleLines(q: Queryable, userId: string): Promise<Line[]> {
  const result = await q.query<Line>(
    `SELECT l.id,l.line_id,l.brand_id,l.user_id,l.oxio_environment,p.id AS plan_id,p.price,p.currency
     FROM oxio_lines l
     JOIN users u ON u.id=l.user_id
     JOIN user_subscriptions s ON s.id=l.subscription_id AND s.user_id=l.user_id
     JOIN plans p ON p.id=s.plan_id
     WHERE l.user_id=$1 AND l.oxio_environment=$2 AND l.archived_at IS NULL
       AND l.line_id IS DISTINCT FROM $3 AND l.brand_id IS NOT NULL
       AND upper(l.status) IN ('ACTIVE','ACTIVATED') AND u.enabled IS NOT FALSE
        AND s.status='active'
       AND COALESCE(s.metadata->>'topUp','false') <> 'true'
       AND p.status='active'
       AND p.plan_identifier='PLAN-PAYG-GLOBAL-001'
       AND p.general_data_amount=1 AND upper(p.general_data_unit)='GB'`,
    [userId, getOxioConfig().environment, process.env.OXIO_DEMO_REFERENCE_LINE_ID || null],
  );
  return result.rows;
}
async function reservedTotals(q: Queryable, userId: string, start: Date, excludeId?: string) {
  const result = await q.query<{ count: string; spend: string; currencies: string[] }>(
    `SELECT count(*) AS count,coalesce(sum(price_minor),0) AS spend,
       coalesce(array_agg(DISTINCT currency),'{}') AS currencies
     FROM auto_reload_intents WHERE user_id=$1 AND created_at >= $2
       AND status IN ('reserved','submitted','simulated','pending_reconciliation')
       AND ($3::uuid IS NULL OR id <> $3::uuid)`, [userId, start, excludeId ?? null],
  );
  const row = result.rows[0];
  return { count: Number(row.count), spend: Number(row.spend), currencies: row.currencies };
}
export async function getAutoReloadState(userId: string): Promise<AutoReloadState> {
  return inAutoReloadTransaction(async (q) => {
    const policy = await lockedPolicy(q, userId);
    const lines = await eligibleLines(q, userId);
    const eligible = lines.length === 1 && priceMinor(lines[0].price) !== null && /^[A-Z]{3}$/.test(lines[0].currency || "");
    const start = periodStart(policy.resetPeriod);
    const reserved = await reservedTotals(q, userId, start);
    const historyResult = await q.query(
      `SELECT id,created_at,status,reason,price_minor,currency FROM auto_reload_intents
       WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 30`, [userId],
    );
    const history: AutoReloadHistory[] = historyResult.rows.map((row) => ({
      id: row.id, createdAt: new Date(row.created_at).toISOString(), status: row.status,
      reason: row.reason, priceMinor: row.price_minor, currency: row.currency,
      paymentMode: "test", carrierMode: "simulated", reloadGB: 1,
    }));
    const receiver = usageReceiverReadiness();
    // Credential configuration is not provider receipt or purchase readiness.
    // Fixture readiness is intentionally never promoted to live readiness.
    return {
      policy, readiness: !policy.enabled ? "disabled" : !eligible ? "ineligible" : "awaiting_provider_setup",
      blockedReason: !policy.enabled ? "Auto-reload is disabled" : !eligible ?
        "Requires one owned active line with an active 1 GB Global PAYG subscription and valid price" :
        `${receiver.authenticationConfigured ? "Webhook Basic authentication is configured." : "Webhook Basic authentication is not configured."} General provider certification is unverified. Brand-scoped automatic execution readiness is shown separately in live status.`,
      providerContract: "unverified",
      receiver: {
        authenticationConfigured: receiver.authenticationConfigured,
        receiptReady: receiver.receiptReady,
        automaticPurchaseReady: receiver.automaticPurchaseReady,
      },
      funding: { mode: "mock", status: "ready", label: "Test saved method — always approved; no card collected", collectsRealMoney: false },
      history,
      limits: { periodStart: start.toISOString(), reloadsReserved: reserved.count, spendReservedMinor: reserved.spend,
        currency: reserved.currencies.length === 1 ? reserved.currencies[0] : eligible ? lines[0].currency : null },
      lastEligibility: history[0]?.reason ?? null,
      nextEligibility: "Live delivery awaits verified provider setup. Fixture recovery requires a new usable allocation above the threshold; pending work blocks new reloads.",
    };
  });
}
export async function editAutoReloadPolicy(userId: string, edit: AutoReloadPolicyEdit): Promise<AutoReloadState> {
  await inAutoReloadTransaction(async (q) => {
    await lockPolicyMutation(q, userId);
    const current = await lockedPolicy(q, userId);
    if (edit.version !== current.version) throw new AutoReloadError("Preferences changed; reload and try again", 409);
    const next = { ...current, ...edit };
    await q.query(
      `UPDATE auto_reload_policies SET version=version+1,enabled=$2,threshold_percent=$3,
       max_reloads=$4,max_spend_minor=$5,reset_period=$6,updated_at=now() WHERE user_id=$1`,
      [userId, next.enabled, next.thresholdPercent, next.maxReloads, next.maxSpendMinor, next.resetPeriod],
    );
    await q.query(
      "INSERT INTO auto_reload_policy_audit(user_id,version,actor_id,change) VALUES($1,$2,$1,$3::jsonb)",
      [userId, current.version + 1, JSON.stringify(edit)],
    );
  });
  if (edit.enabled === false) await notifyUser(userId, {
    category: "account", title: "Auto-reload paused",
    message: "New automatic submissions are disabled. Any already submitted work remains tracked for reconciliation. Manual top-ups are still available.",
    metadata: { source: "auto_reload", paymentMode: "test", settlementStatus: "simulated" },
  });
  return getAutoReloadState(userId);
}

export interface FixtureDelivery {
  deliveryKey: string; lineKey: string; sequence: number; allocationKey: string;
  remainingPercent: number; usable: boolean; observedAt: string;
}
/**
 * Explicitly labelled internal fixture ingress. Its schema is not Dot's.
 * Owner identity is always the authenticated operator, never a body field.
 * Inbox and fresh fixture observation are committed before acknowledging.
 */
export async function receiveAutoReloadFixture(userId: string, input: FixtureDelivery) {
  if (!fixtureModeEnabled()) throw new AutoReloadError("Controlled fixtures are disabled", 503);
  return inAutoReloadTransaction(async (q) => {
    await lockPolicyMutation(q, userId);
    await lockedPolicy(q, userId);
    const lines = await eligibleLines(q, userId);
    if (lines.length !== 1 || lines[0].id !== input.lineKey) throw new AutoReloadError("Owned eligible line not found", 404);
    const line = lines[0];
    const hash = createHash("sha256").update(JSON.stringify({
      lineKey: input.lineKey, sequence: input.sequence, allocationKey: input.allocationKey,
      remainingPercent: input.remainingPercent, usable: input.usable, observedAt: input.observedAt,
    })).digest("hex");
    const inserted = await q.query<{ id: string }>(
      `INSERT INTO auto_reload_inbox(id,user_id,line_key,environment,brand_id,delivery_key,payload_hash,sequence)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(environment,brand_id,delivery_key) DO NOTHING RETURNING id`,
      [randomUUID(), userId, line.id, line.oxio_environment, line.brand_id, input.deliveryKey, hash, input.sequence],
    );
    if (!inserted.rowCount) {
      const existing = await q.query(
        "SELECT id,user_id,payload_hash FROM auto_reload_inbox WHERE environment=$1 AND brand_id=$2 AND delivery_key=$3",
        [line.oxio_environment, line.brand_id, input.deliveryKey],
      );
      if (existing.rows[0]?.user_id !== userId || existing.rows[0]?.payload_hash !== hash) {
        throw new AutoReloadError("Delivery identity conflicts with existing evidence", 409);
      }
      return { id: existing.rows[0].id, duplicate: true, mode: "simulated" as const };
    }
    // Reordered low observations cannot replace a later recovery/new stack.
    await q.query(
      `INSERT INTO auto_reload_fixture_balances(line_key,user_id,environment,brand_id,sequence,allocation_key,remaining_percent,usable,observed_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT(line_key) DO UPDATE SET sequence=excluded.sequence,allocation_key=excluded.allocation_key,
       remaining_percent=excluded.remaining_percent,usable=excluded.usable,observed_at=excluded.observed_at,updated_at=now()
       WHERE auto_reload_fixture_balances.sequence < excluded.sequence
         AND auto_reload_fixture_balances.user_id=excluded.user_id
         AND auto_reload_fixture_balances.environment=excluded.environment
         AND auto_reload_fixture_balances.brand_id=excluded.brand_id`,
      [line.id, userId, line.oxio_environment, line.brand_id, input.sequence, input.allocationKey,
        input.remainingPercent, input.usable, input.observedAt],
    );
    return { id: inserted.rows[0].id, duplicate: false, mode: "simulated" as const };
  });
}

async function observationFor(q: Queryable, line: Line): Promise<FixtureObservation | null> {
  const result = await q.query(
    `SELECT * FROM auto_reload_fixture_balances WHERE line_key=$1 AND user_id=$2 AND environment=$3 AND brand_id=$4`,
    [line.id, line.user_id, line.oxio_environment, line.brand_id],
  );
  const row = result.rows[0];
  return row ? {
    sequence: Number(row.sequence), allocationKey: row.allocation_key, remainingPercent: Number(row.remaining_percent),
    usable: row.usable, observedAt: new Date(row.observed_at),
  } : null;
}
export interface AutoReloadPurchase {
  intentId: string; userId: string; lineId: string; planId: string;
  priceMinor: number; currency: string;
  beforeSubmit: () => Promise<void>;
}
export interface AutoReloadPurchaseResult {
  status: "simulated" | "pending_reconciliation" | "failed";
  subscriptionId?: number;
}
export type AutoReloadExecutor = (input: AutoReloadPurchase) => Promise<AutoReloadPurchaseResult>;

/** Called at the shared purchase submission boundary, not just at receipt. */
async function recheckIntent(intentId: string): Promise<void> {
  await inAutoReloadTransaction(async (q) => {
    const loaded = await q.query("SELECT * FROM auto_reload_intents WHERE id=$1", [intentId]);
    const intent = loaded.rows[0];
    if (!intent) throw new AutoReloadError("Automatic intent missing", 409);
    const policy = await lockedPolicy(q, intent.user_id);
    if (!fixtureModeEnabled() || !policy.enabled || policy.version !== intent.policy_version) {
      throw new AutoReloadError("Automatic preferences changed before submission", 409);
    }
    const lines = await eligibleLines(q, intent.user_id);
    if (lines.length !== 1 || lines[0].id !== intent.line_key ||
        lines[0].plan_id !== intent.plan_id || priceMinor(lines[0].price) !== intent.price_minor || lines[0].currency !== intent.currency) {
      throw new AutoReloadError("Automatic line or price eligibility changed", 409);
    }
    const observation = await observationFor(q, lines[0]);
    const episode = await q.query("SELECT * FROM auto_reload_episodes WHERE line_key=$1", [intent.line_key]);
    const row = episode.rows[0];
    if (intent.status !== "reserved" || !row || row.generation !== intent.generation || !observation ||
        observation.sequence !== Number(row.last_sequence) ||
        decideEpisode(policy, { generation: row.generation, armed: true, allocationKey: row.allocation_key, lastSequence: 0 },
          observation, false) !== "purchase") {
      throw new AutoReloadError("Automatic balance or episode changed before submission", 409);
    }
    const limits = await reservedTotals(q, intent.user_id, periodStart(policy.resetPeriod), intent.id);
    const reason = limitReason(policy, limits, intent.price_minor, intent.currency);
    if (reason) throw new AutoReloadError(reason, 409);
    // A committed submitted marker is monotonic. Crashes after this point may
    // reconcile only; a lease expiry never authorizes a replacement attempt.
    await q.query("UPDATE auto_reload_intents SET status='submitted',updated_at=now() WHERE id=$1 AND status='reserved'", [intent.id]);
  });
}

export async function processAutoReloadInbox(inboxId: string, execute: AutoReloadExecutor, recoveringExpiredLease = false): Promise<void> {
  if (!fixtureModeEnabled()) throw new AutoReloadError("Controlled fixtures are disabled", 503);
  const claimed = await inAutoReloadTransaction(async (q) => {
    const loaded = await q.query("SELECT * FROM auto_reload_inbox WHERE id=$1", [inboxId]);
    let inbox = loaded.rows[0];
    if (!inbox || inbox.status === "processed" || inbox.status === "failed") return null;
    const policy = await lockedPolicy(q, inbox.user_id); // serializes limits across ALL user's lines
    inbox = (await q.query("SELECT * FROM auto_reload_inbox WHERE id=$1", [inboxId])).rows[0];
    if (!inbox || inbox.status === "processed" || inbox.status === "failed") return null;
    // Duplicate workers see existing intents and never execute again. Recovery
    // retains submitted/unknown work rather than interpreting lease time as no POST.
    const existing = await q.query("SELECT id,status FROM auto_reload_intents WHERE inbox_id=$1", [inbox.id]);
    if (existing.rowCount) {
      // A second delivery worker must not disturb a live owner's result.
      if (!recoveringExpiredLease && inbox.lease_until && new Date(inbox.lease_until).getTime() > Date.now()) return null;
      await q.query(
        `UPDATE auto_reload_intents SET status='pending_reconciliation',reason='Interrupted purchase requires reconciliation',updated_at=now()
         WHERE inbox_id=$1 AND status IN ('reserved','submitted')`, [inbox.id],
      );
      await q.query("UPDATE auto_reload_inbox SET status='processed',reason='Intent already exists' WHERE id=$1", [inbox.id]);
      return null;
    }
    const finish = async (reason: string) => {
      await q.query("UPDATE auto_reload_inbox SET status='processed',reason=$2,lease_until=NULL WHERE id=$1", [inbox.id, reason]);
      return null;
    };
    const lines = await eligibleLines(q, inbox.user_id);
    const line = lines[0];
    if (lines.length !== 1 || line.id !== inbox.line_key || line.brand_id !== inbox.brand_id ||
        line.oxio_environment !== inbox.environment) return finish("Line no longer eligible");
    const observation = await observationFor(q, line);
    if (!observation || observation.sequence !== Number(inbox.sequence)) return finish("Superseded or unavailable observation");
    await q.query("INSERT INTO auto_reload_episodes(line_key,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [line.id, inbox.user_id]);
    const episodeResult = await q.query("SELECT * FROM auto_reload_episodes WHERE line_key=$1 FOR UPDATE", [line.id]);
    const row = episodeResult.rows[0];
    if (row.user_id !== inbox.user_id) return finish("Episode ownership changed");
    const pending = await q.query(
      `SELECT 1 FROM auto_reload_intents WHERE user_id=$1 AND status IN ('reserved','submitted','pending_reconciliation') LIMIT 1`, [inbox.user_id],
    );
    const decision = decideEpisode(policy, {
      generation: row.generation, armed: row.armed, allocationKey: row.allocation_key, lastSequence: Number(row.last_sequence),
    }, observation, !!pending.rowCount);
    if (decision === "rearm") {
      await q.query(
        `UPDATE auto_reload_episodes SET armed=true,generation=generation+1,allocation_key=$2,last_sequence=$3,updated_at=now() WHERE line_key=$1`,
        [line.id, observation.allocationKey, observation.sequence],
      );
      return finish("Verified simulated recovery; next depletion may reload");
    }
    if (decision !== "purchase") {
      if (decision === "above_threshold" || decision === "already_consumed") {
        await q.query("UPDATE auto_reload_episodes SET last_sequence=$2,updated_at=now() WHERE line_key=$1", [line.id, observation.sequence]);
      }
      return finish(decision);
    }
    const amount = priceMinor(line.price);
    if (amount === null || !/^[A-Z]{3}$/.test(line.currency || "")) return finish("Price snapshot is unavailable");
    const start = periodStart(policy.resetPeriod);
    const totals = await reservedTotals(q, inbox.user_id, start);
    const blocked = limitReason(policy, totals, amount, line.currency);
    const id = randomUUID();
    await q.query(
      `INSERT INTO auto_reload_intents(id,inbox_id,user_id,line_key,generation,policy_version,status,reason,price_minor,currency,period_start,plan_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, inbox.id, inbox.user_id, line.id, row.generation, policy.version,
        blocked ? "limit_reached" : "reserved", blocked, amount, line.currency, start, line.plan_id],
    );
    // Consume the episode even when capped, so reset/threshold edits cannot
    // turn unchanged low BASE into another automatic purchase.
    await q.query(
      "UPDATE auto_reload_episodes SET armed=false,allocation_key=$2,last_sequence=$3,updated_at=now() WHERE line_key=$1",
      [line.id, observation.allocationKey, observation.sequence],
    );
    if (blocked) { await finish(blocked); return { blocked, userId: inbox.user_id }; }
    await q.query("UPDATE auto_reload_inbox SET status='processing',lease_until=now()+interval '5 minutes' WHERE id=$1", [inbox.id]);
    return { id, userId: inbox.user_id, lineId: line.line_id, planId: line.plan_id, priceMinor: amount, currency: line.currency };
  });
  if (!claimed) return;
  if ("blocked" in claimed) {
    await notifyUser(claimed.userId, { title: "Auto-reload limit reached", message: claimed.blocked!, category: "account",
      metadata: { paymentMode: "test", settlementStatus: "simulated", source: "auto_reload", carrierMode: "simulated" } });
    return;
  }
  let result: AutoReloadPurchaseResult;
  try {
    result = await withSubmissionLock(claimed.userId, () => execute({
      intentId: claimed.id, userId: claimed.userId, lineId: claimed.lineId, planId: claimed.planId,
      priceMinor: claimed.priceMinor, currency: claimed.currency, beforeSubmit: () => recheckIntent(claimed.id),
    }));
  } catch {
    const current = await applicationPool.query("SELECT status FROM auto_reload_intents WHERE id=$1", [claimed.id]);
    result = { status: current.rows[0]?.status === "reserved" ? "failed" : "pending_reconciliation" };
  }
  await inAutoReloadTransaction(async (q) => {
    await lockedPolicy(q, claimed.userId);
    const current = await q.query("SELECT status FROM auto_reload_intents WHERE id=$1 FOR UPDATE", [claimed.id]);
    // An executor cannot claim success without crossing the same boundary.
    if (result.status === "simulated" && current.rows[0]?.status !== "submitted") result = { status: "pending_reconciliation" };
    await q.query(
      "UPDATE auto_reload_intents SET status=$2,subscription_id=$3,reason=$4,updated_at=now() WHERE id=$1",
      [claimed.id, result.status, result.subscriptionId ?? null,
        result.status === "simulated" ? "Simulated 1 GB delivery; test payment only" :
          result.status === "failed" ? "Reload did not complete; no replacement purchase will be attempted for this episode" :
            "Delivery is uncertain; preserved for reconciliation"],
    );
    await q.query("UPDATE auto_reload_inbox SET status='processed',lease_until=NULL WHERE id=$1", [inboxId]);
  });
  await notifyUser(claimed.userId, {
    category: "account",
    metadata: { paymentMode: "test", settlementStatus: "simulated", source: "auto_reload", carrierMode: "simulated" },
    title: result.status === "simulated" ? "Test auto-reload complete" : "Auto-reload needs attention",
    message: result.status === "simulated" ?
      "Simulated 1 GB reload with a test saved method. No money collected; genuine carrier balances are unchanged." :
      "The automatic reload did not confirm delivery. Pending work is retained; no duplicate reload will be submitted.",
  });
  if (result.status !== "simulated") await notifyOperational({
    category: "system", title: "Auto-reload fixture requires review",
    metadata: { paymentMode: "test", settlementStatus: "simulated", source: "auto_reload", carrierMode: "simulated" },
    message: `A controlled automatic reload ended ${result.status}. Inspect scoped intent diagnostics; do not resubmit uncertain work.`,
  });
}

export async function drainAutoReloadInbox(execute: AutoReloadExecutor, batchSize = 5): Promise<number> {
  if (!fixtureModeEnabled()) return 0;
  // SKIP LOCKED leases bound each batch; crash recovery never creates new intents.
  const jobs = await applicationPool.query<{ id: string; prior_status: string }>(
    `WITH next AS (
       SELECT id,status AS prior_status FROM auto_reload_inbox WHERE (status='queued' AND available_at <= now())
          OR (status='processing' AND lease_until < now())
       ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
     ) UPDATE auto_reload_inbox i SET status='processing',attempts=attempts+1,lease_until=now()+interval '5 minutes'
       FROM next WHERE i.id=next.id RETURNING i.id,next.prior_status`, [Math.max(1, Math.min(10, batchSize))],
  );
  for (const job of jobs.rows) {
    try { await processAutoReloadInbox(job.id, execute, job.prior_status === "processing"); }
    catch {
      await applicationPool.query(
        `UPDATE auto_reload_inbox SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
         reason='Processing unavailable; retry is bounded',available_at=now()+interval '1 minute',lease_until=NULL WHERE id=$1`, [job.id],
      );
    }
  }
  return jobs.rowCount ?? 0;
}