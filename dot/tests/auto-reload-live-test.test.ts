import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { Pool } from "pg";
import express from "express";
import {
  canRearmLiveReload, classifyLiveReloadCallback, liveReloadBalanceProof, liveReloadCallback, liveReloadConfiguration,
} from "../server/auto-reload-live-test-decision";
import { createLiveReloadService } from "../server/auto-reload-live-test";
import { createLiveReloadRouters } from "../server/auto-reload-live-test-routes";
import { TopUpError } from "../server/topup";
import { collectLiveReloadPlanPages } from "../server/oxio-client";
import { mountOxioUsageReceiver } from "../server/oxio-usage-receiver";

const key = randomUUID(), brand = randomUUID(), trigger = randomUUID(), nested = randomUUID(), planId = randomUUID();
function environment(): NodeJS.ProcessEnv {
  return { NODE_ENV: "production", OXIO_ENV: "production",
    OXIO_AUTO_RELOAD_LIVE_TEST_ENABLED: "1", OXIO_AUTO_RELOAD_LIVE_TEST_KEY: key,
    OXIO_AUTO_RELOAD_LIVE_TEST_BRAND_ID: brand, OXIO_AUTO_RELOAD_LIVE_TEST_TRIGGER_ID: trigger,
    OXIO_AUTO_RELOAD_LIVE_TEST_USAGE_TRIGGER_ID: nested, APP_SKIP_AUTOMATIC_JOBS: "1",
    OXIO_AUTO_RELOAD_LIVE_TEST_RUN_WHILE_JOBS_PAUSED: "1",
    OXIO_AUTO_RELOAD_LIVE_TEST_EVALUATE_ON_START: "1" };
}
const scope = { lineId: randomUUID(), brandId: brand, endUserId: randomUUID(), planId };
const carrierLine = () => ({ ...scope, status: "ACTIVATED" });
function allocation(id = randomUUID(), remaining = 0, status = "USERPLAN_ACTIVE") {
  return { userPlanId: id, planId, lineId: scope.lineId, brandId: brand, status, planClass: "BASE",
    dataBalances: [{ trafficLabelId: "general", initial: "1048576", consumed: String(1048576 - remaining) }] };
}
const event = (line = scope.lineId, eventId = randomUUID()) => ({
  eventResource: "USAGE_TRIGGER", eventType: "USAGE_TRIGGER_HIT", eventId,
  eventPayload: { ownerType: "RESOURCE_TYPE_LINE", ownerId: line, triggerId: trigger, plan: { planClass: "BASE" } },
});
describe("live reload pure fail-closed decisions", () => {
  it("requires production, explicit scope and paused-worker exception; expiry is optional", () => {
    assert.ok(liveReloadConfiguration(environment()).config);
    for (const overrides of [
      { NODE_ENV: "development" }, { OXIO_ENV: "staging" }, { APP_RECOVERY_MODE: "1" },
      { OXIO_AUTO_RELOAD_LIVE_TEST_ENABLED: undefined }, { OXIO_AUTO_RELOAD_LIVE_TEST_RUN_WHILE_JOBS_PAUSED: undefined },
      { OXIO_AUTO_RELOAD_LIVE_TEST_BRAND_ID: undefined, OXIO_PROD_BRAND_ID: brand },
      { OXIO_AUTO_RELOAD_LIVE_TEST_EXPIRES_AT: "2000-01-01T00:00:00Z" },
      { OXIO_AUTO_RELOAD_LIVE_TEST_EXPIRES_AT: "forever" },
    ]) assert.equal(liveReloadConfiguration({ ...environment(), ...overrides }).config, null);
    assert.equal(liveReloadConfiguration(environment()).config?.expiresAt, null);
  });
  it("validates the local PRD-derived cue profile, not a certified provider schema", () => {
    const config = liveReloadConfiguration(environment()).config!;
    assert.equal(liveReloadCallback(event(), config)?.lineId, scope.lineId);
    assert.ok(liveReloadCallback({ ...event(), eventPayload: { ...event().eventPayload, ownerType: "LINE", lineId: scope.lineId } }, config));
    for (const input of [
      event(scope.lineId, "00000000-0000-0000-0000-000000000000"),
      { ...event(), test: true }, { ...event(), message: "Sample testing payload" },
      { ...event(), eventResource: "LINE" },
      ...[{ ownerType: "GROUP" }, { lineId: "different" }, { triggerId: randomUUID() },
        { plan: { planClass: "BOOSTER" } }, { brandId: randomUUID() }].map(p => ({ ...event(), eventPayload: { ...event().eventPayload, ...p } })),
    ]) assert.equal(liveReloadCallback(input, config), null);
  });
  it("quarantines management nesting, unknown versions/fields and ambiguous test markers", () => {
    const config = liveReloadConfiguration(environment()).config!;
    for (const input of [
      { ...event(), version: "2.0" }, { ...event(), sequence: 2 },
      { ...event(), usageTrigger: { usageTriggerId: nested } },
      { ...event(), eventPayload: { ...event().eventPayload, usageTrigger: { usageTriggerId: nested } } },
      { ...event(), eventPayload: { ...event().eventPayload, plan: { planClass: "BASE", unknown: true } } },
    ]) assert.deepEqual(classifyLiveReloadCallback(input, config), { code: "unsupported_variant", event: null });
    for (const flag of ["test", "sample", "isTest", "testing"]) {
      assert.equal(classifyLiveReloadCallback({ ...event(), [flag]: "true" }, config).code, "sample_input");
    }
    assert.equal(classifyLiveReloadCallback([], config).code, "unsupported_shape");
    assert.equal(classifyLiveReloadCallback(event(" "), config).code, "scope_mismatch");
    assert.equal(classifyLiveReloadCallback({ ...event(), version: "1.0", eventTs: "2000-01-01T00:00:00Z",
      retryLeft: 0, timezone: "PST" }, config).code, "scoped_cue",
      "unsigned timestamps/retry counters are not freshness or ordering authority");
  });
  it("derives protobuf-omitted remaining from finite consumed, aggregates only active allocations", () => {
    assert.equal(liveReloadBalanceProof(carrierLine(), { userPlans: [allocation()] }, scope).remainingPercent, 0);
    const full = allocation();
    assert.equal(liveReloadBalanceProof(carrierLine(), { userPlans: [{ ...full,
      dataBalances: [{ trafficLabelId: "general", initial: "1048576", remaining: "1048576" }],
    }] }, scope).remainingPercent, 100);
    assert.throws(() => liveReloadBalanceProof(carrierLine(), { userPlans: [{ ...full,
      dataBalances: [{ trafficLabelId: "general", initial: "1048576" }],
    }] }, scope));
    const result = liveReloadBalanceProof(carrierLine(), { userPlans: [
      allocation("a", 1048576), allocation("b", 0), allocation("queued", 1048576, "USERPLAN_PENDING"),
    ] }, scope);
    assert.equal(result.remainingPercent, 50);
    assert.deepEqual(result.activeIds, ["a", "b"]);
    const b = allocation();
    for (const balance of [
      { unlimited: true }, { initial: "Infinity" }, { consumed: "nope" }, { consumed: "1048577" },
      { remaining: "100", consumed: "1048576" }, { unit: "MB" },
    ]) assert.throws(() => liveReloadBalanceProof(carrierLine(), { userPlans: [
      { ...b, dataBalances: [{ ...b.dataBalances[0], ...balance }] },
    ] }, scope));
    assert.throws(() => liveReloadBalanceProof({ ...carrierLine(), endUserId: "other" }, { userPlans: [b] }, scope));
    assert.throws(() => liveReloadBalanceProof(carrierLine(), { userPlans: [b], next: "page2" }, scope));
    assert.throws(() => liveReloadBalanceProof(carrierLine(), { userPlans: [{ ...b, expirationTs: "2000-01-01T00:00:00Z" }] }, scope));
    assert.throws(() => liveReloadBalanceProof(carrierLine(), { userPlans: [{ ...b, dataBalances: [...b.dataBalances, ...b.dataBalances] }] }, scope));
  });
  it("rearms only positively confirmed new purchased active identities, not queued/removed/unknown", () => {
    const proof = { remainingPercent: 5, activeIds: ["new"], allIds: ["new"] };
    assert.equal(canRearmLiveReload({ state: "completed", beforeIds: ["old"], purchasedIds: ["new"] }, proof), true);
    for (const prior of [
      { state: "pending_reconciliation", beforeIds: ["old"], purchasedIds: ["new"] },
      { state: "completed", beforeIds: ["new"], purchasedIds: ["new"] },
      { state: "completed", beforeIds: ["old"], purchasedIds: ["queued"] },
      { state: "completed", beforeIds: ["old"] },
    ]) assert.equal(canRearmLiveReload(prior, proof), false);
  });
  it("follows complete scoped pagination beyond 100 allocations and rejects scope changes/partial evidence", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ userPlanId: `old-${i}` }));
    const result = await collectLiveReloadPlanPages("/v3/lines/synthetic/user-plans", async path => ({
      payload: { userPlans: path.includes("page=1&") ? page1 : [{ userPlanId: "new" }], totalCount: 101 },
      next: path.includes("page=1&") ? "/v3/lines/synthetic/user-plans?page=2&perPage=100" : null, link: null,
    }));
    assert.equal(result.userPlans.length, 101);
    for (const next of ["https://other.invalid/v3/lines/synthetic/user-plans?page=2&perPage=100",
      "/v3/lines/other/user-plans?page=2&perPage=100", "/v3/lines/synthetic/user-plans?page=1&perPage=100"]) {
      await assert.rejects(collectLiveReloadPlanPages("/v3/lines/synthetic/user-plans", async () =>
        ({ payload: { userPlans: [] }, next, link: null })));
    }
    await assert.rejects(collectLiveReloadPlanPages("/v3/lines/synthetic/user-plans", async () =>
      ({ payload: { userPlans: [], totalCount: 3 }, next: null, link: null })));
  });
  it("disabled/nonproduction status never queries the database or carrier", async () => {
    const disabled = createLiveReloadService({
      pool: { query: () => { throw new Error("must not query"); } } as any,
      env: () => ({ NODE_ENV: "development" }), carrierReady: () => false,
      verifiedPlan: () => false, readCarrier: async () => { throw new Error("must not read"); },
      purchase: async () => { throw new Error("must not purchase"); },
    });
    assert.equal((await disabled.status()).available, false);
    assert.equal(await disabled.observe(event()), false);
  });
});

