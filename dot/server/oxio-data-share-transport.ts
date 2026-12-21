import type { DataShareTransport } from "./oxio-data-share";

export const DATA_SHARE_API_ORIGIN = "https://api.brandvno.com";
export const DATA_SHARE_TEMPLATES_PATH = "/v2/analytics/templates";
export const DATA_SHARE_REQUEST_TIMEOUT_MS = 8_000;
export const DATA_SHARE_MAX_JSON_BYTES = 1024 * 1024;
export const DATA_SHARE_MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const DATA_SHARE_MAX_TEMPLATE_PAGES = 10;

type ContentTypeCategory = "json" | "csv" | "html" | "text" | "other" | "missing";
export interface DataShareSafeMetadata {
  status?: number;
  contentType?: ContentTypeCategory;
  hasNext?: boolean;
}

/** Never attach provider bodies, URLs, credentials, or underlying exceptions. */
export class DataShareTransportError extends Error {
  readonly metadata: Readonly<DataShareSafeMetadata>;

  constructor(message: string, metadata: DataShareSafeMetadata = {}) {
    const details = [
      metadata.status === undefined ? undefined : `status=${metadata.status}`,
      metadata.contentType === undefined ? undefined : `content-type-category=${metadata.contentType}`,
      metadata.hasNext === undefined ? undefined : `next-header-present=${metadata.hasNext}`,
    ].filter((value) => value !== undefined);
    super(`Dot Data Share: ${message}${details.length ? ` (${details.join(", ")})` : ""}`);
    this.name = "DataShareTransportError";
    this.metadata = Object.freeze({ ...metadata });
  }
}

function fail(message: string, metadata?: DataShareSafeMetadata): never {
  throw new DataShareTransportError(message, metadata);
}

/**
 * Fixed production origin, analytics namespace only. When an endpoint is
 * supplied, pagination may change the query string but not the endpoint.
 */
export function safeAnalyticsPath(value: string, endpointPath?: string): string {
  if (typeof value !== "string" || !value || value.length > 16_384 ||
    value !== value.trim() || /[\u0000-\u0020\u007f\\#]/.test(value) ||
    value.startsWith("//") ||
    !(value.startsWith("/") || (endpointPath && value.startsWith("?")) ||
      value.startsWith(`${DATA_SHARE_API_ORIGIN}/`))) {
    fail("invalid analytics URL");
  }
  let url: URL;
  try {
    url = new URL(value, `${DATA_SHARE_API_ORIGIN}${endpointPath ?? "/"}`);
  } catch {
    fail("invalid analytics URL");
  }
  const rawPath = value.startsWith(DATA_SHARE_API_ORIGIN)
    ? value.slice(DATA_SHARE_API_ORIGIN.length).split("?")[0]
    : value.split("?")[0];
  if (url.origin !== DATA_SHARE_API_ORIGIN || url.username || url.password || url.hash ||
    url.port || /%|(?:^|\/)\.{1,2}(?:\/|$)/.test(rawPath) ||
    !/^\/v2\/analytics\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(url.pathname)) {
    fail("analytics URL is outside the allowed production endpoint");
  }
  if (endpointPath !== undefined && url.pathname !== endpointPath) {
    fail("pagination changed the endpoint");
  }
  return `${url.pathname}${url.search}`;
}

export interface DataShareTransportOptions {
  /** Test seam; only the dedicated Data Share keys and download allowlist are read. */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
}

function mediaType(contentType: string | null): string {
  return contentType?.split(";")[0].trim().toLowerCase() ?? "";
}

function contentTypeCategory(type: string): ContentTypeCategory {
  if (!type) return "missing";
  if (type === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(type)) return "json";
  if (type === "text/csv" || type === "application/csv") return "csv";
  if (type === "text/html" || type === "application/xhtml+xml") return "html";
  if (type.startsWith("text/")) return "text";
  return "other";
}

function downloadOrigins(raw: string | undefined): Set<string> {
  if (!raw?.trim()) fail("download origin allowlist is not configured");
  const origins = raw.split(",").map((origin) => origin.trim());
  for (const origin of origins) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { fail("invalid download origin allowlist"); }
    // Origins, not URL prefixes, paths, wildcards, userinfo, or explicit ports.
    if (parsed.protocol !== "https:" || parsed.hostname.includes("*") || parsed.username || parsed.password ||
      parsed.port || origin !== parsed.origin) fail("invalid download origin allowlist");
  }
  return new Set(origins);
}

