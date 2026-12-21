// Org-wide AI Harness (Task #635) regression suite.
//
// Covers: harness surface composition (cross-surface read allowlist, hard
// denials, memory tools), surface isolation for the other agents, posture
// enforcement (strict forces confirmation on reads; hard denials apply in
// every posture), the confirmation-gating path for cross-surface writes, and
// session + memory CRUD against the real pg pool.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "harness-test-session-secret";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("ai-harness.test.ts requires a live database URL.");
}

const { sessionPool } = await import("@shared/db");
const registry = await import("../server/ai-tools/registry");
const settings = await import("../server/harness-settings");
const store = await import("../server/harness-store");
const lifecycle = await import("../server/walkthrough-lifecycle");
const { logUserActivity } = await import("../server/middleware/activity-logger");

const {
  getAvailableTools,
  executeTool,
  listPendingConfirmations,
  HARNESS_HARD_DENIED_TOOLS,
  HARNESS_SHARED_TOOLS,
} = registry;

const testUserId = randomUUID();

function makeReq(): any {
  return { session: {}, headers: {}, user: { id: testUserId, role: "admin" } };
}

before(async () => {
  await sessionPool.query(
    `INSERT INTO users (id, email, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (id) DO NOTHING`,
    [testUserId, `ai-harness-${testUserId}@example.test`],
  );
  // Ensure the harness tables exist even if startup migrations haven't run
  // against this database yet (mirrors server/index.ts runStartupMigrations).
  await sessionPool.query(`
    CREATE TABLE IF NOT EXISTS ai_harness_sessions (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      messages TEXT NOT NULL DEFAULT '[]',
      created_at TIMESTAMP DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW() NOT NULL
    )`);
  await sessionPool.query(`
    CREATE TABLE IF NOT EXISTS ai_harness_memory (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW() NOT NULL
    )`);
  await sessionPool.query(`
    CREATE TABLE IF NOT EXISTS ai_harness_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      posture TEXT NOT NULL DEFAULT 'auto',
      updated_by TEXT,
      updated_at TIMESTAMP DEFAULT NOW() NOT NULL
    )`);
});

after(async () => {
  await sessionPool.query(`DELETE FROM ai_harness_sessions WHERE user_id = $1`, [testUserId]);
  await sessionPool.query(`DELETE FROM ai_harness_memory WHERE user_id = $1`, [testUserId]);
  await sessionPool.query(`DELETE FROM users WHERE id = $1`, [testUserId]);
  settings.__setHarnessPostureForTests(null);
  await sessionPool.end().catch(() => {});
});

describe("harness surface composition", () => {
  it("exposes cross-surface reads, harness memory tools, and confirmation-gated writes", () => {
    const names = new Set(getAvailableTools("admin", "harness").map((t) => t.name));
    // Cross-surface reads from several surfaces
    for (const expected of [
      "list_brands",
      "list_support_tickets",
      "list_maintenance_operations",
      "list_ethos_instructions",
      "network_observability_summary",
      "list_bi_catalog",
      "onboarding_status",
    ]) {
      assert.ok(names.has(expected), `harness should include ${expected}`);
    }
    // Own memory tools
    for (const expected of [
      "harness_list_memory",
      "harness_add_memory",
      "harness_update_memory",
      "harness_remove_memory",
      "harness_walkthrough_propose",
      "harness_walkthrough_list",
      "harness_walkthrough_inspect",
      "harness_walkthrough_create_scenario",
      "harness_walkthrough_queue_capture",
      "harness_walkthrough_retry_capture",
      "harness_walkthrough_preview_article",
      "harness_walkthrough_save_draft",
    ]) {
      assert.ok(names.has(expected), `harness should include ${expected}`);
    }
    // Confirmation-gated writes are present…
    assert.ok(names.has("create_brand"));
    // …and every write on the harness carries requiresConfirmation.
    for (const t of getAvailableTools("admin", "harness")) {
      if (HARNESS_SHARED_TOOLS.has(t.name) && /^create_|^update_|^draft_/.test(t.name)) {
        assert.equal(t.requiresConfirmation, true, `${t.name} must require confirmation`);
      }
    }
  });

  it("never exposes hard-denied destructive tools or CPNI/subscriber-self tools", () => {
    const names = new Set(getAvailableTools("owner", "harness").map((t) => t.name));
    for (const denied of HARNESS_HARD_DENIED_TOOLS) {
      assert.ok(!names.has(denied), `harness must not expose ${denied}`);
    }
    for (const cpni of ["find_user", "network360_find_subscriber", "get_subscriber_diagnostics"]) {
      assert.ok(!names.has(cpni), `harness must not expose CPNI tool ${cpni}`);
    }
    for (const selfTool of ["my_connectivity_state", "set_my_roaming"]) {
      assert.ok(!names.has(selfTool), `harness must not expose subscriber-self tool ${selfTool}`);
    }
  });

  it("does not leak harness tools into other surfaces or the global assistant", () => {
    for (const surface of ["global", "mop", "support", "bi", "roe", "network360", "brand_onboarding"] as const) {
      const names = new Set(getAvailableTools("admin", surface).map((t) => t.name));
      assert.ok(!names.has("harness_add_memory"), `${surface} must not expose harness memory tools`);
      assert.ok(!names.has("harness_list_memory"), `${surface} must not expose harness memory tools`);
      assert.ok(!names.has("harness_walkthrough_propose"), `${surface} must not expose walkthrough lifecycle tools`);
    }
    // Other scoped surfaces are unchanged: strict equality still applies.
    const mop = new Set(getAvailableTools("admin", "mop").map((t) => t.name));
    assert.ok(!mop.has("list_support_tickets"), "mop must not gain cross-surface reads");
    assert.ok(!mop.has("list_brands"), "mop must not gain global tools");
  });

  it("keeps all walkthrough lifecycle tools unavailable to subscriber roles", () => {
    const names = new Set(getAvailableTools("user", "harness").map((t) => t.name));
    assert.equal([...names].some((name) => name.startsWith("harness_walkthrough_")), false);
  });
});

