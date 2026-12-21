import { storage } from './storage';
import { withDbRetry, isTransientDbError } from './db-retry';
import { db } from '@shared/db';
import { coverageDataSources, coverageUpdateLog } from '@shared/schema';
import { eq } from 'drizzle-orm';
export { scheduleLeakageDetector } from './revenue-assurance';
// Task #623 — autonomous Commons agent suggestion runs (staggered, ~6h).
export { scheduleCommonsAgentSuggestions, stopCommonsAgentSuggestions } from './commons-agent-autonomy';

/**
 * Cleanup old logs (30-day retention)
 */
export function scheduleLogCleanup() {
  console.log('Log cleanup scheduler disabled (manual trigger only)');
}

export async function runLogCleanup() {
  try {
    const now = new Date().toISOString();
    console.log(`[${now}] Running log cleanup job...`);

    const result = await withDbRetry('log-cleanup', () => storage.cleanupOldLogs());

    console.log(
      `[${now}] Log cleanup completed: ` +
      `API logs deleted: ${result.apiLogsDeleted || 0}, ` +
      `Activity logs deleted: ${result.activityLogsDeleted || 0}`
    );
  } catch (error) {
    if (!isTransientDbError(error)) {
      console.error('Log cleanup job failed:', error);
    }
  }
}

/**
 * Coverage data sync scheduler
 * Checks for data sources that need syncing based on their frequency
 */
let coverageSyncInterval: NodeJS.Timeout | null = null;

export function scheduleCoverageSync() {
  if (coverageSyncInterval) {
    clearInterval(coverageSyncInterval);
  }

  console.log('[Coverage Sync] Starting coverage data sync scheduler (every 5 minutes)');

  coverageSyncInterval = setInterval(async () => {
    await runCoverageSync();
  }, 5 * 60 * 1000);
}

export async function runCoverageSync() {
  try {
    const now = new Date();
    console.log(`[${now.toISOString()}] Checking for coverage data sources to sync...`);

    let sources: (typeof coverageDataSources.$inferSelect)[] = [];
    try {
      const result = await withDbRetry('coverage-sync', () =>
        db.select()
          .from(coverageDataSources)
          .where(eq(coverageDataSources.isActive, true)),
      );
      sources = Array.isArray(result) ? result : [];
    } catch (dbErr: any) {
      if (isTransientDbError(dbErr)) return; // withDbRetry already logged one line
      // Table may not exist yet — skip silently
      console.log(`[Coverage Sync] Skipping — table not ready: ${dbErr.message}`);
      return;
    }

    if (!Array.isArray(sources)) {
      console.log('[Coverage Sync] Skipping — invalid source list');
      return;
    }

    for (const source of sources) {
      const lastSync = source.lastSyncAt ? new Date(source.lastSyncAt) : new Date(0);
      const nextSyncTime = new Date(lastSync.getTime() + (source.syncFrequencyMinutes || 60) * 60 * 1000);

      if (now >= nextSyncTime) {
        console.log(`[Coverage Sync] Syncing source: ${source.name}`);
        await syncCoverageSource(source);
      }
    }
  } catch (error) {
    console.error('[Coverage Sync] Error:', error);
  }
}

