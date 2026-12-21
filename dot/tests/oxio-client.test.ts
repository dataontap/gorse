import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  assertOxioUsageContractVerified,
  getLineUsagePage,
  isOxioUsageContractVerified,
  normalizeOxioUsagePayload,
  OXIO_USAGE_CONTRACT_STATUS,
  OxioError,
} from "../server/oxio-client";

const savedEnv = {
  key: process.env.OXIO_KEY,
  token: process.env.OXIO_AUTH_TOKEN,
  base: process.env.OXIO_BASE_URL,
};

function configureFixtureClient(): void {
  process.env.OXIO_KEY = "fixture-key";
  process.env.OXIO_AUTH_TOKEN = "fixture-token";
  process.env.OXIO_BASE_URL = "https://usage-fixture.invalid";
}

function restoreFixtureClient(): void {
  if (savedEnv.key === undefined) delete process.env.OXIO_KEY;
  else process.env.OXIO_KEY = savedEnv.key;
  if (savedEnv.token === undefined) delete process.env.OXIO_AUTH_TOKEN;
  else process.env.OXIO_AUTH_TOKEN = savedEnv.token;
  if (savedEnv.base === undefined) delete process.env.OXIO_BASE_URL;
  else process.env.OXIO_BASE_URL = savedEnv.base;
}

function assertUnverifiedContract(error: unknown): boolean {
  assert.ok(error instanceof OxioError);
  assert.equal(error.status, 502);
  assert.equal(error.body, null);
  assert.match(error.message, /usage response contract is unverified/);
  return true;
}

