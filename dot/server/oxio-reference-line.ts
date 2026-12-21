/**
 * Demo reference line resolver (Task #91).
 *
 * Real-time Dot line creation is currently failing, but we still need every
 * signed-in user to see a working eSIM. This module resolves a single
 * configurable "reference line" — a known-good, already-provisioned Dot line
 * (e.g. one of the `aakstinas+@oxio.io` lines) — and exposes its real fields so
 * the rest of the app can present them as the user's own line.
 *
 * Configuration (two interchangeable modes, both env-driven so the reference
 * line can be re-pointed without a code edit):
 *
 *   1. Static fields — when the reference line lives in an Dot environment we
 *      are not currently pointed at (so a live lookup can't reach it), the line
 *      fields can be supplied directly:
 *        OXIO_DEMO_REFERENCE_LPA      (e.g. `1$consumer.e-sim.global$OX...`)
 *        OXIO_DEMO_REFERENCE_LINE_ID
 *        OXIO_DEMO_REFERENCE_ICCID
 *        OXIO_DEMO_REFERENCE_PHONE
 *        OXIO_DEMO_REFERENCE_STATUS   (optional, defaults to `active`)
 *        OXIO_DEMO_REFERENCE_COUNTRY  (optional)
 *      When a static LPA (or line id) is present it takes precedence and no Dot
 *      call is made.
 *
 *   2. Live lookup — the source user email is read from
 *      `OXIO_DEMO_REFERENCE_EMAIL`; the line is resolved via Dot
 *      (getEndUserByEmail -> listLinesForEndUser) against the currently
 *      configured environment.
 *
 * When nothing is configured, or Dot credentials are missing, this resolver
 * returns `null` and the caller falls back to its normal "no line" behaviour.
 *
 * Resolution NEVER sits on the critical path: any Dot failure is swallowed and
 * the last successfully-resolved value (if any) is reused.
 */
import {
  getOxioConfig,
  getEndUserByEmail,
  listLinesForEndUser,
  type OxioLineResponse,
} from "./oxio-client";

export interface ReferenceLine {
  lineId: string;
  phoneNumber: string | null;
  iccid: string | null;
  activationUrl: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
  status: string | null;
  countryCode: string | null;
}

/**
 * Production guardrail (Task #639): the borrowed/demo reference line is a
 * STAGING-only fallback. In a production deployment, or when the Dot client is
 * pointed at the production API, we never surface it — production subscribers
 * must only ever see real activation data. Explicit escape hatch:
 * OXIO_DEMO_REFERENCE_ALLOW_PRODUCTION=1.
 */
export function isReferenceLineAllowed(): boolean {
  if (process.env.OXIO_DEMO_REFERENCE_ALLOW_PRODUCTION === "1") return true;
  if (process.env.NODE_ENV === "production") return false;
  try {
    if (getOxioConfig().environment === "production") return false;
  } catch {
    // config resolution should never block the guard — fail open to staging behavior
  }
  return true;
}

const TTL_MS = 5 * 60 * 1000;
let cache: { email: string; line: ReferenceLine | null; expires: number } | null = null;

/** The configured source-user email for the reference line, or null if unset. */
export function getReferenceLineEmail(): string | null {
  const v = process.env.OXIO_DEMO_REFERENCE_EMAIL;
  return v && v.trim() ? v.trim() : null;
}

function envStr(name: string): string | null {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : null;
}

/**
 * Build a reference line directly from static env fields, or null when no static
 * line is configured. A static line is considered configured when either an LPA
 * activation string or a line id is supplied.
 */
export function getStaticReferenceLine(): ReferenceLine | null {
  const lpa = envStr("OXIO_DEMO_REFERENCE_LPA");
  const lineId = envStr("OXIO_DEMO_REFERENCE_LINE_ID");
  if (!lpa && !lineId) return null;
  const country = envStr("OXIO_DEMO_REFERENCE_COUNTRY");
  return {
    lineId: lineId || "reference-line",
    phoneNumber: envStr("OXIO_DEMO_REFERENCE_PHONE"),
    iccid: envStr("OXIO_DEMO_REFERENCE_ICCID"),
    activationUrl: null,
    activationCode: lpa,
    qrCodeUrl: null,
    status: envStr("OXIO_DEMO_REFERENCE_STATUS") || "active",
    countryCode: country ? country.toUpperCase() : null,
  };
}

