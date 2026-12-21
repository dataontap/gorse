import { sql } from "drizzle-orm";
import { apiCallLogs } from "@shared/schema";

/**
 * API call outcome classification.
 *
 * An API response is only a *failure* when something is actually broken.
 * Several non-2xx responses are the app working as designed and must not drag
 * down the success rate or show up as errors:
 *   - 401/403: the caller is signed out or not permitted (including Owner/Admin
 *     role previews that load screens the previewed role cannot use).
 *   - 501: a deliberately unimplemented phase-gated capability.
 *   - 404 for a missing record ("no information exists yet") — but NOT the
 *     catch-all "API endpoint not found", which means the client called a
 *     route that does not exist (a real bug).
 *   - 409/412/424 whose message says a feature is not enabled, configured or
 *     integrated yet.
 * Everything else ≥ 400 (validation failures, conflicts, 5xx, carrier
 * failures) stays a real error.
 */
export type ApiOutcomeType =
  | null
  | "NOT_PERMITTED"
  | "NOT_IMPLEMENTED"
  | "NO_DATA"
  | "NOT_CONFIGURED"
  | "CLIENT_ERROR"
  | "SERVER_ERROR";

export const EXPECTED_OUTCOME_TYPES = ["NOT_PERMITTED", "NOT_IMPLEMENTED", "NO_DATA", "NOT_CONFIGURED"] as const;

const MISSING_ROUTE_PREFIX = "API endpoint not found";
const NOT_CONFIGURED_RE = /\bnot (?:yet |been |currently )*(?:enabled|configured|integrated|available|set up|connected)\b|\bnot integrated\b|\bno (?:\w+ ){0,3}(?:exists|found|configured)\b/i;

export function classifyApiOutcome(statusCode: number, errorMessage?: string | null): { isSuccess: boolean; errorType: ApiOutcomeType } {
  if (statusCode < 400) return { isSuccess: true, errorType: null };
  const message = errorMessage ?? "";
  if (statusCode === 401 || statusCode === 403) return { isSuccess: true, errorType: "NOT_PERMITTED" };
  if (statusCode === 501) return { isSuccess: true, errorType: "NOT_IMPLEMENTED" };
  if (statusCode === 404 && !message.startsWith(MISSING_ROUTE_PREFIX)) return { isSuccess: true, errorType: "NO_DATA" };
  if ((statusCode === 409 || statusCode === 412 || statusCode === 424) && NOT_CONFIGURED_RE.test(message)) {
    return { isSuccess: true, errorType: "NOT_CONFIGURED" };
  }
  return { isSuccess: false, errorType: statusCode >= 500 ? "SERVER_ERROR" : "CLIENT_ERROR" };
}

/**
 * SQL twin of classifyApiOutcome, evaluated at read time so rows logged
 * before this classification existed are counted the same way.
 * Keep the patterns in sync with the JS version above.
 */
export const API_REAL_ERROR_SQL = sql`(${apiCallLogs.statusCode} >= 400
  AND ${apiCallLogs.statusCode} NOT IN (401, 403, 501)
  AND NOT (${apiCallLogs.statusCode} = 404 AND COALESCE(${apiCallLogs.errorMessage}, '') NOT LIKE ${MISSING_ROUTE_PREFIX + "%"})
  AND NOT (${apiCallLogs.statusCode} IN (409, 412, 424) AND COALESCE(${apiCallLogs.errorMessage}, '') ~* ${"not (yet |been |currently )*(enabled|configured|integrated|available|set up|connected)|not integrated|no (\\w+ ){0,3}(exists|found|configured)"}))`;

export const API_ERROR_COUNT_SQL = sql<number>`COUNT(CASE WHEN ${API_REAL_ERROR_SQL} THEN 1 END)`;
export const API_SUCCESS_COUNT_SQL = sql<number>`COUNT(CASE WHEN NOT ${API_REAL_ERROR_SQL} THEN 1 END)`;
export const API_HANDLED_COUNT_SQL = sql<number>`COUNT(CASE WHEN ${apiCallLogs.statusCode} >= 400 AND NOT ${API_REAL_ERROR_SQL} THEN 1 END)`;