describe("walkthrough lifecycle proposal safety", () => {
  const validProposal = {
    slug: `harness-proposal-${Date.now()}`,
    title: "Harness proposal fixture",
    description: "A proposal validation fixture.",
    role: "owner" as const,
    featureArea: "general",
    steps: [{ label: "Admin hub", path: "/admin", caption: "Review the Admin hub.", dwellMs: 7000 }],
  };

  it("accepts schema-valid approved declarative steps and rejects arbitrary routes/selectors/scripts", () => {
    const parsed = lifecycle.validateWalkthroughProposal(validProposal);
    assert.equal(parsed.steps[0].path, "/admin");
    assert.throws(
      () => lifecycle.validateWalkthroughProposal({
        ...validProposal,
        steps: [{ label: "Bad", path: "/admin", caption: "Bad", hoverSelectors: ["body"] }],
      }),
      /selectors are not allowed/i,
    );
    assert.throws(
      () => lifecycle.validateWalkthroughProposal({
        ...validProposal,
        steps: [{ label: "Bad", path: "/not-reviewed", caption: "Bad", script: "alert(1)" }],
      }),
      /scripts and selectors are not allowed|unsupported interaction/i,
    );
    assert.throws(
      () => lifecycle.validateWalkthroughProposal({
        ...validProposal,
        steps: [{ label: "Bad route", path: "/not-reviewed", caption: "Bad" }],
      }),
      /not an approved walkthrough route/i,
    );
  });

  it("scenario creation is confirmation-gated and makes no write on proposal", async () => {
    settings.__setHarnessPostureForTests("auto");
    const req = makeReq();
    const before = await sessionPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM walkthrough_scenarios WHERE slug = $1`,
      [validProposal.slug],
    );
    const result = await executeTool(
      "harness_walkthrough_create_scenario",
      { proposal: validProposal },
      { req, userId: testUserId, role: "admin", userMessage: "create this proposal" },
      "harness-agent",
    );
    assert.equal(result.needsConfirmation, true);
    const after = await sessionPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM walkthrough_scenarios WHERE slug = $1`,
      [validProposal.slug],
    );
    assert.equal(after.rows[0].count, before.rows[0].count, "proposal/first call must not insert a scenario");
    settings.__setHarnessPostureForTests(null);
  });

  it("rejects a harness-only lifecycle tool from every other source", async () => {
    const result = await executeTool(
      "harness_walkthrough_list",
      {},
      { req: makeReq(), userId: testUserId, role: "admin" },
      "home-assistant",
    );
    assert.equal(result.notPermitted, true);
  });
});

describe("hard denials at execution time", () => {
  it("denies a destructive tool invoked from the harness in every posture", async () => {
    for (const posture of ["auto", "strict"] as const) {
      settings.__setHarnessPostureForTests(posture);
      const result = await executeTool(
        "delete_plan",
        { planName: "Some Plan" },
        { req: makeReq(), userId: testUserId, role: "owner" },
        "harness-agent",
      );
      assert.equal(result.success, false);
      assert.equal(result.notPermitted, true);
      assert.match(result.message, /denied/i);
    }
    settings.__setHarnessPostureForTests(null);
  });
});