/** Whether a reference line is configured at all (static fields or email). */
export function isReferenceLineConfigured(): boolean {
  return getStaticReferenceLine() !== null || getReferenceLineEmail() !== null;
}

function pickPrimaryLine(lines: OxioLineResponse[]): OxioLineResponse | null {
  if (!lines.length) return null;
  // Prefer an installable line (has an activation code/url) that is active,
  // then any installable line, then whatever the first line is.
  return (
    lines.find(
      (l) =>
        (l.activationCode || l.activationUrl) &&
        (l.status || "").toLowerCase().includes("active"),
    ) ||
    lines.find((l) => l.activationCode || l.activationUrl) ||
    lines[0]
  );
}

function normalizeLine(line: OxioLineResponse): ReferenceLine {
  const phone =
    line.phoneNumbers?.find((p) => p.isPrimary)?.phoneNumber ||
    line.phoneNumbers?.[0]?.phoneNumber ||
    null;
  const raw = line as unknown as Record<string, unknown>;
  const country =
    (typeof raw.countryCode === "string" && raw.countryCode) ||
    (typeof raw.country === "string" && raw.country) ||
    (typeof raw.iso2 === "string" && raw.iso2) ||
    null;
  return {
    lineId: line.lineId,
    phoneNumber: phone,
    iccid: line.iccid || null,
    activationUrl: line.activationUrl || null,
    activationCode: line.activationCode || null,
    qrCodeUrl: line.qrCodeUrl || null,
    status: line.status || null,
    countryCode: country ? country.toUpperCase() : null,
  };
}

/**
 * Resolve the configured reference line. Cached for 5 minutes per email. Returns
 * null when not configured, Dot is unconfigured, the source user/line cannot be
 * found, or Dot errors (in which case the last good value is reused if present).
 */
export async function resolveReferenceLine(opts?: { force?: boolean }): Promise<ReferenceLine | null> {
  // Never serve the demo reference line in production (see isReferenceLineAllowed).
  if (!isReferenceLineAllowed()) return null;

  // Static config takes precedence and never touches the network — used when the
  // reference line lives in an Dot environment we are not pointed at.
  const staticLine = getStaticReferenceLine();
  if (staticLine) return staticLine;

  const email = getReferenceLineEmail();
  if (!email) return null;

  const now = Date.now();
  if (!opts?.force && cache && cache.email === email && cache.expires > now) {
    return cache.line;
  }

  let line: ReferenceLine | null = cache?.email === email ? cache.line : null;
  try {
    const cfg = getOxioConfig();
    if (cfg.configured) {
      const endUser = await getEndUserByEmail(email);
      if (endUser?.endUserId) {
        const resp = await listLinesForEndUser(endUser.endUserId);
        const raw = pickPrimaryLine(resp.lines || []);
        if (raw) line = normalizeLine(raw);
      }
    }
  } catch (err) {
    // Never let reference resolution break the request — keep the last good value.
    console.error(
      "[oxio-reference-line] Failed to resolve reference line:",
      (err as Error)?.message || err,
    );
  }

  cache = { email, line, expires: now + TTL_MS };
  return line;
}

/**
 * Parse the SM-DP+ address and matching ID out of an LPA activation string of
 * the form `LPA:1$smdp.example.com$MATCHINGID`. Returns null when the string is
 * absent or not in the expected shape.
 */
export function parseLpa(
  activation: string | null | undefined,
): { smdpAddress: string; matchingId: string } | null {
  if (!activation) return null;
  const s = activation.replace(/^LPA:/i, "");
  const parts = s.split("$");
  if (parts.length >= 3 && parts[1] && parts[2]) {
    return { smdpAddress: parts[1], matchingId: parts[2] };
  }
  return null;
}
