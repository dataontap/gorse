import { it } from "node:test";
import assert from "node:assert/strict";
import { collectOxioUsagePages } from "../server/oxio-usage-sync";
import type { OxioUsageRecord } from "../server/oxio-client";

const record: OxioUsageRecord = {
  eventKey: "synthetic-daily-key", recordType: "data", amount: 1, unit: "MB",
  periodStart: "2026-09-01T00:00:00.000Z", periodEnd: "2026-09-02T00:00:00.000Z",
  description: null, raw: {},
};

it("deduplicates identical daily observations across pages", async () => {
  let calls = 0;
  const result = await collectOxioUsagePages("synthetic-line", null, async () => ({
    records: [record], next: ++calls === 1 ? "/next" : null,
    latestPeriodStart: record.periodStart, observation: "actual",
  }));
  assert.equal(result.records.length, 1);
});

it("rejects conflicting same-key records rather than summing base/booster ambiguity", async () => {
  await assert.rejects(collectOxioUsagePages("synthetic-line", null, async () => ({
    records: [record, { ...record, amount: 2 }], next: null,
    latestPeriodStart: record.periodStart, observation: "actual",
  })), /conflicting duplicate/);
});

it("stops repeated pagination before exhausting the request budget", async () => {
  let calls = 0;
  await assert.rejects(collectOxioUsagePages("synthetic-line", null, async () => {
    calls++;
    return { records: [], next: "/same", latestPeriodStart: null, observation: "empty" };
  }), /pagination cycle/);
  assert.equal(calls, 2);
});

it("retains the hard page bound for non-repeating cursors", async () => {
  let calls = 0;
  await assert.rejects(collectOxioUsagePages("synthetic-line", null, async () => ({
    records: [], next: `/next-${++calls}`, latestPeriodStart: null, observation: "empty",
  })), /pagination limit/);
  assert.equal(calls, 100);
});