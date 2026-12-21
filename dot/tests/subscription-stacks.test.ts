import test from "node:test";
import assert from "node:assert/strict";
import { buildSubscriptionStacks, formatDataTotal } from "../client/src/lib/subscription-stacks";

const now = new Date("2026-09-04T12:00:00Z");
const sub = (id: number, planId: string, status: string, activatedAt: string, expiresAt: string, amount = 1, unit = "GB") => ({
  id, planId, status, activatedAt, expiresAt, createdAt: activatedAt,
  generalDataAmount: amount, generalDataUnit: unit,
});

test("groups repeated current allocations with one active and an ordered queue", () => {
  const stacks = buildSubscriptionStacks([
    sub(3, "payg", "active", "2026-09-03T00:00:00Z", "2026-10-03T00:00:00Z"),
    sub(1, "payg", "active", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    sub(2, "payg", "active", "2026-09-02T00:00:00Z", "2026-10-02T00:00:00Z"),
  ], now);
  assert.equal(stacks.length, 1);
  assert.equal(stacks[0].activeCount, 1);
  assert.equal(stacks[0].queuedCount, 2);
  assert.deepEqual(stacks[0].current.map((x) => [x.id, x.displayState, x.queuePosition]), [
    [1, "active", 0], [2, "queued", 1], [3, "queued", 2],
  ]);
  assert.equal(formatDataTotal(stacks[0].totalDataMb), "3 GB");
});

test("normalizes mixed data units and keeps current stacks before history-only stacks", () => {
  const stacks = buildSubscriptionStacks([
    sub(4, "old", "cancelled", "2026-08-04T00:00:00Z", "2026-09-03T00:00:00Z"),
    sub(1, "payg", "active", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z", 1, "GB"),
    sub(2, "payg", "active", "2026-09-02T00:00:00Z", "2026-10-02T00:00:00Z", 512, "MB"),
  ], now);
  assert.deepEqual(stacks.map((x) => x.planId), ["payg", "old"]);
  assert.equal(formatDataTotal(stacks[0].totalDataMb), "1.5 GB");
});

test("moves cancelled and date-expired allocations to newest-first history", () => {
  const stack = buildSubscriptionStacks([
    sub(1, "payg", "active", "2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z"),
    sub(2, "payg", "cancelled", "2026-08-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    sub(3, "payg", "active", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
  ], now)[0];
  assert.deepEqual(stack.current.map((x) => x.id), [3]);
  assert.deepEqual(stack.history.map((x) => x.id), [2, 1]);
});

test("treats explicit expired and terminated states as history even without elapsed dates", () => {
  const stacks = buildSubscriptionStacks([
    sub(1, "expired-plan", "expired", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    { ...sub(2, "terminated-plan", "terminated", "2026-09-02T00:00:00Z", "2026-10-02T00:00:00Z"), expiresAt: null },
  ], now);
  assert.equal(stacks.every((stack) => stack.current.length === 0), true);
  assert.deepEqual(stacks.map((stack) => stack.history[0].status).sort(), ["expired", "terminated"]);
});

test("selects a real active allocation ahead of earlier non-active lifecycle rows", () => {
  const stack = buildSubscriptionStacks([
    sub(1, "payg", "created", "2026-08-30T00:00:00Z", "2026-10-01T00:00:00Z"),
    sub(2, "payg", "suspended", "2026-08-31T00:00:00Z", "2026-10-01T00:00:00Z"),
    sub(3, "payg", "grace_period", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    sub(4, "payg", "active", "2026-09-02T00:00:00Z", "2026-10-02T00:00:00Z"),
  ], now)[0];
  assert.equal(stack.activeCount, 1);
  assert.equal(stack.queuedCount, 3);
  assert.deepEqual(stack.current.map((entry) => [entry.id, entry.displayState, entry.status]), [
    [4, "active", "active"],
    [1, "queued", "created"],
    [2, "queued", "suspended"],
    [3, "queued", "grace_period"],
  ]);
});

test("reports zero active when a current stack only has non-active lifecycle rows", () => {
  const stack = buildSubscriptionStacks([
    sub(1, "payg", "pending_activation", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
  ], now)[0];
  assert.equal(stack.activeCount, 0);
  assert.equal(stack.queuedCount, 1);
  assert.equal(stack.current[0].displayState, "queued");
});

test("plan page exposes expandable stacks, collapsed history, and mobile-first rows", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile("client/src/pages/me-plans.tsx", "utf8"));
  assert.match(source, /data-testid={`stack-details-\$\{stack\.planId\}`}/);
  assert.match(source, /data-testid="subscription-history"/);
  assert.match(source, /flex flex-col sm:flex-row/);
  assert.match(source, /badge-queued/);
  assert.match(source, /text-stack-usage-/);
  assert.match(source, /summaryQuery\.data\?\.totalRecords/);
});