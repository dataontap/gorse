/**
 * Native-pg dependency injection target for the disposable Task #862 runner.
 * It deliberately does not import shared/database-url, so it cannot resolve or
 * connect to the application's database configuration.
 */
import pg from "pg";
import { appendFileSync } from "node:fs";

const connectionString = process.env.MIGRATION_SIMULATION_SCRATCH_URL;
if (!connectionString) {
  throw new Error("MIGRATION_SIMULATION_SCRATCH_URL is required by the local simulation runner");
}

const parsed = new URL(connectionString);
if (!["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
  throw new Error("The local simulation runner only accepts a loopback PostgreSQL URL");
}

const pool = new pg.Pool({ connectionString, max: 8 });

function queryStage(query: unknown) {
  const text = typeof query === "string" ? query : typeof query === "object" && query && "text" in query
    ? String((query as { text?: unknown }).text ?? "") : "";
  return text.replace(/\s+/g, " ").trim().slice(0, 220);
}

function recordSqlError(error: unknown, query: unknown) {
  const path = process.env.MIGRATION_SIMULATION_SCRATCH_ERROR_PATH;
  if (!path) return;
  const pgError = error as { code?: unknown; message?: unknown };
  // The runner only uses synthetic local fixture SQL. Do not write connection
  // strings, parameters, or environment values to diagnostics.
  appendFileSync(path, `${JSON.stringify({
    at: new Date().toISOString(), code: String(pgError?.code ?? "unknown"),
    message: String(pgError?.message ?? error).slice(0, 500), stage: queryStage(query),
  })}\n`);
}

async function instrumentedQuery(...args: any[]) {
  try {
    return await (pool.query as any)(...args);
  } catch (error) {
    recordSqlError(error, args[0]);
    throw error;
  }
}

export const sessionPool = {
  query: instrumentedQuery,
  async connect() {
    const client = await pool.connect();
    return {
      query: async (...args: any[]) => {
        try {
          return await (client.query as any)(...args);
        } catch (error) {
          recordSqlError(error, args[0]);
          throw error;
        }
      },
      release: () => client.release(),
    };
  },
  end: () => pool.end(),
};