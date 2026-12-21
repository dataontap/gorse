/**
 * Contextual Connectivity Events regression check.
 *
 * Requires the development server with ENABLE_TEST_LOGIN=1. It creates only
 * marked disposable rows and removes all of them in finally.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { db } from "@shared/db";
import { users } from "@shared/schema";
import { executeTool } from "../server/ai-tools/registry";
import { createConnectivityEvent } from "../server/connectivity-events";
import * as storage from "../server/storage";

const BASE = process.env.CONNECTIVITY_EVENTS_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
const OWNER_EMAIL = process.env.CONNECTIVITY_EVENTS_CHECK_EMAIL || "demo-owner@oxio.local";
const MARK = `connectivity-events-${randomUUID().slice(0, 8)}`;
let failures = 0;

function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label}`, detail ?? "");
  }
}

async function loginCookie(email: string) {
  const res = await fetch(`${BASE}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw new Error(`test login failed (${res.status})`);
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw new Error("test login returned no session cookie");
  return cookie;
}

async function api(cookie: string, method: string, path: string, body?: any) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function payload(kind: string, suffix: string, extra: Record<string, any> = {}) {
  return {
    kind,
    triggerType: kind === "data_priority" ? "both" : "time",
    scheduleMode: "one_time",
    title: `${MARK} ${suffix}`,
    scheduleStart: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    locationLabel: kind === "data_priority" ? "Downtown test venue" : null,
    details:
      kind === "scheduled_call"
        ? { recipient: "+15550100000", purpose: "test call", useClonedVoice: false }
        : kind === "call_handling"
          ? { mode: "personal_circle_only" }
          : { qciPriority: 8 },
    ...extra,
  };
}

async function main() {
  console.log(`connectivity-events-check: ${BASE}\n`);
  const tilesSource = readFileSync("client/src/components/connectivity-event-tiles.tsx", "utf8");
  const registrySource = readFileSync("server/ai-tools/registry.ts", "utf8");
  check(
    "tile renderer declares every trigger, schedule pill, and event icon",
    ["Time-based", "Location-based", "Time + location", "One-time", "Recurring", "Until target met", "Not scheduled", "scheduled_call", "data_priority", "network_preference", "call_handling"]
      .every((needle) => tilesSource.includes(needle)),
  );
  check(
    "agent event tools remain confirmation-gated on the subscriber surface",
    ["create_connectivity_event", "update_connectivity_event", "cancel_connectivity_event"].every((tool) =>
      new RegExp(`name:\\s*"${tool}"[\\s\\S]{0,1100}surface:\\s*"me_network360"[\\s\\S]{0,450}requiresConfirmation:\\s*true`).test(registrySource),
    ),
  );
  const cookie = await loginCookie(OWNER_EMAIL);
  const [owner] = await db.select().from(users).where(eq(users.email, OWNER_EMAIL));
  if (!owner) throw new Error(`missing test owner ${OWNER_EMAIL}`);
  let otherUserId: string | null = null;
  const originalPreferences = await storage.getUserPreferencesData(owner.id);
  const originalAcrRules = (originalPreferences?.customPreferences as any)?.acrCallHandlingRules;

  try {
    const created = await api(cookie, "POST", "/api/v1/me/connectivity-events", payload("scheduled_call", "call"));
    check("manual scheduled-call event creates", created.status === 201, created);
    const callEvent = created.body;
    check("simulation creates no outbound call", callEvent.scheduledCallId === null && callEvent.details?.simulation === true, callEvent);

    const list = await api(cookie, "GET", "/api/v1/me/connectivity-events");
    check("owner can list their events", list.status === 200 && list.body.some((e: any) => e.id === callEvent.id), list.body);
    const own = list.body.find((e: any) => e.id === callEvent.id);
    check(
      "tile contract exposes kind, trigger, schedule, status, and origin",
      own?.kind === "scheduled_call" &&
        own?.triggerType === "time" &&
        own?.scheduleMode === "one_time" &&
        own?.status === "scheduled" &&
        own?.origin === "manual",
      own,
    );

    const edited = await api(cookie, "PATCH", `/api/v1/me/connectivity-events/${callEvent.id}`, {
      title: `${MARK} edited`,
    });
    check("owner can edit an upcoming event", edited.status === 200 && edited.body.title === `${MARK} edited`, edited);
    const kindChange = await api(cookie, "PATCH", `/api/v1/me/connectivity-events/${callEvent.id}`, {
      kind: "data_priority",
    });
    check("editing cannot silently change an event action kind", kindChange.status === 400, kindChange);

    const target = await api(
      cookie,
      "POST",
      "/api/v1/me/connectivity-events",
      payload("data_priority", "target", {
        scheduleMode: "until_target",
        recurrence: "weekly",
        targetDefinition: { target: 2, label: "test actions" },
        targetProgress: 0,
      }),
    );
    check("until-target event creates", target.status === 201, target);
    const progressed = await api(cookie, "POST", `/api/v1/me/connectivity-events/${target.body.id}/progress`, { progress: 2 });
    check(
      "manual target progress is stored without claiming execution",
      progressed.status === 200 && progressed.body.status === "scheduled" && progressed.body.targetProgress === 2,
      progressed,
    );

    const cancelled = await api(cookie, "POST", `/api/v1/me/connectivity-events/${callEvent.id}/cancel`);
    check("owner can cancel an upcoming event", cancelled.status === 200 && cancelled.body.status === "cancelled", cancelled);

    const otherEmail = `${MARK}@example.test`;
    await db.insert(users).values({ email: otherEmail, role: "user", name: "Connectivity isolation fixture" });
    const [other] = await db.select().from(users).where(eq(users.email, otherEmail));
    if (!other) throw new Error("Could not create isolation fixture user");
    otherUserId = other.id;
    const otherEvent = await createConnectivityEvent(other.id, {
      ...payload("data_priority", "other"),
      scheduleStart: new Date(Date.now() + 24 * 60 * 60 * 1000),
      origin: "manual",
    } as any);
    const ownerList = await api(cookie, "GET", "/api/v1/me/connectivity-events");
    check(
      "event list is self-scoped",
      ownerList.status === 200 && !ownerList.body.some((e: any) => e.id === otherEvent?.id || e.title?.includes("other")),
      ownerList.body,
    );

    const args = {
      ...payload("call_handling", "agent"),
      scheduleStart: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString(),
      origin: undefined,
    };
    const session: Record<string, unknown> = {};
    const req: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const first = await executeTool(
      "create_connectivity_event",
      args,
      { req, userId: owner.id, role: "user", userMessage: "create it" },
      "me-network360-agent",
    );
    check("agent event creation is confirmation-gated", first.needsConfirmation === true, first);
    // A browser confirmation arrives on a subsequent request but shares the
    // same session. The framework deliberately rejects replays on one req.
    const confirmReq: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const confirmed = await executeTool(
      "create_connectivity_event",
      args,
      { req: confirmReq, userId: owner.id, role: "user", userMessage: "yes" },
      "me-network360-agent",
    );
    check("agent event executes after explicit confirmation", confirmed.success === true && confirmed.data?.origin === "agent", confirmed);
    const agentEventId = Number(confirmed.data?.id);
    const updateArgs = {
      eventId: agentEventId,
      title: `${MARK} agent updated`,
      details: { mode: "quiet_window" },
    };
    const updatePrepareReq: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const updateFirst = await executeTool(
      "update_connectivity_event",
      updateArgs,
      { req: updatePrepareReq, userId: owner.id, role: "user", userMessage: "rename the event" },
      "me-network360-agent",
    );
    check("agent event editing is confirmation-gated", updateFirst.needsConfirmation === true, updateFirst);
    const updateConfirmReq: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const updateConfirmed = await executeTool(
      "update_connectivity_event",
      updateArgs,
      { req: updateConfirmReq, userId: owner.id, role: "user", userMessage: "yes" },
      "me-network360-agent",
    );
    check(
      "agent can edit its own caller-scoped upcoming event after confirmation",
      updateConfirmed.success === true &&
        updateConfirmed.data?.title === `${MARK} agent updated` &&
        updateConfirmed.data?.acrRuleKey === null &&
        updateConfirmed.data?.details?.mode === "quiet_window",
      updateConfirmed,
    );
    const afterRuleChange = await storage.getUserPreferencesData(owner.id);
    const changedRules = (afterRuleChange?.customPreferences as any)?.acrCallHandlingRules;
    check(
      "simulation leaves existing ACR preferences unchanged",
      JSON.stringify(changedRules) === JSON.stringify(originalAcrRules),
      changedRules,
    );
    const cancelArgs = { eventId: agentEventId };
    const cancelPrepareReq: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const cancelFirst = await executeTool(
      "cancel_connectivity_event",
      cancelArgs,
      { req: cancelPrepareReq, userId: owner.id, role: "user", userMessage: "cancel that call rule" },
      "me-network360-agent",
    );
    check("agent event cancellation is confirmation-gated", cancelFirst.needsConfirmation === true, cancelFirst);
    const cancelConfirmReq: any = { session, headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
    const cancelConfirmed = await executeTool(
      "cancel_connectivity_event",
      cancelArgs,
      { req: cancelConfirmReq, userId: owner.id, role: "user", userMessage: "yes" },
      "me-network360-agent",
    );
    const prefs = await storage.getUserPreferencesData(owner.id);
    const rule = (prefs?.customPreferences as any)?.acrCallHandlingRules?.quiet_window;
    check(
      "cancelling a simulation never creates an ACR rule",
      cancelConfirmed.success === true && cancelConfirmed.data?.status === "cancelled" && rule?.eventId !== agentEventId,
      { cancelConfirmed, rule },
    );

    if (failures) process.exitCode = 1;
  } finally {
    await db.execute(sql`
      DELETE FROM scheduled_outbound_calls
      WHERE id IN (SELECT scheduled_call_id FROM connectivity_events WHERE title LIKE ${`%${MARK}%`})
    `).catch(() => {});
    await db.execute(sql`DELETE FROM connectivity_events WHERE title LIKE ${`%${MARK}%`}`).catch(() => {});
    if (otherUserId) await db.delete(users).where(eq(users.id, otherUserId)).catch(() => {});
    const currentPreferences = await storage.getUserPreferencesData(owner.id);
    if (currentPreferences) {
      const custom = { ...((currentPreferences.customPreferences as any) || {}) };
      if (originalAcrRules === undefined) delete custom.acrCallHandlingRules;
      else custom.acrCallHandlingRules = originalAcrRules;
      await storage.upsertUserPreferences({ userId: owner.id, customPreferences: custom } as any).catch(() => {});
    }
  }
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });