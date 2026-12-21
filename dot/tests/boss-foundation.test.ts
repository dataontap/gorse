/**
 * Task 792 BOSS foundation regression tests.  These are deliberately pure:
 * they use schemas, mappers, and a stubbed fetch rather than BOSS credentials
 * or a database, so they are safe to run in every environment.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  TMF641_CONTACT_SCHEMA_LOCATION,
  TMF641_SCHEMA_LOCATION,
  TMF641_SERVICE_ORDER_TYPE,
  bossCallbackEventSchema,
  bossHoldResourceRequestSchema,
  bossServiceOrderCreateSchema,
} from "../server/boss-contract";
import { deriveBossCapabilities, getBossConfig, validateBossTarget, type BossConfig } from "../server/boss-config";
import { BossGatewayClient, BossGatewayError, mayRetryBossRequest, normalizeBossErrorBody } from "../server/boss-client";
import {
  bossCallbackSignature,
  compareLegacyToBoss,
  isBossOrderConfirmed,
  isPollingDue,
  mapSavedProfileToCreateLineOrder,
  nextPollDelayMs,
  redactBossValue,
  transitionInventory,
  verifyBossCallback,
  type SavedServiceProfileSnapshot,
} from "../server/boss-service";
import {
  BossRepositoryError,
  collectBossCatalogPages,
  planBossCatalogRemovals,
  summarizeBossCatalogState,
} from "../server/boss-repository";
import { runBossReconciliationPass } from "../server/boss-reconciliation-scheduler";

const configured = (overrides: Partial<BossConfig> = {}): BossConfig => ({
  stage: "staging_writes",
  environment: "staging",
  baseUrl: "https://staging.gateway.example",
  apiKey: "test-key",
  apiSecret: "test-secret",
  brandId: "BRAND_1",
  timeoutMs: 1_000,
  maxRetries: 1,
  requestsPerSecond: 100,
  allowProductionWrites: false,
  ...overrides,
});

const snapshot: SavedServiceProfileSnapshot = {
  snapshotId: "assignment-1:2",
  subscriberId: "subscriber-1",
  brandId: "BRAND_1",
  bossOfferingId: "boss-offering-9",
  country: "ca",
  createdAt: "2025-01-01T00:00:00.000Z",
  intent: { voice: true, data: true, messaging: false, roaming: false },
};

function callbackBody(eventId = "event-1", state = "completed", time = "2025-01-01T00:00:00.000Z") {
  return JSON.stringify({
    eventId, eventType: "ServiceOrderStateChangeEvent", correlationId: "txn-1",
    timeOccurred: time,
    event: { serviceOrder: { id: "boss-order-1", externalId: "subscriber-1", state } },
  });
}

describe("BOSS TMF641 contract and profile linkage", () => {
  it("preserves Kloudville's exact case-sensitive TMF641 literals", () => {
    const order = mapSavedProfileToCreateLineOrder(snapshot, {
      transactionId: "txn-1", contact: { city: "Toronto" },
    });
    assert.equal(order["@type"], TMF641_SERVICE_ORDER_TYPE);
    assert.equal(order["@schemaLocation"], TMF641_SCHEMA_LOCATION);
    assert.equal(order.contactMedium[0]["@schemaLocation"], TMF641_CONTACT_SCHEMA_LOCATION);
    assert.equal(bossServiceOrderCreateSchema.safeParse(order).success, true);
    assert.equal(bossServiceOrderCreateSchema.safeParse({ ...order, "@type": "serviceOrder_Create" }).success, false);
    assert.equal(bossServiceOrderCreateSchema.safeParse({
      ...order, contactMedium: [{ ...order.contactMedium[0], mediumType: "address" }],
    }).success, false);
  });

  it("links saved intent to a BOSS offering without authoring/copying a template", () => {
    const order = mapSavedProfileToCreateLineOrder(snapshot, {
      transactionId: "txn-1",
      contact: {},
      supportingResources: [{ name: "MSISDN", id: "14165551234", status: "HOLD" }],
    });
    const characteristics = Object.fromEntries(order.serviceOrderItem[0].service.serviceCharacteristic!.map((x) => [x.name, x.value]));
    assert.deepEqual(characteristics, {
      voiceService: true, dataService: true, messagingService: false, roamingService: false,
      planOfferingId: "boss-offering-9", profileSnapshotId: "assignment-1:2",
    });
    assert.equal(order.relatedParty[0].id, "BRAND_1");
    assert.equal(order.contactMedium[0].characteristic.country, "CA");
    assert.equal(order.serviceOrderItem[0].service.supportingResource![0].id, "14165551234");
    assert.equal(bossHoldResourceRequestSchema.safeParse({
      resourceType: "MSISDN", resourceId: "14165551234",
    }).success, false, "hold-resource requires its prefixed inventory identity");
    assert.equal("template" in order || "offering" in order, false, "order contains a reference, not a BOSS template copy");
  });

  it("rejects invalid inventory resource prefixes and invalid order states", () => {
    assert.equal(bossHoldResourceRequestSchema.safeParse({ resourceType: "MSISDN", resourceId: "ESIM.1" }).success, false);
    assert.equal(bossHoldResourceRequestSchema.safeParse({ resourceType: "MSISDN", resourceId: "MSISDN.14165551234" }).success, true);
    // COMPLETED is a documented provider callback state. Keep the rejection
    // assertion useful by exercising an actually unknown state.
    assert.equal(bossCallbackEventSchema.safeParse(JSON.parse(callbackBody("event-completed", "COMPLETED"))).success, true);
    assert.equal(bossCallbackEventSchema.safeParse(JSON.parse(callbackBody("event-x", "NOT_A_STATE"))).success, false);
  });
});

describe("BOSS rollout, target and gateway safeguards", () => {
  it("defaults to simulation with no reads or writes and requires exact production break-glass", () => {
    const defaults = getBossConfig({});
    assert.deepEqual(deriveBossCapabilities(defaults), {
      reads: false, writes: false, shadowComparison: false, simulated: true, reason: "simulation is the safe default",
    });
    assert.equal(deriveBossCapabilities(configured({ environment: "production", baseUrl: "https://gateway.oxio.com" })).writes, false);
    assert.equal(deriveBossCapabilities(configured({
      environment: "production", baseUrl: "https://gateway.oxio.com", allowProductionWrites: true,
    })).writes, true);
    assert.equal(getBossConfig({ BOSS_ALLOW_PRODUCTION_WRITES: "true" }).allowProductionWrites, false);
    assert.equal(getBossConfig({
      BOSS_ALLOW_PRODUCTION_WRITES: "I_UNDERSTAND_THIS_PROVISIONS_REAL_SERVICES",
    }).allowProductionWrites, true);
  });

  it("rejects staging/production target mismatches before any request", () => {
    assert.throws(() => validateBossTarget(configured({ baseUrl: "https://gateway.oxio.com" })), /staging environment/);
    assert.throws(() => validateBossTarget(configured({
      environment: "production", baseUrl: "https://sandbox.gateway.example",
    })), /production environment/);
  });

  it("keeps an explicit staging BOSS environment in production NODE_ENV", () => {
    assert.equal(getBossConfig({
      NODE_ENV: "production",
      BOSS_ENVIRONMENT: "staging",
    }).environment, "staging");
  });

  it("retries only safe requests or explicitly idempotent mutations", async () => {
    assert.equal(mayRetryBossRequest("GET", {}), true);
    assert.equal(mayRetryBossRequest("POST", {}), false);
    assert.equal(mayRetryBossRequest("POST", { idempotent: true }), false);
    assert.equal(mayRetryBossRequest("POST", { idempotent: true, idempotencyKey: "key-1" }), true);
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ message: "temporary" }), { status: 503 });
    };
    try {
      const client = new BossGatewayClient(configured());
      await assert.rejects(() => client.request("POST", "/v1/orders", { body: {} }), BossGatewayError);
      assert.equal(calls, 1, "unsafe POST must not replay");
      await assert.rejects(() => client.request("POST", "/v1/orders", {
        body: {}, idempotent: true, idempotencyKey: "transaction-1",
      }), BossGatewayError);
      assert.equal(calls, 3, "idempotent POST gets the configured retry");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("redacts sensitive upstream error fields", () => {
    assert.deepEqual(normalizeBossErrorBody({ token: "x", nested: { api_secret: "y", okay: 1 } }), {
      token: "[REDACTED]", nested: { api_secret: "[REDACTED]", okay: 1 },
    });
  });
});

describe("BOSS order, inventory, callback and reconciliation semantics", () => {
  it("allows only valid inventory transitions and hold release semantics", () => {
    const searched = { resourceId: "r1", state: "searched" as const, bossStatus: "AVAILABLE" as const };
    const held = transitionInventory(searched, { type: "HOLD", holdExpiresAt: "2025-01-01T00:10:00.000Z" });
    const referenced = transitionInventory(held, { type: "REFERENCE", orderExternalId: "order-1" });
    assert.equal(transitionInventory(referenced, { type: "ASSIGN" }).bossStatus, "ASSIGNED");
    assert.deepEqual(transitionInventory(held, { type: "RELEASE" }), { resourceId: "r1", state: "released", bossStatus: "AVAILABLE" });
    assert.throws(() => transitionInventory(searched, { type: "ASSIGN" }), /Invalid inventory transition/);
    assert.throws(() => transitionInventory({ ...held, state: "assigned" }, { type: "RELEASE" }), /Invalid inventory transition/);
  });

  it("authenticates callbacks, rejects replay/stale data, and accepts signed reordering for persistence ordering", async () => {
    const raw = callbackBody();
    const timestamp = "1735689600"; // 2025-01-01T00:00:00Z, Unix seconds
    const tenant = { externalBrandId: "BRAND_A", environment: "staging" as const };
    const signature = `sha256=${bossCallbackSignature("callback-secret", timestamp, tenant, raw)}`;
    const claimed = new Set<string>();
    const store = { claim: async (key: string) => !claimed.has(key) && (claimed.add(key), true) };
    const options = { callbackSecret: "callback-secret", signedTenant: tenant, nowEpochMs: 1_735_689_600_000 };
    const first = await verifyBossCallback(raw, { timestamp, signature }, store, options);
    assert.equal(first.callback.event.serviceOrder.state, "completed");
    await assert.rejects(() => verifyBossCallback(raw, { timestamp, signature }, store, options), /Replayed/);
    await assert.rejects(() => verifyBossCallback(raw, { timestamp, signature: "sha256=00" }, { claim: async () => true }, options), /Invalid/);
    await assert.rejects(() => verifyBossCallback(raw, { timestamp: "1", signature }, { claim: async () => true }, options), /outside/);
    // An earlier valid event parses and is authenticated; repository ordering,
    // not transport auth, decides whether it can advance persisted state.
    const older = callbackBody("event-earlier", "inProgress", "2024-12-31T23:00:00.000Z");
    const olderSignature = bossCallbackSignature("callback-secret", timestamp, tenant, older);
    assert.equal((await verifyBossCallback(older, { timestamp, signature: olderSignature }, { claim: async () => true }, options)).callback.event.serviceOrder.state, "inProgress");
    await assert.rejects(
      () => verifyBossCallback(raw, { timestamp, signature }, { claim: async () => true }, {
        ...options, signedTenant: { externalBrandId: "BRAND_B", environment: "staging" },
      }),
      /Invalid/,
    );
  });

  it("never treats partial downstream work as confirmed, detects legacy drift, and bounds polling", () => {
    assert.equal(isBossOrderConfirmed({ state: "completed" }), true);
    assert.equal(isBossOrderConfirmed({ state: "partial" }), false);
    const drift = compareLegacyToBoss(
      { subscriberId: "u1", lifecycleState: "active", offeringId: "p1", msisdn: "1", simId: "s1" },
      { subscriberId: "u1", lifecycleState: "suspended", offeringId: "p1", msisdn: "2", simId: "s1", observedAt: "x" },
    );
    assert.deepEqual(drift.map((x) => [x.field, x.severity]), [["lifecycleState", "critical"], ["msisdn", "warning"]]);
    assert.equal(compareLegacyToBoss({ subscriberId: "u1", lifecycleState: "active", offeringId: null, msisdn: null, simId: null }, null)[0].field, "missing_in_boss");
    assert.equal(nextPollDelayMs(100), 300_000);
    assert.equal(isPollingDue({ orderId: "o", state: "partial", lastPolledAt: null, attemptCount: 0 }, new Date()), false);
    assert.equal(isPollingDue({ orderId: "o", state: "pending", lastPolledAt: new Date(0), attemptCount: 0 }, new Date(5_000)), true);
  });

  it("redacts and bounds audit values", () => {
    const deep: any = { authorization: "Basic secret", pin: "1234", okay: "x".repeat(501) };
    let cursor = deep;
    for (let i = 0; i < 8; i++) cursor.next = {}, cursor = cursor.next;
    const safe: any = redactBossValue(deep);
    assert.equal(safe.authorization, "[REDACTED]");
    assert.equal(safe.pin, "[REDACTED]");
    assert.match(safe.okay, /…$/);
    assert.equal(safe.next.next.next.next.next.next.next, "[TRUNCATED]");
  });
});

describe("BOSS persistence/route static safety contracts", () => {
  const repository = readFileSync(new URL("../server/boss-repository.ts", import.meta.url), "utf8");
  const routes = readFileSync(new URL("../server/routes-boss.ts", import.meta.url), "utf8");
  const scheduler = readFileSync(new URL("../server/boss-reconciliation-scheduler.ts", import.meta.url), "utf8");

  it("keeps duplicate transaction replay and brand/environment ownership scoped", () => {
    assert.match(repository, /existing && !retryUnknown[\s\S]{0,120}replayed: true, outbound: false/);
    assert.match(repository, /BOSS brand\/environment ownership mismatch/);
    assert.match(repository, /brandId: input\.brandId,[\s\S]{0,80}environment/);
  });

  it("expires held inventory, releases partial failures, and blocks stale callback transitions", () => {
    assert.match(repository, /status: "EXPIRED"[\s\S]{0,250}status: "QUARANTINED"/);
    assert.match(repository, /next === "failed" \|\| next === "partial"\) await releaseOrderHolds/);
    assert.match(repository, /occurredAt < latestExternalTransition\.occurredAt/);
    assert.match(repository, /isCurrentTerminal && next !== current\.status/);
  });

  it("uses raw-body HMAC callback auth and staging-only create-line route validation", () => {
    assert.match(routes, /bossRawBody = Buffer\.from\(buffer\)/);
    assert.match(routes, /x-boss-signature/);
    assert.match(routes, /x-boss-timestamp/);
    assert.match(routes, /create-line-staging/);
    assert.match(routes, /status: z\.literal\("HOLD"\)/);
  });

  it("requires an exact live/fresh catalog mapping and expires holds in scheduler passes", () => {
    assert.match(repository, /externalOfferingId, assignment\.externalTemplateId/);
    assert.match(repository, /const \[row\] = await transactionDb/);
    assert.match(repository, /sourceState, "live"/);
    assert.match(repository, /!offering\.freshUntil \|\| offering\.freshUntil <= new Date\(\)/);
    assert.match(repository, /explicit technical revision is required/);
    assert.match(repository, /sourceTechnicalRevisionId/);
    assert.match(repository, /item\.componentKey !== componentKey/);
    assert.match(scheduler, /await deps\.expireInventoryHolds\(\)/);
  });

  it("serializes offering/profile mapping ownership and preserves active binding history", () => {
    assert.match(repository, /catalog-boss-offering:/);
    assert.match(repository, /catalog-boss-profile:/);
    assert.match(repository, /mappingLockKeys[\s\S]{0,260}\.sort\(\)/);
    assert.match(repository, /activeBossBindings[\s\S]{0,900}retire the existing binding first/);
    assert.match(repository, /offering\.serviceProfileId[\s\S]{0,220}another service profile/);
  });

  it("does not record an outage when catalog sync loses its advisory lock", () => {
    assert.match(repository, /if \(locked\) \{[\s\S]{0,700}catalogLastFailureAt/);
  });

  it("requires the selected technical revision and records the operator reason", () => {
    assert.match(routes, /const technicalRevisionIdSchema = z\.union\(\[[\s\S]{0,160}z\.string\(\)\.regex\(\/\^\[0-9a-f\]\{32\}\$/);
    assert.match(routes, /technicalRevisionId: technicalRevisionIdSchema/);
    assert.match(routes, /reason: z\.string\(\)\.trim\(\)\.min\(3\)\.max\(500\)/);
    assert.match(routes, /\}\)\.strict\(\)\.parse\(req\.body\)/);
    assert.match(routes, /input\.reason, req, "boss_catalog_offering"/);
    assert.match(routes, /technicalRevisionId: input\.technicalRevisionId/);
    assert.doesNotMatch(routes, /sourceTechnicalRevisionId/);
    assert.match(repository, /Direct OCS\/HSS adapters are not authoritative/);
    assert.match(repository, /status: "unverified"[\s\S]{0,80}checkedAt: null/);
    assert.doesNotMatch(repository, /metadata\.health/);
  });

  it("keeps ambiguous submissions pending and makes failed callback recovery retryable", () => {
    assert.match(repository, /failureCode: "SUBMISSION_UNKNOWN"/);
    assert.match(repository, /status: "pending"[\s\S]{0,180}source: "submission_unknown"/);
    assert.doesNotMatch(repository, /SUBMISSION_UNKNOWN[\s\S]{0,400}releaseOrderHolds/);
    assert.match(repository, /status, "failed"[\s\S]{0,200}attemptCount.*< 5/);
    assert.match(routes, /BossRepositoryError && error\.status >= 500/);
    assert.match(repository, /isNotNull\(bossServiceOrders\.externalOrderId\)/);
  });

  it("reclaims stale callback leases and guards unknown retries with contact hashes", () => {
    assert.match(repository, /BOSS_CALLBACK_PROCESSING_LEASE_MS/);
    assert.match(repository, /lte\(bossCallbackEvents\.updatedAt, staleBefore\)/);
    assert.match(repository, /attemptCount} \+ 1/);
    assert.match(repository, /contactHash: requestedContactHash/);
    assert.match(repository, /storedRequest\.contactHash !== requestedContactHash/);
    assert.doesNotMatch(repository, /requestPayload:\s*\{[\s\S]{0,500}\bcontact:/);
  });
});

describe("BOSS catalog synchronization behavioral contracts", () => {
  const page = (overrides: Record<string, unknown> = {}) => ({
    brandId: "BRAND_1",
    fullSnapshot: true,
    contentVersion: "catalog-v7",
    offerings: [{
      id: "offer-1",
      code: "offer-1",
      name: "Offer 1",
      lifecycleStatus: "active",
    }],
    ...overrides,
  });

  it("follows only opaque cursor pagination and preserves exact content version", async () => {
    const paths: string[] = [];
    const result = await collectBossCatalogPages(
      "/v1/catalog/offerings",
      "BRAND_1",
      async (path) => {
        paths.push(path);
        return paths.length === 1
          ? page({ nextCursor: "opaque page 2" })
          : page({ nextCursor: undefined, offerings: [{
            id: "offer-2", code: "offer-2", name: "Offer 2", lifecycleStatus: "active",
          }] });
      },
    );
    assert.deepEqual(paths, [
      "/v1/catalog/offerings",
      "/v1/catalog/offerings?cursor=opaque%20page%202",
    ]);
    assert.deepEqual(result.offerings.map((offering) => offering.id), ["offer-1", "offer-2"]);
    assert.equal(result.contentVersion, "catalog-v7");
    let mismatchedPages = 0;
    await assert.rejects(
      () => collectBossCatalogPages("/v1/catalog/offerings", "BRAND_1", async () =>
        page({
          nextCursor: mismatchedPages++ === 0 ? "next" : undefined,
          contentVersion: mismatchedPages === 1 ? "catalog-v8" : "catalog-v9",
        })),
      (error: unknown) => error instanceof BossRepositoryError && /content version/.test(error.message),
    );
    await assert.rejects(
      () => collectBossCatalogPages("/v1/catalog/offerings", "BRAND_1", async () =>
        page({ nextPath: "/not-a-documented-contract" })),
      (error: unknown) => error instanceof Error && /nextPath|Unrecognized/.test(error.message),
    );
  });

  it("retires offerings only for an explicitly verified full snapshot", () => {
    assert.deepEqual(
      planBossCatalogRemovals(["offer-1", "offer-2", "offer-2"], ["offer-1"], true),
      ["offer-2"],
    );
    assert.deepEqual(
      planBossCatalogRemovals(["offer-1", "offer-2"], ["offer-1"], false),
      [],
      "an incremental page must never invent removals",
    );
  });

  it("does not let removed offering tombstones make diagnostics permanently stale", () => {
    const summary = summarizeBossCatalogState(
      [{
        sourceState: "stale",
        lifecycleStatus: "retired",
        freshUntil: new Date("2020-01-01T00:00:00.000Z"),
      }],
      [{
        rolloutStage: "staging_writes",
        lastCatalogSyncAt: new Date("2025-01-01T00:00:00.000Z"),
      }],
      new Date("2025-01-02T00:00:00.000Z"),
    );
    assert.equal(summary.status, "unknown");
    assert.equal(summary.mirrorRows.length, 0);
    assert.equal(summary.latestSync?.toISOString(), "2025-01-01T00:00:00.000Z");
  });

  it("prevents overlapping scheduler passes with injectable dependencies", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let expires = 0;
    let catalogRuns = 0;
    const dependencies = {
      expireInventoryHolds: async () => { expires++; await blocked; },
      listCatalogSyncConfigs: async () => [],
      syncBossCatalog: async () => { catalogRuns++; },
      listSchedulableBossConfigs: async () => [],
      reconcileBossOrders: async () => undefined,
    };
    const first = runBossReconciliationPass(dependencies);
    await new Promise((resolve) => setImmediate(resolve));
    await runBossReconciliationPass(dependencies);
    assert.equal(expires, 1);
    assert.equal(catalogRuns, 0);
    release();
    await first;
  });
});