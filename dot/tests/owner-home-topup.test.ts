import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "owner-home-topup-test";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("owner-home-topup.test.ts requires a live database URL.");
}

const { sessionPool } = await import("@shared/db");
const {
  executePendingConfirmation,
  executeTool,
  getAvailableTools,
  listPendingConfirmations,
} = await import("../server/ai-tools/registry");
const {
  __setOwnerHomeTopUpPerformerForTests,
  prepareOwnerHomeTopUp,
} = await import("../server/owner-home-topup");
const { TopUpError } = await import("../server/topup");

const marker = `owner-topup-${randomUUID().slice(0, 8)}`;
const ownerId = randomUUID();
const subscriberId = randomUUID();
const duplicateAId = randomUUID();
const duplicateBId = randomUUID();
const staffTargetId = randomUUID();
const insertedIds = [ownerId, subscriberId, duplicateAId, duplicateBId, staffTargetId];

function makeReq(role = "owner", session: Record<string, unknown> = {}): any {
  return {
    session,
    headers: { host: "localhost:5000" },
    user: { id: ownerId, role },
  };
}

before(async () => {
  await sessionPool.query(
    `INSERT INTO users (id, email, name, first_name, last_name, role, enabled)
     VALUES
       ($1, $2, 'Fixture Owner', 'Fixture', 'Owner', 'owner', true),
       ($3, $4, 'Taylor Subscriber', 'Taylor', 'Subscriber', 'user', true),
       ($5, $6, 'Duplicate Subscriber', 'Duplicate', 'Subscriber', 'user', true),
       ($7, $8, 'Duplicate Subscriber', 'Duplicate', 'Subscriber', 'user', true),
       ($9, $10, 'Staff Target', 'Staff', 'Target', 'agent', true)`,
    [
      ownerId,
      `${marker}-owner@example.test`,
      subscriberId,
      `${marker}-subscriber@example.test`,
      duplicateAId,
      `${marker}-duplicate-a@example.test`,
      duplicateBId,
      `${marker}-duplicate-b@example.test`,
      staffTargetId,
      `${marker}-staff@example.test`,
    ],
  );
});

after(async () => {
  __setOwnerHomeTopUpPerformerForTests(null);
  await sessionPool.query(`DELETE FROM users WHERE id = ANY($1::varchar[])`, [insertedIds]);
});

describe("Owner Home top-up tool exposure", () => {
  it("is offered only to Owners on the Home assistant", () => {
    const homeOwner = new Set(
      getAvailableTools("owner", "global", "home-assistant").map((tool) => tool.name),
    );
    assert.ok(homeOwner.has("top_up_subscriber_global_payg"));

    for (const role of ["admin", "agent", "user", "tester", "partner"] as const) {
      const names = new Set(
        getAvailableTools(role, "global", "home-assistant").map((tool) => tool.name),
      );
      assert.ok(!names.has("top_up_subscriber_global_payg"), role);
    }

    const helpOwner = new Set(
      getAvailableTools("owner", "global", "help-center").map((tool) => tool.name),
    );
    const harnessOwner = new Set(
      getAvailableTools("owner", "harness", "harness-agent").map((tool) => tool.name),
    );
    assert.ok(!helpOwner.has("top_up_subscriber_global_payg"));
    assert.ok(!harnessOwner.has("top_up_subscriber_global_payg"));
  });

  it("denies a direct non-Owner invocation server-side", async () => {
    const result = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `${marker}-subscriber@example.test` },
      { req: makeReq("admin"), userId: ownerId, role: "admin" },
      "home-assistant",
    );
    assert.equal(result.success, false);
    assert.equal(result.notPermitted, true);
  });

  it("denies a direct Help-center invocation server-side", async () => {
    const result = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `${marker}-subscriber@example.test` },
      { req: makeReq("owner"), userId: ownerId, role: "owner" },
      "help-center",
    );
    assert.equal(result.success, false);
    assert.equal(result.notPermitted, true);
    assert.match(result.message, /not available from this assistant/i);
  });
});

