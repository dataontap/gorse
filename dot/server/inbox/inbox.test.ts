import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import express from "express";
import { Webhook } from "standardwebhooks";
import { sessionPool as db } from "@shared/db";
import { inbox } from "./routes";
import { normalize, receive, verify } from "./receive";
import { mailbox, envelope, deliver, queueEmail } from "./mail";
import {
  atomic,
  listThreads,
  messages,
  acknowledgeTicket,
  notificationContext,
} from "./store";

const fixture = {
  from: "Guest <guest@example.com>",
  to: [mailbox],
  subject: "Question",
  headers: {},
  message_id: "<first@example.com>",
  html: "<p>Hello</p><script>bad</script>",
};
test("signed events and automation exclusions", () => {
  const key = randomBytes(32).toString("base64"),
    date = new Date(),
    raw = Buffer.from('{"type":"email.received"}');
  const headers = {
    "svix-id": "event",
    "svix-timestamp": String(Math.floor(+date / 1000)),
    "svix-signature": new Webhook(key).sign("event", date, raw),
  };
  assert.deepEqual(verify(raw, headers, key), { type: "email.received" });
  assert.throws(() => verify(Buffer.from("{}"), headers, key));
  assert.equal(normalize({ ...fixture, to: ["other@example.com"] }), null);
  for (const alt of [
    { from: mailbox },
    { from: "mailer-daemon@example.com" },
    { headers: { "Auto-Submitted": "auto-replied" } },
    { headers: { "Return-Path": "<>" } },
    { headers: { "List-ID": "mailing-list" } },
    { subject: "Out of Office" },
  ])
    assert.equal(normalize({ ...fixture, ...alt })?.allowAck, false);
});
test(
  "isolated PostgreSQL support flows",
  { skip: process.env.DOT_ISOLATED_INBOX_TEST !== "1" },
  async (t) => {
    assert.equal(process.env.NODE_ENV, "test");
    assert.match(process.env.DOT_DATABASE_URL!, /host=\/tmp\/dot-inbox-test\./);
    await db.query(`INSERT INTO users(id,email,role) VALUES ('staff','staff@example.com','admin'),('a','a@example.com','user'),('b','b@example.com','user');
 INSERT INTO support_tickets(id,ticket_number,user_id,subject,description) VALUES(40,'case','a','help','opening');
 INSERT INTO ticket_comments(ticket_id,author_id,content,is_internal) VALUES(40,'staff','secret note',true);
 INSERT INTO notifications(id,user_id,category,title,message,dismissed_at) VALUES('alert','a','account_support','Help','alert text',now());`);
    const app = express();
    app.use(express.json());
    app.use((req: any, res, next) => {
      req.session = { viewAsRole: req.get("view") };
      req.user = { role: req.get("role"), id: req.get("account") || "staff" };
      req.isAuthenticated = () => !!req.user.role;
      next();
    });
    app.use("/inbox", inbox);
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((r) => server.once("listening", r));
    const call = (
      path = "",
      payload?: any,
      role = "admin",
      view = "",
      account = "staff",
    ) =>
      fetch(
        `http://127.0.0.1:${(server.address() as any).port}${path || "/inbox"}`,
        {
          method: payload ? "POST" : "GET",
          headers: { role, view, account, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
    for (const role of ["agent", "user", "brandadmin", ""])
      assert.equal((await call("", undefined, role)).status, 403);
    assert.equal((await call("/inbox/rules", {}, "owner", "user")).status, 403);
    assert.equal((await call("", undefined, "owner")).status, 200);
    assert.equal(await notificationContext("b", "alert"), null);
    assert.match((await notificationContext("a", "alert"))!, /alert text/);
    for (const scope of ["app", "email"])
      assert.equal(
        (
          await call("/inbox/rules", {
            title: "Thanks",
            scope,
            enabled: true,
            body: "Received",
          })
        ).status,
        200,
      );
    await Promise.all([
      acknowledgeTicket(40, "general"),
      acknowledgeTicket(40, "general"),
    ]);
    assert.equal((await listThreads())[0].needs, true);
    assert.equal((await messages("app:40")).length, 2);
    await db.query(
      `INSERT INTO users(id,email,role) VALUES ('other','other@example.com','admin')`,
    );
    const snapshot = async (key: string) =>
      (await call(`/inbox/${key}`)).json();
    const key = { thread: "app:40" };
    const reply = {
      ...key,
      revision: (await snapshot(key.thread)).revision,
      id: randomUUID(),
      body: "Public answer",
      copy: true,
    };
    assert.equal((await call("/inbox/reply", reply)).status, 409);
    const race = await Promise.all(
      ["staff", "other"].map((who) =>
        call("/inbox/claim", key, "admin", "", who),
      ),
    );
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    const winner = race[0].ok ? "staff" : "other";
    const loser = winner === "staff" ? "other" : "staff";
    const owned = (await listThreads(winner))[0];
    assert.equal(owned.mine, true);
    assert.equal(owned.handler, `${winner}@example.com`);
    assert.equal(
      (await call("/inbox/release", key, "admin", "", loser)).status,
      409,
    );
    assert.equal(
      (await call("/inbox/reply", reply, "admin", "", loser)).status,
      409,
    );
    assert.equal(
      (await call("/inbox/release", key, "admin", "", winner)).status,
      200,
    );
    assert.equal(
      (await call("/inbox/claim", key, "admin", "", "other")).status,
      200,
    );
    await db.query(
      `UPDATE dot_inbox_claims SET expires_at=now()-interval '1 second'`,
    );
    assert.equal((await listThreads("other"))[0].handler, null);
    assert.equal(
      (await call("/inbox/reply", reply, "admin", "", "other")).status,
      409,
    );
    assert.equal((await call("/inbox/claim", key)).status, 200);
    assert.equal((await call("/inbox/claim", key)).status, 200);
    for (let i = 0; i < 2; i++)
      assert.equal((await call("/inbox/reply", reply)).status, 200);
    assert.equal((await listThreads("staff"))[0].handler, null);
    assert.equal(
      (await call("/inbox/claim", key, "admin", "", "other")).status,
      200,
    );
    assert.equal(
      (
        await call(
          "/inbox/reply",
          { ...reply, id: randomUUID() },
          "admin",
          "",
          "other",
        )
      ).status,
      409,
    );
    assert.equal((await listThreads("other"))[0].mine, true);
    const chat = await messages("app:40");
    assert.equal(chat.length, 3);
    assert.match(chat[2].state, /preview/);
    assert.equal((await listThreads())[0].needs, false);
    const event = {
      type: "email.received",
      data: { to: [mailbox], email_id: randomUUID() },
    };
    let calls = 0;
    const fail = async (id: string) =>
      deliver(id, "automation", async () => {
        calls++;
        throw Error();
      });
    await assert.rejects(
      receive(event, async () => {
        throw Error();
      }),
    );
    await Promise.all(
      [1, 2].map(() =>
        receive(event, async (id) => ({ ...fixture, id }), fail),
      ),
    );
    assert.equal(calls, 1);
    const thread = "email:" + event.data.email_id;
    const mail = await messages(thread);
    assert.equal(mail.length, 2);
    assert.equal(mail[0].body, "Hello");
    assert.match(mail[1].state, /failed/);
    assert.equal(mail[0].ticket_id, null);
    const sent = async (m: any) => {
      calls++;
      const e = envelope(m);
      assert.deepEqual(e.to, ["guest@example.com"]);
      assert.equal(e.from, mailbox);
      assert.equal(e.reply_to, mailbox);
      assert.equal(e.headers["In-Reply-To"], fixture.message_id);
      return { state: "accepted", providerId: randomUUID() };
    };
    await Promise.all([1, 2].map(() => deliver(mail[1].id, "staff", sent)));
    assert.equal(calls, 2);
    assert.equal(
      (await listThreads()).find((x) => x.thread === thread).needs,
      true,
    );
    const direct = randomUUID();
    await atomic((client) =>
      queueEmail(client, thread, "staff", "Direct reply", direct),
    );
    await deliver(direct, "staff", sent);
    assert.equal(
      (await listThreads()).find((x) => x.thread === thread).needs,
      false,
    );
    for (const from of [fixture.from, "a@example.com"])
      await receive(
        { ...event, data: { ...event.data, email_id: randomUUID() } },
        async (id) => ({
          ...fixture,
          id,
          from,
          headers: { References: fixture.message_id },
          message_id: `<${id}@example.com>`,
        }),
        fail,
      );
    assert.equal((await messages(thread)).length, 4);
    assert.equal((await listThreads()).length, 3);
    assert.equal(calls, 3);
    const closePath = "/inbox/no-reply-needed";
    const close = { thread, id: (await messages(thread)).at(-1).id };
    const summary = async () =>
      (await (await call()).json()).threads.find((x: any) => x.thread === thread);
    assert.equal((await call(closePath, close, "user")).status, 403);
    assert.equal((await call(closePath, close, "owner", "user")).status, 403);
    assert.equal((await call(closePath, { ...close, thread: "app:40" })).status, 400);
    assert.equal((await call(closePath, close)).status, 409);
    assert.equal((await call("/inbox/claim", { thread })).status, 200);
    assert.equal((await call(closePath, close, "admin", "", "other")).status, 409);
    assert.equal((await call(closePath, { thread, id: mail[0].id })).status, 409);
    assert.equal((await call(closePath, close)).status, 200);
    assert.equal((await summary()).needs, false);
    assert.equal((await summary()).status, "closed");
    assert.equal((await summary()).expires_at, null);
    assert.equal((await call("/inbox/claim", { thread })).status, 409);
    assert.equal((await messages(thread)).length, 4);
    assert.deepEqual(
      (await db.query(
        "SELECT actor FROM dot_inbox_actions WHERE action='no-reply-needed' AND target=$1",
        [close.id],
      )).rows,
      [{ actor: "staff" }],
    );
    for (const automated of [true, false]) {
      await receive(
        { ...event, data: { ...event.data, email_id: randomUUID() } },
        async (id) => ({
          ...fixture,
          id,
          subject: automated ? "Out of Office" : "Follow up",
          headers: { References: fixture.message_id },
          message_id: `<${id}@example.com>`,
        }),
        fail,
      );
      assert.equal((await call(closePath, close)).status, 409);
      assert.equal((await summary()).needs, true);
      if (automated) {
        assert.equal((await call("/inbox/claim", { thread })).status, 200);
        const latest = (await messages(thread)).at(-1);
        assert.equal(latest.automated, true);
        assert.equal((await call(closePath, { thread, id: latest.id })).status, 200);
        assert.equal((await summary()).needs, false);
      }
    }
    assert.equal((await messages(thread)).length, 6);
    assert.equal(calls, 3);
    const draft = {
      ...reply,
      thread,
      id: randomUUID(),
      revision: (await snapshot(thread)).revision,
    };
    assert.equal((await call("/inbox/claim", { thread })).status, 200);
    await db.query(
      `INSERT INTO dot_inbox_mail(thread,address,subject,body,direction,state)
      VALUES($1,'guest@example.com','Question','Update','in','received')`,
      [thread],
    );
    assert.equal((await call("/inbox/reply", draft)).status, 409);
    assert.equal((await messages(thread)).length, 7);
    draft.revision = (await snapshot(thread)).revision;
    const sends = await Promise.all(
      [1, 2].map(() => call("/inbox/reply", { ...draft, id: randomUUID() })),
    );
    assert.deepEqual(sends.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await messages(thread)).length, 8);
    const { subscriberRouter } = await import("../routes-subscriber");
    app.use("/me-api", subscriberRouter);
    assert.equal(
      (await call("/me-api/me/tickets/40", undefined, "user", "", "b")).status,
      404,
    );
    const details = await (
      await call("/me-api/me/tickets/40", undefined, "user", "", "a")
    ).json();
    assert.deepEqual(
      details.comments.map((c: any) => c.content),
      ["Automated acknowledgment\nReceived", "Public answer"],
    );
    const { storage, getAllNotificationsForUser } = await import("../storage");
    assert.equal((await getAllNotificationsForUser("a")).length, 3);
    assert.equal(await storage.getUnreadNotificationCount("a"), 2);
    assert.equal(await storage.getUnreadNotificationCount("b"), 0);
    await storage.markAllNotificationsRead("a");
    for (const n of await storage.getNotifications("a"))
      await storage.dismissNotification(n.id, "a");
    await storage.ensureNotificationsForUser("a");
    assert.equal((await storage.getNotifications("a")).length, 0);
    assert.equal((await getAllNotificationsForUser("a")).length, 3);
    const {
      rows: [alert],
    } = await db.query(
      `INSERT INTO notifications(user_id,category,title,message,dismissed_at) VALUES('a','account_line','My line','Example',now()) RETURNING id`,
    );
    const request = {
      notificationId: alert.id,
      subject: "Question",
      description: "Can you help?",
      category: "billing",
    };
    assert.equal(
      (await call("/me-api/me/tickets", request, "user", "", "b")).status,
      404,
    );
    const created = await call("/me-api/me/tickets", request, "user", "", "a");
    assert.equal(created.status, 201);
    const ticket = await created.json();
    assert.match(ticket.description, /My line/);
    assert.equal((await messages(`app:${ticket.id}`)).length, 2);
    const post = (who: string) =>
      call(
        `/me-api/me/tickets/${ticket.id}/comments`,
        { content: "Follow up" },
        "user",
        "",
        who,
      );
    assert.equal((await post("b")).status, 404);
    assert.equal((await post("a")).status, 201);
    assert.equal((await messages(`app:${ticket.id}`)).length, 3);
    await db.query(
      `UPDATE notifications SET metadata='{"demo":true}' WHERE id=$1`,
      [alert.id],
    );
    assert.equal(
      (await call("/me-api/me/tickets", request, "user", "", "a")).status,
      404,
    );
    const rule = (await (await call()).json()).rules.find(
      (r: any) => r.scope === "app",
    );
    assert.equal(
      (await call("/inbox/rules", { ...rule, enabled: false })).status,
      200,
    );
    const next = await (
      await call(
        "/me-api/me/tickets",
        { ...request, notificationId: undefined },
        "user",
        "",
        "a",
      )
    ).json();
    assert.equal((await messages(`app:${next.id}`)).length, 1);
    await storage.markAllNotificationsRead("a");
    await storage.ensureNotificationsForUser("a");
    assert.equal(await storage.getUnreadNotificationCount("a"), 0);
  },
);