async function syncCoverageSource(source: typeof coverageDataSources.$inferSelect) {
  try {
    if (source?.sourceType == null) {
      console.log('[Coverage Sync] Skipping source with missing type');
      return;
    }
    if (source.sourceType === 'api' && source.endpoint) {
      const response = await fetch(source.endpoint, {
        headers: { 'Accept': 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`API returned ${response.status}`);
      }

      const data = await response.json();

      await db.update(coverageDataSources)
        .set({
          lastSyncAt: new Date(),
          errorCount: 0,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(coverageDataSources.id, source.id));

      await db.insert(coverageUpdateLog).values({
        dataSourceId: source.id,
        action: 'agent_scan',
        hexagonsAffected: Array.isArray(data) ? data.length : 0,
        summary: { source: source.name, status: 'success' },
      });

      console.log(`[Coverage Sync] Successfully synced: ${source.name}`);
    } else if (source.sourceType === 'agent') {
      await db.update(coverageDataSources)
        .set({ lastSyncAt: new Date(), updatedAt: new Date() })
        .where(eq(coverageDataSources.id, source.id));

      console.log(`[Coverage Sync] Agent source marked as synced: ${source.name}`);
    }
  } catch (error: any) {
    console.error(`[Coverage Sync] Failed to sync ${source.name}:`, error.message);

    try {
      await db.update(coverageDataSources)
        .set({
          errorCount: (source.errorCount || 0) + 1,
          lastError: error.message,
          updatedAt: new Date(),
        })
        .where(eq(coverageDataSources.id, source.id));
    } catch (_) {
      // Ignore secondary DB error
    }
  }
}

export function stopCoverageSync() {
  if (coverageSyncInterval) {
    clearInterval(coverageSyncInterval);
    coverageSyncInterval = null;
    console.log('[Coverage Sync] Scheduler stopped');
  }
}

// ============================================================================
// Task #246 — Brand-MCP pull scheduler
// Polls each enabled brand MCP endpoint at its configured interval. Push-mode
// is the primary path; pull is a safety net for brands whose systems can't
// dial out reliably.
// ============================================================================
let brandMcpPullInterval: NodeJS.Timeout | null = null;
export function scheduleBrandMcpPull() {
  if (brandMcpPullInterval) clearInterval(brandMcpPullInterval);
  console.log('[Brand MCP Pull] Scheduler armed (every 60s)');
  brandMcpPullInterval = setInterval(async () => {
    try {
      const { runBrandMcpPullCycle } = await import('./mcp-brand-exclusions');
      await runBrandMcpPullCycle();
    } catch (err: any) {
      // Table may not be ready on first boot — log once and move on.
      console.log(`[Brand MCP Pull] cycle skipped: ${err.message}`);
    }
  }, 60 * 1000);
}
export function stopBrandMcpPull() {
  if (brandMcpPullInterval) {
    clearInterval(brandMcpPullInterval);
    brandMcpPullInterval = null;
  }
}

/**
 * Media asset 30-day retention sweep
 */
export async function runMediaCleanup() {
  try {
    const now = new Date().toISOString();
    console.log(`[${now}] Running media asset expiry sweep...`);
    const expired = await withDbRetry('media-cleanup', () => storage.findExpiredMediaAssets());
    let deleted = 0;
    let failed = 0;
    const { deleteAssetDir } = await import('./media-storage');
    for (const asset of expired) {
      try {
        deleteAssetDir(asset.id);
        await storage.updateMediaAsset(asset.id, {
          status: 'expired',
          isPublished: false,
          storageKey: null,
          thumbnailKey: null,
        } as any);
        deleted++;
      } catch (err) {
        console.error(`[media-cleanup] Failed for asset ${asset.id}:`, err);
        failed++;
      }
    }
    console.log(`[${now}] Media cleanup: expired=${deleted}, failed=${failed}`);
  } catch (error) {
    if (!isTransientDbError(error)) {
      console.error('Media cleanup job failed:', error);
    }
  }
}

let mediaCleanupInterval: NodeJS.Timeout | null = null;
export function scheduleMediaCleanup() {
  if (mediaCleanupInterval) clearInterval(mediaCleanupInterval);
  // Run once at startup, then every 24 hours
  runMediaCleanup();
  mediaCleanupInterval = setInterval(runMediaCleanup, 24 * 60 * 60 * 1000);
  console.log('Media cleanup scheduled (every 24h)');
}

// ============================================================================
// Codex Index nightly generation (Task #170)
// ============================================================================
async function runCodexRegenerate() {
  try {
    const { regenerateCodex } = await import("./codex-storage");
    const result = await regenerateCodex();
    console.log(
      `[codex] Regenerated index in ${result.durationMs}ms — ` +
        Object.entries(result.stats)
          .map(([k, v]) => `${k}=${v}`)
          .join(" "),
    );
  } catch (err) {
    if (isTransientDbError(err)) {
      console.warn(`[codex] regenerate skipped (transient DB error): ${(err as Error).message}`);
    } else {
      console.error("[codex] Nightly regenerate failed:", err);
    }
  }
}

let codexInterval: NodeJS.Timeout | null = null;
export function scheduleCodexRegenerate() {
  if (codexInterval) clearInterval(codexInterval);
  // Hydrate stats from the DB first so the UI shows the previous run's
  // timestamp immediately, then kick off a fresh regenerate in the background.
  import("./codex-storage")
    .then(({ hydrateCodexStatus }) => hydrateCodexStatus())
    .catch((err) => console.error("[codex] hydrate failed:", err));
  // First regen runs 60s after boot to avoid competing with seed jobs.
  setTimeout(runCodexRegenerate, 60_000);
  codexInterval = setInterval(runCodexRegenerate, 24 * 60 * 60 * 1000);
  console.log("Codex index regeneration scheduled (every 24h)");
}
