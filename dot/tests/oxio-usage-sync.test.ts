import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { sessionPool } from "../shared/db";
import { normalizeOxioUsagePayload } from "../server/oxio-client";
import {
  collectOxioUsagePages,
  canonicalUsageLineKey,
  incrementalUsageStartTime,
  makeUsageSyncState,
  runScheduledOxioUsageRefresh,
  runWithConcurrency,
  runUsageSyncSingleFlight,
  syncOxioUsageForSubscriber,
  type UsageSyncResult,
} from "../server/oxio-usage-sync";
import { calculateDataRemaining, convertDataUsageAmount } from "../server/usage-units";
import { buildSubscriberNetworkServices } from "../server/subscriber-network-services";
import { planValidationSchema } from "../shared/schema";
import {
  PAYG_CATALOG_CORRECTION_SQL,
  PAYG_PLAN_IDENTIFIER,
  PAYG_TEMPLATE_CORRECTION_SQL,
} from "../server/payg-catalog-correction";

describe("OXIO usage normalization", () => {
  it("normalizes data-only usage and creates stable replay keys", () => {
    const payload = { unit: "DAY", usage: [{
      startTime: "2026-09-01T00:00:00Z",
      dataBalance: [{ consumed: "1048576", trafficLabelId: "general", trafficLabelName: "General" }],
      // The line endpoint is data-only; these positive allowances must not
      // turn into fabricated voice/SMS consumption records.
      voiceBalance: [{ consumed: "120", type: "domestic" }],
      smsBalance: [{ consumed: "3", type: "domestic" }],
    }] };
    const first = normalizeOxioUsagePayload(payload);
    const replay = normalizeOxioUsagePayload(payload);
    assert.deepEqual(first.map((r) => [r.recordType, r.amount, r.unit]), [["data", 1024, "MB"]]);
    assert.deepEqual(first.map((r) => r.eventKey), replay.map((r) => r.eventKey));
  });

  it("ignores malformed samples without fabricating usage", () => {
    assert.deepEqual(normalizeOxioUsagePayload({ usage: [{ startTime: "bad", dataBalance: [{ consumed: "99" }] }] }), []);
  });

  it("converts candidate OXIO KB values in standalone normalization tests", () => {
    const [oneMb] = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-01T00:00:00Z",
        dataBalance: [{ consumed: "1024", trafficLabelId: "general" }],
      }],
    });
    const [oneGb] = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-02T00:00:00Z",
        dataBalance: [{ consumed: "1048576", trafficLabelId: "general" }],
      }],
    });
    assert.equal(oneMb.amount, 1);
    assert.equal(oneMb.unit, "MB");
    assert.equal(oneGb.amount, 1024);
    assert.equal(oneGb.unit, "MB");
  });

  it("calculates remaining allowance in both GB and MB plan units", () => {
    const [providerRecord] = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-03T00:00:00Z",
        dataBalance: [{ consumed: "1048576", trafficLabelId: "general" }],
      }],
    });
    const gbUsed = convertDataUsageAmount(providerRecord.amount, providerRecord.unit, "GB");
    const mbUsed = convertDataUsageAmount(providerRecord.amount, providerRecord.unit, "MB");
    assert.equal(gbUsed, 1);
    assert.equal(calculateDataRemaining(gbUsed, 5), 4);
    assert.equal(mbUsed, 1024);
    assert.equal(calculateDataRemaining(mbUsed, 2048), 1024);
  });
});

