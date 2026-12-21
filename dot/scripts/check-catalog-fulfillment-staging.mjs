#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const deterministic = spawnSync(process.execPath, ["scripts/check-catalog-fulfillment.mjs"], {
  stdio: "inherit",
});
if (deterministic.status !== 0) process.exit(deterministic.status ?? 1);

const requested = process.env.CATALOG_FULFILLMENT_STAGING_CERTIFY === "enabled";
if (!requested) {
  console.error("Catalog fulfillment staging certification skipped: explicit opt-in is disabled.");
  process.exit(2);
}

const required = [
  "BOSS_BASE_URL", "BOSS_API_KEY", "BOSS_API_SECRET", "BOSS_BRAND_ID",
  "CATALOG_FULFILLMENT_STAGING_INTERNAL_BRAND_ID",
  "CATALOG_FULFILLMENT_STAGING_APPROVED_GATEWAY_URL",
  "CATALOG_FULFILLMENT_STAGING_APPROVED_EXTERNAL_BRAND_ID",
  "CATALOG_FULFILLMENT_STAGING_BASE_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_PLAN_CHANGE_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_ROLLBACK_ORDER_ID",
  "CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_ID",
  "CATALOG_FULFILLMENT_STAGING_ORIGINAL_PLAN_OFFERING_ID",
  "CATALOG_FULFILLMENT_STAGING_TARGET_PLAN_OFFERING_ID",
  "CATALOG_FULFILLMENT_STAGING_BOOSTER_PLAN_OFFERING_ID",
];
const missing = required.filter((name) => !process.env[name]?.trim());
const invalid =
  process.env.BOSS_ENVIRONMENT !== "staging" ||
  !["staging_readonly", "shadow", "staging_writes"].includes(process.env.BOSS_ROLLOUT_STAGE ?? "") ||
  process.env.BOSS_ALLOW_PRODUCTION_WRITES !== undefined ||
  missing.length > 0;
if (invalid) {
  console.error(JSON.stringify({
    certified: false,
    reason: "staging certification prerequisites are not satisfied",
    environment: process.env.BOSS_ENVIRONMENT ?? null,
    rolloutStage: process.env.BOSS_ROLLOUT_STAGE ?? null,
    isolatedStaging: process.env.BOSS_ENVIRONMENT === "staging",
    productionWriteOptInPresent: process.env.BOSS_ALLOW_PRODUCTION_WRITES !== undefined,
    credentialPresence: Object.fromEntries(required.map((name) => [name, !missing.includes(name)])),
  }));
  process.exit(1);
}

const verification = spawnSync(
  process.execPath,
  ["--import", "tsx", "scripts/check-catalog-fulfillment-staging.ts"],
  { stdio: "inherit", env: process.env },
);
process.exit(verification.status ?? 1);