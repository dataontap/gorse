import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  runOxioDataShareReportCheck,
  type DataShareReportCheckOptions,
  type DataShareReportCheckLedgerEntry,
  type DataShareReportSchema,
  type ReviewedDataShareEvidence,
} from "../server/oxio-data-share-report-check";
import type { DataShareTransport } from "../server/oxio-data-share";

// Deliberately test-only fixtures. No provider requests, config, DB, or secrets.
const ROOT = "/v2/analytics";
const templateId = "11111111-1111-4111-8111-111111111111";
const queryId = "22222222-2222-4222-8222-222222222222";
const scheduleId = "33333333-3333-4333-8333-333333333333";
const reportId = "44444444-4444-4444-8444-444444444444";
const foreignId = "55555555-5555-4555-8555-555555555555";
const origin = "https://reports.provider.example";
const brand = "configured-production-brand";
const now = new Date("2026-06-20T12:34:56.000Z");

type Row = Record<string, unknown>;
type Call = { method: string; path: string; body?: unknown };
type Hook = (call: Call) => Promise<unknown> | unknown;

function fixture() {
  const calls: Call[] = [];
  const downloads: string[] = [];
  const queries: Row[] = [];
  const schedules: Row[] = [];
  const reports: Row[] = [];
  let requestHook: Hook | undefined;
  let pageHook: Hook | undefined;
  let downloadText = JSON.stringify([
    { brandId: brand, day: "2026-06-19", bytes: 10 },
    { brandId: brand, day: "2026-06-19", bytes: 20 },
  ]);
  let contentType = "application/json";
  const defaultRequest = (call: Call): unknown => {
    const { method, path, body } = call;
    if (method === "POST" && path === `${ROOT}/queries`) {
      const query = { ...(body as { query: Row }).query, queryId };
      queries.push(query); return { data: query };
    }
    if (method === "POST" && path === `${ROOT}/schedules`) {
      const schedule = { ...(body as { schedule: Row }).schedule, scheduleId };
      schedules.push(schedule);
      reports.push({ reportId, queryId, scheduleId, status: "COMPLETED" });
      return schedule;
    }
    if (method === "GET" && path === `${ROOT}/reports/${reportId}/download`) {
      return { data: [{ id: reportId, url: `${origin}/private-download?secret=not-for-output` }] };
    }
    if (method === "DELETE") return { success: true };
    throw new Error("Unexpected test call");
  };
  const defaultPage = (call: Call): { body: unknown; next?: string } => {
    const collection = call.path.split("?")[0].split("/").at(-1);
    if (collection === "queries") return { body: { data: queries } };
    if (collection === "schedules") return { body: { data: schedules } };
    if (collection === "reports") return { body: { data: reports } };
    throw new Error("Unexpected test page");
  };
  const transport: DataShareTransport = {
    async request(method, path, body) {
      const call = { method, path, body }; calls.push(call);
      return requestHook ? requestHook(call) : defaultRequest(call);
    },
    async requestPage(method, path, body) {
      const call = { method, path, body }; calls.push(call);
      return (pageHook ? await pageHook(call) : defaultPage(call)) as { body: unknown; next?: string };
    },
    async download(url) { downloads.push(url); return { text: downloadText, contentType }; },
    async sleep() {},
  };
  const schema: DataShareReportSchema = {
    format: "json-array", columns: ["brandId", "day", "bytes"],
    brandField: "brandId", dateField: "day", dateEncoding: "utc-day",
    amountField: "bytes", amountEncoding: "number", amountUnit: "bytes", amountSemantic: "data-volume",
  };
  const evidence: ReviewedDataShareEvidence = {
    scope: {
      provenance: "independent-review", reviewReference: "test-only-independent-review",
      productionBrandId: brand, credentialBrandIds: [brand],
      apiOrigin: "https://api.brandvno.com", transport,
    },
    providerContract: {
      provenance: "provider-confirmation", confirmationReference: "test-only-provider-confirmation",
      templateId, downloadOrigins: [origin], queryEndBoundary: "exclusive", schema,
    },
  };
  let discoveryCount = 0;
  const options: DataShareReportCheckOptions = {
    transport,
    async discoverTemplates(t) {
      discoveryCount++;
      assert.equal(t, transport);
      assert.equal(calls.length, 0, "discovery precedes every mutation");
      return { templates: [{ templateId, description: "Data Usage" }], pageCount: 1 };
    },
    configuredProductionBrandId: brand, configuredApiOrigin: "https://api.brandvno.com",
    reviewedEvidence: evidence, now, limits: { pollDelayMs: 0 },
  };
  return {
    options, transport, evidence, schema, calls, downloads, queries, schedules, reports,
    defaultRequest, defaultPage,
    setRequestHook: (hook: Hook) => { requestHook = hook; },
    setPageHook: (hook: Hook) => { pageHook = hook; },
    setDownload: (text: string, type = "application/json") => { downloadText = text; contentType = type; },
    getDiscoveryCount: () => discoveryCount,
  };
}

