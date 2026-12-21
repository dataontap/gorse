import assert from "node:assert/strict";
import { it } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PgDialect } from "drizzle-orm/pg-core";
import { applicationPool } from "../shared/db";
import { getTopUpDisplayValidity } from "../server/subscription-display-validity";

it("projects only completed owned line purchases, with immutable 30-day windows", async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(!process.env.REPLIT_DEPLOYMENT);
  const schema = `validity_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ ...applicationPool.options, options: `-c search_path=${schema}` });
  const original = applicationPool.query.bind(applicationPool);
  const database = { execute: (statement: any) => {
    const query = new PgDialect().sqlToQuery(statement);
    return pool.query(query.sql, query.params);
  } } as any;
  const read = () => getTopUpDisplayValidity("owner", "production", database);
  try {
    await original(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE user_subscriptions(id int, user_id text, plan_id text, status text,
        metadata jsonb, created_at timestamp, expires_at timestamp);
      CREATE TABLE oxio_lines(subscription_id int,user_id text,line_id text,
        archived_at timestamp,oxio_environment text);
      CREATE TABLE orders(subscription_id int,user_id text,plan_id text,order_type text,status text);
      INSERT INTO user_subscriptions VALUES
        (1,'owner','plan','active','{}','2026-01-01','2026-01-31'),
        (2,'owner','plan','active','{}','2026-01-01','2026-01-31'),
        (3,'other','plan','active','{}','2026-01-01','2026-01-31');
      INSERT INTO oxio_lines VALUES
        (1,'owner','line-one',NULL,'production'),
        (2,'owner','line-two',NULL,'production'),
        (3,'other','line-other',NULL,'production');
    `);
    const metadata = { topUp: true, topUpOf: 1, lineId: "line-one",
      carrierEnvironment: "production", attachOutcome: "attached" };
    await pool.query(`INSERT INTO user_subscriptions VALUES
      (10,'owner','plan','active',$1,'2026-10-19 19:28:03','2026-11-18 19:28:03');
    `, [JSON.stringify(metadata)]);
    assert.equal((await read()).size, 0, "active alone is not a completed purchase");
    await pool.query(`INSERT INTO orders VALUES(10,'owner','plan','topup_activated','completed')`);
    assert.deepEqual([...await read()], [[1, "2026-11-18T19:28:03.000Z"]]);
    assert.deepEqual([...await read()], [...await read()], "reload does not reset the clock");
    for (const patch of [
      { attachOutcome: "unknown" }, { attachOutcome: "skipped" },
      { attachOutcome: "failed" }, { lineId: "line-two" }, { topUpOf: 2 },
      { carrierEnvironment: "staging" }, { carrierEnvironment: null },
      { topUp: false }, { topUpOf: null },
    ]) {
      await pool.query("UPDATE user_subscriptions SET metadata=$1 WHERE id=10",
        [JSON.stringify({ ...metadata, ...patch })]);
      assert.equal((await read()).size, 0, JSON.stringify(patch));
    }
    await pool.query("UPDATE user_subscriptions SET metadata=$1 WHERE id=10", [JSON.stringify(metadata)]);
    for (const status of ["created", "cancelled", "suspended"]) {
      await pool.query("UPDATE user_subscriptions SET status=$1 WHERE id=10", [status]);
      assert.equal((await read()).size, 0);
    }
    await pool.query("UPDATE user_subscriptions SET status='active' WHERE id=10");
    for (const change of ["user_id='other'", "plan_id='wrong'", "status='pending'", "order_type='activation'"]) {
      await pool.query(`UPDATE orders SET ${change}`);
      assert.equal((await read()).size, 0);
      await pool.query("UPDATE orders SET user_id='owner',plan_id='plan',status='completed',order_type='topup_activated'");
    }
    await pool.query("UPDATE oxio_lines SET archived_at=now() WHERE subscription_id=1");
    assert.equal((await read()).size, 0);
    await pool.query("UPDATE oxio_lines SET archived_at=NULL WHERE subscription_id=1");
    assert.equal((await getTopUpDisplayValidity("other", "production", database)).size, 0);
    assert.equal((await getTopUpDisplayValidity("owner", "staging", database)).size, 0);
    // A later purchase is not another 30 days added to the previous expiry.
    await pool.query(`INSERT INTO user_subscriptions SELECT
      11,user_id,plan_id,status,metadata,'2026-10-20 19:28:03','2026-12-30'
      FROM user_subscriptions WHERE id=10;
      INSERT INTO orders VALUES(11,'owner','plan','topup_activated','completed')`);
    assert.deepEqual([...await read()], [[1, "2026-11-19T19:28:03.000Z"]]);
    // Recovery/activation date differences cannot move the original purchase anchor.
    await pool.query("UPDATE user_subscriptions SET expires_at='2027-01-01' WHERE id=11");
    assert.deepEqual([...await read()], [[1, "2026-11-19T19:28:03.000Z"]]);
    const base = await pool.query("SELECT expires_at::text expiry FROM user_subscriptions WHERE id=1");
    assert.equal(base.rows[0].expiry, "2026-01-31 00:00:00", "projection never rewrites history");
  } finally {
    await pool.end();
    await original(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});