describe("Owner Home top-up target resolution", () => {
  it("resolves Tester accounts as subscribers", async () => {
    await sessionPool.query(`UPDATE users SET role = 'tester' WHERE id = $1`, [subscriberId]);
    try {
      const result = await prepareOwnerHomeTopUp(
        { target: `${marker}-subscriber@example.test` },
        { req: makeReq(), userId: ownerId, role: "owner" },
      );
      assert.equal(result.ready, true);
      if (result.ready) assert.equal(result.args.targetUserId, subscriberId);
    } finally {
      await sessionPool.query(`UPDATE users SET role = 'user' WHERE id = $1`, [subscriberId]);
    }
  });

  it("requires a target instead of guessing", async () => {
    const result = await prepareOwnerHomeTopUp(
      {},
      { req: makeReq(), userId: ownerId, role: "owner" },
    );
    assert.equal(result.ready, false);
    if (!result.ready) assert.match(result.result.message, /identify exactly one subscriber/i);
  });

  it("rejects ambiguous exact names", async () => {
    const result = await prepareOwnerHomeTopUp(
      { target: "Duplicate Subscriber" },
      { req: makeReq(), userId: ownerId, role: "owner" },
    );
    assert.equal(result.ready, false);
    if (!result.ready) assert.match(result.result.message, /more than one subscriber/i);
  });

  it("resolves the subscriber from an in-app profile link", async () => {
    const result = await prepareOwnerHomeTopUp(
      { target: `http://localhost:5000/admin/users/${subscriberId}` },
      { req: makeReq(), userId: ownerId, role: "owner" },
    );
    assert.equal(result.ready, true);
    if (result.ready) {
      assert.equal(result.args.targetUserId, subscriberId);
      assert.match(result.confirmationSummary, /Taylor Subscriber/);
      assert.match(result.confirmationSummary, /additional 10 GB/i);
      assert.match(result.confirmationSummary, /test payment/i);
      assert.match(result.confirmationSummary, /collects no money/i);
    }
  });

  it("rejects profiles outside subscriber target scope", async () => {
    const result = await prepareOwnerHomeTopUp(
      { target: `/admin/users/${staffTargetId}` },
      { req: makeReq(), userId: ownerId, role: "owner" },
    );
    assert.equal(result.ready, false);
    if (!result.ready) {
      assert.equal(result.result.notPermitted, true);
      assert.match(result.result.message, /outside this action's target scope/i);
    }
  });
});

describe("Owner Home top-up confirmation and purchase delegation", () => {
  it("requires confirmation, then delegates with Owner attribution", async () => {
    let performed: { target: string; actorId: string; role: string; source: string } | null = null;
    __setOwnerHomeTopUpPerformerForTests(async (target, actor, source) => {
      performed = { target, actorId: actor.userId, role: actor.role, source };
      return {
        subscription: { id: 4242, status: "active" },
        oxioPlan: { outcome: "skipped", lineId: "redacted", planId: "payg" },
        plan: { id: "payg", name: "Global PAYG", price: "10", currency: "USD" },
      } as any;
    });

    const session: Record<string, unknown> = {};
    const firstReq = makeReq("owner", session);
    const first = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `https://oxionetwork.com/admin/users/${subscriberId}` },
      {
        req: firstReq,
        userId: ownerId,
        role: "owner",
        userMessage: "Top up the subscriber in this profile link.",
      },
      "home-assistant",
    );
    assert.equal(first.success, false);
    assert.equal(first.needsConfirmation, true);
    assert.match(first.data?.summary, /Taylor Subscriber/);
    assert.match(first.data?.summary, /additional 10 GB/i);
    assert.match(first.data?.summary, /test payment/i);
    assert.equal(performed, null, "purchase must not run before confirmation");
    assert.equal(listPendingConfirmations(firstReq, "global").length, 1);

    const secondReq = makeReq("owner", session);
    const confirmed = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `https://oxionetwork.com/admin/users/${subscriberId}` },
      {
        req: secondReq,
        userId: ownerId,
        role: "owner",
        userMessage: "Yes, confirm the 10 GB top-up with a test payment.",
      },
      "home-assistant",
    );
    assert.equal(confirmed.success, true);
    assert.match(confirmed.message, /additional 10 GB Global PAYG allotment/i);
    assert.deepEqual(performed, {
      target: subscriberId,
      actorId: ownerId,
      role: "owner",
      source: "admin",
    });
  });

  it("returns the established eligibility error without buying", async () => {
    __setOwnerHomeTopUpPerformerForTests(async () => {
      throw new TopUpError(
        "Top-ups require an active Global PAYG subscription — subscribe to the plan first",
        409,
      );
    });

    const session: Record<string, unknown> = {};
    await executeTool(
      "top_up_subscriber_global_payg",
      { target: `${marker}-subscriber@example.test` },
      {
        req: makeReq("owner", session),
        userId: ownerId,
        role: "owner",
        userMessage: "Add a top-up.",
      },
      "home-assistant",
    );
    const rejected = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `${marker}-subscriber@example.test` },
      {
        req: makeReq("owner", session),
        userId: ownerId,
        role: "owner",
        userMessage: "Yes, confirm.",
      },
      "home-assistant",
    );
    assert.equal(rejected.success, false);
    assert.match(rejected.message, /active Global PAYG subscription/i);
  });

  it("rechecks subscriber target scope when a pending confirmation executes", async () => {
    let performed = false;
    __setOwnerHomeTopUpPerformerForTests(async () => {
      performed = true;
      throw new Error("purchase should not run for an out-of-scope target");
    });

    const session: Record<string, unknown> = {};
    const req = makeReq("owner", session);
    const prepared = await executeTool(
      "top_up_subscriber_global_payg",
      { target: `${marker}-subscriber@example.test` },
      {
        req,
        userId: ownerId,
        role: "owner",
        userMessage: "Prepare this subscriber top-up.",
      },
      "home-assistant",
    );
    assert.equal(prepared.needsConfirmation, true);
    const [pending] = listPendingConfirmations(req, "global");
    assert.ok(pending);

    await sessionPool.query(`UPDATE users SET role = 'agent' WHERE id = $1`, [subscriberId]);
    try {
      const denied = await executePendingConfirmation(
        pending.tool,
        pending.argsHash,
        { req, userId: ownerId, role: "owner" },
        "global",
      );
      assert.equal(denied.success, false);
      assert.equal(denied.notPermitted, true);
      assert.match(denied.message, /outside this action's target scope/i);
      assert.equal(performed, false);
    } finally {
      await sessionPool.query(`UPDATE users SET role = 'user' WHERE id = $1`, [subscriberId]);
    }
  });
});