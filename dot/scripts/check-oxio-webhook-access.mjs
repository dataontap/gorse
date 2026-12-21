#!/usr/bin/env node

/**
 * Task #881: bounded, read-only webhook-management access probe.
 * Sends exactly one GET /v2/webhooks to each configured canonical environment.
 * No database access, pagination, registration, remote test callback, or carrier
 * writes. Never prints credentials, IDs, webhook URLs/names, or raw bodies.
 *
 * Run: node scripts/check-oxio-webhook-access.mjs
 * Each environment uses its own credential pair; production never falls back
 * to staging credentials, regardless of OXIO_ENV / OXIO_BASE_URL.
 */
const MAX_BYTES = 128 * 1024;
const TIMEOUT_MS = 8_000;
const PATH = "/v2/webhooks";
const targets = [
  {
    environment: "staging",
    origin: "https://api-staging.brandvno.com",
    key: process.env.OXIO_KEY,
    token: process.env.OXIO_AUTH_TOKEN,
  },
  {
    environment: "production",
    origin: "https://api.brandvno.com",
    key: process.env.OXIO_PROD_KEY,
    token: process.env.OXIO_PROD_AUTH_TOKEN,
  },
];

async function boundedJson(response) {
  if (!response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    return { shape: "missing_or_oversize", body: null };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) return { shape: "oversize", body: null };
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const shape = Array.isArray(body) ? "array[]" :
      Array.isArray(body?.webhooks) ? "object.webhooks[]" :
      body === null ? "null" :
      typeof body === "object" ? "other_object" : "other_json";
    return { shape, body };
  } catch {
    return { shape: bytes ? "non_json" : "empty", body: null };
  }
}

async function probe(target) {
  const result = {
    environment: target.environment,
    method: "GET",
    path: PATH,
    credentialsConfigured: Boolean(target.key && target.token),
    httpStatus: null,
    jsonContentType: null,
    hasNextHeader: null,
    responseShape: null,
    errorCode: null,
    topLevelArrayLength: null,
    firstPageWebhookCount: null,
    firstPageUsageTriggerWebhookCount: null,
    outcome: "not_requested_missing_credentials",
  };
  if (!result.credentialsConfigured) return result;
  try {
    const response = await fetch(`${target.origin}${PATH}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: "application/json",
        Authorization: "Basic " + Buffer.from(`${target.key}:${target.token}`, "utf8").toString("base64"),
      },
    });
    result.httpStatus = response.status;
    result.jsonContentType = /^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "");
    result.hasNextHeader = Boolean(response.headers.get("x-next")?.trim());
    const { shape, body } = await boundedJson(response);
    result.responseShape = shape;
    result.outcome = response.ok ? "http_success_only" : "http_error";
    if (Array.isArray(body)) result.topLevelArrayLength = body.length;
    if (typeof body?.code === "number" && Number.isSafeInteger(body.code)) {
      result.errorCode = body.code;
    }
    if (response.ok && Array.isArray(body?.webhooks)) {
      result.firstPageWebhookCount = body.webhooks.length;
      result.firstPageUsageTriggerWebhookCount = body.webhooks.filter(
        (item) => Array.isArray(item?.eventTypes) && item.eventTypes.includes("USAGE_TRIGGER_HIT"),
      ).length;
    }
  } catch {
    // Never emit exceptions that could contain a URL, auth header, or body.
    result.outcome = result.httpStatus === null ? "transport_failure" : "body_read_failure";
  }
  return result;
}

const results = await Promise.all(targets.map(probe));
console.log(JSON.stringify({
  observedAt: new Date().toISOString(),
  scope: "management_GET_only_not_delivery_contract_verification",
  results,
}, null, 2));