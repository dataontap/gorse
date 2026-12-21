import {
  reconcileBossOrders, listSchedulableBossConfigs, listCatalogSyncConfigs, listWriteEnabledBossConfigs,
  expireInventoryHolds, syncBossCatalog,
} from "./boss-repository";
import type { BossEnvironment } from "@shared/schema";
import { runCatalogFulfillmentIntegrity } from "./catalog-fulfillment-integrity";
import { runServiceFulfillmentRecoveryPass } from "./service-fulfillment-worker";

let timer: NodeJS.Timeout | null = null;
let running = false;

export interface BossReconciliationDependencies {
  expireInventoryHolds: () => Promise<unknown>;
  listCatalogSyncConfigs: () => Promise<Array<{ brandId: string; environment: string }>>;
  syncBossCatalog: (brandId: string, environment: BossEnvironment) => Promise<unknown>;
  listSchedulableBossConfigs: () => Promise<Array<{ brandId: string; environment: string }>>;
  listWriteEnabledBossConfigs: () => Promise<Array<{ brandId: string; environment: string }>>;
  reconcileBossOrders: (
    brandId: string,
    environment: BossEnvironment,
    source: "scheduled" | "manual",
    limit: number,
  ) => Promise<unknown>;
  runCatalogFulfillmentIntegrity: (
    brandId: string, environment: BossEnvironment, options?: { batchSize?: number },
  ) => Promise<unknown>;
  runServiceFulfillmentRecoveryPass: (limit?: number) => Promise<unknown>;
}

const defaultDependencies: BossReconciliationDependencies = {
  expireInventoryHolds,
  listCatalogSyncConfigs,
  syncBossCatalog,
  listSchedulableBossConfigs,
  listWriteEnabledBossConfigs,
  reconcileBossOrders,
  runCatalogFulfillmentIntegrity,
  runServiceFulfillmentRecoveryPass,
};

/**
 * One scheduler pass, with domain operations injectable for deterministic
 * failure/concurrency tests.  The production default remains the repository
 * implementation; tests never need to start an interval or touch BOSS.
 */
export async function runBossReconciliationPass(
  dependencies: Partial<BossReconciliationDependencies> = {},
): Promise<void> {
  if (running) return;
  running = true;
  const deps = { ...defaultDependencies, ...dependencies };
  // Existing deterministic callers inject only the portions of the scheduler
  // they exercise. Do not let a newly-added recovery concern escape into a
  // real database/network path during those isolated passes.
  const isolated = Object.keys(dependencies).length > 0;
  try {
    await deps.expireInventoryHolds();
    const catalogConfigs = await deps.listCatalogSyncConfigs();
    for (const config of catalogConfigs) {
      try {
        await deps.syncBossCatalog(config.brandId, config.environment as BossEnvironment);
      } catch (error) {
        console.error(`[boss-catalog-sync] ${config.brandId}/${config.environment}: ${
          error instanceof Error ? error.message.slice(0, 300) : "failed"
        }`);
      }
    }
    const configs = await deps.listSchedulableBossConfigs();
    const writeConfigs = isolated && !dependencies.listWriteEnabledBossConfigs
      ? []
      : await deps.listWriteEnabledBossConfigs();
    for (const config of configs) {
      try {
        await deps.reconcileBossOrders(
          config.brandId,
          config.environment as BossEnvironment,
          "scheduled",
          25,
        );
      } catch (error) {
        console.error(`[boss-reconcile] ${config.brandId}/${config.environment}: ${
          error instanceof Error ? error.message.slice(0, 300) : "failed"
        }`);
      }
    }
    const integrityConfigs = [...new Map([...configs, ...writeConfigs]
      .map((config) => [`${config.brandId}:${config.environment}`, config])).values()];
    for (const config of integrityConfigs) {
      if (!isolated || dependencies.runCatalogFulfillmentIntegrity) try {
        // Observation-only scan: direct OCS/HSS remains closed without a
        // verified adapter contract, while BOSS/OXIO retries stay in the
        // existing fenced recovery worker.
        await deps.runCatalogFulfillmentIntegrity(
          config.brandId, config.environment as BossEnvironment, { batchSize: 25 },
        );
      } catch (error) {
        console.error(`[catalog-fulfillment-integrity] ${config.brandId}/${config.environment}: ${
          error instanceof Error ? error.message.slice(0, 300) : "failed"
        }`);
      }
    }
    if (!isolated || dependencies.runServiceFulfillmentRecoveryPass) try {
      await deps.runServiceFulfillmentRecoveryPass(25);
    } catch (error) {
      console.error(`[service-fulfillment-recovery] scheduled: ${
        error instanceof Error ? error.message.slice(0, 300) : "failed"
      }`);
    }
  } finally {
    running = false;
  }
}

export function startBossReconciliationScheduler(
  intervalMs = Number(process.env.BOSS_RECONCILIATION_INTERVAL_MS) || 5 * 60_000,
): boolean {
  if (process.env.BOSS_RECONCILIATION_SCHEDULER !== "enabled" || timer) return false;
  const bounded = Math.max(60_000, Math.min(intervalMs, 60 * 60_000));
  // Recover durable child work immediately after a process restart instead of
  // leaving an acknowledged order idle until the first interval elapses.
  void runBossReconciliationPass();
  timer = setInterval(() => void runBossReconciliationPass(), bounded);
  timer.unref();
  return true;
}

export function stopBossReconciliationScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}