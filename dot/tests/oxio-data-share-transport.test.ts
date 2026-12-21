import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DataShareTransport } from "../server/oxio-data-share";
import {
  createDataShareTransport,
  discoverLiveDataShareTemplates,
  safeAnalyticsPath,
  DataShareTransportError,
  DATA_SHARE_API_ORIGIN,
  DATA_SHARE_TEMPLATES_PATH,
  DATA_SHARE_REQUEST_TIMEOUT_MS,
  DATA_SHARE_MAX_JSON_BYTES,
  DATA_SHARE_MAX_DOWNLOAD_BYTES,
} from "../server/oxio-data-share-transport";

// Test-only credentials; never consult or display the workspace's secrets.
const credentials = Object.freeze({
  OXIO_PROD_DATA_API_KEY: "test-only-data-key",
  OXIO_PROD_DATA_API_TOKEN: "test-only-data-token",
  OXIO_DATA_SHARE_DOWNLOAD_ORIGINS: "https://download.example,https://reports.example",
});
const first = { templateId: "11111111-1111-4111-8111-111111111111", description: "Data Usage" };
const second = { templateId: "22222222-2222-4222-8222-222222222222", description: "Voice Usage" };

function json(body: unknown, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function fakeFetch(callback: (url: string, init: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input, init) => callback(String(input), init ?? {})) as typeof fetch;
}

function transportFor(
  callback: (url: string, init: RequestInit) => Response | Promise<Response>,
  env: Readonly<Record<string, string | undefined>> = credentials,
): DataShareTransport {
  return createDataShareTransport({ env, fetch: fakeFetch(callback) });
}

function pages(callback: (path: string) => { body: unknown; next?: string }): DataShareTransport {
  return {
    async request() { throw new Error("requestPage must be preferred"); },
    async requestPage(method, path) {
      assert.equal(method, "GET");
      return callback(path);
    },
    async download() { throw new Error("discovery must not download"); },
  };
}

async function safeRejection(
  action: Promise<unknown>,
  match: RegExp,
  forbidden: string[] = [],
): Promise<DataShareTransportError> {
  let captured: DataShareTransportError | undefined;
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof DataShareTransportError);
    assert.match(error.message, match);
    const rendered = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    for (const value of forbidden) assert.ok(!rendered.includes(value));
    assert.equal(Object.hasOwn(error, "cause"), false);
    assert.equal(Object.hasOwn(error, "body"), false);
    assert.ok(Object.keys(error.metadata).every((key) => ["status", "contentType", "hasNext"].includes(key)));
    captured = error;
    return true;
  });
  return captured!;
}