describe("security posture enforcement", () => {
  it("strict posture forces confirmation on a read tool", async () => {
    settings.__setHarnessPostureForTests("strict");
    const req = makeReq();
    const result = await executeTool(
      "harness_list_memory",
      {},
      { req, userId: testUserId, role: "admin", userMessage: "list my memory" },
      "harness-agent",
    );
    assert.equal(result.success, false);
    assert.equal(result.needsConfirmation, true);
    // The pending entry is stamped with the harness surface.
    const pending = listPendingConfirmations(req, "harness");
    assert.equal(pending.length, 1);
    assert.equal(pending[0].tool, "harness_list_memory");
    settings.__setHarnessPostureForTests(null);
  });

  it("auto posture lets the same read tool run directly", async () => {
    settings.__setHarnessPostureForTests("auto");
    const result = await executeTool(
      "harness_list_memory",
      {},
      { req: makeReq(), userId: testUserId, role: "admin" },
      "harness-agent",
    );
    assert.equal(result.success, true);
    settings.__setHarnessPostureForTests(null);
  });

  it("refuses to persist the 'dangerous' posture", async () => {
    await assert.rejects(
      () => settings.setHarnessPosture("dangerous", testUserId),
      /disabled/i,
    );
    await assert.rejects(() => settings.setHarnessPosture("bogus", testUserId), /posture/i);
  });
});

describe("confirmation gating for cross-surface writes", () => {
  it("a write raised from the harness stays pending on the harness surface only", async () => {
    settings.__setHarnessPostureForTests("auto");
    const req = makeReq();
    const result = await executeTool(
      "create_brand",
      { name: `Harness Test Brand ${Date.now()}` },
      { req, userId: testUserId, role: "admin", userMessage: "create it" },
      "harness-agent",
    );
    assert.equal(result.success, false);
    assert.equal(result.needsConfirmation, true);
    assert.equal(listPendingConfirmations(req, "harness").length, 1);
    // Not visible/confirmable from the global assistant or the tool's own surface.
    assert.equal(listPendingConfirmations(req, "global").length, 0);
    assert.equal(listPendingConfirmations(req, "brand_onboarding").length, 0);
    settings.__setHarnessPostureForTests(null);
  });

  it("a pending confirmation on one surface cannot be consumed or cleared from another (same tool + args)", async () => {
    settings.__setHarnessPostureForTests("auto");
    const req = makeReq();
    const args = { name: `Collision Brand ${Date.now()}` };

    // Raise the pending confirmation from the global assistant surface
    // (create_brand's native surface).
    const first = await executeTool(
      "create_brand",
      args,
      { req, userId: testUserId, role: "admin", userMessage: "create it" },
      "home-assistant",
    );
    assert.equal(first.needsConfirmation, true);
    assert.equal(listPendingConfirmations(req, "global").length, 1);

    // An affirmative harness call with identical tool + args must NOT consume
    // the other surface's pending entry — it raises its own instead.
    const harness = await executeTool(
      "create_brand",
      args,
      { req, userId: testUserId, role: "admin", userMessage: "yes, confirm" },
      "harness-agent",
    );
    assert.equal(harness.needsConfirmation, true, "harness must not execute on a foreign confirmation");
    // Both entries coexist, each on its own surface.
    assert.equal(listPendingConfirmations(req, "global").length, 1);
    assert.equal(listPendingConfirmations(req, "harness").length, 1);
    settings.__setHarnessPostureForTests(null);
  });

  it("consuming a confirmation on one surface leaves an identical entry on another intact", async () => {
    settings.__setHarnessPostureForTests("strict");
    const req = makeReq();

    // Strict posture makes the read tool confirmable — raise it on harness.
    await executeTool(
      "harness_list_memory",
      {},
      { req, userId: testUserId, role: "admin", userMessage: "list memory" },
      "harness-agent",
    );
    assert.equal(listPendingConfirmations(req, "harness").length, 1);

    // Plant an identical-looking pending entry on another surface directly.
    (req.session.pendingAiToolConfirmations as any[]).push({
      ...req.session.pendingAiToolConfirmations[0],
      surface: "global",
    });

    // New request context (fresh object, same session): prior-request pending
    // + affirmation → executes, clearing ONLY the harness-surface entry.
    const req2: any = { session: req.session, headers: {}, user: req.user };
    const result = await executeTool(
      "harness_list_memory",
      {},
      { req: req2, userId: testUserId, role: "admin", userMessage: "yes" },
      "harness-agent",
    );
    assert.equal(result.success, true);
    assert.equal(listPendingConfirmations(req2, "harness").length, 0);
    assert.equal(listPendingConfirmations(req2, "global").length, 1, "foreign-surface entry must survive");
    settings.__setHarnessPostureForTests(null);
  });

  it("a write invoked from a non-harness surface it doesn't belong to is rejected", async () => {
    const result = await executeTool(
      "create_retrospective",
      { title: "x" },
      { req: makeReq(), userId: testUserId, role: "admin" },
      "support-agent",
    );
    assert.equal(result.notPermitted, true);
  });
});

