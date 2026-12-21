import crypto from "crypto";
import { sessionPool } from "@shared/db";
import { getLineUsagePage, getOxioConfig, OxioError, type OxioUsagePage } from "./oxio-client";

const PROVIDER = "oxio";
const OVERLAP_MS = 2 * 24 * 60 * 60 * 1000;
const SUCCESS_TTL_MS = 30 * 1000;
const MAX_PAGES = 100;
const DEFAULT_SCHEDULE_INTERVAL_MINUTES = 5;
const DEFAULT_SCHEDULE_STALE_MINUTES = 15;
const DEFAULT_SCHEDULE_FAILURE_BACKOFF_MINUTES = 30;
const DEFAULT_SCHEDULE_BATCH_SIZE = 12;
const DEFAULT_SCHEDULE_CONCURRENCY = 2;
const SCHEDULE_INITIAL_DELAY_MS = 45 * 1000;
export interface UsageSyncState {
  inFlight: Map<string, Promise<UsageSyncResult>>;
  recentSuccess: Map<string, number>;
}
export function makeUsageSyncState(): UsageSyncState {
  return { inFlight: new Map(), recentSuccess: new Map() };
}
const productionState = makeUsageSyncState();

export type UsageRefreshStatus = "refreshed" | "cached" | "failed" | "unavailable";
export interface UsageSyncResult {
  status: UsageRefreshStatus;
  lastUpdatedAt: string | null;
  stale: boolean;
  refreshFailed: boolean;
}

export interface UsageSyncDependencies {
  fetchPage?: (params: {
    lineId: string;
    unit: "DAY";
    startTime?: string;
    next?: string;
    maxCount?: number;
  }) => Promise<OxioUsagePage>;
  now?: () => Date;
}

/**
 * Provider line IDs are the usage identity. Subscriber numbers are mutable,
 * while a replacement line must start a separate usage history.
 */
export function canonicalUsageLineKey(lineId: string): string {
  return crypto.createHash("sha256").update(lineId).digest("hex");
}

export function incrementalUsageStartTime(cursor: Date | null): string | undefined {
  return cursor ? new Date(cursor.getTime() - OVERLAP_MS).toISOString() : undefined;
}

export async function collectOxioUsagePages(
  lineId: string,
  cursor: Date | null,
  fetchPage: NonNullable<UsageSyncDependencies["fetchPage"]>,
): Promise<{ records: OxioUsagePage["records"]; latest: string | null }> {
  const records: OxioUsagePage["records"] = [];
  const seenPages = new Set<string>();
  const seenRecords = new Map<string, OxioUsagePage["records"][number]>();
  const startTime = incrementalUsageStartTime(cursor);
  let next: string | undefined;
  let latest = cursor?.toISOString() ?? null;
  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
    // Let BrandVNO apply its accepted default page size. Production rejects
    // the former fixed maxCount=500 with 400/18300.
    const page = await fetchPage({ lineId, unit: "DAY", startTime, next });
    // A response with predictions or missing metrics is not an empty usage
    // observation.  Fail closed so an upstream shape change cannot erase a
    // saved history or advance the cursor past the subscriber's first day.
    if (page.observation === "predictions" || page.observation === "missing-metrics") {
      throw new OxioError(`Dot usage response is not actual consumption (${page.observation})`, 502, null);
    }
    for (const record of page.records) {
      const previous = seenRecords.get(record.eventKey);
      if (previous) {
        // An overlap can repeat an identical observation. Conflicting values
        // in one read are not ordered corrections or additive booster usage.
        if (previous.amount !== record.amount || previous.unit !== record.unit ||
            previous.recordType !== record.recordType || previous.periodStart !== record.periodStart ||
            previous.periodEnd !== record.periodEnd) {
          throw new OxioError("Dot usage contains conflicting duplicate observations", 502, null);
        }
        continue;
      }
      seenRecords.set(record.eventKey, record);
      records.push(record);
    }
    if (page.latestPeriodStart && (!latest || page.latestPeriodStart > latest)) latest = page.latestPeriodStart;
    if (!page.next) return { records, latest };
    if (seenPages.has(page.next)) {
      throw new OxioError("Dot usage pagination cycle detected", 502, null);
    }
    seenPages.add(page.next);
    next = page.next;
  }
  throw new OxioError("Dot usage pagination limit exceeded", 502, null);
}

