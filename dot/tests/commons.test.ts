// Commons — shared human & AI workspace (Task #611) regression suite.
//
// Exercises the real Commons store (plain pg pool), the read-time agent
// attribution parser, the normalized oversight event shape, and the role
// gates that keep subscriber/CURP/partner accounts out of the workspace and
// stop them from addressing agents.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "commons-test-session-secret";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("commons.test.ts requires a live database URL — it exercises the real pg pool path.");
}

const { sessionPool } = await import("@shared/db");
const store = await import("../server/commons-store");
const { attributeActivityRow, queryCommonsEvents, EVENT_TYPES } = await import(
  "../server/commons-oversight"
);
const { getCommonsAgentDef, roleMayAddress } = await import("../server/commons-agent-dispatch");
const { listWorkspaceActors, COMMONS_AGENT_DEFS } = await import("../server/commons-actors");

const humanA = `human:${randomUUID()}`;
const humanB = `human:${randomUUID()}`;
const agentActor = "agent:support-agent";
const createdConversationIds: string[] = [];

after(async () => {
  if (createdConversationIds.length) {
    await sessionPool.query(`DELETE FROM commons_conversations WHERE id = ANY($1::text[])`, [
      createdConversationIds,
    ]);
  }
  await sessionPool.end().catch(() => {});
});

describe("membership rules", () => {
  it("private channels are invite-only; open channels are self-joinable", async () => {
    const priv = await store.createConversation({
      type: "channel",
      name: `test-priv-${Date.now()}`,
      visibility: "private",
      createdByActorId: humanA,
      members: [{ actorId: humanA, actorKind: "human" }],
    });
    createdConversationIds.push(priv.id);
    assert.equal(await store.isConversationMember(priv.id, humanA), true);
    assert.equal(await store.isConversationMember(priv.id, humanB), false);

    const open = await store.createConversation({
      type: "channel",
      name: `test-open-${Date.now()}`,
      visibility: "open",
      createdByActorId: humanA,
      members: [{ actorId: humanA, actorKind: "human" }],
    });
    createdConversationIds.push(open.id);

    // Open channels surface to non-members (self-join), private ones do not.
    const visibleToB = await store.listConversationsForActor(humanB);
    const ids = visibleToB.map((c) => c.id);
    assert.ok(ids.includes(open.id), "open channel must be listed for non-members");
    assert.ok(!ids.includes(priv.id), "private channel must be hidden from non-members");

    // Self-join then post.
    await store.addMember(open.id, humanB, "human", humanB);
    assert.equal(await store.isConversationMember(open.id, humanB), true);
  });

  it("agents can be conversation members like humans", async () => {
    const dm = await store.createConversation({
      type: "dm",
      name: null,
      visibility: "private",
      createdByActorId: humanA,
      members: [
        { actorId: humanA, actorKind: "human" },
        { actorId: agentActor, actorKind: "ai_agent" },
      ],
    });
    createdConversationIds.push(dm.id);
    assert.equal(await store.isConversationMember(dm.id, agentActor), true);
    const members = await store.listMembers(dm.id);
    const kinds = new Set(members.map((m) => m.actorKind));
    assert.ok(kinds.has("human") && kinds.has("ai_agent"));
  });
});

describe("agent-attributed messages & normalized events", () => {
  it("messages carry the posting actor and appear in the unified feed with the normalized shape", async () => {
    const conv = await store.createConversation({
      type: "dm",
      name: null,
      visibility: "private",
      createdByActorId: humanA,
      members: [
        { actorId: humanA, actorKind: "human" },
        { actorId: agentActor, actorKind: "ai_agent" },
      ],
    });
    createdConversationIds.push(conv.id);

    await store.insertMessage({
      conversationId: conv.id,
      actorId: humanA,
      actorKind: "human",
      content: "hello agent",
      mentions: [agentActor],
    });
    const reply = await store.insertMessage({
      conversationId: conv.id,
      actorId: agentActor,
      actorKind: "ai_agent",
      content: "hello human",
      mentions: [],
    });
    assert.equal(reply.actorId, agentActor);
    assert.equal(reply.actorKind, "ai_agent");

    const events = await queryCommonsEvents({ actorId: agentActor, types: ["commons_message"], limit: 20 });
    const mine = events.find((e) => e.conversationRef === `commons:${conv.id}`);
    assert.ok(mine, "agent's message must surface in its per-actor feed");
    // Normalized event shape.
    for (const e of events) {
      assert.equal(typeof e.id, "string");
      assert.ok(!isNaN(new Date(e.ts).getTime()), "ts must be a parseable timestamp");
      assert.ok((EVENT_TYPES as readonly string[]).includes(e.type));
      assert.equal(typeof e.actorId, "string");
      assert.ok(["human", "ai_agent", "system"].includes(e.actorKind));
      assert.equal(typeof e.summary, "string");
    }

    // Pair query returns the exchange between the two actors.
    const pair = await queryCommonsEvents({ actorId: humanA, pairWith: agentActor, limit: 20 });
    assert.ok(
      pair.some((e) => e.conversationRef === `commons:${conv.id}`),
      "pair query must include the shared DM",
    );
  });

  it("attributeActivityRow parses legacy agentKey-prefixed rows and metadata attribution at read time", () => {
    const uid = randomUUID();
    // Legacy convention: action prefixed with the agent key.
    const legacy = attributeActivityRow({ action: "mop-agent_tool_call", metadata: {}, user_id: uid });
    assert.deepEqual(legacy, { actorId: "agent:mop-agent", actorKind: "ai_agent", onBehalfOfUserId: uid });

    // New convention: explicit metadata.agentActorId.
    const modern = attributeActivityRow({
      action: "support_commons_tool",
      metadata: { agentActorId: "agent:support-agent" },
      user_id: uid,
    });
    assert.equal(modern.actorId, "agent:support-agent");
    assert.equal(modern.actorKind, "ai_agent");
    assert.equal(modern.onBehalfOfUserId, uid);

    // Plain human activity stays attributed to the human.
    const human = attributeActivityRow({ action: "login", metadata: {}, user_id: uid });
    assert.deepEqual(human, { actorId: `human:${uid}`, actorKind: "human", onBehalfOfUserId: null });
  });
});

