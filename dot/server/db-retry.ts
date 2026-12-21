// Small retry-with-backoff helper for background/scheduled jobs.
//
// Production logs showed intermittent "NeonDbError: fetch failed" noise from
// background jobs (media cleanup, risk-alert spike checks, WorldMonitor
// registration). These blips self-recover, so scheduled jobs retry transient
// DB/network failures quietly and only emit one concise warning line if every
// attempt fails. Genuine (non-transient) errors are rethrown immediately so
// existing error-level logging is unchanged.

const TRANSIENT_RE =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR|Connect Timeout|terminating connection|Connection terminated|network error/i;

export function isTransientDbError(err: unknown): boolean {
  let cur: any = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    const msg = typeof cur === "string" ? cur : cur?.message;
    if (typeof msg === "string" && TRANSIENT_RE.test(msg)) return true;
    const code = cur?.code;
    if (typeof code === "string" && TRANSIENT_RE.test(code)) return true;
    cur = cur?.cause;
  }
  return false;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DbRetryOptions {
  /** Total attempts including the first one. Default 3. */
  attempts?: number;
  /** Delay before the first retry; doubles each retry. Default 500ms. */
  baseDelayMs?: number;
}

/**
 * Run `fn`, retrying quietly on transient DB/network errors with exponential
 * backoff. Non-transient errors are rethrown immediately (no retry, no extra
 * logging). If all attempts fail on a transient error, logs ONE concise
 * warning line (no stack) and rethrows the last error.
 */
export async function withDbRetry<T>(
  label: string,
  fn: () => Promise<T>,
  options: DbRetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 500;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransientDbError(err)) throw err;
      lastErr = err;
      if (attempt < attempts) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
      }
    }
  }
  console.warn(
    `[${label}] transient DB failure persisted after ${attempts} attempts: ${(lastErr as any)?.message ?? lastErr}`,
  );
  throw lastErr;
}