describe("dedicated production Data Share transport", () => {
  it("selects only dedicated credentials, fixes the origin, and never mutates configuration", async () => {
    const env = Object.freeze({
      ...credentials,
      OXIO_KEY: "ignored-staging-key",
      OXIO_AUTH_TOKEN: "ignored-staging-token",
      OXIO_PROD_KEY: "ignored-activation-key",
      OXIO_PROD_AUTH_TOKEN: "ignored-activation-token",
      OXIO_ENV: "staging",
      OXIO_BASE_URL: "https://attacker.example",
      OXIO_PROD_BASE_URL: "https://api-staging.brandvno.com",
    });
    const before = { ...env };
    let calls = 0;
    const transport = transportFor((url, init) => {
      calls++;
      assert.equal(url, `${DATA_SHARE_API_ORIGIN}${DATA_SHARE_TEMPLATES_PATH}`);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(new Headers(init.headers).get("authorization"),
        `Basic ${Buffer.from(`${credentials.OXIO_PROD_DATA_API_KEY}:${credentials.OXIO_PROD_DATA_API_TOKEN}`).toString("base64")}`);
      return json({ templates: [first] });
    }, env);
    assert.deepEqual(await transport.request("GET", DATA_SHARE_TEMPLATES_PATH), { templates: [first] });
    assert.equal(calls, 1);
    assert.deepEqual(env, before);
  });

  it("normalizes surrounding secret whitespace without modifying stored configuration", async () => {
    const env = {
      ...credentials,
      OXIO_PROD_DATA_API_KEY: ` ${credentials.OXIO_PROD_DATA_API_KEY}\n`,
      OXIO_PROD_DATA_API_TOKEN: `\t${credentials.OXIO_PROD_DATA_API_TOKEN} `,
    };
    const before = { ...env };
    const transport = transportFor((_url, init) => {
      assert.equal((init.headers as Record<string, string>).Authorization,
        `Basic ${Buffer.from(`${credentials.OXIO_PROD_DATA_API_KEY}:${credentials.OXIO_PROD_DATA_API_TOKEN}`).toString("base64")}`);
      return new Response('{"data":[]}', { headers: { "content-type": "application/json" } });
    }, env);
    await transport.request("GET", "/v2/analytics/templates");
    assert.deepEqual(env, before);
  });

  it("fails before any fetch if either dedicated credential is absent or invalid", () => {
    const unrelated = {
      OXIO_KEY: "ignored", OXIO_AUTH_TOKEN: "ignored",
      OXIO_PROD_KEY: "ignored", OXIO_PROD_AUTH_TOKEN: "ignored",
    };
    for (const env of [
      unrelated,
      { ...unrelated, OXIO_PROD_DATA_API_KEY: "test-key" },
      { ...unrelated, OXIO_PROD_DATA_API_TOKEN: "test-token" },
      { ...credentials, OXIO_PROD_DATA_API_KEY: "" },
      { ...credentials, OXIO_PROD_DATA_API_TOKEN: "  " },
      { ...credentials, OXIO_PROD_DATA_API_KEY: "bad:key" },
      { ...credentials, OXIO_PROD_DATA_API_TOKEN: "bad\nvalue" },
    ]) {
      assert.throws(() => transportFor(() => {
        assert.fail("no credential fallback or fetch is allowed");
      }, env), DataShareTransportError);
    }
  });

  it("does not retry HTTP 500 and exposes only safe response metadata", async () => {
    let calls = 0;
    let cancelled = false;
    const marker = "test-only-sensitive-response";
    const signedUrl = "https://download.example/report?signature=test-only-signature";
    const transport = transportFor(() => {
      calls++;
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(marker)); },
        cancel() { cancelled = true; },
      }), {
        status: 500,
        headers: { "content-type": `application/json; private=${marker}`, "x-next": signedUrl },
      });
    });
    const error = await safeRejection(discoverLiveDataShareTemplates(transport), /request failed/,
      [marker, signedUrl, credentials.OXIO_PROD_DATA_API_KEY, credentials.OXIO_PROD_DATA_API_TOKEN]);
    assert.equal(calls, 1);
    assert.equal(cancelled, true);
    assert.deepEqual(error.metadata, { status: 500, contentType: "json", hasNext: true });
    assert.ok(Object.isFrozen(error.metadata));
  });

  it("sanitizes network exceptions rather than preserving their messages or causes", async () => {
    const marker = "test-only-network-secret";
    const transport = transportFor(() => { throw new Error(`fetch ${marker} https://download.example/?sig=${marker}`); });
    const error = await safeRejection(transport.request("GET", DATA_SHARE_TEMPLATES_PATH),
      /could not be completed/, [marker, "https://download.example"]);
    assert.deepEqual(error.metadata, {});
  });

  it("enforces the eight-second timeout even when a fetch ignores its signal", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let signal: AbortSignal | undefined;
    const transport = transportFor((_url, init) => {
      signal = init.signal as AbortSignal;
      return new Promise<Response>(() => {});
    });
    const request = safeRejection(transport.request("GET", DATA_SHARE_TEMPLATES_PATH), /timed out/);
    context.mock.timers.tick(DATA_SHARE_REQUEST_TIMEOUT_MS - 1);
    assert.equal(signal?.aborted, false);
    context.mock.timers.tick(1);
    await request;
    assert.equal(signal?.aborted, true);
  });

  it("keeps the timeout active while reading the response stream", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let cancelled = false;
    const transport = transportFor(() => new Response(new ReadableStream({
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "application/json" } }));
    const request = safeRejection(transport.request("GET", DATA_SHARE_TEMPLATES_PATH), /timed out/);
    await Promise.resolve();
    await Promise.resolve();
    context.mock.timers.tick(DATA_SHARE_REQUEST_TIMEOUT_MS);
    const error = await request;
    assert.equal(cancelled, true);
    assert.deepEqual(error.metadata, { status: 200, contentType: "json", hasNext: false });
  });

  it("rejects redirects including a fetch implementation that follows despite policy", async () => {
    await safeRejection(transportFor(() => new Response(null, {
      status: 302, headers: { location: "https://attacker.example/?secret=test-only" },
    })).request("GET", DATA_SHARE_TEMPLATES_PATH), /redirects are forbidden/, ["attacker.example"]);
    const response = json({ templates: [first] });
    Object.defineProperty(response, "redirected", { value: true });
    await safeRejection(transportFor(() => response).request("GET", DATA_SHARE_TEMPLATES_PATH),
      /redirects are forbidden/);
  });

  it("requires JSON, rejects malformed JSON, and categorizes rather than echoing content types", async () => {
    for (const type of [undefined, "text/html; private=test-only-type", "text/plain", "application/problem+json"]) {
      const response = new Response("test-only-body", { headers: type ? { "content-type": type } : {} });
      if (type === undefined) response.headers.delete("content-type");
      const error = await safeRejection(transportFor(() => response).request("GET", DATA_SHARE_TEMPLATES_PATH),
        /content type/, ["test-only-type", "test-only-body", "application/problem+json"]);
      assert.equal(error.metadata.contentType,
        type === undefined ? "missing" : type.startsWith("text/html") ? "html" : type === "text/plain" ? "text" : "json");
    }
    await safeRejection(transportFor(() => new Response("test-only-invalid-json", {
      headers: { "content-type": "application/json" },
    })).request("GET", DATA_SHARE_TEMPLATES_PATH), /not valid JSON/, ["test-only-invalid-json"]);
  });

  it("bounds JSON by declared and streamed size and cancels excess streams", async () => {
    await safeRejection(transportFor(() => json({}, {
      "content-length": String(DATA_SHARE_MAX_JSON_BYTES + 1),
    })).request("GET", DATA_SHARE_TEMPLATES_PATH), /size limit/);
    let cancelled = false;
    let aborted = false;
    const transport = transportFor((_url, init) => {
      init.signal?.addEventListener("abort", () => { aborted = true; });
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(DATA_SHARE_MAX_JSON_BYTES + 1)); },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "application/json" } });
    });
    await safeRejection(transport.request("GET", DATA_SHARE_TEMPLATES_PATH), /size limit/);
    assert.equal(cancelled, true);
    assert.equal(aborted, true);
  });

  it("permits bodyless 204 cleanup and serializes JSON mutation requests", async () => {
    const transport = transportFor((_url, init) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      assert.equal(init.body, JSON.stringify({ query: { templateId: first.templateId } }));
      assert.equal(new Headers(init.headers).get("content-type"), "application/json");
      return json({ data: { queryId: first.templateId } });
    });
    assert.equal(await transport.request("DELETE", `/v2/analytics/queries/${first.templateId}`), null);
    await transport.request("POST", "/v2/analytics/queries", { query: { templateId: first.templateId } });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await safeRejection(transport.request("POST", "/v2/analytics/queries", circular), /not JSON serializable/);
  });
});

