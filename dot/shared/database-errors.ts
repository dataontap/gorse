import { AsyncLocalStorage } from "node:async_hooks";

export const databaseRequestFailure = new AsyncLocalStorage<() => void>();
const failureListeners = new Set<() => void>();
export function onDatabaseConnectionFailure(listener: () => void) {
  failureListeners.add(listener);
}
export function reportDatabaseConnectionFailure(error: unknown) {
  if (!isDatabaseConnectionError(error)) return;
  for (const listener of failureListeners) listener();
  databaseRequestFailure.getStore()?.();
}

/** Observe promise and callback queries without changing their return semantics. */
export function observeDatabaseQueries(pool: { query: any }) {
  const original = pool.query.bind(pool);
  pool.query = (...input: any[]) => {
    const args = [...input];
    const callback = args[args.length - 1];
    if (typeof callback === "function") {
      args[args.length - 1] = (error: unknown, ...results: any[]) => {
        if (error) reportDatabaseConnectionFailure(error);
        callback(error, ...results);
      };
    }
    try {
      const result = original(...args);
      return result && typeof result.catch === "function"
        ? result.catch((error: unknown) => { reportDatabaseConnectionFailure(error); throw error; })
        : result;
    } catch (error) {
      reportDatabaseConnectionFailure(error);
      throw error;
    }
  };
}

/** Classify connectivity failures only; programming/schema errors stay fatal. */
export function isDatabaseConnectionError(error: any): boolean {
  const code = String(error?.code ?? "");
  if (["28P01", "28000", "57P01", "57P02", "57P03", "53300"].includes(code) || code.startsWith("08")) return true;
  const message = String(error?.message ?? "");
  if (/password authentication failed|connection terminated unexpectedly|connection terminated due to connection timeout|timeout exceeded when trying to connect/i.test(message)) return true;
  const databaseStack = /@neondatabase|pg-pool|pg\/lib|neon-http|neon-serverless/i.test(String(error?.stack ?? ""));
  return databaseStack && (/fetch failed|connection.*closed|query read timeout/i.test(message) ||
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND"].includes(code));
}