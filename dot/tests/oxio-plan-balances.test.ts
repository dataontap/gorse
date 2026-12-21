import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Request, RequestHandler, Response } from "express";
import type { OxioConfig } from "../server/oxio-client";
import {
  balanceNumber, fetchCarrierPlanBalances, makePlanBalanceReader,
  normalizePlanBalancePage, safePlanBalanceNext,
  type OwnedBalanceLine, type UserPlanBalances,
} from "../server/oxio-plan-balances";
import { selfPlanBalancesHandler, staffPlanBalancesHandler } from "../server/plan-balances-handlers";
import { recordCpniAccess, type RecordCpniAccessOptions } from "../server/cpni-audit";
import { createHmac } from "node:crypto";

// Every provider response is an explicitly injected fixture; these tests never
// contact a carrier, import the database, write records or invoke workers.
const cfg: OxioConfig = {
  apiKey: "test-only-key", authToken: "test-only-token", configured: true,
  baseUrl: "https://api-staging.brandvno.com", environment: "staging",
  usingProductionSecrets: false, warning: null,
};
const line: OwnedBalanceLine = {
  id: "canonical-row", userId: "subscriber-a", lineId: "carrier-line-a",
  brandId: "carrier-brand-a", environment: "staging", archivedAt: null,
};
const plan = (userPlanId = "purchase-1") => ({
  userPlanId, planId: "catalog-plan", planDisplayName: "One GB", status: "USERPLAN_ACTIVE",
  lineId: line.lineId, brandId: line.brandId,
  dataBalances: [{ trafficLabelId: "general", initial: "1048576", remaining: "1048576", unlimited: false }],
});
const normalized = () => normalizePlanBalancePage({ userPlans: [plan()] }, line);
const empty: UserPlanBalances = { lines: [], unit: "KB" };
const json = (body: unknown, next?: string) => new Response(JSON.stringify(body), {
  headers: next ? { "x-next": next } : undefined,
});

test("KB whitelist preserves zero/unknown/unlimited and separates traffic labels and purchases", () => {
  for (const invalid of [null, undefined, "", " ", true, false, "-1", -1, "Infinity", Infinity, NaN, "1MB", {}, []]) {
    assert.equal(balanceNumber(invalid), null);
  }
  assert.equal(balanceNumber("0"), 0);
  assert.equal(balanceNumber(0), 0);
  assert.equal(balanceNumber("1.5"), 1.5);
  const source = {
    ...plan(),
    outstandingBalance: 200, payments: [{ secret: "never-forward" }], phoneNumber: "never-forward",
    dataBalances: [
      { trafficLabelId: "general", initial: "1048576", remaining: "0", consumed: "1048576" },
      { trafficLabelId: "social", remaining: "", unlimited: true, speed: "5G" },
    ],
  };
  const result = normalizePlanBalancePage({ userPlans: [source, plan("purchase-2")] }, line);
  assert.equal(result.length, 2);
  assert.equal(result[0].planId, result[1].planId);
  assert.deepEqual(result[0].dataBalances, [
    { labelId: "general", initialKB: 1_048_576, remainingKB: 0, unlimited: false },
    { labelId: "social", initialKB: null, remainingKB: null, unlimited: true },
  ]);
  assert.equal(result[0].dataBalances[0].initialKB! / 1024 / 1024, 1);
  assert.deepEqual(Object.keys(result[0]).sort(), ["dataBalances", "displayName", "planId", "status", "userPlanId"]);
  assert.doesNotMatch(JSON.stringify(result), /never-forward|payments|phoneNumber|consumed|speed|brandId|lineId/);
  assert.deepEqual(normalizePlanBalancePage({ userPlans: [{ ...plan(), dataBalances: undefined }] }, line)[0].dataBalances, []);

  // OXIO proto3 JSON omits scalar default 0, so fully consumed plans omit `remaining`.
  const omittedRemaining = normalizePlanBalancePage({
    userPlans: [{
      ...plan("proto3-zero"),
      dataBalances: [
        { trafficLabelId: "00000000-0000-0000-0000-000000000000", initial: "1048576", consumed: "1048576" },
        { trafficLabelId: "partial", initial: "1048576", consumed: "262144" },
        { trafficLabelId: "missing-both", initial: "1048576" },
        { trafficLabelId: "bad-explicit", initial: "1048576", remaining: "invalid", consumed: "1048576" },
      ],
    }],
  }, line);
  assert.deepEqual(omittedRemaining[0].dataBalances, [
    { labelId: "00000000-0000-0000-0000-000000000000", initialKB: 1_048_576, remainingKB: 0, unlimited: false },
    { labelId: "partial", initialKB: 1_048_576, remainingKB: 786_432, unlimited: false },
    { labelId: "missing-both", initialKB: 1_048_576, remainingKB: null, unlimited: false },
    { labelId: "bad-explicit", initialKB: 1_048_576, remainingKB: null, unlimited: false },
  ]);
  assert.doesNotMatch(JSON.stringify(omittedRemaining), /consumed/);
});