describe("complete bounded template discovery", () => {
  it("follows validated x-next and returns only template IDs and descriptions", async () => {
    const calls: string[] = [];
    const transport = transportFor((url) => {
      calls.push(url);
      if (calls.length === 1) return json({ templates: [{ ...first, internal: "not-returned" }] }, {
        "x-next": `${DATA_SHARE_API_ORIGIN}${DATA_SHARE_TEMPLATES_PATH}?page=2`,
      });
      return json({ templates: [second] });
    });
    assert.deepEqual(await discoverLiveDataShareTemplates(transport),
      { templates: [first, second], pageCount: 2 });
    assert.deepEqual(calls, [
      `${DATA_SHARE_API_ORIGIN}${DATA_SHARE_TEMPLATES_PATH}`,
      `${DATA_SHARE_API_ORIGIN}${DATA_SHARE_TEMPLATES_PATH}?page=2`,
    ]);
  });

  it("supports strict data envelopes and body pagination for the request-only seam", async () => {
    let calls = 0;
    const transport: DataShareTransport = {
      async request(method, path) {
        assert.equal(method, "GET");
        calls++;
        return path.includes("page=2")
          ? { data: [second] }
          : { data: [first], next: "?page=2" };
      },
      async download() { assert.fail("discovery must not download"); },
    };
    assert.deepEqual(await discoverLiveDataShareTemplates(transport),
      { templates: [first, second], pageCount: 2 });
    assert.equal(calls, 2);
  });

  it("allows exactly ten total pages when page ten is terminal", async () => {
    let calls = 0;
    const transport = pages(() => {
      calls++;
      return { body: { templates: [] }, next: calls < 10 ? `?page=${calls + 1}` : undefined };
    });
    assert.deepEqual(await discoverLiveDataShareTemplates(transport), { templates: [], pageCount: 10 });
    assert.equal(calls, 10);
  });

  it("fails rather than returning truncated results if an eleventh page exists", async () => {
    let calls = 0;
    const transport = pages(() => {
      calls++;
      return { body: { templates: [] }, next: `?page=${calls + 1}` };
    });
    await safeRejection(discoverLiveDataShareTemplates(transport), /page limit/);
    assert.equal(calls, 10);
  });

  it("detects cycles including a return to the initial page before another request", async () => {
    let calls = 0;
    await safeRejection(discoverLiveDataShareTemplates(pages(() => {
      calls++;
      return { body: { templates: [] }, next: DATA_SHARE_TEMPLATES_PATH };
    })), /cycle/);
    assert.equal(calls, 1);
  });

  for (const next of [
    "https://attacker.example/v2/analytics/templates?secret=test-only",
    "http://api.brandvno.com/v2/analytics/templates",
    "/v2/analytics/reports?page=2",
    "/v2/analytics/templates/11111111-1111-4111-8111-111111111111",
    "/v2/analytics/templates/",
    "/v2/analytics/reports/../templates",
    "/v2/analytics/%74emplates",
    "https://test-user:test-password@api.brandvno.com/v2/analytics/templates",
    "//api.brandvno.com/v2/analytics/templates",
    "/v2/analytics/templates#fragment",
    "https://api.brandvno.com:444/v2/analytics/templates",
    " https://api.brandvno.com/v2/analytics/templates ",
    "",
  ]) {
    it("rejects unsafe or changed pagination without following it", async () => {
      let calls = 0;
      await safeRejection(discoverLiveDataShareTemplates(pages(() => {
        calls++;
        return { body: { templates: [] }, next };
      })), /pagination|analytics URL/, [next || "test-only-unmatched"]);
      assert.equal(calls, 1);
    });
  }

  it("rejects malformed, ambiguous, or conflicting pagination markers", async () => {
    for (const body of [
      { templates: [], next: 2 },
      { templates: [], next: null },
      { templates: [], next: "" },
      { templates: [], next: "?page=2", xNext: "?page=3" },
    ]) {
      await safeRejection(discoverLiveDataShareTemplates(pages(() => ({ body }))), /pagination/);
    }
    await safeRejection(discoverLiveDataShareTemplates(pages(() => ({
      body: { templates: [], next: "?page=3" }, next: "?page=2",
    }))), /conflicting/);
  });

  it("requires valid envelopes and every row to conform, without alias guessing or silent empty fallback", async () => {
    for (const body of [
      null, [], {}, { templates: null }, { templates: {} },
      { templates: [], data: [] },
      { templates: [null] }, { templates: [[]] },
      { templates: [{ id: first.templateId, name: "Data Usage" }] },
      { templates: [{ ...first, templateId: "not-a-uuid" }] },
      { templates: [{ ...first, description: 42 }] },
      { templates: [{ ...first, description: "  " }] },
      { templates: [{ ...first, description: "Data\nUsage" }] },
    ]) {
      await safeRejection(discoverLiveDataShareTemplates(pages(() => ({ body }))), /invalid template/);
    }
  });

  it("fails on duplicate IDs and on a malformed later page instead of returning partial results", async () => {
    let calls = 0;
    await safeRejection(discoverLiveDataShareTemplates(pages(() => {
      calls++;
      return {
        body: { templates: [first] },
        next: calls === 1 ? "?page=2" : undefined,
      };
    })), /duplicate template ID/);
    calls = 0;
    await safeRejection(discoverLiveDataShareTemplates(pages(() => {
      calls++;
      return calls === 1 ? { body: { templates: [first] }, next: "?page=2" } : { body: {} };
    })), /invalid template/);
    assert.equal(calls, 2);
  });

  it("sanitizes errors from an injected discovery transport", async () => {
    const marker = "test-only-injected-secret";
    const transport = pages(() => { throw new Error(marker); });
    await safeRejection(discoverLiveDataShareTemplates(transport), /could not be completed/, [marker]);
  });
});