/** Entirely offline PostgreSQL cluster on a private temporary Unix socket.
 * Never clones, queries or mutates the application/production database.
 * Every carrier read and purchase is explicitly injected synthetic evidence. */
describe("live reload pinned transactions and durable episodes", { concurrency: false }, () => {
  let dir: string, pool: Pool, env: NodeJS.ProcessEnv;
  let service: ReturnType<typeof createLiveReloadService>;
  let purchases = 0;
  let recoveries = 0;
  let plans: ReturnType<typeof allocation>[] = [];
  let mode: "success" | "unknown" | "final_price_change" = "success";
  let readCount = 0;
  const user = randomUUID(), rowId = randomUUID();
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "live-reload-offline-"));
    execFileSync("initdb", ["-D", join(dir, "data"), "-A", "trust", "-U", "fixture"], { stdio: "ignore" });
    execFileSync("pg_ctl", ["-D", join(dir, "data"), "-l", join(dir, "postgres.log"),
      "-o", `-F -h '' -k ${dir} -p 55439`, "-w", "start"], { stdio: "ignore" });
    pool = new Pool({ host: dir, port: 55439, user: "fixture", database: "postgres", max: 10 });
    await pool.query(`
      CREATE TABLE users(id varchar PRIMARY KEY,enabled boolean);
      CREATE TABLE plans(id varchar PRIMARY KEY,price text,currency text,plan_identifier text,status text,general_data_amount integer,general_data_unit text,brand_id varchar);
      CREATE TABLE user_subscriptions(id serial PRIMARY KEY,user_id varchar,plan_id varchar,status text,expires_at timestamptz,metadata jsonb);
      CREATE TABLE oxio_lines(id varchar PRIMARY KEY,line_id text,user_id varchar,brand_id text,oxio_end_user_id text,subscription_id integer,archived_at timestamptz,oxio_environment text,status text);
      CREATE TABLE auto_reload_policies(user_id varchar PRIMARY KEY,enabled boolean);
      CREATE TABLE orders(id serial PRIMARY KEY,subscription_id integer,order_type text,payment_mode text,settlement_status text,source text);
      CREATE TABLE notifications(id serial PRIMARY KEY,user_id varchar,metadata jsonb);
    `);
    await pool.query(await readFile(new URL("../migrations/0032_auto_reload_live_test.sql", import.meta.url), "utf8"));
    await pool.query("INSERT INTO users VALUES($1,true)", [user]);
    await pool.query("INSERT INTO plans VALUES($1,'5.00','USD','PLAN-PAYG-GLOBAL-001','active',1,'GB')", [planId]);
    const sub = (await pool.query("INSERT INTO user_subscriptions(user_id,plan_id,status) VALUES($1,$2,'active') RETURNING id", [user, planId])).rows[0].id;
    await pool.query("INSERT INTO oxio_lines VALUES($1,$2,$3,$4,$5,$6,NULL,'production','ACTIVATED')", [rowId, scope.lineId, user, brand, scope.endUserId, sub]);
    env = environment();
    plans = [allocation("old")];
    service = createLiveReloadService({
      pool, env: () => env, verifiedPlan: id => id === planId, carrierReady: () => true,
      readCarrier: async () => { readCount++; return { line: carrierLine(), plans: { userPlans: plans } }; },
      purchase: async (owner, _actor, source, options) => {
        assert.deepEqual(options?.target, { lineId: scope.lineId, baseSubscriptionId: 1 });
        if (options?.recoveryOnly) {
          assert.equal(options.retireUnsubmitted, true);
          recoveries++;
          const row = (await pool.query("SELECT * FROM user_subscriptions WHERE metadata->>'topUpIntentId'=$1", [options.intentId])).rows[0];
          if (row?.metadata?.attachNotSubmitted) throw new TopUpError("Synthetic positive no-POST proof", 409, false, true);
          if (row?.status !== "active") throw new TopUpError("Synthetic unknown remains pending", 409, true);
          return { subscription: row, oxioPlan: { outcome: "attached" } } as any;
        }
        purchases++;
        assert.equal(owner, user); assert.equal(source, "auto_reload");
        assert.ok(options?.intentId);
        // Prove the helper fence was committed on a separate connection before
        // the irreversible shared helper was called.
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM auto_reload_live_attempts WHERE intent_id=$1", [options!.intentId])).rows[0].n, 1);
        if (mode === "unknown") throw new Error("synthetic unknown outcome");
        if (mode === "final_price_change") await pool.query("UPDATE plans SET price='6.00' WHERE id=$1", [planId]);
        const sub = (await pool.query("INSERT INTO user_subscriptions(user_id,plan_id,status,metadata) VALUES($1,$2,'created',$3) RETURNING id",
          [user, planId, JSON.stringify({ topUp: true, topUpIntentId: options!.intentId })])).rows[0].id;
        await options!.beforeSubmit!({ subscriptionId: sub, lineId: scope.lineId, planId, amount: "5.00", currency: "USD" });
        await pool.query("UPDATE user_subscriptions SET status='active',metadata=metadata || $2::jsonb WHERE id=$1",
          [sub, JSON.stringify({ attachOutcome: "attached", attachBaseline: plans.length,
            _oxioPlanAttached: { userPlanIds: [`purchased-${purchases}`] } })]);
        await pool.query("INSERT INTO orders(subscription_id,order_type,payment_mode,settlement_status,source) VALUES($1,'topup_activated','test','simulated','auto_reload')", [sub]);
        await pool.query("INSERT INTO notifications(user_id,metadata) VALUES($1,$2)", [user, JSON.stringify({ subscriptionId: sub, topUp: true })]);
        plans.push(allocation(`purchased-${purchases}`, 1048576, "USERPLAN_PENDING"));
        return { subscription: { id: sub }, oxioPlan: { outcome: "attached" }, plan: { id: planId } } as any;
      },
    });
  });
  after(async () => {
    await pool?.end();
    if (dir) {
      try { execFileSync("pg_ctl", ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "ignore" }); }
      finally { await rm(dir, { recursive: true, force: true }); }
    }
  });
  it("starts once, serializes concurrent duplicate callbacks and never rearms on queued topup", async () => {
    await service.bootstrap("startup");
    await Promise.all([service.drain(), service.drain()]);
    assert.equal(purchases, 1);
    assert.equal((await service.status()).completedCount, 1);
    await service.bootstrap("startup");
    const e = event();
    assert.deepEqual(await Promise.all([service.observe(e), service.observe(e)]), [true, true]);
    await Promise.all([service.drain(), service.drain()]);
    assert.equal(purchases, 1);
    assert.equal((await service.status()).items[0].state, "waiting_replenishment");
    const before = readCount;
    await service.observe(e);
    await service.drain();
    assert.equal(readCount, before, "duplicate callback must not enqueue another balance read");
    assert.equal((await service.status()).maxTopUpsPerLine, null);
  });
  it("dedupes both trigger aliases across service restart and evaluates reordered cues only from fresh data", async () => {
    const cue = event();
    await service.observe(cue);
    const restarted = createLiveReloadService({
      pool, env: () => env, verifiedPlan: id => id === planId, carrierReady: () => true,
      readCarrier: async () => ({ line: carrierLine(), plans: { userPlans: plans } }),
      purchase: async () => { assert.fail("duplicate/delayed cue must not bypass the durable episode fence"); },
    });
    const before = (await pool.query("SELECT requested_seq FROM auto_reload_live_items WHERE line_id=$1", [rowId])).rows[0].requested_seq;
    assert.equal(await restarted.observe({ ...cue, eventPayload: { ...cue.eventPayload, triggerId: nested } }), true);
    assert.equal((await pool.query("SELECT requested_seq FROM auto_reload_live_items WHERE line_id=$1", [rowId])).rows[0].requested_seq, before);
    await Promise.all([
      restarted.observe({ ...event(), eventTs: "2030-01-01T00:00:00Z", retryLeft: 99 }),
      restarted.observe({ ...event(), eventTs: "2000-01-01T00:00:00Z", retryLeft: 0 }),
    ]);
    await restarted.drain();
    assert.equal(purchases, 1);
    assert.equal((await restarted.status()).items[0].state, "waiting_replenishment");
    const count = (await pool.query("SELECT count(*)::int AS n FROM auto_reload_live_wakeups")).rows[0].n;
    const failing = createLiveReloadService({
      pool: {
        query: pool.query.bind(pool),
        connect: async () => {
          const q = await pool.connect();
          return { release: () => q.release(), query: (sql: string, args?: any[]) => {
            if (sql.startsWith("INSERT INTO auto_reload_live_wakeups")) throw new Error("synthetic persistence failure");
            return q.query(sql, args);
          } };
        },
      } as any,
      env: () => env, verifiedPlan: id => id === planId, carrierReady: () => true,
      readCarrier: async () => { assert.fail("observe must not read carrier"); },
      purchase: async () => { assert.fail("observe must not purchase"); },
    });
    await assert.rejects(failing.observe(event()));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM auto_reload_live_wakeups")).rows[0].n, count);
  });
  it("allows another genuine depletion after purchased allocation activates, without >10% polling", async () => {
    plans[1] = allocation("purchased-1", 1000);
    await service.observe(event());
    await service.drain(); // commit next episode with exact purchased allocation
    await Promise.all([service.drain(), service.drain()]);
    assert.equal(purchases, 2);
    assert.equal((await service.status()).completedCount, 2);
  });
  it("preserves opt-outs, dynamically enrolls future eligible lines but not other brands", async () => {
    const other = randomUUID(), otherRow = randomUUID(), otherLine = randomUUID();
    await pool.query("INSERT INTO users VALUES($1,true)", [other]);
    const sub = (await pool.query("INSERT INTO user_subscriptions(user_id,plan_id,status) VALUES($1,$2,'active') RETURNING id", [other, planId])).rows[0].id;
    await pool.query("INSERT INTO oxio_lines VALUES($1,$2,$3,$4,$5,$6,NULL,'production','ACTIVATED')",
      [otherRow, otherLine, other, randomUUID(), randomUUID(), sub]);
    await service.bootstrap();
    assert.equal((await service.status()).cohortCount, 1);
    await pool.query("UPDATE oxio_lines SET brand_id=$2 WHERE id=$1", [otherRow, brand]);
    await pool.query("INSERT INTO auto_reload_policies VALUES($1,false)", [other]);
    await service.bootstrap();
    const status = await service.status();
    assert.equal(status.cohortCount, 2);
    assert.equal(status.blockedCount, 1);
    assert.ok(status.items.some(i => i.reason?.includes("opt-out")));
    assert.equal((await pool.query("SELECT enabled FROM auto_reload_policies WHERE user_id=$1", [other])).rows[0].enabled, false);
    assert.equal(await service.observe(event(otherLine)), false);
  });
  it("final catalog check blocks submit, keeps monotonic helper fence and never retries unknown outcome", async () => {
    plans[2] = allocation("purchased-2", 1000);
    await service.observe(event()); await service.drain();
    mode = "final_price_change";
    await service.drain();
    assert.equal(purchases, 3);
    await pool.query("UPDATE plans SET price='5.00' WHERE id=$1", [planId]);
    await service.observe(event()); await service.drain();
    assert.equal(purchases, 3, "a pre-submit failure after helper start cannot authorize helper replacement");
    assert.equal((await service.status()).pendingCount, 1);
  });
  it("recovers unknown intents without POST and resumes the original cue after positive no-POST proof and backoff", async () => {
    const before = recoveries;
    await pool.query("UPDATE auto_reload_live_attempts SET next_reconcile_at=now() WHERE state='pending_reconciliation'");
    await service.drain();
    assert.ok(recoveries > before);
    assert.equal(purchases, 3);
    await pool.query(`UPDATE user_subscriptions SET metadata=metadata || '{"attachNotSubmitted":true}'::jsonb
      WHERE status='created' AND metadata->>'topUp'='true'`);
    await pool.query("UPDATE auto_reload_live_attempts SET next_reconcile_at=now() WHERE state='pending_reconciliation'");
    await service.drain();
    assert.equal((await service.status()).pendingCount, 0);
    assert.equal((await service.status()).items.find(i => i.completedCount > 0)?.state, "retry_wait");
    assert.equal(purchases, 3, "positive no-POST recovery must respect the backoff");
    await service.drain();
    assert.equal(purchases, 3, "no purchase before backoff becomes due");
    mode = "success";
    await pool.query("UPDATE auto_reload_live_attempts SET next_reconcile_at=now()-interval '1 second' WHERE state='not_submitted'");
    await service.drain(); // No new callback or manual evaluation.
    assert.equal(purchases, 4);
    assert.equal((await service.status()).completedCount, 3);
  });
  it("self status is session scoped with no global counts or evaluate/cancel rights; owner routes reject admin", async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.isAuthenticated = () => !!req.headers["x-fixture-user"];
      req.user = { id: req.headers["x-fixture-user"], role: req.headers["x-fixture-role"] || "user" };
      req.session = {}; next();
    });
    const routers = createLiveReloadRouters(service);
    app.use("/owner", routers.autoReloadLiveTestRouter);
    app.use("/self", routers.selfRouter);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      assert.equal((await fetch(`${base}/self`)).status, 401);
      const headers = { "x-fixture-user": user };
      const self = await (await fetch(`${base}/self?userId=other`, { headers })).json() as any;
      assert.equal(self.cohortCount, 1); assert.equal(self.completedCount, 3);
      assert.equal(self.canEvaluate, false); assert.equal(self.canCancel, false);
      assert.ok(!JSON.stringify(self).includes(scope.lineId)); assert.ok(!JSON.stringify(self).includes(user));
      const empty = await (await fetch(`${base}/self`, { headers: { "x-fixture-user": randomUUID() } })).json() as any;
      assert.equal(empty.cohortCount, 0); assert.equal(empty.completedCount, 0);
      assert.equal((await fetch(`${base}/owner`, { headers: { ...headers, "x-fixture-role": "admin" } })).status, 403);
      assert.equal((await fetch(`${base}/owner`, { headers: { ...headers, "x-fixture-role": "owner" } })).status, 200);
      assert.equal((await fetch(`${base}/self/evaluate`, { method: "POST", headers })).status, 404);
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("enrolls multiple owned lines using explicit base targets and ignores display-only local expiry", async () => {
    await pool.query("UPDATE user_subscriptions SET expires_at='2000-01-01' WHERE id=1");
    const secondBase = (await pool.query("INSERT INTO user_subscriptions(user_id,plan_id,status,expires_at) VALUES($1,$2,'active','2000-01-01') RETURNING id", [user, planId])).rows[0].id;
    const secondRow = randomUUID(), secondLine = randomUUID();
    await pool.query("INSERT INTO oxio_lines VALUES($1,$2,$3,$4,$5,$6,NULL,'production','ACTIVATED')",
      [secondRow, secondLine, user, brand, scope.endUserId, secondBase]);
    await service.bootstrap();
    const owned = await service.status(user);
    assert.equal(owned.cohortCount, 2);
    assert.equal(owned.blockedCount, 0);
    const snap = (await pool.query("SELECT snapshot FROM auto_reload_live_items WHERE line_id=$1", [secondRow])).rows[0].snapshot;
    assert.equal(snap.baseSubscriptionId, secondBase);
    assert.equal(snap.lineId, secondLine);
  });
  it("cancellation cannot reset attempts and config key changes cannot reset authorization", async () => {
    const q = await pool.connect();
    await q.query("BEGIN");
    await q.query("SELECT pg_advisory_xact_lock(884,1)");
    let cancelled = false;
    const cancellation = service.cancel().then(result => { cancelled = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(cancelled, false, "cancellation must serialize with an existing submission transaction");
    await q.query("COMMIT"); q.release();
    const result = await cancellation;
    assert.equal(result.state, "cancelled");
    assert.equal(result.pendingCount, 0);
    await assert.rejects(service.evaluate());
    env.OXIO_AUTO_RELOAD_LIVE_TEST_KEY = randomUUID();
    await assert.rejects(service.bootstrap());
    assert.equal((await service.status()).available, false);
    assert.equal(purchases, 4);
  });
  it("managed brands isolate local populations sharing a carrier and preserve old episodes", async () => {
    await pool.query("CREATE TABLE auto_reload_brand_settings(run_key uuid)");
    await pool.query("CREATE FUNCTION catalog_is_native_manual_reservation() RETURNS boolean LANGUAGE sql AS 'SELECT true /* automatic_ok: fixture only */'");
    await pool.query("ALTER TABLE auto_reload_live_runs DROP CONSTRAINT auto_reload_live_runs_slot_check");
    await pool.query("UPDATE auto_reload_live_runs SET cancelled_at=NULL");
    const localA=randomUUID(), localB=randomUUID();
    await pool.query("UPDATE plans SET brand_id=$1", [localA]);
    const create = (localBrandId:string) => {
      const c={...liveReloadConfiguration(environment()).config!,key:randomUUID(),managed:true,localBrandId};
      return createLiveReloadService({pool,env:()=>({}),configuration:()=>({config:c,reason:null}),
        verifiedPlan:()=>true,carrierReady:()=>true,
        readCarrier:async()=>({line:carrierLine(),plans:{userPlans:[]}}),
        purchase:async()=>{throw new Error("No purchase allowed in isolation test");}});
    };
    const a=create(localA), b=create(localB);
    const before=(await pool.query("SELECT count(*)::int n FROM auto_reload_live_attempts")).rows[0].n;
    await a.bootstrap(); await b.bootstrap();
    assert.equal((await a.status(user)).cohortCount,2);
    assert.equal((await b.status(user)).cohortCount,0);
    assert.equal(await b.observe(event()),false);
    assert.equal(await a.observe(event()),true);
    assert.equal((await pool.query("SELECT count(*)::int n FROM auto_reload_live_attempts")).rows[0].n,before);
  });
});

