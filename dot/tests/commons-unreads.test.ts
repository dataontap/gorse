// Commons unread tracking (Task #616) — regression suite for the
// last_read_at high-water-mark model.
//
// Locks in the subtle edge cases:
//   * an actor's OWN messages never count as unread;
//   * history posted BEFORE an actor joined is never unread (joined_at
//     fallback when last_read_at is null);
//   * unreadMentions only counts messages whose jsonb mentions array
//     contains the actor id;
//   * markConversationRead clears counts (sidebar badge) AND the
//     cross-conversation summary (header badge);
//   * getUnreadSummary buckets DM vs channel unreads and mentions.
//
// Route-level (HTTP) checks — GET /api/commons/unreads, unreadCount on
// GET /api/commons/conversations, POST /api/commons/conversations/:id/read
// member-only 403 — run against the live dev server via the dev test-login
// session. They are skipped (loudly) if the dev server isn't running.

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "commons-unreads-test-secret";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("commons-unreads.test.ts requires a live database URL — it exercises the real pg pool path.");
}

const { sessionPool } = await import("@shared/db");
const store = await import("../server/commons-store");

const reader = `human:${randomUUID()}`;
const writer = `human:${randomUUID()}`;
const createdConversationIds: string[] = [];

after(async () => {
  if (createdConversationIds.length) {
    await sessionPool.query(`DELETE FROM commons_conversations WHERE id = ANY($1::text[])`, [
      createdConversationIds,
    ]);
  }
  await sessionPool.end().catch(() => {});
});

async function makeChannel(members: string[], opts: { visibility?: "open" | "private" } = {}) {
  const conv = await store.createConversation({
    type: "channel",
    name: `test-unread-${randomUUID().slice(0, 8)}`,
    visibility: opts.visibility ?? "private",
    createdByActorId: members[0],
    members: members.map((actorId) => ({ actorId, actorKind: "human" as const })),
  });
  createdConversationIds.push(conv.id);
  return conv;
}

async function convFor(actorId: string, convId: string) {
  const list = await store.listConversationsForActor(actorId);
  const c = list.find((x) => x.id === convId);
  assert.ok(c, `conversation ${convId} must be visible to ${actorId}`);
  return c!;
}

describe("unread counting (listConversationsForActor)", () => {
  it("own messages never count as unread", async () => {
    const conv = await makeChannel([reader, writer]);
    await store.insertMessage({ conversationId: conv.id, actorId: reader, actorKind: "human", content: "my own message" });
    const c = await convFor(reader, conv.id);
    assert.equal(c.unreadCount, 0, "author's own message must not be unread for the author");
    // ...but it IS unread for the other member.
    const cw = await convFor(writer, conv.id);
    assert.equal(cw.unreadCount, 1);
  });

  it("pre-join history is not unread (joined_at fallback)", async () => {
    const conv = await makeChannel([writer], { visibility: "open" });
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "history 1" });
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "history 2" });
    // Ensure the join happens strictly after the history messages.
    await new Promise((r) => setTimeout(r, 50));
    await store.addMember(conv.id, reader, "human", reader);
    const c = await convFor(reader, conv.id);
    assert.equal(c.unreadCount, 0, "messages posted before joining must not be unread");
    // A message after joining IS unread.
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "post-join" });
    const c2 = await convFor(reader, conv.id);
    assert.equal(c2.unreadCount, 1);
  });

  it("unreadMentions matches the jsonb mentions array exactly", async () => {
    const conv = await makeChannel([reader, writer]);
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "no mention" });
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "hey", mentions: [reader] });
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "other", mentions: [writer] });
    const c = await convFor(reader, conv.id);
    assert.equal(c.unreadCount, 3);
    assert.equal(c.unreadMentions, 1, "only messages mentioning the actor count as mention-unreads");
  });

  it("non-members of open channels get zero unreads, not history counts", async () => {
    const conv = await makeChannel([writer], { visibility: "open" });
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "chatter" });
    const c = await convFor(reader, conv.id); // visible (open) but not a member
    assert.equal(c.isMember, false);
    assert.equal(c.unreadCount, 0);
    assert.equal(c.unreadMentions, 0);
  });

  it("markConversationRead clears the count; later messages become unread again", async () => {
    const conv = await makeChannel([reader, writer]);
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "one", mentions: [reader] });
    assert.equal((await convFor(reader, conv.id)).unreadCount, 1);

    await store.markConversationRead(conv.id, reader);
    const cleared = await convFor(reader, conv.id);
    assert.equal(cleared.unreadCount, 0);
    assert.equal(cleared.unreadMentions, 0);

    await new Promise((r) => setTimeout(r, 50));
    await store.insertMessage({ conversationId: conv.id, actorId: writer, actorKind: "human", content: "two" });
    assert.equal((await convFor(reader, conv.id)).unreadCount, 1, "messages after the read mark are unread again");
  });
});

