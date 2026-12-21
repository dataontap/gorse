import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Extract only these reviewed definitions: never execute the migration's
// catalogue backfills or install unrelated triggers as part of this repair.
export async function nativeReservationDdl() {
  const source = await readFile(new URL("../migrations/0022_canonical_catalog.sql", import.meta.url), "utf8");
  return [
    "catalog_is_native_manual_reservation",
    "catalog_require_orderable_subscription_plan",
    "catalog_create_initial_subscription_assignment",
  ].map(name => {
    const match = source.match(new RegExp(`CREATE OR REPLACE FUNCTION ${name}\\([\\s\\S]*?\\$\\$;`));
    if (!match) throw new Error(`Missing reviewed definition: ${name}`);
    return match[0];
  }).join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("BEGIN;\nSET LOCAL search_path=public;\nSET LOCAL lock_timeout='5s';\nSET LOCAL statement_timeout='30s';\nSELECT pg_advisory_xact_lock(8970022);\n"
    + await nativeReservationDdl() + "\nCOMMIT;");
}