export async function runUsageSyncSingleFlight(
  key: string,
  force: boolean,
  run: () => Promise<UsageSyncResult>,
  readCached: () => Promise<UsageSyncResult>,
  state: UsageSyncState = productionState,
  now = Date.now(),
): Promise<UsageSyncResult> {
  const existing = state.inFlight.get(key);
  if (existing) return existing;
  if (!force && now - (state.recentSuccess.get(key) ?? 0) < SUCCESS_TTL_MS) return readCached();
  const promise = run();
  state.inFlight.set(key, promise);
  try {
    const result = await promise;
    if (result.status === "refreshed") state.recentSuccess.set(key, now);
    return result;
  } finally {
    if (state.inFlight.get(key) === promise) state.inFlight.delete(key);
  }
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Usage refresh failed";
  return message.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, "[redacted]").slice(0, 500);
}

export async function syncOxioUsageForSubscriber(
  userId: string,
  subscriptionId: number,
  options?: { force?: boolean; dependencies?: UsageSyncDependencies },
): Promise<UsageSyncResult> {
  // Subscriber reporting always uses the canonical line usage endpoint.  Do
  // not let the retired source flag select a different reporting surface.
  const key = `${getOxioConfig().environment}:${userId}:${subscriptionId}`;
  return runUsageSyncSingleFlight(
    key,
    options?.force === true,
    () => doSync(userId, subscriptionId, options?.dependencies),
    () => readStatus(userId, subscriptionId, "cached"),
  );
}

async function readStatus(
  userId: string,
  subscriptionId: number,
  status: UsageRefreshStatus,
  queryable: { query: (text: string, values?: any[]) => Promise<{ rows: any[] }> } = sessionPool,
  resolvedLineId?: string | null,
): Promise<UsageSyncResult> {
  const cfg = getOxioConfig();
  if (resolvedLineId === null) return usageRefreshFromCheckpoint(status);
  const result = resolvedLineId !== undefined
    ? await queryable.query(
      `SELECT last_success_at::text, direct_success_at::text, last_error
       FROM usage_sync_checkpoints
       WHERE provider=$1 AND user_id=$2 AND subscription_id=$3
         AND provider_environment=$4 AND provider_line_id=$5
       ORDER BY last_success_at DESC NULLS LAST LIMIT 1`,
      [PROVIDER, userId, subscriptionId, cfg.environment, resolvedLineId],
    )
    : await queryable.query(
      `SELECT last_success_at::text, direct_success_at::text, last_error
       FROM usage_sync_checkpoints c
       WHERE c.provider=$1 AND c.user_id=$2 AND c.subscription_id=$3 AND c.provider_environment=$4
         AND c.provider_line_id = (
           SELECT l.line_id
           FROM user_subscriptions s
           JOIN users u ON u.id=s.user_id
           JOIN oxio_lines l ON l.user_id=s.user_id
             AND (
               (
                 l.line_id=u.oxio_line_id
                 AND (l.subscription_id=s.id OR l.subscription_id IS NULL)
               )
               OR l.subscription_id=s.id
             )
           WHERE s.id=$3 AND s.user_id=$2
             AND COALESCE(s.service_type, 'wireless')='wireless'
             AND l.archived_at IS NULL
             AND l.oxio_environment=$4
           ORDER BY CASE WHEN l.line_id=u.oxio_line_id THEN 0 ELSE 1 END,
                    CASE WHEN UPPER(COALESCE(l.status,'')) IN ('ACTIVE','ACTIVATED') THEN 0 ELSE 1 END,
                    l.updated_at DESC NULLS LAST
           LIMIT 1
         )
       ORDER BY last_success_at DESC NULLS LAST LIMIT 1`,
      [PROVIDER, userId, subscriptionId, cfg.environment],
    );
  const row = result.rows[0];
  return usageRefreshFromCheckpoint(status, row);
}