describe("cross-conversation summary (getUnreadSummary)", () => {
  it("buckets DM vs channel unreads, counts mentions, and clears on read", async () => {
    const me = `human:${randomUUID()}`;
    const other = `human:${randomUUID()}`;

    const channel = await makeChannel([me, other]);
    const dm = await store.createConversation({
      type: "dm",
      createdByActorId: other,
      members: [
        { actorId: me, actorKind: "human" },
        { actorId: other, actorKind: "human" },
      ],
    });
    createdConversationIds.push(dm.id);

    await store.insertMessage({ conversationId: channel.id, actorId: other, actorKind: "human", content: "chan plain" });
    await store.insertMessage({ conversationId: channel.id, actorId: other, actorKind: "human", content: "chan mention", mentions: [me] });
    await store.insertMessage({ conversationId: dm.id, actorId: other, actorKind: "human", content: "dm msg" });
    // Own message anywhere must not inflate the summary.
    await store.insertMessage({ conversationId: dm.id, actorId: me, actorKind: "human", content: "my reply" });

    const s = await store.getUnreadSummary(me);
    assert.equal(s.totalUnread, 3);
    assert.equal(s.dmUnread, 1);
    assert.equal(s.mentionUnread, 1);
    assert.equal(s.conversations, 2);

    // Reading the DM clears its bucket; the channel unreads remain.
    await store.markConversationRead(dm.id, me);
    const s2 = await store.getUnreadSummary(me);
    assert.equal(s2.dmUnread, 0);
    assert.equal(s2.totalUnread, 2);
    assert.equal(s2.mentionUnread, 1);

    // Reading the channel clears everything.
    await store.markConversationRead(channel.id, me);
    const s3 = await store.getUnreadSummary(me);
    assert.deepEqual(s3, { totalUnread: 0, dmUnread: 0, mentionUnread: 0, conversations: 0 });
  });

  it("an actor with no memberships gets an all-zero summary", async () => {
    const nobody = `human:${randomUUID()}`;
    assert.deepEqual(await store.getUnreadSummary(nobody), {
      totalUnread: 0,
      dmUnread: 0,
      mentionUnread: 0,
      conversations: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// Route-level checks against the running dev server (dev test-login session).
// ---------------------------------------------------------------------------
const BASE_URL = process.env.COMMONS_TEST_BASE_URL || "http://localhost:5000";

async function loginCookie(): Promise<string | null> {
  try {
    const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return null;
    const setCookie = res.headers.get("set-cookie");
    const m = setCookie?.match(/connect\.sid=[^;]+/);
    return m ? m[0] : null;
  } catch {
    return null;
  }
}

describe("HTTP routes (requires running dev server with ENABLE_TEST_LOGIN=1)", async () => {
  const cookie = await loginCookie();

  it("GET /unreads, unreadCount on /conversations, POST /:id/read gates + clears", { skip: !cookie ? "dev server not reachable — start `Start application` to run HTTP checks" : false }, async () => {
    const headers = { cookie: cookie!, "content-type": "application/json" };
    const me = await (await fetch(`${BASE_URL}/api/auth/user`, { headers })).json();
    const myActorId = `human:${me.id}`;

    // Seed: a channel I'm in with an unread mention from someone else, and a
    // private conversation I'm NOT a member of.
    const other = `human:${randomUUID()}`;
    const mine = await makeChannel([myActorId, other]);
    await store.insertMessage({ conversationId: mine.id, actorId: other, actorKind: "human", content: "ping", mentions: [myActorId] });
    const notMine = await makeChannel([other]);

    // GET /api/commons/unreads reflects the seeded mention.
    const unreads = await (await fetch(`${BASE_URL}/api/commons/unreads`, { headers })).json();
    assert.ok(unreads.mentionUnread >= 1, "summary must count the seeded mention");

    // GET /api/commons/conversations carries per-conversation unread counts.
    const { conversations } = await (await fetch(`${BASE_URL}/api/commons/conversations`, { headers })).json();
    const c = conversations.find((x: any) => x.id === mine.id);
    assert.ok(c, "seeded conversation must be listed");
    assert.equal(c.unreadCount, 1);
    assert.equal(c.unreadMentions, 1);

    // POST read is member-only: 403 for non-members, 404 for unknown ids.
    const forbidden = await fetch(`${BASE_URL}/api/commons/conversations/${notMine.id}/read`, { method: "POST", headers });
    assert.equal(forbidden.status, 403);
    const missing = await fetch(`${BASE_URL}/api/commons/conversations/${randomUUID()}/read`, { method: "POST", headers });
    assert.equal(missing.status, 404);

    // Members can mark read, and both surfaces clear.
    const ok = await fetch(`${BASE_URL}/api/commons/conversations/${mine.id}/read`, { method: "POST", headers });
    assert.equal(ok.status, 200);
    const after = await (await fetch(`${BASE_URL}/api/commons/conversations`, { headers })).json();
    const c2 = after.conversations.find((x: any) => x.id === mine.id);
    assert.equal(c2.unreadCount, 0);
    assert.equal(c2.unreadMentions, 0);
  });
});
