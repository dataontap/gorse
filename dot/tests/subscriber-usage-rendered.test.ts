import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Element } from "@xmldom/xmldom";
import type {
  UsageHistorySummary,
  UsageRefresh,
  UsageRemaining,
} from "../client/src/lib/usage-display";
import {
  byTestId,
  createUsageRenderer,
  text,
  type QueryResponse,
  type RenderedPage,
} from "./helpers/render-subscriber-usage";

const currentId = 44;
const subscriptions = [
  { id: 11, serviceType: "broadband", status: "active", hasCurrentOxioLine: true },
  { id: 22, serviceType: "wireless", status: "created", hasCurrentOxioLine: true },
  { id: 33, serviceType: "wireless", status: "active", planName: "Old plan" },
  { id: currentId, serviceType: "wireless", status: "active", hasCurrentOxioLine: true, planName: "Current line plan" },
];
const usageKey = ["/api/v1/me/usage", currentId, "remaining"];
const historyKey = ["/api/v1/me/usage", currentId];
const observedAt = "2026-09-05T12:00:00.000Z";

function refresh(overrides: Partial<UsageRefresh> = {}): UsageRefresh {
  return {
    status: "refreshed",
    lastUpdatedAt: observedAt,
    stale: false,
    refreshFailed: false,
    hasSavedUsage: false,
    ...overrides,
  };
}

const neverSynced = refresh({
  status: "failed", lastUpdatedAt: null, stale: true, refreshFailed: true,
});
const staleEmpty = refresh({ status: "failed", stale: true, refreshFailed: true });
const staleSaved = refresh({ ...staleEmpty, hasSavedUsage: true });

function remaining(state: UsageRefresh, used = [0, 0, 0]): UsageRemaining {
  const allowance = (value: number, limit: number, unit: string) => ({
    used: value, limit, remaining: limit - value, unit, unlimited: false,
  });
  return {
    data: allowance(used[0], 10, "GB"),
    voice: allowance(used[1], 100, "min"),
    sms: allowance(used[2], 50, "SMS"),
    refresh: state,
  };
}

function remainingWithMissingVoiceSms(state: UsageRefresh): UsageRemaining {
  const result = remaining(state);
  return {
    ...result,
    data: { ...result.data, observed: true, available: true },
    voice: { ...result.voice, observed: false, available: true },
    sms: { ...result.sms, observed: false, available: true },
  };
}

function remainingWithZeroLocalAllowances(state: UsageRefresh): UsageRemaining {
  const result = remaining(state);
  return {
    ...result,
    data: {
      used: 0, limit: 0, remaining: 0, unit: "GB", unlimited: false,
      observed: true, available: true,
    },
    voice: {
      used: 0, limit: 0, remaining: 0, unit: "min", unlimited: false,
      observed: false, available: true,
    },
    sms: {
      used: 0, limit: 0, remaining: 0, unit: "SMS", unlimited: false,
      observed: true, available: false,
    },
  };
}

function history(state: UsageRefresh, saved = false): UsageHistorySummary {
  return {
    dataUsed: saved ? 2.5 : 0, voiceUsed: saved ? 12 : 0,
    smsUsed: saved ? 3 : 0, totalRecords: saved ? 4 : 0, refresh: state,
  };
}

function dataOnlyHistory(state: UsageRefresh): UsageHistorySummary {
  return {
    dataUsed: 2.5,
    voiceUsed: 0,
    smsUsed: 0,
    totalRecords: 1,
    dataObserved: true,
    voiceObserved: false,
    smsObserved: false,
    dataAvailable: true,
    voiceAvailable: true,
    smsAvailable: true,
    refresh: state,
  };
}

function emptyDataObservationHistory(state: UsageRefresh): UsageHistorySummary {
  return {
    dataUsed: 0,
    voiceUsed: 0,
    smsUsed: 0,
    totalRecords: 0,
    dataObserved: true,
    voiceObserved: false,
    smsObserved: false,
    dataAvailable: true,
    voiceAvailable: false,
    smsAvailable: false,
    refresh: state,
  };
}

function required(root: RenderedPage | Element, id: string): Element {
  const element = byTestId(root, id);
  assert.ok(element, `Expected rendered ${id}`);
  return element;
}

function noRecords(card: Element) {
  for (const id of ["text-total-data", "text-total-voice", "text-total-sms"]) {
    assert.equal(byTestId(card, id), undefined, `Must not render ${id}`);
  }
}

