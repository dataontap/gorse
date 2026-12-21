import safeRegex from "safe-regex";

// Hard caps for admin-supplied transform input. Even with `safe-regex`
// vetting the pattern, we still bound the input length so the total work
// done by a single SSO callback stays linear and small.
const MAX_PATTERN_LENGTH = 200;
const MAX_VALUE_LENGTH = 4_000;
const MAX_REPLACEMENT_LENGTH = 200;

/**
 * Run `value.replace(pattern, replacement)` for an admin-configured SSO
 * attribute transform, with concrete ReDoS protection:
 *
 *   1. The pattern is rejected if `safe-regex` (which inspects the AST for
 *      star-height > 1 and other catastrophic-backtracking constructs)
 *      reports it as unsafe.
 *   2. Pattern, replacement, and value are all length-capped before any
 *      regex work is done.
 *   3. `RegExp` construction is wrapped in try/catch so a malformed
 *      pattern can never throw out of the SSO callback.
 *
 * On any rejected/failed path we silently return the unmodified value so
 * the SSO login still completes; the operator sees the misconfiguration
 * via the un-transformed attribute downstream.
 */
export function applyAdminRegexTransform(
  value: string,
  rawPattern: unknown,
  rawReplacement: unknown,
): string {
  if (typeof rawPattern !== "string" || rawPattern.length === 0) return value;
  if (rawPattern.length > MAX_PATTERN_LENGTH) return value;
  if (value.length > MAX_VALUE_LENGTH) return value;

  const replacement =
    typeof rawReplacement === "string"
      ? rawReplacement.slice(0, MAX_REPLACEMENT_LENGTH)
      : "";

  // safe-regex inspects the parsed regex AST and rejects patterns whose
  // star-height (nested unbounded quantifiers like `(a+)+`, `(a*)*`,
  // overlapping alternations under `*`/`+`, etc.) exceeds 1 — the
  // structural class of patterns that produce catastrophic backtracking.
  if (!safeRegex(rawPattern, { limit: 25 })) return value;

  try {
    const re = new RegExp(rawPattern);
    return value.replace(re, replacement);
  } catch {
    return value;
  }
}
