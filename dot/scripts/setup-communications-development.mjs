// Development-only post-merge setup. Production schema is applied by Publish.
import { readFile } from "node:fs/promises";
import pg from "pg";

if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1") {
  throw new Error("Communications setup is restricted to the development workspace");
}
if (!process.env.DATABASE_URL) throw new Error("Managed development database is required");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout = '10s'");
  await client.query("SET LOCAL statement_timeout = '30s'");
  await client.query("SELECT pg_advisory_xact_lock(8940033)");
  await client.query(await readFile(new URL("../migrations/0033_communications_policy.sql", import.meta.url), "utf8"));
  await client.query("COMMIT");
  console.log("Development communications schema applied; no production changes.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Development communications setup failed:", error.code ?? "connection/setup failure");
  process.exitCode = 1;
} finally {
  await client.end();
}