function safeDownloadUrl(value: string, origins: Set<string>): string {
  if (typeof value !== "string" || !value || value.length > 16_384 ||
    value !== value.trim() || /[\u0000-\u0020\u007f\\#]/.test(value)) fail("invalid download URL");
  let parsed: URL;
  try { parsed = new URL(value); } catch { fail("invalid download URL"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port ||
    parsed.hash || !origins.has(parsed.origin) || !value.startsWith(`${parsed.origin}/`)) {
    fail("download URL is not an allowlisted HTTPS origin");
  }
  return parsed.href;
}

/** Does not import, read, or mutate the shared line-activation configuration. */
export function createDataShareTransport(options: DataShareTransportOptions = {}): DataShareTransport {
  const env = options.env ?? process.env;
  const key = env.OXIO_PROD_DATA_API_KEY?.trim();
  const token = env.OXIO_PROD_DATA_API_TOKEN?.trim();
  if (!key || !token) fail("dedicated production Data Share credentials are not configured");
  if (/[:\r\n\u0000]/.test(key) ||
    /[\r\n\u0000]/.test(token)) fail("dedicated production Data Share credentials are invalid");
  const authorization = `Basic ${Buffer.from(`${key}:${token}`, "utf8").toString("base64")}`;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const configuredOrigins = env.OXIO_DATA_SHARE_DOWNLOAD_ORIGINS;

  async function readResponse(
    url: string,
    init: RequestInit,
    kind: "json" | "download",
  ): Promise<{ text: string; contentType?: string; next?: string; empty: boolean }> {
    const controller = new AbortController();
    let metadata: DataShareSafeMetadata = {};
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => {
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        cancel();
        reject(new DataShareTransportError("request timed out", metadata));
      }, DATA_SHARE_REQUEST_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, {
            ...init, redirect: "error", credentials: "omit", signal: controller.signal,
          });
          // A fetch implementation must not bypass the redirect policy.
          if (controller.signal.aborted) {
            if (response.body) void response.body.cancel().catch(() => {});
            fail("request timed out");
          }
          const type = mediaType(response.headers.get("content-type"));
          metadata = {
            status: response.status,
            contentType: contentTypeCategory(type),
            hasNext: response.headers.has("x-next"),
          };
          reader = response.body?.getReader();
          if (response.redirected || response.status >= 300 && response.status < 400) {
            fail("redirects are forbidden", metadata);
          }
          if (!response.ok) fail("request failed", metadata);
          if (kind === "json" && response.status === 204) {
            if (reader) void reader.cancel().catch(() => {});
            return { text: "", empty: true };
          }
          if (kind === "json" ? type !== "application/json" :
            !["text/csv", "application/csv", "application/json"].includes(type)) {
            fail("unsupported response content type", metadata);
          }
          const maxBytes = kind === "json" ? DATA_SHARE_MAX_JSON_BYTES : DATA_SHARE_MAX_DOWNLOAD_BYTES;
          const length = response.headers.get("content-length");
          if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) {
            fail("invalid response content length", metadata);
          }
          if (length !== null && Number(length) > maxBytes) fail("response exceeds size limit", metadata);
          if (!reader) fail("response has no body", metadata);
          const chunks: Uint8Array[] = [];
          let total = 0;
          while (true) {
            const part = await reader.read();
            if (controller.signal.aborted) fail("request timed out", metadata);
            if (part.done) break;
            total += part.value.byteLength;
            if (total > maxBytes) fail("response exceeds size limit", metadata);
            chunks.push(part.value);
          }
          let text: string;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total)); }
          catch { fail("response is not valid UTF-8", metadata); }
          if (kind === "json") {
            // Validate here so parse errors retain only safe response metadata.
            try { JSON.parse(text); } catch { fail("response is not valid JSON", metadata); }
          }
          return {
            text, empty: false,
            contentType: response.headers.get("content-type") ?? undefined,
            next: response.headers.get("x-next") ?? undefined,
          };
        })(),
        timeout,
      ]);
    } catch (error) {
      cancel();
      if (error instanceof DataShareTransportError) throw error;
      return fail("request could not be completed", metadata);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      try { reader?.releaseLock(); } catch { /* Cancellation can leave a pending read. */ }
    }
  }

  async function requestPage(method: string, path: string, body?: unknown) {
    if (!["GET", "POST", "PUT", "DELETE"].includes(method)) fail("unsupported request method");
    const safePath = safeAnalyticsPath(path);
    let serialized: string | undefined;
    try { serialized = body === undefined ? undefined : JSON.stringify(body); }
    catch { fail("request body is not JSON serializable"); }
    const response = await readResponse(`${DATA_SHARE_API_ORIGIN}${safePath}`, {
      method,
      headers: {
        Accept: "application/json", Authorization: authorization,
        ...(serialized === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: serialized,
    }, "json");
    return { body: response.empty ? null : JSON.parse(response.text) as unknown, next: response.next };
  }

  return {
    requestPage,
    async request(method, path, body) { return (await requestPage(method, path, body)).body; },
    async download(url) {
      const safeUrl = safeDownloadUrl(url, downloadOrigins(configuredOrigins));
      const response = await readResponse(safeUrl, {
        method: "GET",
        headers: { Accept: "text/csv, application/csv, application/json" },
      }, "download");
      return { text: response.text, contentType: response.contentType };
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

export interface LiveDataShareTemplate {
  templateId: string;
  description: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function templateRows(body: unknown): unknown[] {
  if (!record(body)) fail("invalid template response envelope");
  // Support the documented templates envelope and the existing data envelope,
  // but never silently turn an unknown or ambiguous envelope into an empty list.
  const hasTemplates = Object.hasOwn(body, "templates");
  const hasData = Object.hasOwn(body, "data");
  if (hasTemplates === hasData) fail("invalid template response envelope");
  const rows = hasTemplates ? body.templates : body.data;
  if (!Array.isArray(rows) || rows.length > 10_000) fail("invalid template response array");
  return rows;
}

function templateNext(body: unknown, headerNext: unknown): string | undefined {
  const values: unknown[] = [];
  if (headerNext !== undefined) values.push(headerNext);
  if (record(body)) {
    for (const field of ["next", "xNext"]) {
      if (Object.hasOwn(body, field)) values.push(body[field]);
    }
  }
  if (!values.length) return undefined;
  if (values.some((value) => typeof value !== "string" || !value || value !== value.trim())) {
    fail("invalid template pagination marker");
  }
  const paths = values.map((value) => safeAnalyticsPath(value as string, DATA_SHARE_TEMPLATES_PATH));
  if (paths.some((path) => path !== paths[0])) fail("conflicting template pagination markers");
  return paths[0];
}

/** Complete, read-only discovery; no query, schedule, or report mutations. */
export async function discoverLiveDataShareTemplates(
  transport: DataShareTransport,
): Promise<{ templates: LiveDataShareTemplate[]; pageCount: number }> {
  const templates: LiveDataShareTemplate[] = [];
  const ids = new Set<string>();
  const visited = new Set<string>();
  let path = DATA_SHARE_TEMPLATES_PATH;
  let pageCount = 0;
  while (true) {
    if (visited.has(path)) fail("template pagination cycle detected");
    if (pageCount >= DATA_SHARE_MAX_TEMPLATE_PAGES) fail("template pagination exceeds page limit");
    visited.add(path);
    let page: { body: unknown; next?: string };
    try {
      page = transport.requestPage
        ? await transport.requestPage("GET", path)
        : { body: await transport.request("GET", path) };
    } catch (error) {
      if (error instanceof DataShareTransportError) throw error;
      fail("template request could not be completed");
    }
    if (!record(page) || !Object.hasOwn(page, "body")) fail("invalid template page");
    pageCount++;
    for (const row of templateRows(page.body)) {
      if (!record(row) || typeof row.templateId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.templateId) ||
        typeof row.description !== "string" || !row.description.trim() ||
        row.description.length > 4096 || /[\u0000-\u001f\u007f]/.test(row.description)) {
        fail("invalid template row");
      }
      const normalizedId = row.templateId.toLowerCase();
      if (ids.has(normalizedId)) fail("duplicate template ID in discovery");
      if (templates.length >= 10_000) fail("template discovery exceeds row limit");
      ids.add(normalizedId);
      templates.push({ templateId: row.templateId, description: row.description });
    }
    const next = templateNext(page.body, page.next);
    if (next === undefined) return { templates, pageCount };
    path = next;
  }
}