test("malformed envelopes, missing identity and cross-line/brand records fail closed", () => {
  for (const body of [{}, [], null, { userPlans: {} }, { userPlans: [null] }]) {
    assert.throws(() => normalizePlanBalancePage(body, line));
  }
  for (const patch of [{ lineId: "other" }, { brandId: "other" }, { brandId: undefined }]) {
    assert.throws(() => normalizePlanBalancePage({ userPlans: [{ ...plan(), ...patch }] }, line), /ownership/);
  }
  assert.throws(() => normalizePlanBalancePage({ userPlans: [{ ...plan(), userPlanId: "" }] }, line), /identity/);
  assert.throws(() => normalizePlanBalancePage({ userPlans: [{ ...plan(), dataBalances: {} }] }, line));
});

test("pagination allows only the same line, origin and query with a strictly increasing page", () => {
  const previous = new URL(`https://api-staging.brandvno.com/v3/lines/${line.lineId}/user-plans?page=1&perPage=50`);
  assert.equal(safePlanBalanceNext("?page=2&perPage=50", previous).search, "?page=2&perPage=50");
  for (const next of [
    "https://attacker.invalid/?page=2&perPage=50",
    "https://api.brandvno.com/v3/lines/carrier-line-a/user-plans?page=2&perPage=50",
    "/v3/lines/other/user-plans?page=2&perPage=50",
    "?page=1&perPage=50", "?page=3&perPage=50", "?page=2&perPage=500",
    "?page=2&perPage=50&status=USERPLAN_ACTIVE", "?page=2&perPage=50&page=2",
    "?page=2", "?page=2&perPage=50#fragment",
    "https://user:password@api-staging.brandvno.com/v3/lines/carrier-line-a/user-plans?page=2&perPage=50",
  ]) assert.throws(() => safePlanBalanceNext(next, previous), /unsafe/);
});

test("bounded read uses GET without redirects and keeps separate purchases of the same plan", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return calls.length === 1
      ? json({ userPlans: [plan()] }, "?page=2&perPage=50")
      : json({ userPlans: [plan("purchase-2")] });
  };
  const result = await fetchCarrierPlanBalances(line, cfg, fetcher);
  assert.equal(calls.length, 2);
  assert.deepEqual(result.map((p) => p.userPlanId), ["purchase-1", "purchase-2"]);
  for (const call of calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.body, undefined);
    assert.ok(call.init.signal);
    assert.equal(new URL(call.url).pathname, `/v3/lines/${line.lineId}/user-plans`);
  }
});

test("partial later-page failure, unsafe next, duplicate identities and too many pages are not successful snapshots", async () => {
  let count = 0;
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () =>
    ++count === 1 ? json({ userPlans: [plan()] }, "?page=2&perPage=50") : new Response("private", { status: 500 })), /HTTP 500/);
  count = 0;
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => {
    count++;
    return json({ userPlans: [plan()] }, "https://attacker.invalid/");
  }), /unsafe/);
  assert.equal(count, 1);
  count = 0;
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => {
    count++;
    return json({ userPlans: [plan()] }, `?page=${count + 1}&perPage=50`);
  }), /duplicate/);
  count = 0;
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => {
    count++;
    return json({ userPlans: [plan(`purchase-${count}`)] }, `?page=${count + 1}&perPage=50`);
  }), /safety limit/);
  assert.equal(count, 10);
});

test("configuration, line attribution, response size, invalid JSON and redirected transport fail explicitly", async () => {
  const never: typeof fetch = async () => { throw new Error("must not call"); };
  await assert.rejects(fetchCarrierPlanBalances(line, { ...cfg, configured: false }, never), /not configured/);
  await assert.rejects(fetchCarrierPlanBalances({ ...line, brandId: null }, cfg, never), /attribution/);
  await assert.rejects(fetchCarrierPlanBalances({ ...line, environment: "production" }, cfg, never), /attribution/);
  await assert.rejects(fetchCarrierPlanBalances(line, { ...cfg, baseUrl: "https://api.brandvno.com" }, never), /environment/);
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => new Response("{}", {
    headers: { "content-length": "2000000" },
  })), /size limit/);
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => new Response("not JSON")), /invalid plan JSON/);
  await assert.rejects(fetchCarrierPlanBalances(line, cfg, async () => {
    throw new Error("redirect credentials private identifier");
  }), /failed or timed out/);
});