function mutations(calls: Call[]) { return calls.filter((call) => call.method !== "GET"); }
function deletions(calls: Call[]) { return calls.filter((call) => call.method === "DELETE").map((call) => call.path); }
function noMutation(f: ReturnType<typeof fixture>) {
  assert.deepEqual(mutations(f.calls), []);
  assert.deepEqual(f.downloads, []);
}

describe("bounded ONE Data Usage report check: discovery and authorization", () => {
  it("stops on discovery failure; no cleanup, mutations, partial inventory, or private errors", async () => {
    const f = fixture();
    f.options.discoverTemplates = async () => { throw new Error("private credential or response detail"); };
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.inventory, null);
    assert.equal(result.report.status, "unavailable");
    assert.equal(result.report.reason, "discovery_failed");
    assert.equal(result.cleanup.status, "not-needed");
    noMutation(f);
    assert.ok(!JSON.stringify(result).includes("private"));
  });

  it("bounds even non-settling discovery and rejects incomplete/over-budget discovery", async () => {
    const f = fixture();
    f.options.limits = { requestTimeoutMs: 5 };
    f.options.discoverTemplates = () => new Promise(() => {});
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "discovery_failed");
    noMutation(f);
    for (const bad of [
      { templates: [], pageCount: 6 },
      { templates: [{ templateId: "not-an-id", description: "Data Usage" }], pageCount: 1 },
      { templates: [{ templateId, description: "Data Usage" }, { templateId, description: "Voice Usage" }], pageCount: 1 },
    ]) {
      const g = fixture();
      g.options.discoverTemplates = async () => bad;
      const result = await runOxioDataShareReportCheck(g.options);
      assert.equal(result.inventory, null);
      noMutation(g);
    }
  });

  it("uses only an exact unique Data Usage description, not names or substring matches", async () => {
    for (const descriptions of [["data usage"], ["Data Usage Extended"], ["Voice Usage", "SMS Usage"], ["Data Usage", "Data Usage"]]) {
      const f = fixture();
      f.options.discoverTemplates = async () => ({
        templates: descriptions.map((description, index) => ({ description, templateId: index ? foreignId : templateId })),
        pageCount: 1,
      });
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.reason, "data_usage_template_unavailable");
      assert.notEqual(result.inventory, null);
      noMutation(f);
    }
  });

  it("remains unavailable without independently reviewed evidence despite configuration", async () => {
    const f = fixture();
    f.options.reviewedEvidence = null;
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(f.getDiscoveryCount(), 1);
    assert.equal(result.report.reason, "scope_evidence_unavailable");
    assert.deepEqual(result.inventory, { pageCount: 1, templateCount: 1, dataUsageMatches: 1 });
    noMutation(f);
  });

  it("rejects brand mismatch, broad credential scope, staging, unbound transports, and self-attestation", async () => {
    const edits: ((f: ReturnType<typeof fixture>) => void)[] = [
      (f) => { f.options.configuredProductionBrandId = `${brand}-other`; },
      (f) => { f.evidence.scope.productionBrandId = `${brand}-other`; },
      (f) => { f.evidence.scope.credentialBrandIds = [brand, "unrelated-brand"]; },
      (f) => { f.evidence.scope.credentialBrandIds = ["*"]; },
      (f) => { f.options.configuredApiOrigin = "https://api-staging.brandvno.com"; },
      (f) => { f.evidence.scope.apiOrigin = "https://api-staging.brandvno.com"; },
      (f) => { f.evidence.scope.transport = { ...f.transport }; },
      (f) => { f.evidence.scope.provenance = "environment" as "independent-review"; },
      (f) => { f.evidence.scope.reviewReference = ""; },
    ];
    for (const edit of edits) {
      const f = fixture(); edit(f);
      assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "scope_evidence_unavailable");
      noMutation(f);
    }
  });

  it("requires the provider's exact template/schema/origin/end-boundary contract", async () => {
    const edits: ((f: ReturnType<typeof fixture>) => void)[] = [
      (f) => { f.evidence.providerContract.confirmationReference = ""; },
      (f) => { f.evidence.providerContract.templateId = foreignId; },
      (f) => { f.evidence.providerContract.downloadOrigins = []; },
      (f) => { f.evidence.providerContract.downloadOrigins = ["http://reports.provider.example"]; },
      (f) => { f.evidence.providerContract.downloadOrigins = [`${origin}/path`]; },
      (f) => { f.evidence.providerContract.queryEndBoundary = "unknown" as "inclusive"; },
      (f) => { f.schema.amountUnit = "MB" as "bytes"; },
      (f) => { f.schema.amountSemantic = "unknown" as "data-volume"; },
      (f) => { f.schema.columns = ["brandId", "day", "bytes", "bytes"]; },
      (f) => { f.schema.dateField = "bytes"; },
    ];
    for (const edit of edits) {
      const f = fixture(); edit(f);
      assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "provider_contract_unavailable");
      noMutation(f);
    }
  });

  it("requires pagination metadata rather than silently assuming one page", async () => {
    const f = fixture();
    delete f.transport.requestPage;
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "transport_metadata_unavailable");
    noMutation(f);
  });
});