function savedRecords(card: Element) {
  assert.equal(text(required(card, "text-total-data")), "2.50");
  assert.equal(text(required(card, "text-total-voice")), "12");
  assert.equal(text(required(card, "text-total-sms")), "3");
}

let renderer: Awaited<ReturnType<typeof createUsageRenderer>>;
before(async () => { renderer = await createUsageRenderer(); });
after(async () => { await renderer?.dispose(); });

function render(
  page: "Home" | "Usage",
  usage?: UsageRemaining,
  summary?: UsageHistorySummary,
  errors: { usage?: Error; history?: Error } = {},
  subs = subscriptions,
) {
  const responses: QueryResponse[] = [
    { queryKey: ["/api/v1/me/subscriptions"], data: subs },
    { queryKey: ["/api/v1/me/invoices"], data: [] },
    { queryKey: ["/api/me/line"], data: { hasLine: true, line: {} } },
    { queryKey: ["/api/v1/me/broadband/subscriptions"], data: [] },
    { queryKey: ["/api/v1/me/oxio/history"], data: { data: { events: [] } } },
    { queryKey: ["/api/v1/me/oxio/port-in-status"], data: {} },
    { queryKey: ["/api/v1/me/preferences"], data: null },
    { queryKey: usageKey, data: usage, error: errors.usage },
    { queryKey: historyKey, data: summary, error: errors.history },
  ];
  return renderer.render(page, responses);
}