describe("OXIO incremental usage collection", () => {
  it("omits startTime on first import and follows pagination", async () => {
    const calls: Array<{ lineId: string; unit: "DAY"; startTime?: string; next?: string; maxCount?: number }> = [];
    const records = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-01T00:00:00Z",
        dataBalance: [{ consumed: "2", trafficLabelId: "general" }],
      }],
    });
    const result = await collectOxioUsagePages("private-line", null, async (input) => {
      calls.push(input);
      return calls.length === 1
        ? { records, next: "/page-2", latestPeriodStart: records[0].periodStart }
        : { records: [], next: null, latestPeriodStart: null };
    });
    assert.equal(calls[0].startTime, undefined);
    assert.equal(calls[0].lineId, "private-line");
    assert.equal(calls[0].unit, "DAY");
    assert.equal(calls[0].maxCount, undefined);
    assert.equal(calls[1].next, "/page-2");
    assert.equal(calls[1].maxCount, undefined);
    assert.equal(result.records.length, 1);
  });

  it("requests a two-day overlap after the saved cursor", async () => {
    const cursor = new Date("2026-09-04T00:00:00.000Z");
    assert.equal(incrementalUsageStartTime(cursor), "2026-09-02T00:00:00.000Z");
    let requestedStart: string | undefined;
    await collectOxioUsagePages("private-line", cursor, async (input) => {
      requestedStart = input.startTime;
      return { records: [], next: null, latestPeriodStart: null };
    });
    assert.equal(requestedStart, "2026-09-02T00:00:00.000Z");
  });

  it("keeps number changes on one line in the same history", () => {
    assert.equal(canonicalUsageLineKey("line-that-changed-number"), canonicalUsageLineKey("line-that-changed-number"));
  });

  it("starts a separate history for a replacement line", () => {
    assert.notEqual(canonicalUsageLineKey("original-line"), canonicalUsageLineKey("replacement-line"));
  });

  it("shares concurrent refreshes and uses the recent-success cache", async () => {
    const state = makeUsageSyncState();
    const refreshed: UsageSyncResult = {
      status: "refreshed", lastUpdatedAt: "2026-09-04T00:00:00.000Z", stale: false, refreshFailed: false,
    };
    const cached: UsageSyncResult = { ...refreshed, status: "cached" };
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const run = async () => { runs++; await gate; return refreshed; };
    const a = runUsageSyncSingleFlight("owner:1", false, run, async () => cached, state, 1_000_000);
    const b = runUsageSyncSingleFlight("owner:1", true, run, async () => cached, state, 1_000_000);
    release();
    assert.deepEqual(await Promise.all([a, b]), [refreshed, refreshed]);
    assert.equal(runs, 1);
    assert.equal(
      (await runUsageSyncSingleFlight("owner:1", false, run, async () => cached, state, 1_000_001)).status,
      "cached",
    );
    assert.equal(runs, 1);
  });

  it("does not cache provider failures as successful refreshes", async () => {
    const state = makeUsageSyncState();
    const failed: UsageSyncResult = { status: "failed", lastUpdatedAt: null, stale: true, refreshFailed: true };
    let runs = 0;
    const run = async () => { runs++; return failed; };
    assert.equal((await runUsageSyncSingleFlight("owner:2", false, run, run, state, 2_000_000)).status, "failed");
    assert.equal((await runUsageSyncSingleFlight("owner:2", false, run, run, state, 2_000_001)).status, "failed");
    assert.equal(runs, 2);
  });

  it("bounds scheduled refresh concurrency and keeps processing the batch", async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    await runWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(item);
      active--;
    });
    assert.equal(peak, 2);
    assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5]);
  });

  it("runs scheduled candidates through the existing subscriber sync path", async () => {
    const calls: Array<[string, number]> = [];
    const result = await runScheduledOxioUsageRefresh({
      candidates: [{ userId: "one", subscriptionId: 1 }, { userId: "two", subscriptionId: 2 }],
      sync: async (userId, subscriptionId) => {
        calls.push([userId, subscriptionId]);
        return subscriptionId === 1
          ? { status: "refreshed", lastUpdatedAt: null, stale: false, refreshFailed: false }
          : { status: "failed", lastUpdatedAt: null, stale: true, refreshFailed: true };
      },
    });
    assert.deepEqual(calls.sort(), [["one", 1], ["two", 2]]);
    assert.deepEqual(result, { selected: 2, refreshed: 1, skipped: 0, failed: 1 });
  });

  it("returns a pool-sized set of no-line fallbacks without deadlocking", async () => {
    const requests = Array.from({ length: 10 }, (_, index) =>
      syncOxioUsageForSubscriber(`usage-no-line-${index}`, -10_000 - index, {
        force: true,
        dependencies: {
          fetchPage: async () => {
            throw new Error("No-line requests must never reach OXIO");
          },
        },
      }),
    );
    const results = await Promise.race([
      Promise.all(requests),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("pool-sized no-line fallback deadlocked")), 10_000),
      ),
    ]);
    assert.equal(results.length, 10);
    assert.ok(results.every((result) => result.status === "unavailable"));
  });
});