describe("single completed UTC day and safe validated aggregates", () => {
  it("creates exactly one query and ONCE schedule, uses documented envelopes and schedule-first cleanup", async () => {
    const f = fixture();
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.status, "validated");
    assert.deepEqual(result.report.amount, { total: 30, unit: "bytes" });
    assert.deepEqual(result.report.counts, { matchedRows: 2, excludedBrandRows: 0 });
    assert.deepEqual(result.date, {
      day: "2026-06-19", startInclusive: "2026-06-19T00:00:00.000Z", endExclusive: "2026-06-20T00:00:00.000Z",
    });
    const posts = f.calls.filter((call) => call.method === "POST");
    assert.equal(posts.length, 2, "never invokes the three-template collector");
    assert.equal(posts[0].path, `${ROOT}/queries`);
    const query = (posts[0].body as { query: Row }).query;
    assert.match(query.name as string, /^one-data-usage-[0-9a-f-]{36}$/);
    assert.equal(query.templateId, templateId);
    assert.equal(query.dateRangeType, "ABSOLUTE");
    assert.equal(query.startTs, result.date?.startInclusive);
    assert.equal(query.endTs, result.date?.endExclusive);
    assert.deepEqual(posts[1].body, { schedule: {
      queryId, scheduleType: "ONCE", frequency: "DAILY", startTs: now.toISOString(), status: "ACTIVE",
    } });
    assert.deepEqual(deletions(f.calls), [
      `${ROOT}/schedules/${scheduleId}`, `${ROOT}/reports/${reportId}`, `${ROOT}/queries/${queryId}`,
    ]);
    const stop = f.calls.findIndex((call) => call.method === "DELETE" && call.path.includes("/schedules/"));
    assert.ok(f.calls.slice(stop + 1).some((call) => call.method === "GET" && call.path === `${ROOT}/reports`));
    assert.equal(result.cleanup.status, "confirmed");
    assert.deepEqual(result.run, {
      marker: query.name, templateId, queryStartTs: query.startTs, queryEndTs: query.endTs,
      queryIds: [queryId], scheduleIds: [scheduleId], reportIds: [reportId],
    });
    const output = JSON.stringify(result);
    for (const privateValue of [brand, origin, "secret"]) {
      assert.ok(!output.includes(privateValue), `private value not exposed: ${privateValue}`);
    }
  });

  it("uses a new unpredictable name per run and honors a confirmed inclusive end boundary", async () => {
    const f = fixture(); const g = fixture();
    f.evidence.providerContract.queryEndBoundary = "inclusive";
    await runOxioDataShareReportCheck(f.options);
    await runOxioDataShareReportCheck(g.options);
    assert.notEqual(f.queries[0].name, g.queries[0].name);
    assert.equal(f.queries[0].endTs, "2026-06-19T23:59:59.999Z");
  });

  it("accepts only a recent completed day, never today/future/invalid/broad bounds", async () => {
    for (const day of ["2026-06-20", "2026-06-21", "2026-06-12", "2026-02-30", "2026-6-19", "2026-06-18/2026-06-19", "2026-06-19T12:00:00Z"]) {
      const f = fixture(); f.options.day = day;
      assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "invalid_day");
      noMutation(f);
    }
    const f = fixture();
    f.options.day = "2026-06-13";
    f.setDownload(JSON.stringify([{ brandId: brand, day: "2026-06-13", bytes: 3 }]));
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.amount?.total, 3);
    const g = fixture();
    g.options.now = new Date("2026-06-20T00:00:00.000Z");
    assert.equal((await runOxioDataShareReportCheck(g.options)).date?.day, "2026-06-19");
  });

  it("never includes unrelated brands or brand prefix matches in aggregate totals", async () => {
    const f = fixture();
    f.setDownload(JSON.stringify([
      { brandId: brand, day: "2026-06-19", bytes: 7 },
      { brandId: `${brand}-unrelated`, day: "wrong-date", bytes: "wrong-amount" },
      { brandId: brand.toUpperCase(), day: "2026-06-19", bytes: 9_999 },
    ]));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.amount?.total, 7);
    assert.deepEqual(result.report.counts, { matchedRows: 1, excludedBrandRows: 2 });
  });

  it("enforces half-open UTC timestamp boundaries and rejects timezone/calendar ambiguity", async () => {
    for (const timestamp of ["2026-06-18T23:59:59.999Z", "2026-06-20T00:00:00.000Z", "2026-06-19T10:00:00+00:00", "2026-02-30T10:00:00Z"]) {
      const f = fixture(); f.schema.dateEncoding = "utc-timestamp";
      f.setDownload(JSON.stringify([{ brandId: brand, day: timestamp, bytes: 1 }]));
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.reason, "date_boundary_violation");
      assert.equal(result.report.amount, null);
    }
    const f = fixture(); f.schema.dateEncoding = "utc-timestamp";
    f.setDownload(JSON.stringify([
      { brandId: brand, day: "2026-06-19T00:00:00.000Z", bytes: 1 },
      { brandId: brand, day: "2026-06-19T23:59:59.999Z", bytes: 2 },
    ]));
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.amount?.total, 3);
  });

  it("discards all partial totals on selected-brand date or schema/amount errors", async () => {
    const badRows = [
      { brandId: brand, day: "2026-06-18", bytes: 1 },
      { brandId: brand, day: "2026-06-19", megabytes: 1 },
      { brandId: brand, day: "2026-06-19", bytes: -1 },
      { brandId: brand, day: "2026-06-19", bytes: 1.5 },
      { brandId: brand, day: "2026-06-19", bytes: null },
      { brandId: brand, day: "2026-06-19", bytes: "1" },
      { brandId: brand, day: "2026-06-19", bytes: Number.MAX_SAFE_INTEGER },
    ];
    for (const row of badRows) {
      const f = fixture();
      f.setDownload(JSON.stringify([{ brandId: brand, day: "2026-06-19", bytes: 2 }, row]));
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.status, "unavailable");
      assert.equal(result.report.amount, null);
      assert.equal(result.report.counts, null);
      assert.equal(result.cleanup.status, "confirmed");
    }
  });

  it("does not infer zero for empty, blank, or entirely foreign-brand reports", async () => {
    for (const text of ["[]", JSON.stringify([{ brandId: "foreign", day: "2026-06-19", bytes: 12 }])]) {
      const f = fixture(); f.setDownload(text);
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.status, "empty");
      assert.equal(result.report.amount, null);
      assert.equal(result.report.reason, "no_scoped_rows");
    }
    const f = fixture(); f.setDownload(" \n ");
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "empty_download");
    const g = fixture(); g.setDownload(JSON.stringify([{ brandId: brand, day: "2026-06-19", bytes: 0 }]));
    assert.deepEqual((await runOxioDataShareReportCheck(g.options)).report.amount, { total: 0, unit: "bytes" });
  });

  it("accepts only the confirmed JSON envelope or exact CSV schema/encoding", async () => {
    const f = fixture(); f.schema.format = "json-data-array";
    f.setDownload(JSON.stringify({ data: [{ brandId: brand, day: "2026-06-19", bytes: 5 }] }));
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.amount?.total, 5);
    for (const text of ['{"data":[],"private":"extra"}', "[]"]) {
      const g = fixture(); g.schema.format = "json-data-array"; g.setDownload(text);
      assert.equal((await runOxioDataShareReportCheck(g.options)).report.status, "unavailable");
    }
    const g = fixture(); g.schema.format = "csv"; g.schema.amountEncoding = "integer-string";
    g.setDownload(`brandId,day,bytes\r\n"${brand}",2026-06-19,4\r\n`, "text/csv; charset=utf-8");
    assert.equal((await runOxioDataShareReportCheck(g.options)).report.amount?.total, 4);
    for (const text of [
      `day,brandId,bytes\n2026-06-19,${brand},4`,
      `brandId,day,bytes\n${brand},2026-06-19,1.5`,
      `brandId,day,bytes\n"${brand},2026-06-19,4`,
      `brandId,day,bytes\n${brand},2026-06-19,4,extra`,
    ]) {
      const h = fixture(); h.schema.format = "csv"; h.schema.amountEncoding = "integer-string";
      h.setDownload(text, "text/csv");
      assert.equal((await runOxioDataShareReportCheck(h.options)).report.status, "unavailable");
    }
  });

  it("does not follow unconfirmed URLs, credential URLs, mismatched download IDs or content types", async () => {
    for (const url of [
      "https://unreviewed.example/private", "http://reports.provider.example/private",
      "https://user:password@reports.provider.example/private", `${origin}:444/private`, `${origin}/private#fragment`,
    ]) {
      const f = fixture();
      f.setRequestHook((call) => call.path.endsWith("/download")
        ? { data: [{ id: reportId, url }] } : f.defaultRequest(call));
      assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "unsafe_download");
      assert.deepEqual(f.downloads, []);
    }
    const f = fixture();
    f.setRequestHook((call) => call.path.endsWith("/download")
      ? { data: [{ id: foreignId, url: `${origin}/file` }] } : f.defaultRequest(call));
    assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "invalid_download");
    const g = fixture(); g.setDownload("[]", "text/html");
    assert.equal((await runOxioDataShareReportCheck(g.options)).report.reason, "invalid_download");
  });
});