for (const page of ["Home", "Usage"] as const) {
  const cardId = page === "Home" ? "card-usage" : "card-current-cycle";
  const precision = page === "Home" ? 1 : 2;
  describe(`rendered ${page === "Home" ? "/me" : "/me/usage"} usage card`, () => {
    it("hides fallback zeros for a never-synced carrier failure without claiming saved usage", () => {
      const card = required(render(page, remaining(neverSynced)), cardId);
      assert.equal(text(required(card, "text-usage-unavailable")), "Carrier usage is unavailable. No saved usage.");
      assert.equal(byTestId(card, "usage-meters"), undefined);
      assert.equal(Array.from(card.getElementsByTagName("*")).some(
        (element) => element.getAttribute("role") === "progressbar",
      ), false);
      assert.doesNotMatch(text(card), /0\.0|Showing saved usage|Showing previously loaded|Updated|No usage data/);
      assert.equal(byTestId(card, "text-usage-freshness"), undefined);
      assert.equal(byTestId(card, "text-usage-query-error"), undefined);
    });

    it("shows genuine zero meters after a successful empty carrier response", () => {
      const card = required(render(page, remaining(refresh())), cardId);
      const meters = required(card, "usage-meters");
      for (const limit of ["10 GB", "100 min", "50 SMS"]) {
        assert.ok(text(meters).includes(`${(0).toFixed(precision)} / ${limit}`));
      }
      assert.equal(Array.from(meters.getElementsByTagName("*")).filter(
        (element) => element.getAttribute("role") === "progressbar",
      ).length, 3);
      assert.match(text(required(card, "text-usage-freshness")), /^Updated /);
      assert.equal(byTestId(card, "text-usage-unavailable"), undefined);
      assert.equal(byTestId(card, "text-usage-query-error"), undefined);
      assert.doesNotMatch(text(card), /stale|No saved usage|Showing saved usage/);
    });

    it("does not present absent positive-allowance metrics as confirmed zero", () => {
      const card = required(render(page, remainingWithMissingVoiceSms(refresh())), cardId);
      const meters = text(required(card, "usage-meters"));
      assert.ok(meters.includes(`${(0).toFixed(precision)} / 10 GB`));
      assert.ok(meters.includes("Not available"));
      assert.doesNotMatch(meters, /0\.0+ \/ 100 min|0\.0+ \/ 50 SMS/);
    });

    it("does not turn missing or unsupported metrics into usage when local allowances are zero", () => {
      const card = required(render(page, remainingWithZeroLocalAllowances(refresh())), cardId);
      const meters = text(required(card, "usage-meters"));
      assert.ok(meters.includes(`${(0).toFixed(precision)} / 0 GB`));
      assert.equal(meters.match(/Not available/g)?.length, 2);
      assert.doesNotMatch(meters, /0\.0+ \/ 0 min|0\.0+ \/ 0 SMS/);
      assert.equal(Array.from(card.getElementsByTagName("*")).filter(
        (element) => element.getAttribute("role") === "progressbar",
      ).length, 1);
    });

    it("retains all saved meter values with a stale warning when the carrier refresh fails", () => {
      const card = required(render(page, remaining(staleSaved, [2.5, 12, 3])), cardId);
      const meters = text(required(card, "usage-meters"));
      for (const [value, limit] of [[2.5, "10 GB"], [12, "100 min"], [3, "50 SMS"]] as const) {
        assert.ok(meters.includes(`${value.toFixed(precision)} / ${limit}`));
      }
      assert.equal(text(required(card, "text-usage-freshness")), "Usage is stale. Showing saved usage.");
      assert.equal(byTestId(card, "text-usage-unavailable"), undefined);
      assert.equal(byTestId(card, "text-usage-query-error"), undefined);
    });

    it("retains observed zeros with a stale-empty warning, not a saved-row claim", () => {
      const card = required(render(page, remaining(staleEmpty)), cardId);
      assert.ok(text(required(card, "usage-meters")).includes(`${(0).toFixed(precision)} / 10 GB`));
      assert.equal(text(required(card, "text-usage-freshness")), "Usage is stale. The last successful check recorded no usage.");
      assert.doesNotMatch(text(card), /Showing saved usage|No saved usage/);
    });

    it("renders an application request failure separately when no prior data exists", () => {
      const card = required(render(page, undefined, undefined, { usage: new Error("503 Service Unavailable") }), cardId);
      const notice = required(card, "text-usage-query-error");
      assert.equal(text(notice), "Unable to load usage.");
      assert.equal(notice.getAttribute("role"), "alert");
      assert.equal(byTestId(card, "usage-meters"), undefined);
      assert.equal(byTestId(card, "text-usage-unavailable"), undefined);
      assert.equal(byTestId(card, "text-usage-freshness"), undefined);
      assert.doesNotMatch(text(card), /Carrier|saved usage|No usage data|0\.0/);
    });

    it("keeps prior data and the application error visible together", () => {
      const card = required(render(page, remaining(refresh({ hasSavedUsage: true }), [2.5, 12, 3]), undefined, {
        usage: new Error("500 Internal Server Error"),
      }), cardId);
      assert.equal(text(required(card, "text-usage-query-error")), "Unable to load usage. Showing previously loaded data.");
      assert.ok(text(required(card, "usage-meters")).includes(`${(2.5).toFixed(precision)} / 10 GB`));
      assert.equal(byTestId(card, "text-usage-unavailable"), undefined);
      assert.doesNotMatch(text(card), /Carrier usage is unavailable|Usage is stale/);
    });

    it("queries the active current wireless line rather than the first or older active subscription", () => {
      const result = render(page, remaining(refresh()), history(refresh()));
      assert.deepEqual(
        result.queryCalls.filter(({ queryKey }) => queryKey[0] === "/api/v1/me/usage"),
        [
          { queryKey: usageKey, enabled: true },
          ...(page === "Usage" ? [{ queryKey: historyKey, enabled: true }] : []),
        ],
      );
      required(result, "usage-meters");
      if (page === "Usage") assert.match(text(required(result, cardId)), /Current line plan/);
    });

    it("disables usage queries and omits usage cards with no wireless subscription", () => {
      const result = render(page, undefined, undefined, {}, [subscriptions[0]]);
      assert.equal(byTestId(result, cardId), undefined);
      assert.deepEqual(
        result.queryCalls.filter(({ queryKey }) => queryKey[0] === "/api/v1/me/usage"),
        [
          { queryKey: ["/api/v1/me/usage", undefined, "remaining"], enabled: false },
          ...(page === "Usage" ? [{ queryKey: ["/api/v1/me/usage", undefined], enabled: false }] : []),
        ],
      );
    });
  });
}