it("authenticated observer queues only after commit and independently of diagnostic expiry", async () => {
  const app = express();
  const env = { OXIO_ENV: "production", WEBHOOKS_AUTH_USERNAME: "offline-observer",
    WEBHOOKS_AUTH_PASSWORD: "offline-only-password-32-characters", OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL: "2000-01-01T00:00:00Z" };
  let observed = 0, fail = false;
  mountOxioUsageReceiver(app, () => env, () => Date.now(), async value => {
    observed++;
    assert.equal((value as any).cue, true);
    if (fail) throw new Error("private-synthetic-storage-error");
    return true;
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/webhooks/oxio/usage`;
  const headers = { "Content-Type": "application/json",
    Authorization: "Basic " + Buffer.from(`${env.WEBHOOKS_AUTH_USERNAME}:${env.WEBHOOKS_AUTH_PASSWORD}`).toString("base64") };
  try {
    assert.equal((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"cue":true}' })).status, 401);
    assert.equal(observed, 0);
    const result = await fetch(url, { method: "POST", headers, body: '{"cue":true}' });
    assert.equal(result.status, 202);
    const response = await result.json() as any;
    assert.equal(response.receiptReady, false); assert.equal(response.automaticPurchaseReady, false);
    fail = true;
    const failure = await fetch(url, { method: "POST", headers, body: '{"cue":true}' });
    assert.equal(failure.status, 503);
    assert.ok(!(await failure.text()).includes("private"));
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});