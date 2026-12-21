/**
 * Task #797 identity-repair regression gate.
 *
 * This is deliberately a hermetic source/behavior check: it imports only
 * exported pure OXIO helpers and inspects dependency-heavy repair paths rather
 * than contacting OXIO or writing database state.
 *
 * Run: npm run check:oxio-identity-repair
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// oxio-provisioning constructs the DB client at module-load time. A syntactic
// connection string is enough for this no-query validation and avoids requiring
// a real database for a pure-function regression gate.
process.env.DATABASE_URL ||=
  ["postgresql:", "//", "identity_repair_check", ":", "unused", "@", "localhost:5432/unused"].join("");

let failures = 0;
function check(label: string, run: () => void) {
  try {
    run();
    console.log(`  ✓ ${label}`);
  } catch (error) {
    failures++;
    console.error(`  ✗ ${label} — ${(error as Error).message}`);
  }
}
function sourceBetween(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `could not locate source range ${start} … ${end}`);
  return source.slice(from, to);
}

async function main() {
  const provisioning = await import("../server/oxio-provisioning");
  const client = await import("../server/oxio-client");
  const productionUrl = "https://api.brandvno.com";

  console.log("oxio-identity-repair-check: exported pure behavior");
  check("null sync environment is stale", () =>
    assert.equal(provisioning.isOxioSyncEnvCurrent(null, productionUrl), false));
  check("blank sync environment is stale", () =>
    assert.equal(provisioning.isOxioSyncEnvCurrent("   ", productionUrl), false));
  check("malformed sync environment is stale", () =>
    assert.equal(provisioning.isOxioSyncEnvCurrent("%%% not an OXIO URL %%%", productionUrl), false));
  check("mismatched sync environment is stale", () =>
    assert.equal(provisioning.isOxioSyncEnvCurrent("https://api-staging.brandvno.com", productionUrl), false));
  check("normalized current sync environment is current", () =>
    assert.equal(provisioning.isOxioSyncEnvCurrent(" HTTPS:api.brandvno.com/// ", productionUrl), true));

  const endUser = (brandId?: string) => ({ endUserId: "fixture-end-user", brandId });
  check("production rejects a missing configured brand", () => {
    const result = provisioning.validateOxioEndUserBrand(endUser("brand-a"), null, true);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Brand ID is required/);
  });
  check("production rejects missing upstream brand evidence", () => {
    const result = provisioning.validateOxioEndUserBrand(endUser(), "brand-a", true);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /did not return production brand evidence/);
  });
  check("production rejects mismatched brand evidence", () => {
    const result = provisioning.validateOxioEndUserBrand(endUser("brand-b"), "brand-a", true);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /different brand/);
  });
  check("production accepts matching configured/upstream brand", () =>
    assert.deepEqual(provisioning.validateOxioEndUserBrand(endUser("brand-a"), "brand-a", true), { ok: true }));
  check("staging remains compatible when brand evidence is absent", () =>
    assert.deepEqual(provisioning.validateOxioEndUserBrand(endUser(), null, false), { ok: true }));
  const originalOxioEnv = process.env.OXIO_ENV;
  const originalExpectedBrand = process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID;
  const originalLegacyBrand = process.env.OXIO_PROD_BRAND_ID;
  process.env.OXIO_ENV = "production";
  process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID = "verified-production-brand";
  process.env.OXIO_PROD_BRAND_ID = "stale-legacy-brand";
  check("verified production Brand ID metadata outranks legacy and caller overrides", () =>
    assert.equal(client.getOxioBrandId("caller-supplied-brand"), "verified-production-brand"));
  const resolvedExpectedBrand = await client.resolveOxioBrandId("caller-supplied-brand");
  check("async resolver cannot bypass verified production Brand ID metadata", () => {
    assert.equal(resolvedExpectedBrand.brandId, "verified-production-brand");
    assert.equal(resolvedExpectedBrand.source, "env_production");
  });
  if (originalOxioEnv === undefined) delete process.env.OXIO_ENV;
  else process.env.OXIO_ENV = originalOxioEnv;
  if (originalExpectedBrand === undefined) delete process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID;
  else process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID = originalExpectedBrand;
  if (originalLegacyBrand === undefined) delete process.env.OXIO_PROD_BRAND_ID;
  else process.env.OXIO_PROD_BRAND_ID = originalLegacyBrand;

  const diagnose = (code: number) =>
    client.diagnoseCreateLineError(
      new client.OxioError("upstream identity rejection", 500, { code }, "fixture-correlation"),
      { endUserId: "fixture-end-user", countryCode: "US" },
    );
  check("OXIO code 36403 is classified as an actionable end-user failure", () => {
    const result = diagnose(36403);
    assert.equal(result.reason, "end_user");
    assert.equal(result.status, 409);
    assert.match(result.message, /Re-sync the user/);
  });
  check("OXIO code 6762 is classified as an actionable end-user failure", () => {
    const result = diagnose(6762);
    assert.equal(result.reason, "end_user");
    assert.equal(result.status, 400);
  });
  console.log("\noxio-identity-repair-check: dependency-heavy path invariants");
  const repairSrc = readFileSync(new URL("../server/oxio-provisioning.ts", import.meta.url), "utf8");
  const lineSrc = readFileSync(new URL("../server/oxio-line-provisioning.ts", import.meta.url), "utf8");
  const indexSrc = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");
  const repairRun = sourceBetween(repairSrc, "export async function runOxioIdentityRepair", "export async function maybeStartProductionIdentityRepair");
  const repairPersistence = sourceBetween(repairSrc, "async function persistIdentityRepairSummary", "export async function getLatestIdentityRepairSummary");
  const uncertainCreate = sourceBetween(lineSrc, "const recoverUncertainCreate", "if (!line) {\n    // Defensive");

  check("repair path cannot invoke createLine or provisionUser", () => {
    assert.doesNotMatch(repairRun, /\b(?:createLine|provisionUser)\s*\(/);
    assert.match(repairRun, /createdLines:\s*0/);
  });
  check("durable checkpoints retain the zero-created-lines summary", () => {
    assert.match(repairPersistence, /0 lines created/);
    assert.match(repairPersistence, /oxio_identity_repair_state/);
  });
  check("repair uses the durable Task #797 advisory lock on its held session", () => {
    assert.match(repairRun, /pg_try_advisory_lock\(\$1, \$2\).*?\[797, 1\]/s);
    assert.match(repairRun, /pg_advisory_unlock\(\$1, \$2\).*?\[797, 1\]/s);
    assert.match(repairSrc, /pg_try_advisory_lock\(\$1, \$2\).*?\[797, 1\]/s);
  });
  check("terminal repair status is based on a fresh readiness census", () => {
    assert.match(repairRun, /Completion is determined by a fresh database readiness census/);
    assert.match(repairRun, /await getIdentityRepairReadiness\(\)/);
    assert.match(repairRun, /unresolved\s*=\s*readiness\.needsRepair/);
  });
  check("uncertain network/5xx creates reconcile before any retry decision", () => {
    const uncertainIndex = uncertainCreate.search(/upstreamStatus === 0 \|\| diag\.upstreamStatus >= 500/);
    const recoveryIndex = uncertainCreate.indexOf("await recoverUncertainCreate()", uncertainIndex);
    const retryGate = uncertainCreate.indexOf('if (diag.reason === "end_user")');
    assert.ok(uncertainIndex >= 0 && recoveryIndex > uncertainIndex, "0/5xx must invoke recovery");
    assert.ok(retryGate > recoveryIndex, "retry gate must follow uncertain-outcome recovery");
    assert.match(uncertainCreate, /if \(diag\.reason === "end_user"\)[\s\S]*?rebindUserByEmail/);
  });
  check("identity repair and status endpoint responses are redacted from request logs", () => {
    const match = indexSrc.match(/SENSITIVE_LOG_PATH_RE\s*=\s*\n?\s*\/(.+)\/;/);
    assert.ok(match, "sensitive route regular expression missing");
    const sensitive = new RegExp(match[1]);
    assert.equal(sensitive.test("/api/admin/developer/oxio/identity-repair"), true);
    assert.equal(sensitive.test("/api/admin/developer/oxio/status"), true);
    assert.match(indexSrc, /if\s*\(!isSensitive\)\s*capturedJsonResponse\s*=/);
  });

  if (failures) {
    console.error(`\noxio-identity-repair-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exitCode = 1;
  } else {
    console.log("\noxio-identity-repair-check: PASS — Task #797 safeguards are covered.");
  }
}

main().catch((error) => {
  console.error("oxio-identity-repair-check: fatal error:", error);
  process.exitCode = 1;
});