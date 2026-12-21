import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getDatabaseUrl } from "./database-url";
import { observeDatabaseQueries, reportDatabaseConnectionFailure } from "./database-errors";

const databaseUrl = getDatabaseUrl();

// Use PostgreSQL's native protocol for the managed database. A Neon-specific
// HTTP/WebSocket proxy is not part of the application connection contract.
export const sessionPool = new Pool({
  connectionString: databaseUrl,
  // Recycle idle clients; bound connection waits during database outages.
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  // Reserve capacity for sessions and raw-SQL transaction clients.
  max: 10,
});

// ORM dashboard queries previously used a separate HTTP transport. Preserve
// that isolation so report fan-out cannot consume all sign-in connections.
export const applicationPool = new Pool({
  connectionString: databaseUrl,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  max: 10,
});
export const db = drizzle(applicationPool, { schema });
export const transactionDb = drizzle(sessionPool, { schema });

// Long-lived carrier orchestration locks must not consume the same pool used
// by sessions and nested provisioning helpers. Keeping this pool small and
// separate prevents lock contenders from starving the work needed by the
// lock owner.
export const carrierLockPool = new Pool({
  connectionString: databaseUrl,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  max: 4,
});

// Staff activation owns a customer-scoped lock while it invokes line, plan,
// and port helpers. It must not hold a connection from the port lock pool,
// otherwise concurrent activations can starve their own nested port checks.
export const staffActivationLockPool = new Pool({
  connectionString: databaseUrl,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  max: 4,
});

// PostgreSQL may terminate idle pooled connections ("terminating connection
// due to administrator command", Postgres code 57P01). Without an `error`
// listener on the pool the event escalates to an uncaught exception and
// crashes the process. Log-and-discard: the pool drops the dead client and
// creates a fresh one on the next checkout.
const BENIGN_PG_CODES = new Set(["57P01", "57P02", "57P03"]);
for (const [name, pool] of [
  ["application", applicationPool], ["session", sessionPool], ["carrier-lock", carrierLockPool],
  ["staff-activation-lock", staffActivationLockPool],
] as const) {
  observeDatabaseQueries(pool);
  pool.on("error", (err: any) => {
    reportDatabaseConnectionFailure(err);
    // Pool errors can contain credentials/provider details; expose only category.
    console.error(`[db] ${name} pool connection unavailable (${BENIGN_PG_CODES.has(err?.code) ? "server restart" : "connection failure"})`);
  });
}