test("canonical ownership/environment/archive/reference filters are rechecked before cache reads", async () => {
  let reads = 0;
  let rows = [
    line, { ...line, id: "other-owner", userId: "subscriber-b" },
    { ...line, id: "archived", archivedAt: "yesterday" },
    { ...line, id: "other-env", environment: "production" },
    { ...line, id: "demo", lineId: "reference-line" },
    { ...line, id: "unattributed", brandId: null },
  ];
  const read = makePlanBalanceReader({
    config: () => cfg, listLines: async () => rows, referenceLineId: () => "reference-line",
    readPlans: async () => { reads++; return normalized(); },
  });
  const result = await read(line.userId);
  assert.deepEqual(result.lines.map((l) => l.lineKey), ["canonical-row", "unattributed"]);
  assert.equal(reads, 1);
  assert.equal(result.lines[1].status, "unavailable");
  assert.equal(result.lines[1].updatedAt, null);
  rows = [{ ...line, userId: "subscriber-b" }];
  assert.deepEqual(await read(line.userId), empty);
  assert.equal(reads, 1);
});

test("singleflight, TTL and forced-refresh throttle; failure keeps stale data with original timestamp", async () => {
  let time = 1_000_000;
  let reads = 0;
  let fail = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const read = makePlanBalanceReader({
    config: () => cfg, listLines: async () => [line], now: () => time,
    readPlans: async () => {
      reads++;
      await blocked;
      if (fail) throw new Error("private subscriber credentials echoed by upstream");
      return normalized();
    },
  });
  const first = read(line.userId);
  const second = read(line.userId, true);
  await Promise.resolve();
  release();
  assert.deepEqual(await first, await second);
  assert.equal(reads, 1);
  time += 29_000;
  await read(line.userId, true);
  assert.equal(reads, 1);
  time += 2_000;
  await read(line.userId);
  assert.equal(reads, 1); // regular reads still use the 60-second success TTL
  const refreshed = await read(line.userId, true);
  assert.equal(reads, 2);
  assert.equal(refreshed.lines[0].status, "fresh");
  const updatedAt = refreshed.lines[0].updatedAt;
  time += 61_000;
  fail = true;
  const stale = await read(line.userId);
  assert.equal(stale.lines[0].status, "stale");
  assert.equal(stale.lines[0].updatedAt, updatedAt);
  assert.deepEqual(stale.lines[0].plans, normalized());
  assert.equal(stale.lines[0].error, "Carrier plan balances could not be refreshed");
  assert.doesNotMatch(JSON.stringify(stale), /private subscriber/);
  await read(line.userId, true);
  assert.equal(reads, 3); // failure backoff cannot be bypassed
});

test("unknown is not zero; scope mismatch discards old data and changed attribution cannot reuse it", async () => {
  let time = 1_000_000;
  let current = line;
  let mismatch = false;
  let reads = 0;
  const read = makePlanBalanceReader({
    config: () => cfg, listLines: async () => [current], now: () => time,
    readPlans: async (owned, config) => {
      reads++;
      return fetchCarrierPlanBalances(owned, config, async () =>
        json({ userPlans: [{ ...plan(), brandId: mismatch ? "wrong-brand" : line.brandId }] }));
    },
  });
  await read(line.userId);
  time += 61_000;
  mismatch = true;
  const rejected = (await read(line.userId)).lines[0];
  assert.equal(rejected.status, "unavailable");
  assert.equal(rejected.updatedAt, null);
  assert.deepEqual(rejected.plans, []);
  current = { ...line, brandId: "new-canonical-brand" };
  await read(line.userId);
  assert.equal(reads, 3);
  const unknown = makePlanBalanceReader({
    config: () => cfg, listLines: async () => [line],
    readPlans: async () => { throw new Error("unavailable"); },
  });
  const unavailable = (await unknown(line.userId)).lines[0];
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.updatedAt, null);
  assert.deepEqual(unavailable.plans, []);
  assert.ok(unavailable.error);
});

async function invoke(handler: RequestHandler, patch: Record<string, unknown>) {
  const result = { status: 200, body: undefined as unknown, headers: {} as Record<string, unknown> };
  const req = { query: {}, params: {}, ...patch } as Request;
  const res = {
    status(code: number) { result.status = code; return this; },
    json(body: unknown) { result.body = body; return this; },
    setHeader(key: string, value: unknown) { result.headers[key] = value; },
  } as unknown as Response;
  await handler(req, res, () => {});
  return result;
}

