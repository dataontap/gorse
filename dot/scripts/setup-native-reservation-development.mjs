import pg from "pg";
import { nativeReservationDdl } from "./catalog-native-reservation-ddl.mjs";
if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT) {
  throw new Error("Native reservation setup is development-only");
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
  await client.query("SELECT pg_advisory_xact_lock(8970022)");
  await client.query(await nativeReservationDdl());
  await client.query("COMMIT");
  console.log("Native reservation routines restored in development only.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Native reservation setup failed:", error.code ?? "setup failure");
  process.exitCode = 1;
} finally {
  await client.end();
}
