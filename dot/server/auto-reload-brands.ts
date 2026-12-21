import { applicationPool } from "@shared/db";
import type { PoolClient } from "pg";
import { createLiveReloadService } from "./auto-reload-live-test";
import { automaticReloadRuntimeBlocker, LiveReloadBlocked, type LiveReloadConfig } from "./auto-reload-live-test-decision";
import { getLiveReloadCarrierSnapshot, getOxioConfig } from "./oxio-client";
import { performGlobalPaygTopUp } from "./topup";
import { isVerifiedOxioPlanId } from "./oxio-plan-attach";
import { usageReceiverReadiness } from "./oxio-usage-receiver";

export type BrandReloadRow = {
  scope_id: string; local_brand_id: string | null; environment: string; name: string;
  enabled: boolean; version: number; carrier_brand_id: string | null;
  trigger_id: string | null; usage_trigger_id: string | null; run_key: string;
};
export async function ensureBrandReloadDefaults() {
  const environment = getOxioConfig().environment;
  // Insert-only defaults cover old brands and future brands without enrollment.
  await applicationPool.query(`INSERT INTO auto_reload_brand_settings(scope_id,local_brand_id,environment)
    SELECT $1||':'||id,id,$1 FROM brands ON CONFLICT DO NOTHING`, [environment]);
  await applicationPool.query(`INSERT INTO auto_reload_brand_settings(scope_id,environment)
    VALUES($1||':native',$1) ON CONFLICT DO NOTHING`, [environment]);
  // Canonical lines, never a user's editable organization or the global brand default.
  await applicationPool.query(`UPDATE auto_reload_brand_settings b SET carrier_brand_id=x.carrier
    FROM (SELECT p.brand_id,min(l.brand_id) AS carrier FROM oxio_lines l
      JOIN user_subscriptions s ON s.id=l.subscription_id AND s.user_id=l.user_id
      JOIN plans p ON p.id=s.plan_id WHERE l.archived_at IS NULL AND l.oxio_environment=$1
      GROUP BY p.brand_id HAVING count(DISTINCT l.brand_id)=1 AND bool_and(l.brand_id IS NOT NULL)) x
    WHERE b.environment=$1 AND b.local_brand_id IS NOT DISTINCT FROM x.brand_id
      AND b.carrier_brand_id IS NULL AND b.version=1`, [environment]);
  // The prior binding is compatibility data, not an allowlist or an activation key.
  if (environment === "production") {
    await applicationPool.query(`UPDATE auto_reload_brand_settings SET trigger_id=$2,usage_trigger_id=$3
      WHERE environment='production' AND version=1 AND carrier_brand_id=$1 AND trigger_id IS NULL AND usage_trigger_id IS NULL`,
    [process.env.OXIO_AUTO_RELOAD_LIVE_TEST_BRAND_ID || null,
      process.env.OXIO_AUTO_RELOAD_LIVE_TEST_TRIGGER_ID || null,
      process.env.OXIO_AUTO_RELOAD_LIVE_TEST_USAGE_TRIGGER_ID || null]);
    // Preserve the old operator's explicit cancellation for affected populations.
    await applicationPool.query(`UPDATE auto_reload_brand_settings b SET enabled=false,version=version+1
      WHERE b.environment='production' AND b.version=1 AND EXISTS(
        SELECT 1 FROM auto_reload_live_runs r WHERE r.slot=1 AND r.brand_id=b.carrier_brand_id
          AND r.cancelled_at IS NOT NULL)`);
  }
}
export async function listBrandReloadRows(organizationId: string | null) {
  await ensureBrandReloadDefaults();
  return (await applicationPool.query<BrandReloadRow>(`SELECT s.*,coalesce(b.name,'Unbranded individual lines') AS name
    FROM auto_reload_brand_settings s LEFT JOIN brands b ON b.id=s.local_brand_id
    WHERE s.environment=$1 AND ($2::varchar IS NULL OR b.organization_id=$2)
    ORDER BY b.name NULLS LAST`, [getOxioConfig().environment, organizationId])).rows;
}
export function brandReloadBlocker(row: BrandReloadRow) {
  if (!row.enabled) return "Automatic top-ups are paused for this brand";
  if (!row.carrier_brand_id) return "Carrier brand mapping is missing";
  if (!row.trigger_id || !row.usage_trigger_id) return "Usage trigger binding is missing";
  if (!usageReceiverReadiness().authenticationConfigured) return "Webhook authentication is not configured for this environment";
  return automaticReloadRuntimeBlocker(process.env);
}
export function brandReloadService(row: BrandReloadRow) {
  const config: LiveReloadConfig = { key: row.run_key, brandId: row.carrier_brand_id!,
    triggerId: row.trigger_id!, usageTriggerId: row.usage_trigger_id!,
    localBrandId: row.local_brand_id, managed: true, expiresAt: null, evaluateOnStart: false };
  return createLiveReloadService({
    pool: applicationPool, env: () => process.env,
    configuration: () => {
      const reason = brandReloadBlocker({...row,enabled:true});
      return { config: reason ? null : config, reason };
    },
    assertPolicy: async (q, current) => {
      const fresh = (await q.query(`SELECT s.*,b.status AS brand_status,o.status AS org_status
        FROM auto_reload_brand_settings s LEFT JOIN brands b ON b.id=s.local_brand_id
        LEFT JOIN organizations o ON o.id=b.organization_id WHERE s.scope_id=$1`, [row.scope_id])).rows[0];
      if (!fresh?.enabled || fresh.version !== row.version || fresh.run_key !== current.key ||
          fresh.environment !== getOxioConfig().environment ||
          (row.local_brand_id && (fresh.brand_status !== "active" || fresh.org_status === "suspended" || fresh.org_status === "inactive"))) {
        throw new LiveReloadBlocked("Brand policy, organization status or integration scope changed");
      }
    },
    readCarrier: getLiveReloadCarrierSnapshot, purchase: performGlobalPaygTopUp,
    verifiedPlan: isVerifiedOxioPlanId,
    carrierReady: () => { const c = getOxioConfig(); return c.configured && c.environment === "production" && c.baseUrl === "https://api.brandvno.com"; },
  });
}
export function brandReloadView(row: BrandReloadRow) {
  return { id: row.scope_id, name: row.name, enabled: row.enabled, version: row.version,
    environment: row.environment, carrierBrandId: row.carrier_brand_id,
    triggerId: row.trigger_id, usageTriggerId: row.usage_trigger_id,
    thresholdPercent: 10, reloadGB: 1, readinessReason: brandReloadBlocker(row) };
}
export async function getBrandReloadSelfStatus(userId: string) {
  const rows = await listBrandReloadRows(null);
  const scopes = (await applicationPool.query(`SELECT DISTINCT p.brand_id FROM oxio_lines l
    JOIN user_subscriptions s ON s.id=l.subscription_id AND s.user_id=l.user_id
    JOIN plans p ON p.id=s.plan_id WHERE l.user_id=$1 AND l.archived_at IS NULL AND l.oxio_environment=$2`,
    [userId,getOxioConfig().environment])).rows;
  const owned = rows.filter(r=>scopes.some(s=>s.brand_id===r.local_brand_id));
  const statuses = await Promise.all(owned.map(r=>brandReloadService(r).status(userId)));
  const base = statuses[0] ?? await brandReloadService({
    scope_id:"none",local_brand_id:null,environment:getOxioConfig().environment,name:"",
    enabled:true,version:1,carrier_brand_id:null,trigger_id:null,usage_trigger_id:null,run_key:"",
  }).status(userId);
  const available = owned.some((r,i)=>r.enabled && statuses[i].available && statuses[i].eligibleCount>0);
  return {...base,available,state:available?"active":"awaiting_setup",
    reason:available?null:owned.map(r=>brandReloadBlocker(r)).filter(Boolean).join("; ")||base.reason,
    items:statuses.flatMap(s=>s.items),
    cohortCount:statuses.reduce((n,s)=>n+s.cohortCount,0),
    completedCount:statuses.reduce((n,s)=>n+s.completedCount,0),
    pendingCount:statuses.reduce((n,s)=>n+s.pendingCount,0),
    canEvaluate:false,canCancel:false};
}
export async function editBrandReload(row: BrandReloadRow, actorId: string, edit: {
  version: number; enabled?: boolean; carrierBrandId?: string | null; triggerId?: string | null; usageTriggerId?: string | null;
}) {
  const q = await applicationPool.connect();
  try {
    await q.query("BEGIN");
    await q.query("SET LOCAL lock_timeout='5s'");
    await q.query("SELECT pg_advisory_xact_lock(884,1)");
    const current = (await q.query("SELECT * FROM auto_reload_brand_settings WHERE scope_id=$1 FOR UPDATE", [row.scope_id])).rows[0];
    if (!current || current.version !== edit.version) throw new LiveReloadBlocked("Settings changed; reload before saving");
    const carrier = edit.carrierBrandId === undefined ? current.carrier_brand_id : edit.carrierBrandId;
    const trigger = edit.triggerId === undefined ? current.trigger_id : edit.triggerId;
    const usage = edit.usageTriggerId === undefined ? current.usage_trigger_id : edit.usageTriggerId;
    if (carrier !== current.carrier_brand_id && (await q.query("SELECT 1 FROM auto_reload_live_items WHERE test_key=$1 LIMIT 1", [row.run_key])).rowCount) {
      throw new LiveReloadBlocked("Carrier mapping has purchase history; reconcile before changing it");
    }
    await q.query(`UPDATE auto_reload_brand_settings SET enabled=$2,carrier_brand_id=$3,
      trigger_id=$4,usage_trigger_id=$5,version=version+1,updated_at=now(),updated_by=$6 WHERE scope_id=$1`,
    [row.scope_id, edit.enabled ?? current.enabled, carrier, trigger, usage, actorId]);
    if (carrier && carrier !== current.carrier_brand_id) {
      // Item history already forbids rebinding above. Keep an empty run and its
      // cancellation state, but atomically reconcile its exact carrier identity.
      await q.query("UPDATE auto_reload_live_runs SET brand_id=$2 WHERE test_key=$1",
        [current.run_key,carrier]);
    }
    if (trigger !== current.trigger_id || usage !== current.usage_trigger_id) {
      // Old trigger cues must not run under a new binding, but intents remain.
      await q.query("UPDATE auto_reload_live_items SET processed_seq=requested_seq WHERE test_key=$1", [row.run_key]);
      if (trigger && usage) await q.query("UPDATE auto_reload_live_runs SET trigger_id=$2,usage_trigger_id=$3 WHERE test_key=$1",
        [row.run_key, trigger, usage]);
    }
    await q.query("COMMIT");
  } catch (e) { await q.query("ROLLBACK"); throw e; } finally { q.release(); }
}
export async function observeBrandReload(value: unknown): Promise<boolean> {
  if (automaticReloadRuntimeBlocker(process.env)) return false;
  let accepted = false;
  for (const row of await listBrandReloadRows(null)) {
    if (brandReloadBlocker(row)) continue;
    if (await brandReloadService(row).observe(value)) accepted = true;
  }
  return accepted;
}
let started = false;
export async function startBrandReloadService() {
  if (started || automaticReloadRuntimeBlocker(process.env)) return;
  started = true;
  let busy = false;
  const tick = async () => {
    if (busy || automaticReloadRuntimeBlocker(process.env)) return;
    busy = true;
    try {
      for (const row of await listBrandReloadRows(null)) {
        // Only drain durable cues. Never periodically poll balances to buy plans.
        if (brandReloadBlocker({...row,enabled:true})) continue;
        try { const service = brandReloadService(row); if (row.enabled) await service.bootstrap(); await service.drain(); }
        catch { console.warn("[auto-reload] brand queue unavailable; no bypass permitted"); }
      }
    } catch { console.warn("[auto-reload] brand settings unavailable"); }
    finally { busy = false; }
  };
  const timer = setInterval(() => void tick(), 10_000); timer.unref();
  await tick();
}
