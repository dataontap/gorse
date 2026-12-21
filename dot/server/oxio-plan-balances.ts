import { getOxioConfig, type OxioConfig } from "./oxio-client";

// User-confirmed units apply ONLY to user-plan allocation balances. This is
// deliberately independent of the unverified historical line-usage contract.
export interface CarrierDataBalance {
  labelId: string | null;
  initialKB: number | null;
  remainingKB: number | null;
  unlimited: boolean;
}
export interface CarrierPlanBalance {
  userPlanId: string;
  planId: string | null;
  displayName: string | null;
  status: string | null;
  dataBalances: CarrierDataBalance[];
}
export interface LinePlanBalances {
  lineKey: string;
  plans: CarrierPlanBalance[];
  status: "fresh" | "stale" | "unavailable";
  updatedAt: string | null;
  error: string | null;
}
export interface UserPlanBalances {
  lines: LinePlanBalances[];
  unit: "KB";
}
export interface OwnedBalanceLine {
  id: string;
  userId: string;
  lineId: string;
  brandId: string | null;
  environment: string | null;
  archivedAt: unknown | null;
}

const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const MAX_RESPONSE_BYTES = 1_048_576;
const TTL_MS = 60_000;
const RETRY_MS = 30_000;
const RETENTION_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 1_000;

class BalanceReadError extends Error {
  constructor(message: string, readonly scopeMismatch = false) {
    super(message);
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function balanceNumber(value: unknown): number | null {
  if (typeof value === "string") {
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())) return null;
    value = Number(value.trim());
  }
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Whitelist at the carrier boundary; never return payments, PII or raw bodies. */
export function normalizePlanBalancePage(
  payload: unknown,
  scope: Pick<OwnedBalanceLine, "lineId" | "brandId">,
): CarrierPlanBalance[] {
  const envelope = object(payload);
  if (!envelope || !Array.isArray(envelope.userPlans) || envelope.userPlans.length > PAGE_SIZE) {
    throw new BalanceReadError("Carrier returned an unsupported plan-balance response");
  }
  return envelope.userPlans.map((value) => {
    const plan = object(value);
    if (!plan || !scope.brandId || plan.lineId !== scope.lineId || plan.brandId !== scope.brandId) {
      throw new BalanceReadError("Carrier plan ownership could not be verified", true);
    }
    const userPlanId = text(plan.userPlanId);
    if (!userPlanId) throw new BalanceReadError("Carrier plan identity is missing");
    if (plan.dataBalances != null && !Array.isArray(plan.dataBalances)) {
      throw new BalanceReadError("Carrier returned unsupported data balances");
    }
    const balances = (plan.dataBalances ?? []) as unknown[];
    if (balances.length > 100) throw new BalanceReadError("Carrier returned too many traffic balances");
    return {
      userPlanId,
      planId: text(plan.planId),
      displayName: text(plan.planDisplayName),
      status: text(plan.status),
      dataBalances: balances.map((value) => {
        const balance = object(value);
        if (!balance) throw new BalanceReadError("Carrier returned an unsupported traffic balance");
        const initialKB = balanceNumber(balance.initial);
        const explicitRemaining = balanceNumber(balance.remaining);
        const consumedKB = balanceNumber(balance.consumed);
        // Dot's protobuf JSON omits scalar default 0 (so fully-consumed plans omit `remaining`).
        const remainingKB =
          explicitRemaining !== null
            ? explicitRemaining
            : balance.remaining === undefined && balance.unlimited !== true && initialKB !== null && consumedKB !== null
              ? Math.max(0, initialKB - consumedKB)
              : null;
        return {
          labelId: text(balance.trafficLabelId),
          initialKB,
          remainingKB,
          unlimited: balance.unlimited === true,
        };
      }),
    };
  });
}

/** Next links may change ONLY the page, never scope, origin or page size. */
export function safePlanBalanceNext(next: string, previous: URL): URL {
  let target: URL;
  try {
    target = new URL(next, previous);
  } catch {
    throw new BalanceReadError("Carrier returned unsafe plan pagination");
  }
  const keys = [...target.searchParams.keys()].sort().join(",");
  if (target.origin !== previous.origin || target.pathname !== previous.pathname ||
      target.username || target.password || target.hash || keys !== "page,perPage" ||
      target.searchParams.get("perPage") !== String(PAGE_SIZE) ||
      target.searchParams.get("page") !== String(Number(previous.searchParams.get("page")) + 1)) {
    throw new BalanceReadError("Carrier returned unsafe plan pagination");
  }
  return target;
}

async function boundedJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new BalanceReadError("Carrier plan response is missing or exceeds the size limit");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new BalanceReadError("Carrier plan response exceeds the size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BalanceReadError("Carrier returned invalid plan JSON");
  }
}

