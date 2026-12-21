#!/usr/bin/env node
import { spawnSync } from "node:child_process";

if (process.env.CATALOG_FULFILLMENT_STAGING_WRITE_CERTIFY !== "enabled") {
  console.error("Catalog fulfillment staging-write certification skipped: explicit write opt-in is disabled.");
  process.exit(2);
}
const required = [
  "BOSS_BASE_URL", "BOSS_API_KEY", "BOSS_API_SECRET", "BOSS_BRAND_ID",
  "BOSS_RECONCILIATION_SCHEDULER",
  "CATALOG_FULFILLMENT_STAGING_FIXTURE_MANIFEST",
];
if (
  process.env.BOSS_ENVIRONMENT !== "staging" ||
  process.env.BOSS_ROLLOUT_STAGE !== "staging_writes" ||
  process.env.BOSS_RECONCILIATION_SCHEDULER !== "enabled" ||
  process.env.BOSS_ALLOW_PRODUCTION_WRITES !== undefined ||
  required.some((name) => !process.env[name]?.trim())
) {
  console.error(JSON.stringify({
    certified: false, writes: false, error: "staging_write_prerequisites_not_satisfied",
    environment: process.env.BOSS_ENVIRONMENT ?? null,
  }));
  process.exit(1);
}
const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "scripts/check-catalog-fulfillment-staging-write.ts"],
  { stdio: "inherit", env: process.env },
);
process.exit(result.status ?? 1);