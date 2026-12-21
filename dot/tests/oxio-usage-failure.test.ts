import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import { getLineUsagePage, OxioError } from "../server/oxio-client";
import {
  collectOxioUsagePages,
  syncOxioUsageForSubscriber,
  usageRefreshFromCheckpoint,
} from "../server/oxio-usage-sync";

// All transport and database calls are replaced below. No customer identifiers,
// database writes, or real carrier requests are needed for these regressions.
describe("serialized OXIO usage requests", { concurrency: false }, () => {
  it("serializes the current initial query without inventing a request correction", async () => {
    const calls: URL[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL) => {
      calls.push(new URL(url));
      return new Response('{"usage":[]}', { status: 200 });
    });
    try {
      await assert.rejects(
        collectOxioUsagePages("fixture-line", null, getLineUsagePage),
        (error: unknown) => {
          assert.ok(error instanceof OxioError);
          assert.equal(error.status, 502);
          assert.equal(error.body, null);
          assert.match(error.message, /usage response contract is unverified/);
          return true;
        },
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].pathname, "/v2/lines/fixture-line/usage");
      assert.equal(calls[0].search, "?unit=DAY");
    } finally { fetchMock.mock.restore(); }
  });

  it("serializes a two-day incremental overlap before the unverified-contract gate", async () => {
    const calls: URL[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL) => {
      calls.push(new URL(url));
      return new Response('{"usage":[]}', {
        status: 200,
        headers: calls.length === 1
          ? { "x-next": "/v2/lines/fixture-line/usage?unit=DAY&pageToken=opaque" }
          : {},
      });
    });
    try {
      await assert.rejects(
        collectOxioUsagePages("fixture-line", new Date("2026-09-09T00:00:00Z"), getLineUsagePage),
        /usage response contract is unverified/,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].search, "?unit=DAY&startTime=2026-09-07T00%3A00%3A00.000Z");
      assert.ok(!calls[0].searchParams.has("maxCount"));
    } finally { fetchMock.mock.restore(); }
  });

  it("preserves HTTP 500 and provider code 18302 rather than returning an empty page", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () =>
      new Response('{"code":18302,"error":"Server error"}', { status: 500 }));
    const logMock = mock.method(console, "error", () => {});
    try {
      await assert.rejects(getLineUsagePage({ lineId: "fixture-line", unit: "DAY" }), (error: unknown) => {
        assert.ok(error instanceof OxioError);
        assert.equal(error.status, 500);
        assert.deepEqual(error.body, { code: 18302, error: "Server error" });
        return true;
      });
    } finally { fetchMock.mock.restore(); logMock.mock.restore(); }
  });

  it("preserves HTTP 401 rather than replacing a carrier error with the gate", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () =>
      new Response('{"code":401,"error":"Unauthorized"}', { status: 401 }));
    const logMock = mock.method(console, "error", () => {});
    try {
      await assert.rejects(getLineUsagePage({ lineId: "fixture-line", unit: "DAY" }), (error: unknown) => {
        assert.ok(error instanceof OxioError);
        assert.equal(error.status, 401);
        assert.deepEqual(error.body, { code: 401, error: "Unauthorized" });
        return true;
      });
    } finally { fetchMock.mock.restore(); logMock.mock.restore(); }
  });

  it("does not follow a next-page URL into another environment", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      throw new Error("Cross-origin request must not happen");
    });
    try {
      await assert.rejects(getLineUsagePage({
        lineId: "fixture-line", unit: "DAY", next: "https://other-carrier.invalid/usage",
      }), /invalid usage pagination URL/);
      assert.equal(fetchMock.mock.callCount(), 0);
    } finally { fetchMock.mock.restore(); }
  });

  it("does not treat predictions or missing metrics as a zero first day", async () => {
    await assert.rejects(
      collectOxioUsagePages("fixture-line", null, async () => ({
        records: [],
        next: null,
        latestPeriodStart: null,
        observation: "missing-metrics",
      })),
      /not actual consumption/,
    );
  });
});