/**
 * Separate bounded GET client so purchase/reconciliation callers of
 * getLineUserPlans keep their existing behavior. No redirects or mutations.
 */
export async function fetchCarrierPlanBalances(
  line: OwnedBalanceLine,
  cfg: OxioConfig,
  fetcher: typeof fetch = fetch,
): Promise<CarrierPlanBalance[]> {
  if (!cfg.configured || !cfg.apiKey || !cfg.authToken) {
    throw new BalanceReadError("Carrier balance credentials are not configured");
  }
  if (!line.brandId || !line.lineId || line.environment !== cfg.environment || line.archivedAt != null) {
    throw new BalanceReadError("Carrier line attribution is unavailable", true);
  }
  let base: URL;
  try { base = new URL(cfg.baseUrl); } catch {
    throw new BalanceReadError("Carrier balance endpoint configuration is invalid");
  }
  const hostname = cfg.environment === "production" ? "api.brandvno.com" : "api-staging.brandvno.com";
  if (base.protocol !== "https:" || base.hostname !== hostname || base.port ||
      base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
    throw new BalanceReadError("Carrier balance endpoint does not match the line environment", true);
  }
  let url = new URL(`/v3/lines/${encodeURIComponent(line.lineId)}/user-plans?page=1&perPage=${PAGE_SIZE}`, base);
  const plans = new Map<string, CarrierPlanBalance>();
  const deadline = Date.now() + 15_000;
  for (let page = 0; page < MAX_PAGES; page++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BalanceReadError("Carrier plan balance request timed out");
    let response: Response;
    try {
      response = await fetcher(url.toString(), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(8_000, remaining)),
        headers: {
          Accept: "application/json",
          Authorization: "Basic " + Buffer.from(`${cfg.apiKey}:${cfg.authToken}`, "utf8").toString("base64"),
        },
      });
    } catch {
      throw new BalanceReadError("Carrier plan balance request failed or timed out");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new BalanceReadError(`Carrier balance request failed (HTTP ${response.status})`);
    }
    for (const plan of normalizePlanBalancePage(await boundedJson(response), line)) {
      if (plans.has(plan.userPlanId)) {
        throw new BalanceReadError("Carrier returned duplicate plan identities");
      }
      plans.set(plan.userPlanId, plan);
    }
    const next = response.headers.get("x-next");
    if (!next?.trim()) return [...plans.values()];
    url = safePlanBalanceNext(next.trim(), url);
  }
  throw new BalanceReadError("Carrier balance pagination exceeded the safety limit");
}

interface CacheEntry {
  plans: CarrierPlanBalance[] | null;
  updatedAt: number | null;
  attemptedAt: number;
  error: string | null;
}
export interface BalanceReaderDependencies {
  listLines: (userId: string, environment: string) => Promise<OwnedBalanceLine[]>;
  config?: () => OxioConfig;
  readPlans?: (line: OwnedBalanceLine, cfg: OxioConfig) => Promise<CarrierPlanBalance[]>;
  now?: () => number;
  referenceLineId?: () => string | undefined;
}