test("self endpoint derives only authenticated user, never supplied target; errors are sanitized", async () => {
  const calls: unknown[][] = [];
  const handler = selfPlanBalancesHandler(async (...args) => { calls.push(args); return empty; });
  assert.equal((await invoke(handler, {})).status, 401);
  assert.equal(calls.length, 0);
  const result = await invoke(handler, {
    user: { id: line.userId }, query: { userId: "victim", lineId: "borrowed", refresh: "1" },
  });
  assert.deepEqual(calls, [[line.userId, true]]);
  assert.equal(result.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(result.body, empty);
  const error = await invoke(selfPlanBalancesHandler(async () => { throw new Error("private db details"); }), {
    user: { id: line.userId },
  });
  assert.equal(error.status, 500);
  assert.doesNotMatch(JSON.stringify(error.body), /private db/);
});

test("staff ownership scope, effective role and fresh CPNI acknowledgement gate every read", async () => {
  let role = "agent";
  let targetOrg: string | null = "org-a";
  let acked = false;
  let reads = 0;
  let exists = true;
  const audits: RecordCpniAccessOptions[] = [];
  const handler = staffPlanBalancesHandler({
    effectiveRole: () => role,
    getUser: async () => exists ? { id: line.userId, organizationId: targetOrg } : undefined,
    hasAck: () => acked,
    audit: async (opts) => { audits.push(opts); },
    read: async (id, refresh) => {
      assert.equal(id, line.userId);
      assert.equal(refresh, true);
      reads++;
      return empty;
    },
  });
  const request = {
    user: { id: "actor", organizationId: "org-a" },
    params: { id: line.userId }, query: { refresh: "1" },
  };
  assert.equal((await invoke(handler, request)).status, 428);
  acked = true;
  targetOrg = "org-b";
  assert.equal((await invoke(handler, request)).status, 403);
  targetOrg = "org-a";
  role = "user"; // effective-role downgrade must not inherit admin's access
  assert.equal((await invoke(handler, request)).status, 403);
  assert.equal(reads, 0);
  assert.equal(audits.length, 0);
  role = "admin";
  assert.equal((await invoke(handler, request)).status, 200);
  assert.equal(reads, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorId, "actor");
  assert.equal(audits[0].targetSubscriberId, line.userId);
  assert.equal(audits[0].required, true);
  assert.equal(audits[0].surface, "user360-plan-balances");
  assert.equal(audits[0].actorType, "human");
  acked = false; // expiry/revocation applies even if data is cached
  assert.equal((await invoke(handler, request)).status, 428);
  assert.equal(reads, 1);
  exists = false;
  assert.equal((await invoke(handler, request)).status, 404);
  assert.equal((await invoke(handler, { params: request.params })).status, 401);
  assert.equal(audits.length, 1);
});

test("every cached staff reveal awaits an audit; an audit failure withholds balances", async () => {
  const events: string[] = [];
  let fail = false;
  let failRead = false;
  let finishAudit!: () => void;
  let enteredAudit!: () => void;
  const auditEntered = new Promise<void>((resolve) => { enteredAudit = resolve; });
  const auditBlocked = new Promise<void>((resolve) => { finishAudit = resolve; });
  const cached: UserPlanBalances = {
    unit: "KB", lines: [{
      lineKey: line.id, plans: normalized(), status: "fresh",
      updatedAt: "2026-09-30T00:00:00.000Z", error: null,
    }],
  };
  const handler = staffPlanBalancesHandler({
    getUser: async () => ({ id: line.userId }),
    effectiveRole: () => "admin",
    hasAck: () => true,
    read: async () => {
      events.push("cached-read");
      if (failRead) throw new Error("private read failure");
      return cached;
    },
    audit: async () => {
      events.push("audit-start");
      enteredAudit();
      await auditBlocked;
      if (fail) throw new Error("private persistence failure");
      events.push("audit-complete");
    },
  });
  const request = {
    user: { id: "actor" }, params: { id: line.userId },
    query: { refresh: "0" },
  } as unknown as Request;
  let emitted: unknown;
  const res = {
    setHeader() {},
    status() { return this; },
    json(body: unknown) { events.push("response"); emitted = body; return this; },
  } as unknown as Response;
  const first = handler(request, res, () => {});
  await auditEntered;
  assert.deepEqual(events, ["cached-read", "audit-start"]);
  assert.equal(emitted, undefined);
  finishAudit();
  await first;
  assert.deepEqual(events, ["cached-read", "audit-start", "audit-complete", "response"]);
  assert.equal(emitted, cached);
  await invoke(handler, request as unknown as Record<string, unknown>);
  assert.equal(events.filter((event) => event === "audit-complete").length, 2);
  fail = true;
  const rejected = await invoke(handler, request as unknown as Record<string, unknown>);
  assert.equal(rejected.status, 500);
  assert.deepEqual(rejected.body, { message: "Failed to load carrier plan balances" });
  assert.doesNotMatch(JSON.stringify(rejected.body), /purchase|initialKB|private persistence/);
  const auditCount = events.filter((event) => event === "audit-start").length;
  failRead = true;
  assert.equal((await invoke(handler, request as unknown as Record<string, unknown>)).status, 500);
  assert.equal(events.filter((event) => event === "audit-start").length, auditCount);
});

test("required CPNI audit uses only insert-only actor attribution and a peppered fingerprint", async () => {
  const previous = process.env.CPNI_AUDIT_PEPPER;
  try {
    process.env.CPNI_AUDIT_PEPPER = "unit-test-only-audit-pepper";
    const records: unknown[] = [];
    await recordCpniAccess({
      actorId: "staff-actor", actorType: "human", targetSubscriberId: "subscriber-target",
      surface: "user360-plan-balances", required: true,
    }, async (record) => { records.push(record); });
    assert.equal(records.length, 1);
    const record = records[0] as {
      userId: string; action: string; entityId: string;
      metadata: { actorFingerprint: string; peppered: boolean; targetSubscriberId: string };
    };
    assert.equal(record.userId, "staff-actor");
    assert.equal(record.entityId, "subscriber-target");
    assert.equal(record.action, "cpni_reveal");
    assert.equal(record.metadata.targetSubscriberId, "subscriber-target");
    assert.equal(record.metadata.peppered, true);
    assert.equal(record.metadata.actorFingerprint, createHmac("sha256", "unit-test-only-audit-pepper").update("staff-actor").digest("hex"));
    assert.doesNotMatch(JSON.stringify(record.metadata), /staff-actor|unit-test-only-audit-pepper/);
    await assert.rejects(recordCpniAccess({
      actorId: "staff-actor", actorType: "human", targetSubscriberId: "subscriber-target",
      surface: "user360-plan-balances", required: true,
    }, async () => { throw new Error("private db error"); }), /^Error: Required CPNI audit could not be recorded$/);
    delete process.env.CPNI_AUDIT_PEPPER;
    let writes = 0;
    const writer = async () => { writes++; };
    await assert.rejects(recordCpniAccess({
      actorId: "staff-actor", actorType: "human", targetSubscriberId: "subscriber-target",
      surface: "user360-plan-balances", required: true,
    }, writer), /Required CPNI audit/);
    assert.equal(writes, 0);
    await assert.rejects(recordCpniAccess({
      actorId: null, actorType: "human", targetSubscriberId: "subscriber-target",
      surface: "user360-plan-balances", required: true,
    }, writer), /Required CPNI audit/);
    assert.equal(writes, 0);
    // Older acknowledgement callers remain best-effort on persistence failure.
    await recordCpniAccess({
      actorId: "staff-actor", actorType: "human", targetSubscriberId: "subscriber-target",
      surface: "legacy-acknowledgement",
    }, async () => { throw new Error("private db error"); });
    const helper = readFileSync("server/cpni-audit.ts", "utf8");
    assert.match(helper, /storage\.createUserActivityLog\(record\)/);
    assert.doesNotMatch(helper, /(?:await|return)\s+(?:storage\.)?logUserActivity\(/);
  } finally {
    if (previous === undefined) delete process.env.CPNI_AUDIT_PEPPER;
    else process.env.CPNI_AUDIT_PEPPER = previous;
  }
});

test("route wiring preserves auth and suppresses response-body logs on both balance surfaces", () => {
  const subscriber = readFileSync("server/routes-subscriber.ts", "utf8");
  assert.ok(subscriber.indexOf("subscriberRouter.use(requireAuth)") < subscriber.indexOf('subscriberRouter.get("/me/plan-balances"'));
  const staff = readFileSync("server/routes-user360.ts", "utf8");
  assert.match(staff, /get\("\/users\/:id\/plan-balances", requireStaff, staffPlanBalancesHandler/);
  assert.match(staff, /audit: recordCpniAccess/);
  const index = readFileSync("server/index.ts", "utf8");
  const regexSource = index.match(/const SENSITIVE_LOG_PATH_RE =\s*(\/.*\/);/)![1];
  const regex = new RegExp(regexSource.slice(1, -1));
  assert.ok(regex.test("/api/user360/users/subscriber-a/plan-balances"));
  assert.match(index, /me\\\/plan-balances/);
});