// Task #672 — eSIM sales funnel KPI dashboard tests.
//
// Exercises the pure computation functions in server/sales-funnel-kpis.ts:
// funnel stage classification, daily aggregation math (including the $0.30
// cost calculation), NPS scoring formula, and demo-vs-real data separation.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyStage,
  computeFunnel,
  computeDailyActivations,
  computeInviteMetrics,
  computeNps,
  computeNpsScore,
  computeStatusBoard,
  npsSegment,
  median,
  DEFAULT_ESIM_UNIT_COST,
  type FunnelUserRow,
  type InviteRow,
  type NpsRow,
} from "../server/sales-funnel-kpis";

const NOW = new Date("2026-08-11T12:00:00Z");

function user(overrides: Partial<FunnelUserRow>): FunnelUserRow {
  return {
    id: "u1",
    name: "Test",
    email: "t@example.com",
    role: "user",
    demo: false,
    invitedAt: null,
    registeredAt: null,
    oxioLinkedAt: null,
    esimActivatedAt: null,
    activeSubscriberAt: null,
    hasActiveSubscription: false,
    oxioSyncStatus: null,
    inviteStatus: null,
    ...overrides,
  };
}

// ---------- stage classification ----------

test("classifyStage: invited-only user", () => {
  assert.equal(classifyStage(user({ invitedAt: new Date("2026-08-01") })), "invited");
});

test("classifyStage: registered", () => {
  assert.equal(classifyStage(user({ registeredAt: new Date("2026-08-02") })), "registered");
});

test("classifyStage: oxio-linked", () => {
  assert.equal(
    classifyStage(user({ registeredAt: new Date("2026-08-02"), oxioLinkedAt: new Date("2026-08-03") })),
    "oxio_linked",
  );
});

test("classifyStage: eSIM activated", () => {
  assert.equal(
    classifyStage(user({ registeredAt: new Date("2026-08-02"), oxioLinkedAt: new Date("2026-08-03"), esimActivatedAt: new Date("2026-08-04") })),
    "esim_activated",
  );
});

test("classifyStage: active subscriber requires BOTH an activated eSIM and an active subscription", () => {
  const activeNoLine = user({ registeredAt: new Date("2026-08-02"), hasActiveSubscription: true });
  assert.equal(classifyStage(activeNoLine), "registered");
  const full = user({
    registeredAt: new Date("2026-08-02"),
    oxioLinkedAt: new Date("2026-08-03"),
    esimActivatedAt: new Date("2026-08-04"),
    activeSubscriberAt: new Date("2026-08-05"),
    hasActiveSubscription: true,
  });
  assert.equal(classifyStage(full), "active_subscriber");
});

// ---------- funnel ----------

test("computeFunnel: cumulative counts, conversion, drop-off, median time", () => {
  const rows: FunnelUserRow[] = [
    user({ id: "a", invitedAt: new Date("2026-08-01T00:00:00Z") }), // invited only
    user({ id: "b", invitedAt: new Date("2026-08-01T00:00:00Z"), registeredAt: new Date("2026-08-02T00:00:00Z") }),
    user({
      id: "c",
      invitedAt: new Date("2026-08-01T00:00:00Z"),
      registeredAt: new Date("2026-08-01T12:00:00Z"),
      oxioLinkedAt: new Date("2026-08-01T13:00:00Z"),
      esimActivatedAt: new Date("2026-08-01T14:00:00Z"),
      activeSubscriberAt: new Date("2026-08-01T15:00:00Z"),
      hasActiveSubscription: true,
    }),
    user({ id: "demo", demo: true, registeredAt: new Date("2026-08-01") }), // excluded
  ];
  const funnel = computeFunnel(rows);
  assert.deepEqual(
    funnel.map((s) => [s.key, s.count]),
    [
      ["invited", 3],
      ["registered", 2],
      ["oxio_linked", 1],
      ["esim_activated", 1],
      ["active_subscriber", 1],
    ],
  );
  const reg = funnel[1];
  assert.equal(reg.conversionPct, 66.7);
  assert.equal(reg.dropOffPct, 33.3);
  // median hours invited→registered over users b (24h) and c (12h) = 18h
  assert.equal(reg.medianHoursFromPrev, 18);
  assert.equal(funnel[0].conversionPct, null);
  assert.equal(funnel[2].conversionPct, 50);
});

test("computeFunnel: organic user (no invite) counts from top of funnel", () => {
  const funnel = computeFunnel([user({ registeredAt: new Date("2026-08-02") })]);
  assert.equal(funnel[0].count, 1); // reached at least "invited"
  assert.equal(funnel[1].count, 1);
});

// ---------- daily activations + cost ----------

test("computeDailyActivations: per-day counts and $0.30 cost math", () => {
  const dates = [
    new Date("2026-08-10T05:00:00Z"),
    new Date("2026-08-10T18:00:00Z"),
    new Date("2026-08-11T01:00:00Z"),
    new Date("2026-07-01T00:00:00Z"), // before window → cumulative backfill
  ];
  const { series, totalActivations, totalCost } = computeDailyActivations(dates, DEFAULT_ESIM_UNIT_COST, 7, NOW);
  assert.equal(series.length, 7);
  assert.equal(totalActivations, 4);
  assert.equal(totalCost, 1.2); // 4 × $0.30
  const d10 = series.find((p) => p.date === "2026-08-10")!;
  assert.equal(d10.activations, 2);
  assert.equal(d10.cost, 0.6);
  const d11 = series.find((p) => p.date === "2026-08-11")!;
  assert.equal(d11.activations, 1);
  assert.equal(d11.cumulativeActivations, 4); // includes pre-window backfill
  assert.equal(d11.cumulativeCost, 1.2);
});