/** Caller authorization must precede this service; canonical ownership is re-read even on cache hits. */
export function makePlanBalanceReader(deps: BalanceReaderDependencies) {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<CacheEntry>>();
  const now = deps.now ?? Date.now;
  const readPlans = deps.readPlans ?? fetchCarrierPlanBalances;
  const render = (line: OwnedBalanceLine, entry: CacheEntry): LinePlanBalances => ({
    lineKey: line.id,
    plans: entry.plans ?? [],
    status: entry.updatedAt === null ? "unavailable" :
      entry.error || now() - entry.updatedAt >= TTL_MS ? "stale" : "fresh",
    updatedAt: entry.updatedAt === null ? null : new Date(entry.updatedAt).toISOString(),
    error: entry.error,
  });
  return async (userId: string, refresh = false): Promise<UserPlanBalances> => {
    const cfg = (deps.config ?? getOxioConfig)();
    const referenceLineId = (deps.referenceLineId ?? (() => process.env.OXIO_DEMO_REFERENCE_LINE_ID))();
    const lines = (await deps.listLines(userId, cfg.environment)).filter((line) =>
      line.userId === userId && line.environment === cfg.environment &&
      line.archivedAt == null && line.lineId && line.lineId !== referenceLineId);
    for (const [key, entry] of cache) {
      if (now() - entry.attemptedAt > RETENTION_MS && !inFlight.has(key)) cache.delete(key);
    }
    const results: LinePlanBalances[] = new Array(lines.length);
    let index = 0;
    const worker = async () => {
      while (index < lines.length) {
        const i = index++;
        const line = lines[i];
        const key = JSON.stringify([cfg.environment, cfg.baseUrl, userId, line.id, line.lineId, line.brandId]);
        if (!line.brandId) {
          results[i] = render(line, { plans: null, updatedAt: null, attemptedAt: now(), error: "Carrier line brand attribution is unavailable" });
          continue;
        }
        let entry = cache.get(key);
        const waiting = inFlight.get(key);
        if (waiting) {
          results[i] = render(line, await waiting);
          continue;
        }
        // Explicit refresh cannot bypass throttling; failures also back off.
        if (entry && (now() - entry.attemptedAt < RETRY_MS ||
            (!refresh && !entry.error && entry.updatedAt !== null && now() - entry.updatedAt < TTL_MS))) {
          results[i] = render(line, entry);
          continue;
        }
        const previous = entry;
        const operation = (async (): Promise<CacheEntry> => {
          try {
            return { plans: await readPlans(line, cfg), updatedAt: now(), attemptedAt: now(), error: null };
          } catch (error) {
            const failClosed = error instanceof BalanceReadError && error.scopeMismatch;
            return {
              plans: failClosed ? null : previous?.plans ?? null,
              updatedAt: failClosed ? null : previous?.updatedAt ?? null,
              attemptedAt: now(),
              // Never forward provider payloads, line IDs, credentials or arbitrary exception text.
              error: error instanceof BalanceReadError ? error.message : "Carrier plan balances could not be refreshed",
            };
          }
        })();
        inFlight.set(key, operation);
        try {
          entry = await operation;
          if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          cache.set(key, entry);
          results[i] = render(line, entry);
        } finally {
          inFlight.delete(key);
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return { lines: results, unit: "KB" };
  };
}

export const getUserPlanBalances = makePlanBalanceReader({
  listLines: async (userId, environment) => {
    const { applicationPool } = await import("@shared/db");
    const result = await applicationPool.query<{
      id: string; user_id: string; line_id: string; brand_id: string | null;
      oxio_environment: string | null; archived_at: unknown | null;
    }>(
      `SELECT id, user_id, line_id, brand_id, oxio_environment, archived_at
       FROM oxio_lines
       WHERE user_id=$1 AND oxio_environment=$2 AND archived_at IS NULL
       ORDER BY created_at, id`,
      [userId, environment],
    );
    return result.rows.map((row) => ({
      id: row.id, userId: row.user_id, lineId: row.line_id,
      brandId: row.brand_id, environment: row.oxio_environment, archivedAt: row.archived_at,
    }));
  },
});