describe("Data Share download safety", () => {
  it("downloads from an exact allowlisted HTTPS origin without authorization or credentials", async () => {
    const signedUrl = "https://download.example/reports/report.csv?signature=test-only";
    let calls = 0;
    const transport = transportFor((url, init) => {
      calls++;
      assert.equal(url, signedUrl);
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(new Headers(init.headers).has("authorization"), false);
      assert.equal(new Headers(init.headers).has("cookie"), false);
      return new Response("lineId,bytes\nline-1,1\n", { headers: { "content-type": "text/csv; charset=utf-8" } });
    });
    assert.deepEqual(await transport.download(signedUrl),
      { text: "lineId,bytes\nline-1,1\n", contentType: "text/csv; charset=utf-8" });
    assert.equal(calls, 1);
  });

  it("requires an exact HTTPS-origin allowlist but discovery works without a download allowlist", async () => {
    const env = { ...credentials, OXIO_DATA_SHARE_DOWNLOAD_ORIGINS: undefined };
    const transport = transportFor(() => json({ templates: [] }), env);
    assert.deepEqual(await discoverLiveDataShareTemplates(transport), { templates: [], pageCount: 1 });
    await safeRejection(transport.download("https://download.example/report"), /not configured/);
    for (const origin of [
      "http://download.example", "https://download.example/", "https://download.example/path",
      "https://*.example", "https://user:pass@download.example", "https://download.example:443",
      "https://download.example:444", "https://download.example?secret=test-only", "https://download.example,",
    ]) {
      const t = transportFor(() => { assert.fail("invalid allowlists must not fetch"); },
        { ...credentials, OXIO_DATA_SHARE_DOWNLOAD_ORIGINS: origin });
      await safeRejection(t.download("https://download.example/report"), /invalid download origin allowlist/, [origin]);
    }
  });

  it("rejects unsafe destinations without issuing any request", async () => {
    const transport = transportFor(() => { assert.fail("unsafe downloads must not fetch"); });
    for (const url of [
      "http://download.example/report.csv", "https://download.example.evil.example/report.csv",
      "https://not-allowlisted.example/report.csv", "https://download.example:444/report.csv",
      "https://download.example:443/report.csv", "https://user:password@download.example/report.csv",
      "https://download.example/report.csv#secret", "//download.example/report.csv",
      "https:\\\\download.example\\report.csv", "not a URL",
    ]) {
      await safeRejection(transport.download(url), /download URL/, [url]);
    }
  });

  it("forbids redirects and sanitizes signed-URL network errors", async () => {
    const signedUrl = "https://download.example/report.csv?signature=test-only-private";
    await safeRejection(transportFor(() => new Response(null, {
      status: 307, headers: { location: "https://not-allowlisted.example/report.csv" },
    })).download(signedUrl), /redirects are forbidden/, [signedUrl, "not-allowlisted.example"]);
    await safeRejection(transportFor(() => { throw new Error(signedUrl); }).download(signedUrl),
      /could not be completed/, [signedUrl, "test-only-private"]);
  });

  it("requires a supported explicit CSV/JSON media type", async () => {
    for (const type of [undefined, "text/plain", "text/html", "application/octet-stream", "text/csv-unsafe"]) {
      const response = new Response("test-only-download-body", { headers: type ? { "content-type": type } : {} });
      if (type === undefined) response.headers.delete("content-type");
      await safeRejection(transportFor(() => response).download("https://download.example/report"),
        /content type/, ["test-only-download-body"]);
    }
    for (const type of ["application/json", "application/csv", "text/csv"]) {
      const result = await transportFor(() => new Response("[]", {
        headers: { "content-type": type },
      })).download("https://reports.example/report");
      assert.equal(result.contentType, type);
    }
  });

  it("rejects declared or streamed excess bytes, cancels the stream, and aborts the request", async () => {
    await safeRejection(transportFor(() => new Response("csv", { headers: {
      "content-type": "text/csv", "content-length": String(DATA_SHARE_MAX_DOWNLOAD_BYTES + 1),
    } })).download("https://download.example/report"), /size limit/);
    let cancelled = false;
    let signal: AbortSignal | undefined;
    let reads = 0;
    const transport = transportFor((_url, init) => {
      signal = init.signal as AbortSignal;
      return new Response(new ReadableStream({
        pull(controller) {
          reads++;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "text/csv", "content-length": "1" } });
    });
    await safeRejection(transport.download("https://download.example/report?signature=test-only"),
      /size limit/, ["signature=test-only"]);
    assert.equal(cancelled, true);
    assert.equal(signal?.aborted, true);
    assert.ok(reads <= 27);
  });

  it("rejects malformed lengths, missing bodies, invalid UTF-8, and HTTP failures safely", async () => {
    for (const length of ["-1", "NaN", "1.5", "999999999999999999999999"]) {
      await safeRejection(transportFor(() => new Response("csv", { headers: {
        "content-type": "text/csv", "content-length": length,
      } })).download("https://download.example/report"), /content length/);
    }
    await safeRejection(transportFor(() => new Response(null, {
      headers: { "content-type": "text/csv" },
    })).download("https://download.example/report"), /no body/);
    await safeRejection(transportFor(() => new Response(new Uint8Array([0xff]), {
      headers: { "content-type": "text/csv" },
    })).download("https://download.example/report"), /UTF-8/);
    const error = await safeRejection(transportFor(() => new Response("test-only-download-error", {
      status: 500, headers: { "content-type": "text/html" },
    })).download("https://download.example/report?signature=test-only"), /request failed/,
    ["test-only-download-error", "signature=test-only"]);
    assert.deepEqual(error.metadata, { status: 500, contentType: "html", hasNext: false });
  });
});

describe("safeAnalyticsPath", () => {
  it("uses the fixed production origin for old collectors without accepting other origins or endpoints", () => {
    assert.equal(safeAnalyticsPath(`${DATA_SHARE_API_ORIGIN}/v2/analytics/reports?page=2`),
      "/v2/analytics/reports?page=2");
    assert.equal(safeAnalyticsPath("?page=2", DATA_SHARE_TEMPLATES_PATH),
      `${DATA_SHARE_TEMPLATES_PATH}?page=2`);
    for (const value of ["/v2/lines", "/v2/analytics/../lines", "https://api-staging.brandvno.com/v2/analytics/templates"]) {
      assert.throws(() => safeAnalyticsPath(value), DataShareTransportError);
    }
  });
});