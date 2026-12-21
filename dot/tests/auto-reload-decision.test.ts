import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideEpisode, fixtureModeEnabled, limitReason, periodStart, priceMinor } from "../server/auto-reload-decision";

const now = new Date("2026-06-15T12:00:00Z");
const policy = { enabled: true, thresholdPercent: 20 as const };
const armed = { generation: 1, armed: true, allocationKey: null, lastSequence: 0 };
const low = { sequence: 1, allocationKey: "stack-1", remainingPercent: 20, usable: true, observedAt: now };
describe("auto reload controlled contract (not OXIO verification)", () => {
  it("uses inclusive remaining threshold and refuses stale, unknown and ineligible observations", () => {
    assert.equal(decideEpisode(policy, armed, low, false, now), "purchase");
    assert.equal(decideEpisode(policy, armed, { ...low, remainingPercent: 20.1 }, false, now), "above_threshold");
    assert.equal(decideEpisode(policy, armed, { ...low, usable: false }, false, now), "ineligible_balance");
    assert.equal(decideEpisode(policy, armed, { ...low, remainingPercent: NaN }, false, now), "ineligible_balance");
    assert.equal(decideEpisode(policy, armed, { ...low, observedAt: new Date(now.getTime() - 61000) }, false, now), "stale");
    assert.equal(decideEpisode(policy, armed, { ...low, observedAt: new Date(now.getTime() + 6000) }, false, now), "stale");
  });
  it("rearms only with a newer allocation AND recovery, never low BASE or cooldown", () => {
    const spent = { ...armed, armed: false, allocationKey: "stack-1", lastSequence: 1 };
    assert.equal(decideEpisode(policy, spent, low, false, now), "replay");
    assert.equal(decideEpisode(policy, spent, { ...low, sequence: 2 }, false, now), "already_consumed");
    assert.equal(decideEpisode(policy, spent, { ...low, sequence: 2, allocationKey: "stack-2" }, false, now), "already_consumed");
    assert.equal(decideEpisode(policy, spent, { ...low, sequence: 2, remainingPercent: 90 }, false, now), "above_threshold");
    assert.equal(decideEpisode(policy, spent, { ...low, sequence: 2, allocationKey: "stack-2", remainingPercent: 90 }, false, now), "rearm");
    assert.equal(decideEpisode(policy, spent, { ...low, sequence: 2, allocationKey: "stack-2", remainingPercent: 90 }, true, now), "unresolved");
  });
  it("disable and threshold edits cannot reset a consumed episode", () => {
    assert.equal(decideEpisode({ ...policy, enabled: false }, armed, low, false, now), "paused");
    assert.equal(decideEpisode({ ...policy, thresholdPercent: 30 }, { ...armed, armed: false }, low, false, now), "already_consumed");
  });
  it("no user cap is the default and count/spend reservations are inclusive", () => {
    assert.equal(limitReason({ maxReloads: null, maxSpendMinor: null }, { count: 100, spend: 100000, currencies: ["USD"] }, 999, "USD"), null);
    assert.equal(limitReason({ maxReloads: 1, maxSpendMinor: null }, { count: 1, spend: 100, currencies: ["USD"] }, 100, "USD"), "Reload count limit reached");
    assert.equal(limitReason({ maxReloads: null, maxSpendMinor: 200 }, { count: 1, spend: 100, currencies: ["USD"] }, 100, "USD"), null);
    assert.equal(limitReason({ maxReloads: null, maxSpendMinor: 200 }, { count: 1, spend: 101, currencies: ["USD"] }, 100, "USD"), "Spending limit reached");
    assert.equal(limitReason({ maxReloads: null, maxSpendMinor: 200 }, { count: 1, spend: 100, currencies: ["EUR"] }, 100, "USD"), "Currency changed; spending limit needs review");
    assert.equal(periodStart("month", now).toISOString(), "2026-06-01T00:00:00.000Z");
    assert.equal(periodStart("day", now).toISOString(), "2026-06-15T00:00:00.000Z");
  });
  it("keeps integer price snapshots and requires explicit nonproduction simulation", () => {
    assert.equal(priceMinor("2.99"), 299);
    assert.equal(priceMinor("2.999"), null);
    assert.equal(priceMinor("-1"), null);
    const old = { flag: process.env.AUTO_RELOAD_FIXTURES, node: process.env.NODE_ENV };
    try {
      delete process.env.AUTO_RELOAD_FIXTURES;
      assert.equal(fixtureModeEnabled(), false);
      process.env.AUTO_RELOAD_FIXTURES = "true"; process.env.NODE_ENV = "production";
      assert.equal(fixtureModeEnabled(), false);
      process.env.NODE_ENV = "test";
      assert.equal(fixtureModeEnabled(), true);
    } finally {
      if (old.flag === undefined) delete process.env.AUTO_RELOAD_FIXTURES; else process.env.AUTO_RELOAD_FIXTURES = old.flag;
      if (old.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old.node;
    }
  });
});