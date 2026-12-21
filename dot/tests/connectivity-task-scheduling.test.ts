import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { normalizeConnectivityTask, taskKinds } from "../shared/connectivity-task-input";
import { applicationPool, db } from "../shared/db";
import { PgDialect } from "drizzle-orm/pg-core";
import { saveSimulationTask } from "../server/connectivity-task-scheduling";
import { createConnectivityEvent, cancelConnectivityEvent } from "../server/connectivity-events";
import {
  getToolByName, toGeminiFunctionDeclarations, toOpenAIToolSchemas,
  executeTool, executePendingConfirmation, listPendingConfirmations,
} from "../server/ai-tools/registry";

const draft = { kind: "scheduled_call", title: "Find a replacement part", triggerType: "time", scheduleMode: "one_time",
  status: "draft", details: { useClonedVoice: true } };

it("validates personal drafts and explicit schedules without fabricating execution", () => {
  const value = normalizeConnectivityTask(draft);
  assert.equal(value.scheduleStart, null);
  assert.equal(value.details.simulation, true);
  assert.equal(value.details.useClonedVoice, true);
  assert.throws(() => normalizeConnectivityTask({ ...draft, kind: "research" }), /scheduled_call/);
  assert.throws(() => normalizeConnectivityTask({ ...draft, status: "scheduled" }), /future/);
  assert.throws(() => normalizeConnectivityTask({ ...draft, triggerType: "location" }), /location/);
  assert.throws(() => normalizeConnectivityTask({ ...draft, scheduleMode: "recurring" }), /recurrence/);
  assert.throws(() => normalizeConnectivityTask({ ...draft, scheduleMode: "until_target" }), /positive integer/);
  assert.throws(() => normalizeConnectivityTask({ ...draft, status: "completed" }));
  const safe = normalizeConnectivityTask({ ...draft, details: { simulation: false, report: "real success", useClonedVoice: true } });
  assert.deepEqual(safe.details, { simulation: true, useClonedVoice: true });
});

it("both model providers receive real enum constraints and optional scheduling", () => {
  const tool = getToolByName("create_connectivity_event")!;
  const openai = toOpenAIToolSchemas([tool])[0].function.parameters;
  const gemini = toGeminiFunctionDeclarations([tool])[0].parameters;
  for (const schema of [openai, gemini]) {
    assert.deepEqual(schema.properties.kind.enum, [...taskKinds]);
    assert.deepEqual(schema.properties.status.enum, ["draft", "scheduled"]);
    assert.ok(!schema.required.includes("scheduleStart"));
  }
});

// Fully isolated PostgreSQL. Never creates application users, calls or carrier resources.
describe("simulation scheduling persistence and confirmation", { concurrency: false }, () => {
  let dir: string, pool: Pool;
  const user = randomUUID(), other = randomUUID();
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "task-scheduling-"));
    execFileSync("initdb", ["-D", join(dir, "data"), "-A", "trust", "-U", "fixture"], { stdio: "ignore" });
    execFileSync("pg_ctl", ["-D", join(dir, "data"), "-l", join(dir, "log"),
      "-o", `-F -h '' -k ${dir} -p 55441`, "-w", "start"], { stdio: "ignore" });
    pool = new Pool({ host: dir, port: 55441, user: "fixture", database: "postgres" });
    await pool.query(`CREATE TABLE connectivity_events(
      id serial PRIMARY KEY,user_id text,kind text,trigger_type text,schedule_mode text,title text,
      schedule_start timestamp,schedule_end timestamp,recurrence text,location_label text,
      target_definition jsonb,target_progress int,status text,origin text,details jsonb,
      scheduled_call_id int,acr_rule_key text,created_at timestamp default now(),updated_at timestamp default now())`);
    mock.method(applicationPool, "connect", () => pool.connect());
    mock.method(applicationPool, "query", (...args: any[]) => (pool.query as any)(...args));
    mock.method(db, "execute", (statement: any) => {
      const query = new PgDialect().sqlToQuery(statement);
      return pool.query(query.sql, query.params);
    });
  });
  after(async () => {
    mock.restoreAll();
    await pool?.end();
    if (dir) {
      execFileSync("pg_ctl", ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("creates undated own-account drafts without call or preference tables", async () => {
    const event = await createConnectivityEvent(user, { ...draft, origin: "agent" } as any);
    assert.equal(event.status, "draft");
    assert.equal(event.scheduleStart, null);
    assert.equal(event.scheduledCallId, null);
    assert.equal(event.acrRuleKey, null);
    assert.equal(event.origin, "agent");
    assert.equal(event.details.useClonedVoice, true);
    assert.equal(await saveSimulationTask(other, { title: "stolen" }, "manual", event.id), null);
    await saveSimulationTask(user, { status: "scheduled", scheduleStart: new Date(Date.now() + 3600000) }, "manual", event.id);
    const row = (await pool.query("SELECT * FROM connectivity_events WHERE id=$1", [event.id])).rows[0];
    assert.equal(row.status, "scheduled");
    assert.equal(row.origin, "agent");
    assert.equal(row.details.useClonedVoice, true);
    await saveSimulationTask(user, { status: "draft" }, "manual", event.id);
    assert.equal((await pool.query("SELECT schedule_start FROM connectivity_events WHERE id=$1", [event.id])).rows[0].schedule_start, null);
    await cancelConnectivityEvent(user, event.id);
    await assert.rejects(saveSimulationTask(user, { title: "revive" }, "manual", event.id), /Only drafts/);
  });
  it("rejects invalid kind before confirmation and confirms a valid draft once", async () => {
    const req: any = { session: {}, headers: {}, user: { id: user, role: "user" }, ip: "127.0.0.1" };
    const ctx: any = { req, userId: user, role: "user", userMessage: "Create a draft for a replacement part" };
    const invalid = await executeTool("create_connectivity_event", { ...draft, kind: "research" }, ctx, "me-network360-agent");
    assert.equal(invalid.success, false);
    assert.equal(listPendingConfirmations(req, "me_network360").length, 0);
    const pending = await executeTool("create_connectivity_event", draft, ctx, "me-network360-agent");
    assert.equal(pending.needsConfirmation, true);
    const entry = listPendingConfirmations(req, "me_network360")[0];
    assert.match(entry.summary, /Simulation/);
    const confirmed = await executePendingConfirmation(entry.tool, entry.argsHash, ctx, "me_network360");
    assert.equal(confirmed.success, true, confirmed.message);
    assert.equal(confirmed.data.status, "draft");
    assert.equal(confirmed.data.scheduleStart, null);
    assert.equal(confirmed.data.scheduledCallId, null);
    assert.equal((await executePendingConfirmation(entry.tool, entry.argsHash, ctx, "me_network360")).success, false);
  });
  it("preserves legacy rows rather than silently changing their action links", async () => {
    const row = (await pool.query(`INSERT INTO connectivity_events(user_id,kind,status,scheduled_call_id)
      VALUES($1,'scheduled_call','upcoming',45) RETURNING id`, [user])).rows[0];
    await assert.rejects(saveSimulationTask(user, { title: "changed" }, "manual", row.id), /legacy/);
    assert.equal((await pool.query("SELECT scheduled_call_id FROM connectivity_events WHERE id=$1", [row.id])).rows[0].scheduled_call_id, 45);
  });
});