describe("strict finite polls, pages, payloads and time budgets", () => {
  it("rejects nonfinite, zero, negative, fractional and oversized limits before any mutation", async () => {
    for (const value of [Infinity, NaN, 0, -1, 1.5, 11]) {
      const f = fixture(); f.options.limits = { maxPolls: value };
      assert.equal((await runOxioDataShareReportCheck(f.options)).report.reason, "invalid_limits");
      noMutation(f);
    }
  });

  it("has a finite poll cap; NEW jobs remain explicitly pending after cleanup", async () => {
    const f = fixture(); f.options.limits = { maxPolls: 3, pollDelayMs: 0 };
    f.setPageHook((call) => call.path === `${ROOT}/reports`
      ? { body: { data: [{ reportId, queryId, scheduleId, status: "NEW" }] } } : f.defaultPage(call));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "poll_limit");
    assert.equal(f.calls.filter((call) => call.method === "GET" && call.path === `${ROOT}/reports`).length, 4,
      "three polls and one final cleanup reconciliation");
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("late_creation_possible"));
    assert.equal(f.downloads.length, 0);
  });

  it("bounds report pagination and cycles without deleting unrelated resources", async () => {
    for (const mode of ["limit", "cycle", "cross-origin", "wrong-endpoint"] as const) {
      const f = fixture(); f.options.limits = { maxPages: 2 };
      let page = 0;
      f.setPageHook((call) => {
        if (!call.path.startsWith(`${ROOT}/reports`)) return f.defaultPage(call);
        page++;
        const next = mode === "limit" ? `${ROOT}/reports?page=${page}` :
          mode === "cycle" ? `${ROOT}/reports` :
            mode === "cross-origin" ? "https://private.example/v2/analytics/reports" : `${ROOT}/queries`;
        return { body: { data: [{ reportId: foreignId, queryId: foreignId, scheduleId: foreignId, status: "COMPLETED" }] }, next };
      });
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.status, "unavailable");
      assert.ok(["page_limit", "pagination_cycle", "unsafe_pagination"].includes(result.report.reason!));
      assert.ok(page <= 4, "each enumeration is bounded to two pages, including cleanup");
      assert.equal(result.cleanup.status, "pending-reconciliation");
      assert.ok(!deletions(f.calls).some((path) => path.includes(foreignId)));
    }
  });

  it("finds an exact report on a bounded next page and ignores mismatched relationships", async () => {
    const f = fixture();
    f.setPageHook((call) => {
      if (call.path === `${ROOT}/reports`) return { body: { data: [
        { reportId: foreignId, queryId: foreignId, scheduleId, status: "COMPLETED" },
      ] }, next: `${ROOT}/reports?page=2` };
      if (call.path === `${ROOT}/reports?page=2`) return { body: { data: f.reports } };
      return f.defaultPage(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.amount?.total, 30);
    assert.ok(!deletions(f.calls).some((path) => path.includes(foreignId)));
  });

  it("bounds hanging report requests and download size/row count", async () => {
    const f = fixture(); f.options.limits = { requestTimeoutMs: 5, cleanupTimeoutMs: 20 };
    f.setPageHook((call) => call.path === `${ROOT}/reports` ? new Promise(() => {}) : f.defaultPage(call));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "request_timeout");
    assert.equal(result.cleanup.status, "pending-reconciliation");
    const g = fixture(); g.options.limits = { maxDownloadBytes: 4 };
    assert.equal((await runOxioDataShareReportCheck(g.options)).report.reason, "invalid_download");
    const h = fixture(); h.options.limits = { maxRows: 1 };
    assert.equal((await runOxioDataShareReportCheck(h.options)).report.reason, "row_limit");
  });

  it("fails closed on malformed list envelopes, unknown statuses and duplicate own reports", async () => {
    for (const data of [
      { reports: [] },
      { data: [{ reportId, queryId, scheduleId, status: "RUNNING" }] },
      { data: [{ reportId, queryId, scheduleId, status: "COMPLETED" }, { reportId: foreignId, queryId, scheduleId, status: "COMPLETED" }] },
    ]) {
      const f = fixture();
      f.setPageHook((call) => call.path === `${ROOT}/reports` ? { body: data } : f.defaultPage(call));
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.status, "unavailable");
      assert.equal(f.downloads.length, 0);
      assert.equal(result.report.amount, null);
    }
  });
});