/** A cache hit does not make an old or failed provider observation fresh. */
export function usageRefreshFromCheckpoint(
  status: UsageRefreshStatus,
  row?: {
    last_success_at: string | null;
    direct_success_at?: string | null;
    last_error: string | null;
  },
  now = Date.now(),
): UsageSyncResult {
  const lastUpdatedAt = row?.direct_success_at
    ? new Date(row.direct_success_at).toISOString()
    : null;
  const refreshFailed = status === "failed" || !!row?.last_error;
  return {
    status,
    lastUpdatedAt,
    stale: refreshFailed || status === "unavailable" || !lastUpdatedAt ||
      now - Date.parse(lastUpdatedAt) > DEFAULT_SCHEDULE_STALE_MINUTES * 60_000,
    refreshFailed,
  };
}

async function doSync(userId: string, subscriptionId: number, deps?: UsageSyncDependencies): Promise<UsageSyncResult> {
  const cfg = getOxioConfig();
  if (!cfg.configured) return readStatus(userId, subscriptionId, "unavailable", sessionPool, null);
  const client = await sessionPool.connect();
  let lockHeld = false;
  let providerLineId: string | null = null;
  try {
    const claimed = await client.query<{ claimed: boolean }>(
      "SELECT pg_try_advisory_lock($1, hashtext($2)) AS claimed",
      [801, `${userId}:${subscriptionId}`],
    );
    lockHeld = claimed.rows[0]?.claimed === true;
    if (!lockHeld) return readStatus(userId, subscriptionId, "cached", client);
    const resolved = await client.query<{
      line_id: string;
      cursor_time: string | null;
      last_success_at: string | null;
    }>(
     `SELECT l.line_id, c.cursor_time::text, c.last_success_at::text
       FROM user_subscriptions s
       JOIN users u ON u.id=s.user_id
       JOIN oxio_lines l ON l.user_id=s.user_id
         AND (
           (
             l.line_id=u.oxio_line_id
             AND (l.subscription_id=s.id OR l.subscription_id IS NULL)
           )
           OR l.subscription_id=s.id
         )
         AND l.archived_at IS NULL
         AND l.oxio_environment=$3
       LEFT JOIN usage_sync_checkpoints c ON c.provider=$4
         AND c.provider_environment=$3 AND c.provider_line_id=l.line_id
       WHERE s.id=$1 AND s.user_id=$2 AND COALESCE(s.service_type, 'wireless')='wireless'
       ORDER BY CASE WHEN l.line_id=u.oxio_line_id THEN 0 ELSE 1 END,
                CASE WHEN UPPER(COALESCE(l.status,'')) IN ('ACTIVE','ACTIVATED') THEN 0 ELSE 1 END,
                l.updated_at DESC NULLS LAST
       LIMIT 1`,
      [subscriptionId, userId, cfg.environment, PROVIDER],
    );
    const line = resolved.rows[0];
     if (!line) return readStatus(userId, subscriptionId, "unavailable", client, null);
    providerLineId = line.line_id;
    await client.query(
      `UPDATE oxio_lines SET subscription_id=$1, updated_at=NOW()
       WHERE line_id=$2 AND user_id=$3 AND subscription_id IS NULL
         AND archived_at IS NULL AND oxio_environment=$4`,
      [subscriptionId, line.line_id, userId, cfg.environment],
    );
    const now = deps?.now?.() ?? new Date();
    await client.query(
      `INSERT INTO usage_sync_checkpoints
       (provider, provider_environment, provider_line_id, user_id, subscription_id, last_attempt_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())
       ON CONFLICT (provider, provider_environment, provider_line_id) DO UPDATE
       SET user_id=EXCLUDED.user_id, subscription_id=EXCLUDED.subscription_id,
           last_attempt_at=EXCLUDED.last_attempt_at, updated_at=NOW()`,
      [PROVIDER, cfg.environment, line.line_id, userId, subscriptionId, now],
    );
    const cursor = line.cursor_time ? new Date(line.cursor_time) : null;
    let records: OxioUsagePage["records"];
    let latest: string | null;
    const fetchPage = deps?.fetchPage ?? getLineUsagePage;
    ({ records, latest } = await collectOxioUsagePages(line.line_id, cursor, fetchPage));
    const lineKey = canonicalUsageLineKey(line.line_id);
    await client.query("BEGIN");
    try {
      for (const record of records) {
        await client.query(
          `INSERT INTO usage_records
           (subscription_id,user_id,record_type,amount,unit,period_start,period_end,description,
            provider,provider_environment,provider_line_key,provider_event_key,provider_payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (provider,provider_environment,provider_line_key,provider_event_key)
           WHERE provider IS NOT NULL DO UPDATE SET
             amount=EXCLUDED.amount, unit=EXCLUDED.unit, period_start=EXCLUDED.period_start,
             period_end=EXCLUDED.period_end, description=EXCLUDED.description,
             provider_payload=EXCLUDED.provider_payload`,
          [subscriptionId, userId, record.recordType, record.amount, record.unit, record.periodStart,
           record.periodEnd, record.description, PROVIDER, cfg.environment, lineKey, record.eventKey, record.raw],
        );
      }
      await client.query(
         `UPDATE usage_sync_checkpoints SET cursor_time=COALESCE($1,cursor_time),
          last_success_at=$2,direct_success_at=$2,last_attempt_at=$2,last_error=NULL,updated_at=NOW()
         WHERE provider=$3 AND provider_environment=$4 AND provider_line_id=$5
           AND user_id=$6 AND subscription_id=$7`,
        [latest, now, PROVIDER, cfg.environment, line.line_id, userId, subscriptionId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    return { status: "refreshed", lastUpdatedAt: now.toISOString(), stale: false, refreshFailed: false };
  } catch (error) {
    // Database/application failures must reach the route's error response,
    // not masquerade as a carrier failure with fabricated zero meters.
    if (!(error instanceof OxioError)) throw error;
    if (providerLineId) {
      await client.query(
        `UPDATE usage_sync_checkpoints SET last_error=$1,last_attempt_at=NOW(),updated_at=NOW()
         WHERE provider=$2 AND provider_environment=$3 AND provider_line_id=$4
           AND user_id=$5 AND subscription_id=$6`,
        [safeError(error), PROVIDER, cfg.environment, providerLineId, userId, subscriptionId],
      ).catch(() => undefined);
    }
    return readStatus(userId, subscriptionId, "failed", client, providerLineId);
  } finally {
    if (lockHeld) {
      await client.query("SELECT pg_advisory_unlock($1, hashtext($2))", [801, `${userId}:${subscriptionId}`]).catch(() => undefined);
    }
    client.release();
  }
}

export interface ScheduledUsageRefreshResult {
  selected: number;
  refreshed: number;
  skipped: number;
  failed: number;
}

export interface ScheduledUsageCandidate {
  userId: string;
  subscriptionId: number;
}

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : fallback;
}

export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  }));
}