describe("usage checkpoint and failure semantics", { concurrency: false }, () => {
  const observedAt = "2026-09-10T10:00:00.000Z";

  it("never labels a missing checkpoint as fresh", () => {
    assert.deepEqual(usageRefreshFromCheckpoint("cached"), {
      status: "cached", lastUpdatedAt: null, stale: true, refreshFailed: false,
    });
  });

  it("retains the last success and marks failed or old cache reads stale", () => {
    const failed = usageRefreshFromCheckpoint("cached", {
      last_success_at: observedAt, direct_success_at: observedAt, last_error: "Server error",
    }, Date.parse(observedAt));
    assert.equal(failed.refreshFailed, true);
    assert.equal(failed.stale, true);
    assert.equal(failed.lastUpdatedAt, observedAt);
    assert.equal(usageRefreshFromCheckpoint("cached", {
      last_success_at: observedAt, direct_success_at: observedAt, last_error: null,
    }, Date.parse(observedAt) + 16 * 60_000).stale, true);
    assert.equal(usageRefreshFromCheckpoint("cached", {
      last_success_at: observedAt, direct_success_at: observedAt, last_error: null,
    }, Date.parse(observedAt)).stale, false);
    const ambiguous = usageRefreshFromCheckpoint("cached", {
      last_success_at: observedAt, direct_success_at: null, last_error: null,
    }, Date.parse(observedAt));
    assert.equal(ambiguous.lastUpdatedAt, null);
    assert.equal(ambiguous.stale, true);
  });

  for (const lastSuccess of [null, observedAt]) {
    it(`keeps ${lastSuccess ? "cached" : "never-synced"} records and cursor untouched on 500/18302`, async () => {
      const statements: string[] = [];
      const parameterSets: unknown[][] = [];
      const client = {
        query: async (text: string, values?: unknown[]) => {
          statements.push(text);
          parameterSets.push(values ?? []);
          if (text.includes("pg_try_advisory_lock")) return { rows: [{ claimed: true }] };
          if (text.includes("SELECT l.line_id")) return { rows: [{
            line_id: "fixture-line", cursor_time: lastSuccess, last_success_at: lastSuccess,
          }] };
          if (text.includes("SELECT last_success_at")) return {
            rows: [{ last_success_at: lastSuccess, direct_success_at: lastSuccess, last_error: "Server error" }],
          };
          return { rows: [] };
        },
        release: mock.fn(),
      };
      const poolMock = mock.method(sessionPool, "connect", async () => client as any);
      try {
        const result = await syncOxioUsageForSubscriber("fixture-user", lastSuccess ? 991 : 992, {
          force: true,
          dependencies: { fetchPage: async () => {
            throw new OxioError("Server error", 500, { code: 18302, error: "Server error" });
          } },
        });
        assert.equal(result.status, "failed");
        assert.equal(result.refreshFailed, true);
        assert.equal(result.stale, true);
        assert.equal(result.lastUpdatedAt, lastSuccess);
        assert.ok(statements.some((text) => text.includes("last_error=$1")));
        const statusQuery = statements.findIndex((text) => text.includes("SELECT last_success_at"));
        assert.ok(statusQuery >= 0);
        assert.equal(parameterSets[statusQuery]?.[4], "fixture-line");
        assert.doesNotMatch(statements[statusQuery], /SELECT l\.line_id/);
        assert.ok(!statements.some((text) => /INSERT INTO usage_records|DELETE|SET cursor_time|last_success_at=/.test(text)));
        assert.ok(statements.some((text) => text.includes("pg_advisory_unlock")));
        assert.equal(client.release.mock.callCount(), 1);
      } finally { poolMock.mock.restore(); }
    });
  }

  it("propagates application database errors rather than labelling them provider errors", async () => {
    const client = {
      query: async () => { throw new Error("fixture database failure"); },
      release: mock.fn(),
    };
    const poolMock = mock.method(sessionPool, "connect", async () => client as any);
    try {
      await assert.rejects(syncOxioUsageForSubscriber("fixture-user", 993, { force: true }),
        /fixture database failure/);
      assert.equal(client.release.mock.callCount(), 1);
    } finally { poolMock.mock.restore(); }
  });
});