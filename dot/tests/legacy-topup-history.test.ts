import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import express from "express";
import { applicationPool } from "../shared/db";
import { isSettledLegacyTopUp } from "../server/topup";
import { subscriberRouter } from "../server/routes-subscriber";
import { readFile } from "node:fs/promises";

it("the narrow publication repair still requires exactly one active PRIMARY mapping", async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(!process.env.REPLIT_DEPLOYMENT);
  const schema = `publication_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ ...applicationPool.options });
  try {
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.catalog_compatibility_mappings(
        commercial_revision_id varchar,status text,mapping_kind text,is_primary boolean)`);
    const repair = await readFile("docs/sql/restore-catalog-publication-guard.sql", "utf8");
    await pool.query(repair.replaceAll("public.", `${schema}.`));
    const check = () => pool.query(`SELECT ${schema}.catalog_assert_publishable_revision('fixture')`);
    await assert.rejects(check, /exactly one active PRIMARY/);
    await pool.query(`INSERT INTO ${schema}.catalog_compatibility_mappings VALUES('fixture','blocked','PRIMARY',true)`);
    await assert.rejects(check, /exactly one active PRIMARY/);
    await pool.query(`UPDATE ${schema}.catalog_compatibility_mappings SET status='active'`);
    await check();
    await pool.query(`INSERT INTO ${schema}.catalog_compatibility_mappings VALUES('fixture','active','PRIMARY',true)`);
    await assert.rejects(check, /exactly one active PRIMARY/);
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});

it("only completed pre-intent manual history without any catalogue ledger is settled", async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(!process.env.REPLIT_DEPLOYMENT);
  const schema = `legacy_topup_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ ...applicationPool.options, options: `-c search_path=${schema}` });
  const original = applicationPool.query.bind(applicationPool);
  let replacement: ReturnType<typeof mock.method> | undefined;
  try {
    await original(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE user_subscriptions(id integer, user_id text, plan_id text, status text, metadata jsonb);
      CREATE TABLE orders(subscription_id integer, user_id text, plan_id text, order_type text, status text);
      CREATE TABLE catalog_assignments(subscription_id integer, service_instance_key text);
      CREATE TABLE service_fulfillment_orders(subscription_id integer, user_id text, idempotency_key text);
      INSERT INTO user_subscriptions VALUES(1,'fixture-user','fixture-plan','active',
        '{"topUp":true,"source":"self_service","attachOutcome":"attached"}');
      INSERT INTO orders VALUES(1,'fixture-user','fixture-plan','topup_activated','completed');
    `);
    replacement = mock.method(applicationPool, "query", (...args: any[]) => (pool.query as any)(...args));
    const check = () => isSettledLegacyTopUp(1, "fixture-user", "fixture-plan");
    assert.equal(await check(), true);
    assert.equal(await isSettledLegacyTopUp(1, "other-user", "fixture-plan"), false);
    assert.equal(await isSettledLegacyTopUp(1, "fixture-user", "other-plan"), false);
    for (const patch of [
      { fulfillmentPath: "oxio_native_manual" }, { topUpIntentId: "intent" },
      { paymentMode: "test" }, { attachOutcome: "unknown" }, { attachOutcome: "skipped" },
      { source: "auto_reload" }, { topUp: false },
    ]) {
      await pool.query(`UPDATE user_subscriptions SET metadata=$1`, [
        JSON.stringify({ topUp: true, source: "self_service", attachOutcome: "attached", ...patch }),
      ]);
      assert.equal(await check(), false, JSON.stringify(patch));
    }
    await pool.query(`UPDATE user_subscriptions SET metadata='{"topUp":true,"source":"admin","attachOutcome":"attached"}'`);
    for (const status of ["created", "cancelled"]) {
      await pool.query("UPDATE user_subscriptions SET status=$1", [status]);
      assert.equal(await check(), false);
    }
    await pool.query("UPDATE user_subscriptions SET status='active'; UPDATE orders SET status='pending'");
    assert.equal(await check(), false);
    await pool.query("UPDATE orders SET status='completed'; INSERT INTO catalog_assignments VALUES(NULL,'subscription:1')");
    assert.equal(await check(), false);
    await pool.query("DELETE FROM catalog_assignments; INSERT INTO service_fulfillment_orders VALUES(NULL,'fixture-user','topup:1')");
    assert.equal(await check(), false);
    await pool.query("DELETE FROM service_fulfillment_orders; DELETE FROM orders");
    assert.equal(await check(), false);
  } finally {
    replacement?.mock.restore();
    await pool.end();
    await original(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});

it("purchase POST hides unexpected database internals", async () => {
  const app = express();
  app.use((req: any, _res, next) => {
    req.user = { id: "synthetic-user", role: "user" };
    req.session = {};
    req.isAuthenticated = () => true;
    next();
  });
  app.use("/api/v1", subscriberRouter);
  const replacement = mock.method(applicationPool, "query", async () => {
    throw Object.assign(new Error("function catalog_assert_publishable_revision(unknown) does not exist"), { code: "42883" });
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const port = (server.address() as any).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/me/subscriptions/topup`, { method: "POST" });
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.match(body.message, /pending carrier request/);
    assert.doesNotMatch(body.message, /catalog_|42883|does not exist/);
  } finally {
    replacement.mock.restore();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