export async function runScheduledOxioUsageRefresh(options?: {
  candidates?: ScheduledUsageCandidate[];
  sync?: typeof syncOxioUsageForSubscriber;
}): Promise<ScheduledUsageRefreshResult> {
  const result: ScheduledUsageRefreshResult = { selected: 0, refreshed: 0, skipped: 0, failed: 0 };
  const cfg = getOxioConfig();
  if (!cfg.configured) return result;
  const passClient = options?.candidates ? null : await sessionPool.connect();
  let passLockHeld = false;

  try {
    if (passClient) {
      const claimed = await passClient.query<{ claimed: boolean }>(
        "SELECT pg_try_advisory_lock($1, hashtext($2)) AS claimed",
        [802, cfg.environment],
      );
      passLockHeld = claimed.rows[0]?.claimed === true;
      if (!passLockHeld) return result;
    }

    const batchSize = boundedInteger(process.env.OXIO_USAGE_SYNC_BATCH_SIZE, DEFAULT_SCHEDULE_BATCH_SIZE, 1, 100);
    const staleMinutes = boundedInteger(process.env.OXIO_USAGE_SYNC_STALE_MINUTES, DEFAULT_SCHEDULE_STALE_MINUTES, 5, 24 * 60);
    const backoffMinutes = boundedInteger(
      process.env.OXIO_USAGE_SYNC_FAILURE_BACKOFF_MINUTES,
      DEFAULT_SCHEDULE_FAILURE_BACKOFF_MINUTES,
      5,
      24 * 60,
    );
    const candidates = options?.candidates ?? (await passClient!.query<ScheduledUsageCandidate>(
      `SELECT s.user_id AS "userId", s.id AS "subscriptionId"
       FROM user_subscriptions s
       JOIN users u ON u.id=s.user_id
       JOIN oxio_lines l ON l.user_id=s.user_id
          AND (
            (
              l.line_id=u.oxio_line_id
              AND (l.subscription_id=s.id OR l.subscription_id IS NULL)
            )
            OR l.subscription_id=s.id
          )
          AND l.archived_at IS NULL AND l.oxio_environment=$1
          AND UPPER(COALESCE(l.status,'')) IN ('ACTIVE','ACTIVATED')
          AND (
            l.line_id=u.oxio_line_id
            OR NOT EXISTS (
              SELECT 1 FROM oxio_lines preferred
              WHERE preferred.line_id=u.oxio_line_id
                AND preferred.user_id=s.user_id
                AND preferred.archived_at IS NULL
                AND preferred.oxio_environment=$1
            )
          )
       LEFT JOIN usage_sync_checkpoints c ON c.provider=$2
         AND c.provider_environment=$1 AND c.provider_line_id=l.line_id
       WHERE s.status='active' AND COALESCE(s.service_type,'wireless')='wireless'
         AND (
           c.last_attempt_at IS NULL
           OR (
             c.last_attempt_at < NOW() - ($3::int * INTERVAL '1 minute')
             AND (c.last_error IS NULL OR c.last_attempt_at < NOW() - ($4::int * INTERVAL '1 minute'))
           )
         )
       ORDER BY c.last_success_at ASC NULLS FIRST, s.id ASC
       LIMIT $5`,
      [cfg.environment, PROVIDER, staleMinutes, backoffMinutes, batchSize],
    )).rows;

    result.selected = candidates.length;
    const sync = options?.sync ?? syncOxioUsageForSubscriber;
    const concurrency = boundedInteger(
      process.env.OXIO_USAGE_SYNC_CONCURRENCY,
      DEFAULT_SCHEDULE_CONCURRENCY,
      1,
      5,
    );
    await runWithConcurrency(candidates, concurrency, async (candidate) => {
      const outcome = await sync(candidate.userId, candidate.subscriptionId);
      if (outcome.status === "refreshed") result.refreshed++;
      else if (outcome.status === "failed") result.failed++;
      else result.skipped++;
    });
    return result;
  } finally {
    if (passClient) {
      if (passLockHeld) {
        await passClient.query("SELECT pg_advisory_unlock($1, hashtext($2))", [802, cfg.environment]).catch(() => undefined);
      }
      passClient.release();
    }
  }
}

