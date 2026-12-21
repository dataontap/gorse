#!/usr/bin/env node

/**
 * Bounded, read-only OXIO usage diagnostic.
 *
 * This script only:
 *   1. reads active, canonically owned current-environment wireless lines in
 *      the current application database inside a READ ONLY transaction; and
 *   2. sends at most one GET /v2/lines/{lineId}/usage request per candidate.
 *
 * It does not call phone-number endpoints, invoke the application's sync
 * routes, create Data Share resources, or write to a database. Output is
 * deliberately limited to counts, statuses, response shapes, and error codes.
 * Provider IDs, account IDs, response bodies, credentials, and PII are never
 * printed.
 *
 * Required environment:
 *   DATABASE_URL (the current process database; this script never selects or
 *   substitutes another database/provider)
 *   OXIO_KEY + OXIO_AUTH_TOKEN for staging, or the OXIO_PROD_* pair for
 *   production when OXIO_ENV=production / the production base URL is selected.
 *
 * Run:
 *   node scripts/check-oxio-usage-diagnostic.mjs
 */

import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
const MAX_CANDIDATES = 3;
const REQUEST_TIMEOUT_MS = 8_000;

function normalizeBaseUrl(raw) {
  let value = raw.trim().replace(/^(https?):\/*/i, (_, scheme) => `${scheme.toLowerCase()}://`);
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  return value.replace(/\/+$/, "");
}

function resolveOxioTarget() {
  const explicit = process.env.OXIO_BASE_URL?.trim()
    ? normalizeBaseUrl(process.env.OXIO_BASE_URL)
    : null;
  const production =
    (process.env.OXIO_ENV || "").toLowerCase() === "production" ||
    Boolean(explicit && explicit.includes("api.brandvno.com") && !explicit.includes("staging"));
  const baseUrl = production
    ? normalizeBaseUrl(process.env.OXIO_PROD_BASE_URL || explicit || "https://api.brandvno.com")
    : explicit || "https://api-staging.brandvno.com";
  const expectedOrigin = production
    ? "https://api.brandvno.com"
    : "https://api-staging.brandvno.com";
  if (new URL(baseUrl).origin !== expectedOrigin) {
    throw new Error("OXIO base URL is not one of the canonical public BrandVNO environment hosts");
  }
  const apiKey = production ? process.env.OXIO_PROD_KEY : process.env.OXIO_KEY;
  const authToken = production ? process.env.OXIO_PROD_AUTH_TOKEN : process.env.OXIO_AUTH_TOKEN;
  const expectedProductionBrand = process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID?.trim();
  const productionBrand = process.env.OXIO_PROD_BRAND_ID?.trim();
  const stagingBrand = process.env.OXIO_BRAND_ID?.trim();
  const brandId = production
    ? expectedProductionBrand || productionBrand
    : stagingBrand;
  const brandConfigurationSource = production
    ? expectedProductionBrand
      ? "OXIO_EXPECTED_PRODUCTION_BRAND_ID"
      : productionBrand
        ? "OXIO_PROD_BRAND_ID"
        : "none"
    : stagingBrand
      ? "OXIO_BRAND_ID"
      : "none";
  if (!apiKey || !authToken) {
    throw new Error(`OXIO ${production ? "production" : "staging"} credentials are not configured`);
  }
  if (!brandId) {
    throw new Error(`OXIO ${production ? "production" : "staging"} brand ID is not configured`);
  }
  return {
    environment: production ? "production" : "staging",
    baseUrl,
    apiKey,
    authToken,
    brandId,
    brandConfigurationSource,
  };
}

function errorClass(value) {
  if (!value) return null;
  const message = String(value);
  if (/authorization|unauthenticated|credentials/i.test(message)) return "authorization rejected";
  if (/server error/i.test(message)) return "upstream server error";
  return "usage refresh unresolved";
}

function responseShape(body, text) {
  if (Array.isArray(body)) return "array";
  if (body && typeof body === "object") {
    const keys = Object.keys(body).slice(0, 20);
    if (Array.isArray(body.usage)) return "object.usage[]";
    if (Array.isArray(body.items)) return "object.items[]";
    if (Array.isArray(body.data)) return "object.data[]";
    return `object.keys:${keys.join(",")}`;
  }
  return text ? "non_json" : "empty";
}

async function readCandidates(environment, brandId) {
  if (!databaseUrl) throw new Error("DATABASE_URL is not configured");
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    await client.query("SET LOCAL lock_timeout = '1000ms'");
    const result = await client.query(
      `SELECT l.line_id, l.status AS line_status, l.oxio_environment,
              l.brand_id = $2 AS brand_verified,
              s.status AS subscription_status,
              c.last_attempt_at::text AS last_attempt_at,
              c.last_success_at::text AS last_success_at,
              c.cursor_time::text AS cursor_time,
              c.last_error,
              COUNT(r.id)::int AS usage_records
         FROM users u
         JOIN oxio_lines l ON l.user_id=u.id
          AND l.line_id=u.oxio_line_id
         JOIN user_subscriptions s ON s.id=l.subscription_id
          AND s.user_id=u.id
          AND l.archived_at IS NULL
          AND lower(COALESCE(l.oxio_environment,''))=$1
         LEFT JOIN usage_sync_checkpoints c ON c.provider='oxio'
          AND c.provider_environment=$1 AND c.provider_line_id=l.line_id
         LEFT JOIN usage_records r ON r.subscription_id=s.id
          AND r.provider='oxio' AND r.provider_environment=$1
           AND r.provider_line_key=encode(sha256(convert_to(l.line_id,'UTF8')),'hex')
        WHERE s.status='active'
          AND COALESCE(s.service_type,'wireless')='wireless'
          AND UPPER(COALESCE(l.status,'')) IN ('ACTIVE','ACTIVATED')
         GROUP BY l.line_id,l.status,l.oxio_environment,l.brand_id,s.status,
                  c.last_attempt_at,c.last_success_at,c.cursor_time,c.last_error,
                  l.updated_at
         ORDER BY l.updated_at DESC
         LIMIT $3`,
      [environment, brandId, MAX_CANDIDATES + 1],
    );
    const bounded = result.rows.slice(0, MAX_CANDIDATES);
    return {
      totalCandidateCount: result.rows.length,
      exceededBound: result.rows.length > MAX_CANDIDATES,
      candidates: bounded,
    };
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
    await pool.end();
  }
}

async function inspectUsage(target, row, ordinal) {
  const auth = Buffer.from(`${target.apiKey}:${target.authToken}`, "utf8").toString("base64");
  const path = `/v2/lines/${encodeURIComponent(row.line_id)}/usage?unit=DAY`;
  const result = {
    candidate: ordinal,
    lineStatus: row.line_status,
    subscriptionStatus: row.subscription_status,
    environment: row.oxio_environment,
    brandVerified: row.brand_verified === true,
    checkpoint: {
      lastAttemptPresent: Boolean(row.last_attempt_at),
      lastSuccessPresent: Boolean(row.last_success_at),
      cursorPresent: Boolean(row.cursor_time),
      lastErrorClass: errorClass(row.last_error),
      usageRecords: Number(row.usage_records),
    },
    get: {
      method: "GET",
      path: "/v2/lines/[redacted]/usage",
      query: { unit: "DAY" },
      status: null,
      contentType: null,
      hasNextHeader: false,
      responseShape: null,
      errorCode: null,
      networkError: null,
    },
  };
  try {
    const response = await fetch(`${target.baseUrl}${path}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${auth}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    result.get.status = response.status;
    result.get.contentType = (response.headers.get("content-type") || "").split(";", 1)[0] || null;
    result.get.hasNextHeader = Boolean(response.headers.get("x-next"));
    const text = (await response.text()).slice(0, 32_768);
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Shape only; the response body is intentionally discarded.
    }
    result.get.responseShape = responseShape(body, text);
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const code = body.code;
      if (typeof code === "number") result.get.errorCode = code;
      else if (typeof code === "string" && /^\d{1,6}$/.test(code)) result.get.errorCode = Number(code);
    }
  } catch (error) {
    result.get.networkError = error instanceof Error ? error.name : "unknown";
  }
  return result;
}

async function main() {
  const target = resolveOxioTarget();
  const candidates = await readCandidates(target.environment, target.brandId);
  const results = [];
  const hasCandidates = candidates.candidates.length > 0;
  const environmentsVerified = hasCandidates
    ? candidates.candidates.every((row) => row.oxio_environment === target.environment)
    : null;
  const brandsVerified = hasCandidates
    ? candidates.candidates.every((row) => row.brand_verified === true)
    : null;
  if (!candidates.exceededBound && environmentsVerified && brandsVerified) {
    for (let index = 0; index < candidates.candidates.length; index += 1) {
      results.push(await inspectUsage(target, candidates.candidates[index], index + 1));
    }
  }
  console.log(JSON.stringify({
    environment: target.environment,
    baseOrigin: new URL(target.baseUrl).origin,
    brandConfigurationSource: target.brandConfigurationSource,
    environmentVerified: environmentsVerified,
    brandVerified: brandsVerified,
    selectedCandidateCount: candidates.totalCandidateCount,
    accountSelection: candidates.exceededBound
      ? `blocked: more than ${MAX_CANDIDATES} canonical owned current-environment candidates`
      : !hasCandidates
        ? "blocked: no canonical owned line is attributed to the current environment"
      : brandsVerified === false
        ? "blocked: canonical line brand does not match current-environment configuration"
      : candidates.totalCandidateCount === 1
        ? "unique canonical owned current-environment candidate"
        : `${candidates.totalCandidateCount} canonical owned current-environment candidates`,
    diagnosticsBound: {
      maxCandidates: MAX_CANDIDATES,
      maxRequests: MAX_CANDIDATES,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
    },
    checks: results,
  }, null, 2));
}

main().catch((error) => {
  console.error(`oxio-usage-diagnostic: ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
});