describe("public OXIO line usage client", { concurrency: false }, () => {
  it("exports the unverified-contract release gate without an environment escape hatch", () => {
    assert.throws(assertOxioUsageContractVerified, assertUnverifiedContract);
  });

  it("serializes the bounded candidate query, then gates a successful unverified response", async () => {
    configureFixtureClient();
    const calls: URL[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL) => {
      calls.push(new URL(url));
      return new Response(JSON.stringify({ unit: "WEEK", usage: [] }), { status: 200 });
    });
    try {
      await assert.rejects(
        getLineUsagePage({
          lineId: "line/with spaces",
          unit: "WEEK",
          startTime: "2026-09-07T00:00:00Z",
          maxCount: 7,
          startWeekOn: "SUNDAY",
        }),
        assertUnverifiedContract,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].pathname, "/v2/lines/line%2Fwith%20spaces/usage");
      assert.equal(
        calls[0].search,
        "?unit=WEEK&startTime=2026-09-07T00%3A00%3A00.000Z&maxCount=7&startWeekOn=SUNDAY",
      );
      assert.equal(OXIO_USAGE_CONTRACT_STATUS, "unverified");
      assert.equal(isOxioUsageContractVerified(), false);
    } finally {
      fetchMock.mock.restore();
      restoreFixtureClient();
    }
  });

  it("supports DAY, WEEK, and MONTH while requiring the unit", async () => {
    configureFixtureClient();
    const requested: string[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL) => {
      requested.push(new URL(url).searchParams.get("unit") || "");
      return new Response(JSON.stringify({ unit: requested.at(-1), usage: [] }), { status: 200 });
    });
    try {
      for (const unit of ["DAY", "WEEK", "MONTH"] as const) {
        await assert.rejects(
          getLineUsagePage({ lineId: "line-1", unit }),
          assertUnverifiedContract,
        );
      }
      assert.deepEqual(requested, ["DAY", "WEEK", "MONTH"]);
      await assert.rejects(
        getLineUsagePage({ lineId: "line-1" } as never),
        (error: unknown) => error instanceof OxioError && error.status === 400,
      );
    } finally {
      fetchMock.mock.restore();
      restoreFixtureClient();
    }
  });

  it("rejects non-UTC bounds and invalid or inapplicable options before transport", async () => {
    configureFixtureClient();
    const fetchMock = mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ unit: "DAY", usage: [] }), { status: 200 }),
    );
    try {
      for (const params of [
        { lineId: "line-1", unit: "DAY" as const, startTime: "2026-09-07T00:00:00-04:00" },
        { lineId: "line-1", unit: "DAY" as const, maxCount: 0 },
        { lineId: "line-1", unit: "DAY" as const, maxCount: 1.5 },
        { lineId: "line-1", unit: "DAY" as const, startWeekOn: "MONDAY" as const },
      ]) {
        await assert.rejects(getLineUsagePage(params), (error: unknown) => error instanceof OxioError && error.status === 400);
      }
      assert.equal(fetchMock.mock.callCount(), 0);
    } finally {
      fetchMock.mock.restore();
      restoreFixtureClient();
    }
  });

  it("follows only a same-line provider next URL", async () => {
    configureFixtureClient();
    const calls: URL[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL) => {
      calls.push(new URL(url));
      return new Response(JSON.stringify({ unit: "DAY", usage: [] }), { status: 200 });
    });
    try {
      await assert.rejects(
        getLineUsagePage({
          lineId: "line-1",
          unit: "DAY",
          next: "/v2/lines/line-1/usage?unit=DAY&pageToken=opaque",
        }),
        assertUnverifiedContract,
      );
      assert.equal(calls[0].pathname, "/v2/lines/line-1/usage");
      assert.equal(calls[0].search, "?unit=DAY&pageToken=opaque");

      await assert.rejects(
        getLineUsagePage({
          lineId: "line-1",
          unit: "DAY",
          next: "/v2/lines/line-2/usage?unit=DAY&pageToken=opaque",
        }),
        /invalid usage pagination URL/,
      );
      await assert.rejects(
        getLineUsagePage({
          lineId: "line-1",
          unit: "DAY",
          next: "https://another-environment.invalid/v2/lines/line-1/usage?unit=DAY",
        }),
        /invalid usage pagination URL/,
      );
      await assert.rejects(
        getLineUsagePage({
          lineId: "line-1",
          unit: "DAY",
          next: "/v2/lines/line-1/usage?pageToken=opaque",
        }),
        /different unit/,
      );
      await assert.rejects(
        getLineUsagePage({
          lineId: "line-1",
          unit: "DAY",
          next: "/v2/lines/line-1/usage?unit=WEEK&pageToken=opaque",
        }),
        /different unit/,
      );
      assert.equal(calls.length, 1);
    } finally {
      fetchMock.mock.restore();
      restoreFixtureClient();
    }
  });

  it("normalizes the candidate historical shape only and excludes predictions and guessed metrics", () => {
    const records = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-01T00:00:00Z",
        dataBalance: [{
          consumed: "1024",
          prediction: "2048",
          trafficLabelId: "general",
          trafficLabelName: "General",
        }],
        // Not part of the candidate line usage schema and must not become a
        // fabricated voice or SMS record.
        voiceBalance: [{ consumed: "120" }],
      }],
    });
    assert.equal(records.length, 1);
    assert.equal(records[0].recordType, "data");
    assert.equal(records[0].amount, 1);
    assert.equal(records[0].unit, "MB");
    assert.equal(records[0].periodStart, "2026-09-01T00:00:00.000Z");
    assert.equal(records[0].periodEnd, "2026-09-02T00:00:00.000Z");
    assert.equal(typeof records[0].eventKey, "string");

    const predictionOnly = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-01T00:00:00Z",
        dataBalance: [{ prediction: "2048", trafficLabelId: "general" }],
      }],
    });
    assert.deepEqual(predictionOnly, []);
  });

  it("keeps candidate normalization fail-closed for partial pages", async () => {
    const records = normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{
        startTime: "2026-09-01T00:00:00Z",
        dataBalance: [{ consumed: "1024", trafficLabelId: "general" }],
      }],
    });
    assert.equal(records.length, 1);
    assert.equal(typeof records[0].eventKey, "string");

    assert.deepEqual(normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [
        {
          startTime: "2026-09-01T00:00:00Z",
          dataBalance: [{ consumed: "1024", trafficLabelId: "general" }],
        },
        { startTime: "2026-09-02T00:00:00Z" },
      ],
    }), []);
  });

  it("does not turn missing or malformed metrics into zero records", async () => {
    assert.deepEqual(normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{ startTime: "2026-09-01T00:00:00Z" }],
    }), []);
    assert.deepEqual(normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{ startTime: "2026-09-01T00:00:00Z", dataBalance: [{ consumed: "not-a-number", trafficLabelId: "general" }] }],
    }), []);
    assert.deepEqual(normalizeOxioUsagePayload({
      unit: "DAY",
      usage: [{ startTime: "not-a-date", dataBalance: [{ consumed: "0", trafficLabelId: "general" }] }],
    }), []);

    configureFixtureClient();
    const fetchMock = mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({
        unit: "DAY",
        usage: [{ startTime: "2026-09-01T00:00:00Z", dataBalance: [{ consumed: "not-a-number", trafficLabelId: "general" }] }],
      }), { status: 200 }),
    );
    try {
      await assert.rejects(
        getLineUsagePage({ lineId: "line-1", unit: "DAY" }),
        assertUnverifiedContract,
      );
    } finally {
      fetchMock.mock.restore();
      restoreFixtureClient();
    }
  });
});