let usageRefreshInterval: NodeJS.Timeout | null = null;
let usageRefreshInitialTimeout: NodeJS.Timeout | null = null;
let scheduledPassInFlight: Promise<ScheduledUsageRefreshResult> | null = null;

export function scheduleOxioUsageRefresh(): void {
  if (usageRefreshInterval) return;
  const intervalMinutes = boundedInteger(
    process.env.OXIO_USAGE_SYNC_INTERVAL_MINUTES,
    DEFAULT_SCHEDULE_INTERVAL_MINUTES,
    5,
    24 * 60,
  );
  const run = () => {
    if (scheduledPassInFlight) return;
    scheduledPassInFlight = runScheduledOxioUsageRefresh();
    scheduledPassInFlight.then((result) => {
      if (result.selected > 0) console.log(`[oxio-usage-sync] scheduled pass ${JSON.stringify(result)}`);
    })
      .catch((error) => console.error("[oxio-usage-sync] scheduled pass failed:", safeError(error)))
      .finally(() => { scheduledPassInFlight = null; });
  };
  usageRefreshInitialTimeout = setTimeout(() => {
    usageRefreshInitialTimeout = null;
    run();
  }, SCHEDULE_INITIAL_DELAY_MS);
  usageRefreshInitialTimeout.unref?.();
  usageRefreshInterval = setInterval(run, intervalMinutes * 60 * 1000);
  usageRefreshInterval.unref?.();
  console.log(`[oxio-usage-sync] scheduling refresh every ${intervalMinutes} minutes`);
}

export function stopOxioUsageRefresh(): void {
  if (usageRefreshInitialTimeout) clearTimeout(usageRefreshInitialTimeout);
  if (usageRefreshInterval) clearInterval(usageRefreshInterval);
  usageRefreshInitialTimeout = null;
  usageRefreshInterval = null;
}