describe("subscriber usage integration contracts", () => {
  const routes = readFileSync(resolve(import.meta.dirname, "../server/routes-subscriber.ts"), "utf8");
  const home = readFileSync(resolve(import.meta.dirname, "../client/src/pages/me-home.tsx"), "utf8");
  const detail = readFileSync(resolve(import.meta.dirname, "../client/src/pages/me-usage.tsx"), "utf8");
  const usageHelper = readFileSync(resolve(import.meta.dirname, "../client/src/lib/usage-display.ts"), "utf8");
  const usageDisplay = readFileSync(resolve(import.meta.dirname, "../client/src/components/usage-display.tsx"), "utf8");
  const service = readFileSync(resolve(import.meta.dirname, "../server/oxio-usage-sync.ts"), "utf8");
  const storage = readFileSync(resolve(import.meta.dirname, "../server/storage.ts"), "utf8");
  const client = readFileSync(resolve(import.meta.dirname, "../server/oxio-client.ts"), "utf8");
  const seed = readFileSync(resolve(import.meta.dirname, "../server/plan-seed.ts"), "utf8");

  it("syncs both cache-backed usage endpoints after ownership validation", () => {
    assert.match(routes, /sub\.userId !== userId[\s\S]*syncOxioUsageForSubscriber\(userId, subscriptionId/);
    assert.equal((routes.match(/syncOxioUsageForSubscriber\(userId, subscriptionId/g) || []).length, 2);
  });

  it("keeps usage wireless-only and current-environment scoped", () => {
    assert.match(service, /COALESCE\(s\.service_type, 'wireless'\)='wireless'/);
    assert.match(service, /l\.archived_at IS NULL/);
    assert.match(service, /l\.oxio_environment=\$3/);
    assert.match(service, /s\.user_id=\$2/);
    assert.match(service, /l\.subscription_id=s\.id OR l\.subscription_id IS NULL/);
    assert.match(detail, /serviceType[\s\S]*"wireless"/);
    assert.match(service, /provider_environment=\$4/);
    assert.match(storage, /eq\(usageRecords\.providerEnvironment, environment\)/);
    assert.match(storage, /hasCurrentOxioLine: currentLineSubscriptionIds\.has/);
    assert.match(home, /selectPrimaryWirelessSubscription/);
    assert.match(detail, /selectPrimaryWirelessSubscription/);
    assert.match(usageHelper, /status === "active" && subscription\.hasCurrentOxioLine/);
  });

  it("keeps subscriber reporting on the canonical line identity", () => {
    assert.match(service, /canonicalUsageLineKey/);
    assert.match(service, /provider_line_id=l\.line_id/);
    assert.match(service, /SELECT last_success_at[\s\S]*CASE WHEN UPPER\(COALESCE\(l\.status,''\)\) IN \('ACTIVE','ACTIVATED'\)/);
    assert.match(storage, /getCanonicalUsageLine/);
    assert.match(storage, /innerJoin\(users/);
    assert.match(storage, /eq\(usageSyncCheckpoints\.providerLineId, line\.lineId\)/);
    assert.match(storage, /eq\(usageRecords\.providerLineKey, lineKey\)/);
    assert.doesNotMatch(service, /phone_number|phoneNumber/);
  });

  it("separates retained legacy report rows without deleting them", () => {
    assert.match(storage, /providerPayload} \?\& ARRAY\['lineId', 'consumptionDate', 'isBalanceDeducted'\]/);
    assert.match(storage, /retiredReportPayloadPredicate/);
    const migration = readFileSync(resolve(import.meta.dirname, "../migrations/0018_oxio_usage_sync.sql"), "utf8");
    assert.match(migration, /SET provider = 'oxio-data-share'/);
    assert.match(migration, /provider_payload \?\& ARRAY\['lineId', 'consumptionDate', 'isBalanceDeducted'\]/);
    assert.match(migration, /cursor_time = NULL/);
    assert.match(migration, /direct_success_at TIMESTAMP/);
    assert.match(migration, /reset-ambiguous-cursors-v2/);
    assert.doesNotMatch(migration, /UPDATE usage_sync_checkpoints[\s\S]*SET provider\s*=/);
    assert.doesNotMatch(migration, /UPDATE usage_sync_checkpoints[\s\S]*last_error\s*=/);
    assert.doesNotMatch(migration, /DELETE FROM usage_records/i);
  });

  it("retains the old direct daily key during a reset replay", () => {
    assert.match(client, /eventIdentityPrefix = unit === "DAY" \? "data"/);
    assert.doesNotMatch(client, /legacyEventKey/);
    assert.doesNotMatch(service, /record\.legacyEventKey/);
    assert.match(service, /direct_success_at=\$2/);
    assert.match(storage, /directSuccessAt/);
    assert.match(storage, /canonicalUsageRecordScope/);
  });

  it("uses overlap plus idempotent upsert and serialized refresh", () => {
    assert.match(service, /OVERLAP_MS = 2 \* 24/);
    assert.match(service, /ON CONFLICT \(provider,provider_environment,provider_line_key,provider_event_key\)/);
    assert.match(service, /pg_try_advisory_lock/);
  });

  it("schedules only active current-environment lines with bounded provider backoff", () => {
    assert.match(service, /s\.status='active'/);
    assert.match(service, /UPPER\(COALESCE\(l\.status,''\)\) IN \('ACTIVE','ACTIVATED'\)/);
    assert.match(service, /l\.oxio_environment=\$1/);
    assert.match(service, /OXIO_USAGE_SYNC_FAILURE_BACKOFF_MINUTES/);
    assert.match(service, /OXIO_USAGE_SYNC_CONCURRENCY/);
    assert.match(service, /\[802, cfg\.environment\]/);
    assert.match(service, /scheduledPassInFlight/);
    assert.match(service, /clearTimeout\(usageRefreshInitialTimeout\)/);
    assert.match(service, /provider_environment=\$3 AND provider_line_id=\$4/);
    assert.match(service, /scheduleOxioUsageRefresh/);
  });

  it("uses the line usage endpoint without the rejected fixed page size", () => {
    assert.match(client, /\/v2\/lines\/\$\{encodeURIComponent\(params\.lineId\)\}\/usage/);
    assert.match(client, /maxCount !== undefined/);
    assert.doesNotMatch(client, /params\.maxCount \?\? 500/);
    assert.doesNotMatch(service, /maxCount:\s*500/);
    assert.doesNotMatch(service, /fetchDataShare|collectOxioDataShareUsage|OXIO_USAGE_SOURCE|data-share/);
    assert.match(service, /unit:\s*"DAY"/);
  });

  it("keeps cached usage visible after provider failures", () => {
    assert.match(service, /last_error=\$1/);
    assert.match(service, /return readStatus\(userId, subscriptionId, "failed", client, providerLineId\)/);
    assert.match(usageDisplay, /Usage is stale\. Showing saved usage\./);
    assert.match(usageDisplay, /Carrier usage is unavailable\. No saved usage\./);
    assert.match(usageHelper, /hasSavedUsage/);
  });

  it("defines and forward-corrects GLOBAL PAYG as data-only", () => {
    assert.match(seed, /name: "GLOBAL PAYG"[\s\S]*general_data_amount: 10[\s\S]*voice_type: "NoVoice"[\s\S]*voice_minutes: 0[\s\S]*sms_type: "NoSMS"[\s\S]*sms_count: 0/);
    assert.match(seed, /name: "GLOBAL PAYG"[\s\S]*generalDataAmount: 10[\s\S]*voiceType: "NoVoice"[\s\S]*smsType: "NoSMS"/);
    assert.match(PAYG_TEMPLATE_CORRECTION_SQL, /- 'voiceMinutes' - 'smsCount'[\s\S]*'voiceType', 'NoVoice'[\s\S]*'smsType', 'NoSMS'/);
    assert.match(PAYG_TEMPLATE_CORRECTION_SQL, /plan_data::jsonb->>'oxioPlanId' = \$1/);
    assert.doesNotMatch(PAYG_TEMPLATE_CORRECTION_SQL, /UPPER[\s\S]*GLOBAL PAYG/);
    assert.match(PAYG_CATALOG_CORRECTION_SQL, /voice_minutes = 0[\s\S]*sms_count = 0/);
    assert.match(PAYG_CATALOG_CORRECTION_SQL, /WHERE plan_identifier = 'PLAN-PAYG-GLOBAL-001'/);
    assert.doesNotMatch(PAYG_CATALOG_CORRECTION_SQL, /UPPER[\s\S]*GLOBAL PAYG/);
  });

  it("uses valid disabled-service values and reports PAYG voice and SMS unprovisioned", () => {
    assert.equal(planValidationSchema.shape.voiceType.safeParse("NoVoice").success, true);
    assert.equal(planValidationSchema.shape.smsType.safeParse("NoSMS").success, true);
    const services = buildSubscriberNetworkServices({
      generalDataAmount: 1,
      generalDataUnit: "GB",
      voiceType: "NoVoice",
      voiceMinutes: 0,
      smsType: "NoSMS",
      smsCount: 0,
    });
    assert.equal(services.find((service) => service.key === "data")?.provisioned, true);
    assert.equal(services.find((service) => service.key === "voice")?.provisioned, false);
    assert.equal(services.find((service) => service.key === "sms")?.provisioned, false);
  });

  it("does not alter a noncanonical local plan with the same GLOBAL PAYG name", async () => {
    const client = await sessionPool.connect();
    const localId = randomUUID();
    const localIdentifier = `LOCAL-PAYG-${randomUUID()}`;
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO plans
         SELECT (jsonb_populate_record(NULL::plans, to_jsonb(p) || jsonb_build_object(
           'id', $2::text,
           'plan_identifier', $3::text,
           'name', 'GLOBAL PAYG',
           'is_global', false,
           'voice_type', 'Custom',
           'voice_minutes', 75,
           'sms_type', 'Custom',
           'sms_count', 80
         ))).*
         FROM plans p
         WHERE p.plan_identifier = $1
         LIMIT 1
         RETURNING id`,
        [PAYG_PLAN_IDENTIFIER, localId, localIdentifier],
      );
      assert.equal(inserted.rowCount, 1);

      await client.query(PAYG_CATALOG_CORRECTION_SQL);
      const local = await client.query(
        `SELECT voice_type, voice_minutes, sms_type, sms_count
         FROM plans WHERE id = $1`,
        [localId],
      );
      assert.deepEqual(local.rows[0], {
        voice_type: "Custom",
        voice_minutes: 75,
        sms_type: "Custom",
        sms_count: 80,
      });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("does not alter a same-name global template with a different OXIO mapping", async () => {
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO templates (name, description, plan_data, is_global)
         VALUES ('GLOBAL PAYG', 'Independent operator template', $1::json, true)
         RETURNING id`,
        [JSON.stringify({
          oxioPlanId: randomUUID(),
          generalDataAmount: 3,
          generalDataUnit: "GB",
          voiceType: "Custom",
          voiceMinutes: 75,
          smsType: "Custom",
          smsCount: 80,
        })],
      );
      const templateId = inserted.rows[0].id;

      await client.query(PAYG_TEMPLATE_CORRECTION_SQL, ["07e0b1a8-9958-4417-9571-b7d1c1bfa2c8"]);
      const local = await client.query(
        `SELECT plan_data FROM templates WHERE id = $1`,
        [templateId],
      );
      assert.deepEqual(local.rows[0].plan_data, {
        oxioPlanId: local.rows[0].plan_data.oxioPlanId,
        generalDataAmount: 3,
        generalDataUnit: "GB",
        voiceType: "Custom",
        voiceMinutes: 75,
        smsType: "Custom",
        smsCount: 80,
      });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("mutes observed zero allowances without inventing missing consumption", () => {
    assert.match(usageDisplay, /disabled = !unavailable && !unlimited && limit === 0/);
    assert.match(usageDisplay, /displayedUsed = disabled \? 0 : used/);
    assert.match(usageDisplay, /opacity-50/);
    assert.match(usageDisplay, /data-disabled/);
    assert.match(storage, /voiceLimit === 0 && !voiceUnlimited \? 0 : summary\.voiceUsed/);
    assert.match(storage, /smsLimit === 0 && !smsUnlimited \? 0 : summary\.smsUsed/);
  });

  it("shows freshness on both pages and explicit refresh on detail", () => {
    assert.match(home, /UsageRefreshNotice/);
    assert.match(usageDisplay, /text-usage-freshness/);
    assert.match(detail, /button-refresh-usage/);
    assert.match(detail, /refresh=1/);
    assert.match(usageDisplay, /Showing saved usage/);
  });
});