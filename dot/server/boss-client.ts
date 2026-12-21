import { randomUUID } from "node:crypto";
import {
  assertBossReadAllowed,
  assertBossWriteAllowed,
  validateBossTarget,
  type BossConfig,
} from "./boss-config";

export type BossErrorKind =
  | "configuration"
  | "timeout"
  | "network"
  | "authentication"
  | "validation"
  | "conflict"
  | "rate_limited"
  | "upstream";

export class BossGatewayError extends Error {
  constructor(
    message: string,
    public readonly kind: BossErrorKind,
    public readonly status: number,
    public readonly correlationId: string,
    public readonly retryable: boolean,
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = "BossGatewayError";
  }
}

export interface BossRequestOptions {
  correlationId?: string;
  body?: unknown;
  /** Required with idempotencyKey before a mutating request can be retried. */
  idempotent?: boolean;
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BossGatewayResponse<T> {
  data: T;
  status: number;
  correlationId: string;
}

export interface BossRateLimiter {
  acquire(): Promise<void>;
}

/** Small per-client spacing limiter; callers may inject a distributed limiter. */
export class SpacingRateLimiter implements BossRateLimiter {
  private nextAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly requestsPerSecond: number) {
    if (!Number.isFinite(requestsPerSecond) || requestsPerSecond <= 0) {
      throw new Error("requestsPerSecond must be positive");
    }
  }

  acquire(): Promise<void> {
    const interval = Math.ceil(1000 / this.requestsPerSecond);
    const wait = async () => {
      const delay = Math.max(0, this.nextAt - Date.now());
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      this.nextAt = Date.now() + interval;
    };
    const turn = this.queue.then(wait, wait);
    this.queue = turn.catch(() => undefined);
    return turn;
  }
}

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

export function mayRetryBossRequest(method: string, options: BossRequestOptions): boolean {
  return (
    isSafeMethod(method.toUpperCase()) ||
    (options.idempotent === true && Boolean(options.idempotencyKey?.trim()))
  );
}

export function normalizeBossErrorBody(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const secretKeys = /authorization|api[-_]?key|api[-_]?secret|password|token|cookie/i;
  if (Array.isArray(value)) return value.slice(0, 20).map(normalizeBossErrorBody);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, 50)
      .map(([key, item]) => [key, secretKeys.test(key) ? "[REDACTED]" : normalizeBossErrorBody(item)]),
  );
}

function errorKind(status: number): BossErrorKind {
  if (status === 401 || status === 403) return "authentication";
  if (status === 400 || status === 422) return "validation";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  return "upstream";
}

export class BossGatewayClient {
  private readonly limiter: BossRateLimiter;

  constructor(
    private readonly config: BossConfig,
    limiter?: BossRateLimiter,
  ) {
    validateBossTarget(config);
    this.limiter = limiter ?? new SpacingRateLimiter(config.requestsPerSecond);
  }

  async request<T>(
    methodInput: string,
    path: string,
    options: BossRequestOptions = {},
  ): Promise<BossGatewayResponse<T>> {
    const method = methodInput.toUpperCase();
    const correlationId = options.correlationId?.trim() || randomUUID();
    try {
      if (isSafeMethod(method)) assertBossReadAllowed(this.config);
      else assertBossWriteAllowed(this.config);
    } catch (error) {
      throw new BossGatewayError(
        error instanceof Error ? error.message : "BOSS request blocked",
        "configuration",
        0,
        correlationId,
        false,
      );
    }
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new BossGatewayError("BOSS path must be an absolute API path", "configuration", 0, correlationId, false);
    }

    const retryableRequest = mayRetryBossRequest(method, options);
    const attempts = 1 + (retryableRequest ? this.config.maxRetries : 0);
    let lastError: BossGatewayError | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000, 100 * 2 ** (attempt - 1))));
      }
      await this.limiter.acquire();
      try {
        return await this.fetchOnce<T>(method, path, correlationId, options);
      } catch (error) {
        lastError =
          error instanceof BossGatewayError
            ? error
            : new BossGatewayError("Unexpected BOSS client error", "network", 0, correlationId, true);
        if (!retryableRequest || !lastError.retryable || attempt === attempts - 1) throw lastError;
      }
    }
    throw lastError!;
  }

  private async fetchOnce<T>(
    method: string,
    path: string,
    correlationId: string,
    options: BossRequestOptions,
  ): Promise<BossGatewayResponse<T>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization:
        "Basic " +
        Buffer.from(`${this.config.apiKey}:${this.config.apiSecret}`, "utf8").toString("base64"),
      "X-Correlation-ID": correlationId,
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.config.timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal,
      });
    } catch (error) {
      const timeoutError = timeout.aborted;
      throw new BossGatewayError(
        timeoutError ? "BOSS request timed out" : "Network error contacting BOSS",
        timeoutError ? "timeout" : "network",
        0,
        correlationId,
        true,
      );
    }
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text.slice(0, 1000) };
      }
    }
    if (!response.ok) {
      const kind = errorKind(response.status);
      const body = normalizeBossErrorBody(data);
      const message =
        body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
          ? String((body as { message: string }).message).slice(0, 500)
          : `BOSS request failed (${response.status})`;
      throw new BossGatewayError(
        message,
        kind,
        response.status,
        correlationId,
        response.status === 429 || response.status >= 500,
        body,
      );
    }
    return { data: data as T, status: response.status, correlationId };
  }
}