import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectOxioDataShareUsage,
  discoverDataShareTemplates,
  parseDataShareReport,
  type DataShareTransport,
} from "../server/oxio-data-share";

const id = "11111111-1111-4111-8111-111111111111";
const id2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const id3 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("OXIO Data Share contract", () => {
  it("requires one exact named template for every usage kind", () => {
    assert.deepEqual(discoverDataShareTemplates({
      data: [
        { description: "Data Usage", templateId: id },
        { description: "Devices", templateId: "22222222-2222-4222-8222-222222222222" },
        { description: "Line Daily Network App Activity", templateId: "33333333-3333-4333-8333-333333333333" },
        { description: "Line Geo Features", templateId: "44444444-4444-4444-8444-444444444444" },
        { description: "Lines", templateId: "55555555-5555-4555-8555-555555555555" },
        { description: "Lines Predicted Inactive (14D)", templateId: "66666666-6666-4666-8666-666666666666" },
        { description: "SMS Usage", templateId: id3 },
        { description: "User Plans", templateId: "77777777-7777-4777-8777-777777777777" },
        { description: "Voice Usage", templateId: id2 },
      ],
    }), { "Data Usage": id, "Voice Usage": id2, "SMS Usage": id3 });
    assert.throws(() => discoverDataShareTemplates({
      templates: [{ name: "Data Usage", id }, { name: "Data Usage", id: id2 }],
    }));
  });

  it("normalizes strict charged JSON and exact line matches", () => {
    const rows = parseDataShareReport(JSON.stringify([
      { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, bytes: 1048576 },
      { lineId: "line-10", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, bytes: 1048576 },
    ]), "Data Usage", "line-1");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, 1);
    assert.equal(rows[0].unit, "MB");
    assert.throws(() => parseDataShareReport(JSON.stringify([
      { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, bytes: 1 },
    ]), "Voice Usage", "line-1"));

    const sameAmountDistinctRows = parseDataShareReport(JSON.stringify([
      { eventId: "a", lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, bytes: 1 },
      { eventId: "b", lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, bytes: 1 },
    ]), "Data Usage", "line-1");
    assert.notEqual(sameAmountDistinctRows[0].eventKey, sameAmountDistinctRows[1].eventKey);
    assert.equal(
      parseDataShareReport(JSON.stringify([
        { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: false, seconds: 100, direction: "MO" },
        { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, seconds: 60, direction: "MT" },
      ]), "Voice Usage", "line-1").length,
      0,
    );
    assert.throws(() => parseDataShareReport(JSON.stringify([
      { lineId: "line-1", consumptionDate: "2026-01-03T00:00:00Z", isBalanceDeducted: true, bytes: 1 },
    ]), "Data Usage", "line-1", {
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-02T00:00:00Z"),
    }), /outside requested date range/);
    assert.throws(() => parseDataShareReport(JSON.stringify([
      { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, seconds: 60 },
    ]), "Voice Usage", "line-1"), /invalid Voice Usage direction/);
    assert.throws(() => parseDataShareReport(JSON.stringify([
      { lineId: "line-1", consumptionDate: "2026-01-01T00:00:00Z", isBalanceDeducted: true, messageCount: 1, direction: "UNKNOWN" },
    ]), "SMS Usage", "line-1"), /invalid SMS Usage direction/);
  });

  it("uses OpenAPI envelopes, polls with a bound, downloads, and cleans every mutation", async () => {
    process.env.OXIO_DATA_SHARE_DOWNLOAD_ORIGINS = "https://download.example";
    const calls: string[] = [];
    let reportPolls = 0;
    let downloads = 0;
    const transport: DataShareTransport = {
      async request(method, path) {
        calls.push(`${method} ${path}`);
        if (path.endsWith("/templates")) return { templates: [{ name: "Data Usage", id }, { name: "Voice Usage", id: id2 }, { name: "SMS Usage", id: id3 }] };
        if (method === "POST" && path.endsWith("/queries")) return { data: { queryId: id } };
        if (method === "POST" && path.endsWith("/schedules")) return { scheduleId: id2 };
        if (path.endsWith("/reports")) {
          reportPolls++;
          return { data: reportPolls < 2 ? [] : [{ reportId: id3, queryId: id, scheduleId: id2, status: "COMPLETED" }] };
        }
        if (method === "DELETE") return { success: true };
        if (path.includes("/download")) return { data: [{ id: id3, url: "https://download.example/report.csv" }] };
        throw new Error(`unexpected ${method} ${path}`);
      },
      async download() {
        downloads++;
        const field = downloads === 1 ? "bytes" : downloads === 2 ? "seconds,direction" : "messageCount,direction";
        const value = downloads === 1 ? "1048576" : downloads === 2 ? "60,MO" : "1,MO";
        return { contentType: "text/csv", text: `lineId,consumptionDate,isBalanceDeducted,${field}\nline-1,2026-01-01T00:00:00Z,true,${value}\n` };
      },
      sleep: async () => {},
    };
    const records = await collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-02T00:00:00Z"),
      transport, maxPolls: 2, pollDelayMs: 1,
    });
    assert.equal(records.length, 3);
    assert.equal(calls.filter((call) => call.startsWith("DELETE")).length, 3);
  });

  it("uses header pagination and rejects cross-origin pagination", async () => {
    const transport: DataShareTransport = {
      async request() { throw new Error("requestPage should be used"); },
      async requestPage(_method, path) {
        if (path.endsWith("/templates")) {
          return { body: { data: [{ description: "Data Usage", templateId: id }] }, next: "/v2/analytics/templates?page=2" };
        }
        if (path.includes("page=2")) {
          return { body: { data: [{ description: "Voice Usage", templateId: id2 }, { description: "SMS Usage", templateId: id3 }] } };
        }
        throw new Error(`unexpected ${path}`);
      },
      async download() { throw new Error("must not download"); },
    };
    await assert.rejects(collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01"), end: new Date("2026-01-02"), transport,
    }), /requestPage should be used/);

    transport.requestPage = async () => ({
      body: { data: [{ description: "Data Usage", templateId: id }] },
      next: "https://attacker.example/templates",
    });
    await assert.rejects(collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01"), end: new Date("2026-01-02"), transport,
    }), /cross-origin/);

    transport.requestPage = async (_method, path) => ({
      body: { data: [{ description: "Data Usage", templateId: id }] },
      next: path,
    });
    await assert.rejects(collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01"), end: new Date("2026-01-02"), transport,
    }), /cycle detected/);
  });

  it("cleans a failed report before surfacing the provider failure", async () => {
    const deleted: string[] = [];
    const transport: DataShareTransport = {
      async request(method, path) {
        if (path.endsWith("/templates")) return { data: [
          { description: "Data Usage", templateId: id },
          { description: "Voice Usage", templateId: id2 },
          { description: "SMS Usage", templateId: id3 },
        ] };
        if (method === "POST" && path.endsWith("/queries")) return { data: { queryId: id } };
        if (method === "POST" && path.endsWith("/schedules")) return { scheduleId: id2 };
        if (path.endsWith("/reports")) return { data: [{ reportId: id3, queryId: id, scheduleId: id2, status: "FAILED" }] };
        if (method === "DELETE") { deleted.push(path); return { success: true }; }
        throw new Error(`unexpected ${method} ${path}`);
      },
      async download() { throw new Error("must not download"); },
    };
    await assert.rejects(collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01"), end: new Date("2026-01-02"), transport,
    }), /generation failed/);
    assert.deepEqual(deleted, [
      `/v2/analytics/reports/${id3}`,
      `/v2/analytics/schedules/${id2}`,
      `/v2/analytics/queries/${id}`,
    ]);
  });

  it("fails closed on insecure downloads and surfaces cleanup failures", async () => {
    process.env.OXIO_DATA_SHARE_DOWNLOAD_ORIGINS = "https://download.example";
    const transport: DataShareTransport = {
      async request(method, path) {
        if (path.endsWith("/templates")) return { templates: [{ name: "Data Usage", id }, { name: "Voice Usage", id: id2 }, { name: "SMS Usage", id: id3 }] };
        if (method === "POST" && path.endsWith("/queries")) return { data: { queryId: id } };
        if (method === "POST" && path.endsWith("/schedules")) return { data: { scheduleId: id2 } };
        if (path.endsWith("/reports")) return { data: [{ reportId: id3, queryId: id, scheduleId: id2, status: "COMPLETED" }] };
        if (path.includes("/download")) return { data: [{ url: "http://not-https.example/report" }] };
        throw new Error("cleanup unavailable");
      },
      async download() { throw new Error("must not download"); },
    };
    await assert.rejects(collectOxioDataShareUsage({
      lineId: "line-1", start: new Date("2026-01-01"), end: new Date("2026-01-02"), transport,
    }), (error: unknown) => error instanceof Error && "cleanupErrors" in error);
  });
});