describe("uncertain mutation outcomes, exact ownership reconciliation and cleanup", () => {
  it("persists the run marker before each POST and records safe known resource IDs", async () => {
    const f = fixture();
    const ledger: DataShareReportCheckLedgerEntry[] = [];
    f.options.recordLedger = async (entry) => {
      ledger.push(entry);
      if (entry.phase === "before-query") {
        assert.equal(f.calls.length, 0);
        assert.match(entry.run.marker, /^one-data-usage-[0-9a-f-]{36}$/);
        assert.deepEqual(entry.run.queryIds, []);
      }
      if (entry.phase === "before-schedule") {
        assert.equal(f.calls.filter((call) => call.method === "POST").length, 1);
        assert.deepEqual(entry.run.queryIds, [queryId]);
        assert.deepEqual(entry.run.scheduleIds, []);
      }
      assert.ok(!JSON.stringify(entry).includes(brand));
      assert.ok(!JSON.stringify(entry).includes(origin));
    };
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(ledger[0].phase, "before-query");
    assert.equal(ledger.at(-1)?.phase, "finished");
    assert.ok(ledger.some((entry) => entry.phase === "query-known" && entry.run.queryIds[0] === queryId));
    assert.ok(ledger.some((entry) => entry.phase === "schedule-known" && entry.run.scheduleIds[0] === scheduleId));
    assert.ok(ledger.some((entry) => entry.phase === "reports-known" && entry.run.reportIds[0] === reportId));
    assert.deepEqual(ledger.at(-1)?.run, result.run);
    assert.deepEqual(ledger[0].run.queryIds, [], "ledger entries are immutable snapshots");
  });

  it("a failed durable write prevents that POST; a known query is still best-effort cleaned", async () => {
    for (const phase of ["before-query", "before-schedule"] as const) {
      const f = fixture();
      f.options.recordLedger = async (entry) => {
        if (entry.phase === phase) throw new Error("private persistence details");
      };
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.reason, "ledger_failed");
      assert.equal(f.calls.filter((call) => call.method === "POST").length, phase === "before-query" ? 0 : 1);
      assert.deepEqual(deletions(f.calls), phase === "before-query" ? [] : [`${ROOT}/queries/${queryId}`]);
      assert.ok(result.run?.marker);
      assert.ok(!JSON.stringify(result).includes("private"));
    }
  });

  it("no report ever observed remains pending even after acknowledged schedule/query deletion", async () => {
    const f = fixture(); f.options.limits = { maxPolls: 2, pollDelayMs: 0 };
    f.setPageHook((call) => call.path === `${ROOT}/reports` ? { body: { data: [] } } : f.defaultPage(call));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "poll_limit");
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("late_creation_possible"));
    assert.deepEqual(result.run?.queryIds, [queryId]);
    assert.deepEqual(result.run?.scheduleIds, [scheduleId]);
    assert.deepEqual(result.run?.reportIds, []);
    assert.deepEqual(deletions(f.calls), [`${ROOT}/schedules/${scheduleId}`, `${ROOT}/queries/${queryId}`]);
  });

  it("reconciles an uncertain query by unique name AND exact dates/template without retrying POST", async () => {
    const f = fixture();
    f.setRequestHook((call) => {
      if (call.method === "POST" && call.path === `${ROOT}/queries`) {
        f.defaultRequest(call);
        f.queries.unshift({ ...f.queries[0], queryId: foreignId, name: "pre-existing-query" });
        throw new Error("lost response with private details");
      }
      return f.defaultRequest(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "query_outcome_unknown");
    assert.equal(f.calls.filter((call) => call.method === "POST").length, 1);
    assert.deepEqual(deletions(f.calls), [`${ROOT}/queries/${queryId}`]);
    assert.equal(result.cleanup.status, "pending-reconciliation", "absence after uncertain POST is not proof of clean state");
    assert.deepEqual(result.cleanup.tracked, { queries: 1, schedules: 0, reports: 0 });
    assert.ok(result.run?.marker);
    assert.deepEqual(result.run?.queryIds, [queryId]);
  });

  it("missing query IDs are uncertain; mismatched dates/template or a missing reconciliation match are never deleted", async () => {
    for (const mode of ["missing", "dates", "template"] as const) {
      const f = fixture();
      f.setRequestHook((call) => {
        if (call.method === "POST" && call.path === `${ROOT}/queries`) {
          f.defaultRequest(call);
          if (mode === "missing") f.queries.length = 0;
          if (mode === "dates") f.queries[0].endTs = "2026-06-18T00:00:00.000Z";
          if (mode === "template") f.queries[0].templateId = foreignId;
          return { data: {} };
        }
        return f.defaultRequest(call);
      });
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.report.reason, "query_outcome_unknown");
      assert.equal(f.calls.filter((call) => call.method === "POST").length, 1);
      assert.deepEqual(deletions(f.calls), []);
      assert.equal(result.cleanup.status, "pending-reconciliation");
      assert.ok(result.cleanup.reasons.includes("ownership_ambiguous"));
    }
  });

  it("never treats a present but mismatched query ID as authority to delete a pre-existing query", async () => {
    const f = fixture();
    f.setRequestHook((call) => call.method === "POST"
      ? { data: { queryId: foreignId, name: "pre-existing-query" } } : f.defaultRequest(call));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.deepEqual(deletions(f.calls), []);
  });

  it("reconciles missing schedule IDs using exact own query/ONCE/start relationships; stops before deleting reports", async () => {
    const f = fixture();
    f.setRequestHook((call) => {
      const response = f.defaultRequest(call);
      if (call.method === "POST" && call.path === `${ROOT}/schedules`) {
        f.schedules.unshift({ scheduleId: foreignId, queryId: foreignId, scheduleType: "ONCE", startTs: now.toISOString() });
        return { ...response as Row, scheduleId: undefined };
      }
      return response;
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "schedule_outcome_unknown");
    assert.equal(f.calls.filter((call) => call.method === "POST" && call.path.endsWith("/schedules")).length, 1);
    assert.deepEqual(deletions(f.calls), [
      `${ROOT}/schedules/${scheduleId}`, `${ROOT}/reports/${reportId}`, `${ROOT}/queries/${queryId}`,
    ]);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.deepEqual(result.cleanup.tracked, { queries: 1, schedules: 1, reports: 1 });
  });

  it("an unobserved timed-out POST stays pending, with no retry or blind cleanup", async () => {
    const f = fixture(); f.options.limits = { requestTimeoutMs: 5 };
    f.setRequestHook((call) => call.method === "POST" ? new Promise(() => {}) : f.defaultRequest(call));
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.reason, "query_outcome_unknown");
    assert.equal(f.calls.filter((call) => call.method === "POST").length, 1);
    assert.deepEqual(deletions(f.calls), []);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("mutation_outcome_unknown"));
  });

  it("retains the query when a schedule might appear late after a lost schedule response", async () => {
    const f = fixture();
    f.setRequestHook((call) => {
      if (call.method === "POST" && call.path === `${ROOT}/schedules`) throw new Error("outcome unknown");
      return f.defaultRequest(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.deepEqual(deletions(f.calls), []);
    assert.ok(result.cleanup.reasons.includes("late_creation_possible"));
  });

  it("does not delete reports/query after a failed stop, and never hides cleanup failure", async () => {
    const f = fixture();
    f.setRequestHook((call) => {
      if (call.method === "DELETE" && call.path.includes("/schedules/")) throw new Error("private cleanup response");
      return f.defaultRequest(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.report.status, "validated", "validated data and cleanup status are independent");
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("cleanup_failed"));
    assert.deepEqual(deletions(f.calls), [`${ROOT}/schedules/${scheduleId}`]);
    assert.ok(!JSON.stringify(result).includes("private"));
  });

  it("records failed report/query deletion and unacknowledged deletion as pending, not clean", async () => {
    for (const collection of ["reports", "queries", "schedules"]) {
      const f = fixture();
      f.setRequestHook((call) => call.method === "DELETE" && call.path.includes(`/${collection}/`)
        ? { success: false, private: "not for output" } : f.defaultRequest(call));
      const result = await runOxioDataShareReportCheck(f.options);
      assert.equal(result.cleanup.status, "pending-reconciliation");
      assert.ok(result.cleanup.reasons.includes("cleanup_failed"));
      assert.ok(!JSON.stringify(result).includes("not for output"));
    }
  });

  it("cleans additional own reports discovered after stopping the schedule, without claiming a NEW job is clean", async () => {
    const f = fixture();
    let stopped = false;
    f.setRequestHook((call) => {
      if (call.method === "DELETE" && call.path.includes("/schedules/")) stopped = true;
      return f.defaultRequest(call);
    });
    f.setPageHook((call) => {
      if (call.path === `${ROOT}/reports` && stopped) return { body: { data: [
        ...f.reports, { reportId: foreignId, queryId, scheduleId, status: "NEW" },
      ] } };
      return f.defaultPage(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("late_creation_possible"));
    assert.ok(deletions(f.calls).includes(`${ROOT}/reports/${foreignId}`));
    assert.equal(result.cleanup.tracked.reports, 2);
  });

  it("cleanup inventory failures preserve ownership relationships and remain pending", async () => {
    const f = fixture();
    f.setPageHook((call) => {
      if (call.path === `${ROOT}/schedules`) throw new Error("private inventory failure");
      return f.defaultPage(call);
    });
    const result = await runOxioDataShareReportCheck(f.options);
    assert.equal(result.cleanup.status, "pending-reconciliation");
    assert.ok(result.cleanup.reasons.includes("reconciliation_failed"));
    assert.ok(deletions(f.calls).includes(`${ROOT}/schedules/${scheduleId}`));
    assert.ok(!deletions(f.calls).includes(`${ROOT}/queries/${queryId}`));
  });
});