describe("real-time membership revocation", () => {
  it("a removed member stops receiving conversation frames immediately", async () => {
    const { wsManager } = await import("../server/websocket");

    const conv = await store.createConversation({
      type: "dm",
      name: null,
      visibility: "private",
      createdByActorId: humanA,
      members: [
        { actorId: humanA, actorKind: "human" },
        { actorId: humanB, actorKind: "human" },
      ],
    });
    createdConversationIds.push(conv.id);
    const topic = `commons:conv:${conv.id}`;
    const removedUserId = humanB.slice("human:".length);

    // Simulate an already-subscribed, authenticated socket for humanB at the
    // manager level (the exact state a live client is in after `subscribe`).
    const frames: any[] = [];
    const fakeWs = {
      readyState: 1, // WebSocket.OPEN
      send(payload: string) {
        frames.push(JSON.parse(payload));
      },
    };
    const clients: Map<any, { userId: string | null; role: string | null; topics: Set<string> }> = (
      wsManager as any
    ).clients;
    const ctx = { userId: removedUserId, role: "agent", topics: new Set([topic]) };
    clients.set(fakeWs, ctx);

    try {
      // While a member: frames arrive.
      wsManager.broadcastToTopic(topic, { type: "commons_message", data: { conversationId: conv.id, n: 1 } });
      assert.equal(frames.filter((f) => f.type === "commons_message").length, 1);

      // Remove the member and revoke the live subscription (what the DELETE
      // members route does).
      await store.removeMember(conv.id, humanB);
      wsManager.revokeTopicForUser(removedUserId, topic);

      assert.ok(
        frames.some((f) => f.type === "subscription_revoked" && f.data?.topic === topic),
        "removed user must be told the subscription was revoked",
      );
      assert.equal(ctx.topics.has(topic), false, "topic must be pruned from the live socket context");

      // New messages no longer reach the removed user.
      wsManager.broadcastToTopic(topic, { type: "commons_message", data: { conversationId: conv.id, n: 2 } });
      assert.equal(
        frames.filter((f) => f.type === "commons_message").length,
        1,
        "no commons_message frames may be delivered after revocation",
      );

      // And re-subscribing is denied by the membership check.
      assert.equal(await store.isConversationMember(conv.id, humanB), false);
    } finally {
      clients.delete(fakeWs);
    }
  });
});

describe("role gating", () => {
  it("subscriber, CURP, and partner roles may not address any Commons agent", () => {
    for (const def of COMMONS_AGENT_DEFS.filter((d) => d.addressable)) {
      for (const denied of ["user", "curp", "partner"]) {
        assert.equal(
          roleMayAddress(def, denied),
          false,
          `${def.key} must not be addressable by role "${denied}"`,
        );
      }
      assert.ok(
        def.allowedRoles.every((r) => ["agent", "admin", "owner"].includes(r)),
        `${def.key} allowedRoles must be staff-only`,
      );
    }
  });

  it("workspace actor list only contains staff humans and addressable agents", async () => {
    const actors = await listWorkspaceActors();
    for (const a of actors) {
      if (a.kind === "human") {
        assert.ok(
          ["owner", "admin", "agent"].includes(a.role || ""),
          `non-staff human ${a.id} (${a.role}) leaked into workspace actors`,
        );
        assert.notEqual(a.enabled, false);
      } else {
        assert.equal(a.addressable, true, `non-addressable agent ${a.id} leaked into workspace actors`);
      }
    }
  });

  it("non-addressable agents cannot be dispatched", () => {
    assert.equal(getCommonsAgentDef("my-network-agent"), undefined);
    assert.equal(getCommonsAgentDef("not-a-real-agent"), undefined);
    assert.ok(getCommonsAgentDef("support-agent"));
  });
});