describe("rendered /me/usage history card", () => {
  it("shows unavailable, not successful-empty history, after a never-synced carrier failure", () => {
    const card = required(render("Usage", remaining(neverSynced), history(neverSynced)), "card-cycle-history");
    assert.equal(text(required(card, "text-history-unavailable")), "Carrier unavailable. No saved usage.");
    noRecords(card);
    assert.doesNotMatch(text(card), /No usage history yet|Showing saved usage|0\.00/);
    assert.equal(byTestId(card, "text-history-query-error"), undefined);
  });

  it("shows successful empty history without a failure or stale warning", () => {
    const card = required(render("Usage", remaining(refresh()), history(refresh())), "card-cycle-history");
    assert.match(text(card), /No usage history yet/);
    noRecords(card);
    for (const id of ["text-history-unavailable", "text-history-freshness", "text-history-query-error"]) {
      assert.equal(byTestId(card, id), undefined);
    }
  });

  it("keeps an empty data observation out of history and leaves voice/SMS unavailable", () => {
    const card = required(
      render("Usage", remainingWithMissingVoiceSms(refresh()), emptyDataObservationHistory(refresh())),
      "card-cycle-history",
    );
    assert.match(text(card), /No usage history yet/);
    noRecords(card);
    const current = required(render("Usage", remainingWithMissingVoiceSms(refresh()), emptyDataObservationHistory(refresh())), "card-current-cycle");
    const meters = text(required(current, "usage-meters"));
    assert.ok(meters.includes("0.00 / 10 GB"));
    assert.equal(meters.match(/Not available/g)?.length, 2);
  });

  it("retains saved history totals and their stale warning", () => {
    const card = required(render("Usage", remaining(staleSaved), history(staleSaved, true)), "card-cycle-history");
    savedRecords(card);
    assert.equal(text(required(card, "text-history-freshness")), "Usage is stale. Showing saved usage.");
    assert.doesNotMatch(text(card), /No usage history yet|No saved usage/);
    assert.equal(byTestId(card, "text-history-query-error"), undefined);
  });

  it("does not fabricate historical voice or SMS totals when only data was observed", () => {
    const card = required(render("Usage", remainingWithMissingVoiceSms(refresh()), dataOnlyHistory(refresh())), "card-cycle-history");
    assert.equal(text(required(card, "text-total-data")), "2.50");
    assert.equal(text(required(card, "text-total-voice")), "Not available");
    assert.equal(text(required(card, "text-total-sms")), "Not available");
  });

  it("does not render an unsupported observed history metric as zero", () => {
    const unsupportedVoice = {
      ...dataOnlyHistory(refresh()),
      voiceObserved: true,
      voiceAvailable: false,
    };
    const card = required(
      render("Usage", remainingWithMissingVoiceSms(refresh()), unsupportedVoice),
      "card-cycle-history",
    );
    assert.equal(text(required(card, "text-total-voice")), "Not available");
  });

  it("warns when empty history was observed successfully but is now stale", () => {
    const card = required(render("Usage", remaining(staleEmpty), history(staleEmpty)), "card-cycle-history");
    assert.match(text(card), /No usage history yet/);
    assert.equal(text(required(card, "text-history-freshness")), "Usage is stale. The last successful check recorded no usage.");
    noRecords(card);
    assert.doesNotMatch(text(card), /Showing saved usage|No saved usage/);
    assert.equal(byTestId(card, "text-history-unavailable"), undefined);
  });

  it("shows an independent history request error without mislabelling the current cycle", () => {
    const result = render("Usage", remaining(refresh()), undefined, { history: new Error("503 Service Unavailable") });
    const card = required(result, "card-cycle-history");
    const notice = required(card, "text-history-query-error");
    assert.equal(text(notice), "Unable to load usage history.");
    assert.equal(notice.getAttribute("role"), "alert");
    noRecords(card);
    assert.doesNotMatch(text(card), /Carrier unavailable|No usage history yet|saved usage/);
    const current = required(result, "card-current-cycle");
    required(current, "usage-meters");
    assert.equal(byTestId(current, "text-usage-query-error"), undefined);
  });

  it("retains prior history totals alongside an application request error", () => {
    const card = required(render("Usage", remaining(refresh()), history(staleSaved, true), {
      history: new Error("500 Internal Server Error"),
    }), "card-cycle-history");
    savedRecords(card);
    assert.equal(text(required(card, "text-history-query-error")), "Unable to load usage history. Showing previously loaded data.");
    assert.equal(text(required(card, "text-history-freshness")), "Usage is stale. Showing saved usage.");
    assert.doesNotMatch(text(card), /Carrier unavailable|No usage history yet/);
  });

  it("retains the stale successful-empty warning alongside a history request error", () => {
    const card = required(render("Usage", remaining(refresh()), history(staleEmpty), {
      history: new Error("503 Service Unavailable"),
    }), "card-cycle-history");
    noRecords(card);
    assert.equal(text(required(card, "text-history-query-error")), "Unable to load usage history. Showing previously loaded data.");
    assert.equal(text(required(card, "text-history-freshness")), "Usage is stale. The last successful check recorded no usage.");
    assert.doesNotMatch(text(card), /Carrier unavailable|Showing saved usage/);
  });
});