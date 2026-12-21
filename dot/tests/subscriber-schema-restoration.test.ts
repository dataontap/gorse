import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { sessionPool, applicationPool } from "../shared/db";
import { subscriberRouter } from "../server/routes-subscriber";
import * as oxio from "../server/oxio-client";
import { getGlobalPaygPlan, getGlobalPaygTopUpOptions } from "../server/topup";
import { getUserSubscriptions } from "../server/storage";
import { resolveTopUpTargetLine, getTopUpAttachMode } from "../server/oxio-plan-attach";

it("restored schema serves network and top-up options for expired allocations on an active line", async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.notEqual(process.env.REPLIT_DEPLOYMENT, "1");
  const schema = `availability_fixture_${randomUUID().replaceAll("-", "")}`;
  const original = sessionPool.query.bind(sessionPool);
  const isolated = new Pool({ ...sessionPool.options, options: `-c search_path=${schema},public` });
  const replacements: ReturnType<typeof mock.method>[] = [];
  let server: ReturnType<typeof express.prototype.listen> | undefined;
  try {
    const columns = await original("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='plans' AND column_name='communications_routing'");
    assert.equal(columns.rowCount, 1);
    for (const table of ["communications_policy_history", "communications_org_controls", "communications_reviewers", "communications_review_audit", "communications_operations", "communications_review_evidence"]) {
      const result = await original("SELECT to_regclass($1) AS name", [`public.${table}`]);
      assert.ok(result.rows[0].name, table);
    }
    await original(`CREATE SCHEMA ${schema}`);
    for (const table of ["users", "plans", "user_subscriptions", "oxio_lines"]) {
      await original(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`);
    }
    const user = randomUUID();
    const plan = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";
    await isolated.query("INSERT INTO users(id,email,oxio_sync_status) VALUES ($1,$2,'active')", [user, `${user}@fixture.invalid`]);
    await isolated.query(`INSERT INTO plans(id,name,eligibility,country,plan_class,recurrence,duration,price,plan_identifier,general_data_amount,service_profile_id)
      VALUES ($1,'GLOBAL PAYG','Individual',ARRAY['US'],'Base','OneTime','30Days',2,'PLAN-PAYG-GLOBAL-001',1,'synthetic-profile')`, [plan]);
    await isolated.query(`INSERT INTO user_subscriptions(id,user_id,plan_id,status,expires_at,metadata)
      VALUES (894001,$1,$2,'active','2020-01-01','{}'),(894002,$1,$2,'active','2020-02-01','{"topUp":true}')`, [user, plan]);
    await isolated.query(`INSERT INTO oxio_lines(user_id,subscription_id,oxio_end_user_id,line_id,plan_id,status,oxio_environment,country_code)
      VALUES ($1,894001,'synthetic-end-user','synthetic-availability-line',$2,'ACTIVATED',$3,'US')`, [user, plan, oxio.getOxioConfig().environment]);
    for (const pool of [sessionPool, applicationPool]) {
      replacements.push(mock.method(pool, "query", (...args: any[]) => (isolated.query as any)(...args)));
      replacements.push(mock.method(pool, "connect", (...args: any[]) => (isolated.connect as any)(...args)));
    }
    const app = express();
    app.use((req: any, _res, next) => { req.user = { id: user, role: "user" }; req.session = {}; req.isAuthenticated = () => true; next(); });
    app.use("/api/v1", subscriberRouter);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/v1/me`;
    const services = await fetch(`${url}/network/services`);
    assert.equal(services.status, 200);
    assert.equal((await services.json()).hasSubscription, true);
    const options = await fetch(`${url}/subscriptions/topup-options`);
    assert.equal(options.status, 200);
    const body = await options.json();
    // The real HTTP path must respect workspace carrier readiness (staging has
    // no verified PAYG mapping). Only that external readiness is simulated below.
    assert.equal(body.eligible, getTopUpAttachMode(plan).live, body.reason);
    const ready = await getGlobalPaygTopUpOptions(user, {
      getPlan: getGlobalPaygPlan, getSubscriptions: getUserSubscriptions,
      resolveLine: resolveTopUpTargetLine, assertReady: async () => {},
    });
    assert.equal(ready.eligible, true, ready.reason ?? undefined);
  } finally {
    await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());
    replacements.reverse().forEach(replacement => replacement.mock.restore());
    await isolated.end();
    await original(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});
