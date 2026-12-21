import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getUsageDisplayState,
  getUsageHistoryDisplayState,
  isUsageMetricAvailable,
  isUsageMetricObserved,
  isUsageSummaryMetricAvailable,
  isUsageSummaryMetricObserved,
  selectPrimaryWirelessSubscription,
  usageQueryErrorMessage,
  type UsageRefresh,
} from "../client/src/lib/usage-display";

function refresh(overrides: Partial<UsageRefresh> = {}): UsageRefresh {
  return {
    status: "refreshed",
    lastUpdatedAt: null,
    stale: false,
    refreshFailed: false,
    hasSavedUsage: false,
    ...overrides,
  };
}

describe("subscriber usage display decisions", () => {
  it("hides fallback zero meters after an initial carrier failure with no saved rows", () => {
    assert.deepEqual(getUsageDisplayState(refresh({
      status: "failed",
      stale: true,
      refreshFailed: true,
    })), {
      mode: "unavailable",
      showMeters: false,
      hasSavedUsage: false,
      hasSuccessfulProviderObservation: false,
    });
  });

  it("shows zero meters after a successful empty provider observation", () => {
    const state = getUsageDisplayState(refresh({
      lastUpdatedAt: "2026-09-05T12:00:00.000Z",
    }));
    assert.equal(state.mode, "fresh");
    assert.equal(state.showMeters, true);
    assert.equal(state.hasSuccessfulProviderObservation, true);
  });

  it("keeps explicit missing metrics unavailable even after a successful observation", () => {
    assert.equal(isUsageMetricObserved({ observed: true }), true);
    assert.equal(isUsageMetricObserved({ observed: false }), false);
    assert.equal(isUsageMetricObserved({}), true);
    const summary = {
      dataUsed: 0,
      voiceUsed: 0,
      smsUsed: 0,
      totalRecords: 0,
      refresh: refresh(),
      voiceObserved: false,
    };
    assert.equal(isUsageSummaryMetricObserved(summary, "voice"), false);
    assert.equal(isUsageSummaryMetricObserved({ ...summary, voiceObserved: true }, "voice"), true);
  });

  it("keeps provider availability separate from local zero allowances", () => {
    assert.equal(isUsageMetricAvailable({ observed: false, available: true }), false);
    assert.equal(isUsageMetricAvailable({ observed: true, available: false }), false);
    assert.equal(isUsageMetricAvailable({ observed: true, available: true }), true);
    assert.equal(isUsageMetricAvailable({}), true);

    const summary = {
      dataUsed: 0,
      voiceUsed: 0,
      smsUsed: 0,
      totalRecords: 1,
      refresh: refresh({ hasSavedUsage: true }),
      voiceObserved: true,
      voiceAvailable: false,
    };
    assert.equal(isUsageSummaryMetricObserved(summary, "voice"), true);
    assert.equal(isUsageSummaryMetricAvailable(summary, "voice"), false);
  });

  it("retains saved meters and marks them stale after a failed refresh", () => {
    const state = getUsageDisplayState(refresh({
      status: "failed",
      stale: true,
      refreshFailed: true,
      hasSavedUsage: true,
    }));
    assert.equal(state.mode, "stale");
    assert.equal(state.showMeters, true);
    assert.equal(state.hasSavedUsage, true);
  });

  it("keeps application query failures distinct with or without prior data", () => {
    assert.equal(usageQueryErrorMessage("usage", false), "Unable to load usage.");
    assert.equal(
      usageQueryErrorMessage("usage", true),
      "Unable to load usage. Showing previously loaded data.",
    );
    assert.equal(usageQueryErrorMessage("history", false), "Unable to load usage history.");
  });

  it("distinguishes successful empty history, unavailable history, and query errors", () => {
    assert.deepEqual(
      getUsageHistoryDisplayState({
        dataUsed: 0,
        voiceUsed: 0,
        smsUsed: 0,
        totalRecords: 0,
        refresh: refresh({ lastUpdatedAt: "2026-09-05T12:00:00.000Z" }),
      }),
      { mode: "empty", showRecords: false },
    );
    assert.deepEqual(
      getUsageHistoryDisplayState({
        dataUsed: 0,
        voiceUsed: 0,
        smsUsed: 0,
        totalRecords: 0,
        refresh: refresh({ status: "unavailable", stale: true }),
      }),
      { mode: "unavailable", showRecords: false },
    );
    assert.deepEqual(
      getUsageHistoryDisplayState({
        dataUsed: 3,
        voiceUsed: 2,
        smsUsed: 1,
        totalRecords: 2,
        refresh: refresh({ hasSavedUsage: true, stale: true, refreshFailed: true }),
      }, true),
      { mode: "query-error", showRecords: true },
    );
  });

  it("keeps stale state after a successful empty history observation", () => {
    assert.deepEqual(
      getUsageHistoryDisplayState({
        dataUsed: 0,
        voiceUsed: 0,
        smsUsed: 0,
        totalRecords: 0,
        refresh: refresh({
          lastUpdatedAt: "2026-09-05T12:00:00.000Z",
          stale: true,
          refreshFailed: true,
        }),
      }),
      { mode: "stale-empty", showRecords: false },
    );
  });
});

describe("primary wireless subscription selection", () => {
  it("preserves line-attached active, active, then first wireless preference", () => {
    const broadband = { id: "broadband", serviceType: "broadband", status: "active" };
    const firstWireless = { id: "first", serviceType: "wireless", status: "created" };
    const activeWireless = { id: "active", serviceType: "wireless", status: "active" };
    const currentLine = {
      id: "current",
      serviceType: "wireless",
      status: "active",
      hasCurrentOxioLine: true,
    };

    assert.equal(
      selectPrimaryWirelessSubscription([broadband, firstWireless, activeWireless, currentLine])?.id,
      "current",
    );
    assert.equal(
      selectPrimaryWirelessSubscription([broadband, firstWireless, activeWireless])?.id,
      "active",
    );
    assert.equal(
      selectPrimaryWirelessSubscription([broadband, firstWireless])?.id,
      "first",
    );
  });

  it("treats omitted service type as wireless and never selects broadband", () => {
    const legacy = { id: "legacy", status: "created" };
    const broadband = { id: "broadband", serviceType: "broadband", status: "active" };
    assert.equal(selectPrimaryWirelessSubscription([broadband, legacy])?.id, "legacy");
    assert.equal(selectPrimaryWirelessSubscription([broadband])?.id, undefined);
  });
});