describe("session CRUD", () => {
  it("creates, lists, renames, saves messages to, and deletes named sessions", async () => {
    const s1 = await store.createSession(testUserId, "Morning review");
    const s2 = await store.createSession(testUserId, "Billing deep dive");
    assert.ok(s1.id && s2.id && s1.id !== s2.id);

    let sessions = await store.listSessions(testUserId);
    assert.equal(sessions.length, 2);

    assert.equal(await store.renameSession(testUserId, s1.id, "Renamed session"), true);
    const loaded = await store.getSession(testUserId, s1.id);
    assert.equal(loaded?.title, "Renamed session");

    const msgs = [
      { role: "user", content: "hello", timestamp: new Date().toISOString() },
      { role: "assistant", content: "hi there", timestamp: new Date().toISOString() },
    ];
    assert.equal(await store.saveSessionMessages(testUserId, s1.id, "Renamed session", msgs), true);
    const withMsgs = await store.getSession(testUserId, s1.id);
    assert.equal(withMsgs?.messages.length, 2);
    assert.equal(withMsgs?.messages[1].content, "hi there");

    // The other session's history is untouched (concurrent sessions).
    const other = await store.getSession(testUserId, s2.id);
    assert.equal(other?.messages.length, 0);

    assert.equal(await store.deleteSession(testUserId, s2.id), true);
    sessions = await store.listSessions(testUserId);
    assert.equal(sessions.length, 1);

    // Ownership scoping: another user can't touch this session.
    assert.equal(await store.renameSession(randomUUID(), s1.id, "hijack"), false);
    assert.equal(await store.deleteSession(randomUUID(), s1.id), false);
  });

  it("logs and lists session lifecycle activity when metadata is null", async () => {
    const req: any = {
      ...makeReq(),
      headers: { "x-forwarded-for": "127.0.0.1" },
    };
    for (const action of [
      "harness_session_created",
      "harness_session_renamed",
      "harness_session_deleted",
    ]) {
      await logUserActivity(
        testUserId,
        action,
        "ai",
        action,
        req,
        "harness_session",
        randomUUID(),
        null,
      );
    }

    const result = await sessionPool.query(
      `SELECT action, metadata
         FROM user_activity_logs
        WHERE user_id = $1
          AND (action LIKE 'harness%' OR metadata->>'source' = 'harness-agent')
        ORDER BY created_at DESC`,
      [testUserId],
    );
    const actions = new Set(result.rows.map((row: any) => row.action));
    assert.ok(actions.has("harness_session_created"));
    assert.ok(actions.has("harness_session_renamed"));
    assert.ok(actions.has("harness_session_deleted"));
    const sessionRows = result.rows.filter((row: any) => row.action.startsWith("harness_session_"));
    assert.equal(sessionRows.length, 3);
    assert.ok(sessionRows.every((row: any) => row.metadata === null));
  });
});

describe("scoped memory CRUD + context", () => {
  it("adds, updates, lists, feeds into context, and deletes per-user notes", async () => {
    const note = await store.addMemoryNote(testUserId, "Prefers weekly summaries on Mondays");
    assert.ok(note.id);

    assert.equal(await store.updateMemoryNote(testUserId, note.id, "Prefers daily summaries"), true);
    const notes = await store.listMemoryNotes(testUserId);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].content, "Prefers daily summaries");

    const ctx = await store.buildMemoryContext(testUserId);
    assert.match(ctx, /Prefers daily summaries/);

    // Scoping: another user sees nothing.
    assert.equal((await store.listMemoryNotes(randomUUID())).length, 0);
    assert.equal(await store.updateMemoryNote(randomUUID(), note.id, "hijack"), false);

    assert.equal(await store.deleteMemoryNote(testUserId, note.id), true);
    assert.equal(await store.buildMemoryContext(testUserId), "");
  });

  it("rejects empty and oversized notes", async () => {
    await assert.rejects(() => store.addMemoryNote(testUserId, ""), /required/i);
    await assert.rejects(() => store.addMemoryNote(testUserId, "x".repeat(1001)), /too long/i);
  });
});
