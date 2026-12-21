import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectOxioDataShareUsage } from "../server/oxio-data-share";
import { isRecoveryMode, shouldSkipAutomaticJobs } from "../server/recovery-mode";

it("does not permit the legacy three-template subscriber collector to call production", async () => {
  await assert.rejects(collectOxioDataShareUsage({
    lineId: "fixture-only",
    start: new Date("2026-09-29T00:00:00Z"),
    end: new Date("2026-09-30T00:00:00Z"),
  }), /legacy subscriber collector is disabled/);
});

it("keeps subscriber consumption on the public line API and leaves controls independent", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const sync = read("../server/oxio-usage-sync.ts");
  assert.match(sync, /deps\?\.fetchPage \?\? getLineUsagePage/);
  assert.doesNotMatch(sync, /data-share|collectOxioDataShareUsage|OXIO_USAGE_SOURCE/);
  const transport = read("../server/oxio-data-share-transport.ts");
  assert.doesNotMatch(transport, /getOxioConfig|OXIO_PROD_AUTH_TOKEN|env\.OXIO_KEY|env\.OXIO_AUTH_TOKEN/);
  const check = read("../server/oxio-data-share-report-check.ts");
  assert.doesNotMatch(check, /sessionPool|@shared\/db|auto-reload|scheduleOxioUsageRefresh/);
  assert.equal(shouldSkipAutomaticJobs({ APP_SKIP_AUTOMATIC_JOBS: "1" }), true);
  assert.equal(isRecoveryMode({ APP_SKIP_AUTOMATIC_JOBS: "1" }), false);
  assert.equal(shouldSkipAutomaticJobs({ APP_RECOVERY_MODE: "1" }), true);
});