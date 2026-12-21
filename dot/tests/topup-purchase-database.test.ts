import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { applicationPool, sessionPool } from "../shared/db";
import { subscriberRouter } from "../server/routes-subscriber";
import { nativeReservationDdl } from "../scripts/catalog-native-reservation-ddl.mjs";
import { getTopUpDisplayValidity } from "../server/subscription-display-validity";

it("real purchase POST passes settled legacy history without catalogue routines and records one native purchase", { timeout: 60000 }, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(!process.env.REPLIT_DEPLOYMENT);
  // Process-local synthetic configuration. Every outbound fetch is intercepted.
  process.env.OXIO_ENV = "production";
  process.env.OXIO_BASE_URL = "https://api.brandvno.com";
  process.env.OXIO_PROD_BASE_URL = "https://carrier.invalid";
  process.env.OXIO_PROD_KEY = "synthetic";
  process.env.OXIO_PROD_AUTH_TOKEN = "synthetic";
  const schema = `purchase_${randomUUID().replaceAll("-", "")}`;
  const original = applicationPool.query.bind(applicationPool);
  const pool = new Pool({ ...applicationPool.options, options: `-c search_path=${schema}` });
  const user = randomUUID(), line = `synthetic-${randomUUID()}`;
  const plan = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";
  const replacements: ReturnType<typeof mock.method>[] = [];
  let server: ReturnType<typeof express.prototype.listen> | undefined;
  let posts = 0;
  const realFetch = globalThis.fetch;
  try {
    await original(`CREATE SCHEMA ${schema}`);
    await pool.query("CREATE SEQUENCE fixture_ids START 100; CREATE SEQUENCE order_number_seq START 100");
    for (const table of ["users", "plans", "user_subscriptions", "oxio_lines", "orders", "payments",
      "subscription_events", "subscription_snapshots", "topup_purchase_guards", "notifications",
      "catalog_assignments", "service_fulfillment_orders", "brands", "catalog_plan_lineage",
      "auto_reload_live_runs","auto_reload_live_items","auto_reload_live_attempts"]) {
      await pool.query(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`);
      const serials = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_default LIKE 'nextval%'", [schema, table]);
      for (const { column_name } of serials.rows) {
        assert.match(column_name, /^[a-z_]+$/);
        await pool.query(`ALTER TABLE ${table} ALTER COLUMN ${column_name} SET DEFAULT nextval('fixture_ids')`);
      }
    }
    await pool.query("INSERT INTO users(id,email) VALUES($1,$2)", [user, `${user}@fixture.invalid`]);
    await pool.query(`INSERT INTO plans(id,name,eligibility,country,plan_class,recurrence,duration,price,currency,plan_identifier,service_profile_id)
      VALUES($1,'GLOBAL PAYG','Individual',ARRAY['US'],'Base','OneTime','30Days',10,'USD','PLAN-PAYG-GLOBAL-001','synthetic')`, [plan]);
    await pool.query(`INSERT INTO user_subscriptions(id,user_id,plan_id,status,metadata,expires_at)
      VALUES(1,$1,$2,'active','{}','2020-01-01'),
      (2,$1,$2,'active','{"topUp":true,"source":"self_service","attachOutcome":"attached"}','2020-01-01')`, [user, plan]);
    await pool.query(`INSERT INTO orders(order_number,user_id,plan_id,subscription_id,order_type,status)
      VALUES('SYNTHETIC-OLD',$1,$2,2,'topup_activated','completed')`, [user, plan]);
    await pool.query(`INSERT INTO oxio_lines(user_id,subscription_id,line_id,oxio_end_user_id,plan_id,status,oxio_environment,country_code)
      VALUES($1,1,$2,'synthetic',$3,'ACTIVATED','production','US')`, [user, line, plan]);
    await pool.query(await nativeReservationDdl());
    await pool.query(`CREATE TRIGGER user_subscriptions_catalog_orderable BEFORE INSERT OR UPDATE OF plan_id ON user_subscriptions
      FOR EACH ROW EXECUTE FUNCTION catalog_require_orderable_subscription_plan();
      CREATE TRIGGER user_subscriptions_catalog_assignment AFTER INSERT ON user_subscriptions
      FOR EACH ROW EXECUTE FUNCTION catalog_create_initial_subscription_assignment()`);
    const candidate = {
      user_id: user, plan_id: plan, status: "created",
      metadata: { topUp: true, fulfillmentPath: "oxio_native_manual", source: "self_service",
        carrierEnvironment: "production", paymentMode: "test", paymentExecution: "simulated",
        reservationToken: "fixture", topUpIntentId: "fixture", topUpOf: 1, lineId: line },
    };
    const gate = async (value: unknown) => (await pool.query(
      "SELECT catalog_is_native_manual_reservation(jsonb_populate_record(NULL::user_subscriptions,$1::jsonb)) AS allowed",
      [JSON.stringify(value)],
    )).rows[0].allowed;
    assert.equal(await gate(candidate), false, "a held purchase guard is required");
    await pool.query("INSERT INTO topup_purchase_guards(user_id,plan_id,claimed_at,claim_token,held) VALUES($1,$2,now(),'fixture',true)", [user, plan]);
    assert.equal(await gate(candidate), true);
    for (const change of [
      { source: "auto_reload" }, { carrierEnvironment: "staging" }, { lineId: "wrong" },
      { topUpOf: 2 }, { reservationToken: "" }, { topUpIntentId: "" }, { paymentMode: "live" },
    ]) assert.equal(await gate({ ...candidate, metadata: { ...candidate.metadata, ...change } }), false);
    assert.equal(await gate({ ...candidate, status: "active" }), false);
    assert.equal(await gate({ ...candidate, user_id: "someone-else" }), false);
    await pool.query("DELETE FROM topup_purchase_guards");
    for (const target of [applicationPool, sessionPool]) {
      replacements.push(mock.method(target, "query", (...args: any[]) => (pool.query as any)(...args).catch((error: Error) => {
        console.error("Synthetic database fixture:", error.message);
        throw error;
      })));
      replacements.push(mock.method(target, "connect", (...args: any[]) => (pool.connect as any)(...args)));
    }
    replacements.push(mock.method(globalThis, "fetch", async (input: any, init: any) => {
      const url = new URL(String(input));
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      assert.equal(url.hostname, "carrier.invalid", "No real external requests are permitted");
      assert.equal(url.pathname, `/v3/lines/${line}/user-plans`);
      if (init?.method === "POST") posts++;
      const userPlans = Array.from({ length: 1 + posts }, (_, i) => ({
        userPlanId: `synthetic-allocation-${i}`, planId: plan, status: "USERPLAN_ACTIVE",
      }));
      return new Response(JSON.stringify({ userPlans: init?.method === "POST" ? userPlans.slice(-1) : userPlans }), { status: 200 });
    }));
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.user = { id: user, role: "user" }; req.session = {}; req.isAuthenticated = () => true; next(); });
    app.use("/api/v1", subscriberRouter);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/v1/me/subscriptions/topup`, { method: "POST" });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(posts, 1);
    assert.equal(body.subscription.metadata.fulfillmentPath, "oxio_native_manual");
    assert.equal(body.subscription.status, "active");
    assert.equal((await pool.query("SELECT count(*)::int n FROM payments")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM orders WHERE subscription_id=$1", [body.subscription.id])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM catalog_assignments")).rows[0].n, 0);
    const firstValidity = await getTopUpDisplayValidity(user, "production");
    assert.ok(firstValidity.get(1));
    const subscriptionsUrl = `http://127.0.0.1:${(server.address() as any).port}/api/v1/me/subscriptions`;
    for (let read = 0; read < 2; read++) {
      const listed = await fetch(subscriptionsUrl);
      assert.equal(listed.status, 200);
      const subscriptions = await listed.json();
      assert.equal(subscriptions.find((s: any) => s.id === 1).effectiveExpiresAt, firstValidity.get(1));
      assert.equal(subscriptions.find((s: any) => s.id === 1).expiresAt, "2020-01-01T00:00:00.000Z");
      assert.equal(subscriptions.find((s: any) => s.id === body.subscription.id).effectiveExpiresAt, null);
    }
    const anchor = (await pool.query("SELECT created_at::text stamp FROM user_subscriptions WHERE id=$1", [body.subscription.id])).rows[0].stamp;
    assert.equal(firstValidity.get(1), new Date(new Date(anchor.replace(" ", "T") + "Z").getTime() + 30 * 86400000).toISOString());
    // Reproduce the costly case: carrier succeeds, local activation transaction
    // fails. A retry must recover that reservation, never POST another allotment.
    await pool.query(`CREATE FUNCTION reject_fixture_activation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.status='active' AND OLD.status='created' THEN RAISE EXCEPTION 'synthetic activation failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fixture_activation_failure BEFORE UPDATE ON user_subscriptions
      FOR EACH ROW EXECUTE FUNCTION reject_fixture_activation()`);
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/v1/me/subscriptions/topup`;
    const failed = await fetch(url, { method: "POST" });
    assert.equal(failed.status, 500);
    assert.equal(posts, 2);
    const pending = (await pool.query("SELECT id FROM user_subscriptions WHERE status='created'")).rows;
    assert.equal(pending.length, 1);
    assert.deepEqual(await getTopUpDisplayValidity(user, "production"), firstValidity, "unfinished purchase must not extend validity");
    await pool.query("DROP TRIGGER fixture_activation_failure ON user_subscriptions");
    const recovered = await fetch(url, { method: "POST" });
    const recovery = await recovered.json();
    assert.equal(recovered.status, 201, JSON.stringify(recovery));
    assert.equal(recovery.subscription.id, pending[0].id);
    assert.equal(posts, 2, "retry must not repeat carrier submission");
    assert.equal((await pool.query("SELECT count(*)::int n FROM payments WHERE subscription_id=$1", [pending[0].id])).rows[0].n, 1);
    const recoveredValidity = await getTopUpDisplayValidity(user, "production");
    assert.ok(recoveredValidity.get(1)! >= firstValidity.get(1)!);
    assert.deepEqual(await getTopUpDisplayValidity(user, "production"), recoveredValidity);
    // Automatic native purchase uses the SAME SQL guard and completion path,
    // with its independently committed journal fence, not invented catalog approval.
    const run=randomUUID(),item=randomUUID(),attempt=randomUUID(),intent=`live-test:${run}:${item}:1`;
    const canonical=(await pool.query("SELECT id FROM oxio_lines WHERE line_id=$1",[line])).rows[0];
    await pool.query(`INSERT INTO auto_reload_live_runs(slot,test_key,brand_id,trigger_id,usage_trigger_id)
      VALUES(2,$1,'fixture-carrier','fixture-trigger','fixture-usage')`,[run]);
    await pool.query(`INSERT INTO auto_reload_live_items(id,test_key,line_id,user_id,carrier_line_id,snapshot)
      VALUES($1,$2,$3,$4,$5,$6)`,[item,run,canonical.id,user,line,JSON.stringify({planId:plan,baseSubscriptionId:1})]);
    await pool.query(`INSERT INTO auto_reload_live_attempts(id,item_id,episode,intent_id,source,before_ids,amount,currency)
      VALUES($1,$2,1,$3,'callback','[]','10.00','USD')`,[attempt,item,intent]);
    const {performGlobalPaygTopUp}=await import("../server/topup");
    await pool.query("UPDATE topup_purchase_guards SET claimed_at=now()-interval '1 hour' WHERE user_id=$1",[user]);
    await pool.query("UPDATE user_subscriptions SET created_at=now()-interval '1 hour' WHERE user_id=$1",[user]);
    const automatic=await performGlobalPaygTopUp(user,{userId:user,role:"automation"},"auto_reload",{
      intentId:intent,target:{lineId:line,baseSubscriptionId:1},beforeSubmit:async()=>{},
    });
    assert.equal(automatic.oxioPlan.outcome,"attached");
    assert.equal(posts,3);
    const autoOrder=(await pool.query("SELECT source,payment_mode,settlement_status FROM orders WHERE subscription_id=$1",[automatic.subscription.id])).rows[0];
    assert.deepEqual(autoOrder,{source:"auto_reload",payment_mode:"test",settlement_status:"simulated"});
  } finally {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    replacements.reverse().forEach(r => r.mock.restore());
    await pool.end();
    await original(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});