test("computeDailyActivations: configurable unit cost is respected", () => {
  const { series } = computeDailyActivations([new Date("2026-08-11T01:00:00Z")], 0.5, 7, NOW);
  assert.equal(series.at(-1)!.cost, 0.5);
});

// ---------- invites ----------

test("computeInviteMetrics: totals, computed expiry, acceptance rate", () => {
  const invites: InviteRow[] = [
    { status: "accepted", createdAt: new Date("2026-08-09T10:00:00Z"), acceptedAt: new Date("2026-08-10T10:00:00Z"), retractedAt: null, expiresAt: null },
    { status: "pending", createdAt: new Date("2026-08-01T00:00:00Z"), acceptedAt: null, retractedAt: null, expiresAt: new Date("2026-08-05T00:00:00Z") }, // past expiry → expired
    { status: "pending", createdAt: new Date("2026-08-10T00:00:00Z"), acceptedAt: null, retractedAt: null, expiresAt: new Date("2026-09-01T00:00:00Z") }, // still pending
    { status: "retracted", createdAt: new Date("2026-08-08T00:00:00Z"), acceptedAt: null, retractedAt: new Date("2026-08-09T00:00:00Z"), expiresAt: null },
  ];
  const m = computeInviteMetrics(invites, 14, NOW);
  assert.deepEqual(m.totals, { created: 4, accepted: 1, expired: 1, retracted: 1, pending: 1 });
  assert.equal(m.acceptanceRatePct, 33.3); // 1 / (1+1+1)
  const d10 = m.daily.find((d) => d.date === "2026-08-10")!;
  assert.equal(d10.accepted, 1);
  assert.equal(d10.created, 1);
  const d05 = m.daily.find((d) => d.date === "2026-08-05")!;
  assert.equal(d05.expired, 1);
});

// ---------- NPS ----------

test("npsSegment boundaries", () => {
  assert.equal(npsSegment(10), "promoter");
  assert.equal(npsSegment(9), "promoter");
  assert.equal(npsSegment(8), "passive");
  assert.equal(npsSegment(7), "passive");
  assert.equal(npsSegment(6), "detractor");
  assert.equal(npsSegment(0), "detractor");
});

test("computeNpsScore formula", () => {
  assert.equal(computeNpsScore([]), null);
  assert.equal(computeNpsScore([{ score: 10 }, { score: 9 }, { score: 7 }, { score: 2 }]), 25); // (2-1)/4
  assert.equal(computeNpsScore([{ score: 0 }]), -100);
  assert.equal(computeNpsScore([{ score: 10 }]), 100);
});

test("computeNps: demo responses excluded from score and split but counted", () => {
  const rows: NpsRow[] = [
    { score: 10, createdAt: new Date("2026-08-10T10:00:00Z"), demo: false },
    { score: 2, createdAt: new Date("2026-08-10T11:00:00Z"), demo: false },
    { score: 0, createdAt: new Date("2026-08-10T12:00:00Z"), demo: true }, // demo — excluded
    { score: 0, createdAt: new Date("2026-08-09T12:00:00Z"), demo: true },
  ];
  const nps = computeNps(rows, 7, NOW);
  assert.equal(nps.responses, 2);
  assert.equal(nps.demoResponses, 2);
  assert.equal(nps.score, 0); // 1 promoter - 1 detractor over 2
  assert.equal(nps.promoters, 1);
  assert.equal(nps.detractors, 1);
  const d10 = nps.trend.find((t) => t.date === "2026-08-10")!;
  assert.equal(d10.responses, 2);
  assert.equal(d10.score, 0);
});

// ---------- status board ----------

test("computeStatusBoard: groups by CURRENT stage, demo excluded, failed column", () => {
  const rows: FunnelUserRow[] = [
    user({ id: "a", invitedAt: new Date("2026-08-01"), inviteStatus: "pending" }),
    user({ id: "b", registeredAt: new Date("2026-08-02") }),
    user({ id: "c", registeredAt: new Date("2026-08-02"), oxioLinkedAt: new Date("2026-08-03"), oxioSyncStatus: "failed" }),
    user({ id: "d", registeredAt: new Date("2026-08-02"), esimActivatedAt: new Date("2026-08-04") }),
    user({ id: "demo", demo: true, registeredAt: new Date("2026-08-02") }),
  ];
  const board = computeStatusBoard(rows);
  const byKey = Object.fromEntries(board.map((c) => [c.key, c]));
  assert.equal(byKey.invited.count, 1);
  assert.equal(byKey.registered.count, 1);
  assert.equal(byKey.oxio_linked.count, 0); // c moved to failed
  assert.equal(byKey.failed.count, 1);
  assert.equal(byKey.esim_activated.count, 1);
  assert.equal(board.reduce((s, c) => s + c.count, 0), 4); // demo excluded
});

test("median helper", () => {
  assert.equal(median([]), null);
  assert.equal(median([3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});
