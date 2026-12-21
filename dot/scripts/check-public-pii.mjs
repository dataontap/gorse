#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Sensitive Information Leak Check
 * -------------------------------
 * A fast, CI-style gate that fails the build if revealing data is hardcoded
 * where it shouldn't be. It covers two complementary classes of "sensitive
 * information":
 *
 *   1. Real-looking PII on the public/unauthenticated surface (the original
 *      "public-pii" behaviour — consumer/employee emails, NANP/Mexican phone
 *      numbers, placeholder names). Still fully enforced; see PART A below.
 *   2. Hardcoded secrets / credentials ANYWHERE in the project source tree —
 *      plaintext passwords, API keys, tokens, private-key blocks, and
 *      credential-bearing connection strings. Secrets must never be committed
 *      to source, so this part scans server/, client/, shared/, scripts/, and
 *      the static public docs. See PART B below.
 *
 * Run via (the registered validation command is unchanged):
 *
 *     node scripts/check-public-pii.mjs
 *
 * ============================================================================
 * PART A — Public PII surface (unchanged scope & detectors)
 * ============================================================================
 * 1. Static documentation served unauthenticated:
 *      - public/docs/**     (.yaml/.yml/.md/.txt/.html/.json)
 *      - client/public/**   (.html)
 * 2. Source regions in server/routes.ts that define public API responses:
 *      - The `openApiSpec` literal block (returned by GET /api/docs/openapi
 *        and rendered by GET /api-docs).
 *      - The GET /api/sim-profiles handler.
 *      - The GET /api/invites/validate/:token handler + maskEmail helper.
 *    Catches regressions where hard-coded PII is added to source.
 * 3. Live HTTP requests against the running app (BASE_URL defaults to
 *    http://localhost:5000, override with PII_CHECK_BASE_URL or PORT):
 *      - GET /api/docs/openapi
 *      - GET /api/sim-profiles
 *      - GET /api/invites/validate/:token (with a non-existent token)
 *      - GET /api-docs (only when API_BASIC_AUTH_PASSWORD is set; otherwise
 *        the spec it renders is already covered by the source-region scan)
 *    Response bodies are scanned for the same PII patterns as the static
 *    files. The script fails fast if the app is unreachable so a missing
 *    server can't silently turn this into a no-op.
 * 4. A seeded fixture for GET /api/invites/validate/:token: inserts an
 *    invite with realistic-looking PII (real email + real-looking name) into
 *    the invites table, hits the public endpoint with its token, asserts
 *    the real values do NOT appear in the response body, then deletes the
 *    fixture. This catches regressions where the masking logic is removed
 *    or bypassed even when no literal PII exists in source. Skipped (with a
 *    warning) only if DATABASE_URL or pg are unavailable.
 *
 * What PII it flags:
 *   - Emails on real consumer / OXIO-employee domains (gmail.com, yahoo.com,
 *     hotmail.com, outlook.com, icloud.com, aol.com, proton.me,
 *     protonmail.com, oxio.io, oxio.com).
 *   - North-American phone numbers in `+1\d{10}` shape and Mexican phone
 *     numbers in `+52\d{10}` shape that are NOT obvious placeholders. A real
 *     NANP / Mexican number's country-code-stripped body never begins with 0
 *     or 1, so anything starting with `+10`, `+11`, `+520`, or `+521` is
 *     treated as a non-resolvable placeholder and ignored.
 *   - The literal placeholder names `john.doe`, `jane.doe`, `John Doe`,
 *     `Jane Doe` (case-insensitive). These are the canonical "fake-but-still
 *     real-looking" names that task #101 scrubbed.
 *
 * ============================================================================
 * PART B — Hardcoded secrets across the source tree
 * ============================================================================
 * Walks the project source tree (server/, client/, shared/, scripts/,
 * public/, and root-level config) — excluding node_modules, build output,
 * lockfiles, and binary assets — and flags:
 *   - Known credential formats: Stripe (`sk_live_`/`sk_test_`/`rk_live_`/
 *     `rk_test_`), AWS access keys (`AKIA…`), Google API keys (`AIza…`),
 *     GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`), GitLab PATs
 *     (`glpat-…`), and Slack tokens (`xox[abprs]-…`).
 *   - Private key blocks (`-----BEGIN … PRIVATE KEY-----`).
 *   - Connection strings with embedded credentials
 *     (e.g. `postgres://user:realpassword@host`).
 *   - Generic secret/password/token/api-key assignments to a real-looking
 *     literal value (e.g. `password = "…"`, `apiKey: "…"`), including long
 *     high-entropy hex/base64 values assigned to a secret-named field.
 *
 * Legitimate references are NOT flagged:
 *   - `process.env.X` / `import.meta.env.X` lookups (the value is not a
 *     literal, so the assignment detector never matches them).
 *   - `.env.example`-style and obvious dummy placeholders: `your_…`,
 *     `…_here`, `example`, `changeme`, `placeholder`, `dummy`, `sample`,
 *     `redacted`/`masked`, `xxxx`, `<...>`, `${...}` templating, etc.
 *   - Values that are themselves env-var NAMES (all-caps snake case, e.g.
 *     `"TAAS_GPT_API_KEY"`).
 *   - Anything on the allow-list (see below).
 *
 * ============================================================================
 * Allow-list (extending it)
 * ============================================================================
 * If a future contributor needs to add a NEW legitimate placeholder value,
 * extend the appropriate set below:
 *   - ALLOWED_EMAIL_DOMAINS_RE: domains that are explicitly safe (example.com,
 *     example.org, example.invalid, brand-owned non-PII addresses, etc.) are
 *     simply NOT in the BLOCKED_EMAIL_DOMAINS list, so add new safe domains
 *     by leaving them out. To allow a real-looking domain that you know is a
 *     reserved placeholder, add it to ALLOWED_EMAIL_LITERALS.
 *   - ALLOWED_PHONE_LITERALS: explicit phone strings to ignore even if they
 *     look real.
 *   - ALLOWED_NAME_LITERALS: explicit name strings (already lower-cased) to
 *     ignore.
 *   - ALLOWED_SECRET_LITERALS: explicit secret/credential strings that are
 *     documented examples or known non-sensitive placeholders to ignore.
 * Always prefer using a domain like `example.invalid`, a `+1\d{10}` number
 * starting with `+10`/`+11`, a name like `Jane Example`, or an obvious dummy
 * secret like `your_api_key_here` over real-looking data so you don't need to
 * expand the allow-list.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, basename } from "node:path";

const ROOT = process.cwd();
const SELF_PATH = "scripts/check-public-pii.mjs";
const BASE_URL = process.env.PII_CHECK_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
const BASIC_AUTH = process.env.API_BASIC_AUTH_PASSWORD
  ? "Basic " + Buffer.from(`pii-check:${process.env.API_BASIC_AUTH_PASSWORD}`).toString("base64")
  : null;

const SCAN_DIRS = [
  { dir: "public/docs", exts: [".yaml", ".yml", ".md", ".txt", ".html", ".json"] },
  { dir: "client/public", exts: [".html"] },
];

// Source regions that build public API responses. Each entry scans a slice of
// the file delimited by start/end markers (anchored on stable comment text).
const SOURCE_REGIONS = [
  {
    file: "server/routes.ts",
    label: "openApiSpec",
    // The openApiSpec object literal returned by /api/docs/openapi and
    // rendered by /api-docs.
    startRe: /const openApiSpec = \{/,
    endRe: /^\s*\};\s*$/m,
  },
  {
    file: "server/routes.ts",
    label: "GET /api/sim-profiles handler",
    startRe: /app\.get\("\/api\/sim-profiles"/,
    endRe: /^\s*\}\);\s*$/m,
  },
  {
    file: "server/routes.ts",
    label: "GET /api/invites/validate/:token handler + maskEmail",
    startRe: /function maskEmail\(/,
    endRe: /\/\/ Admin: list all invites/,
  },
];

const BLOCKED_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "oxio.io",
  "oxio.com",
]);

// Specific real-looking strings that are pre-approved (extend with care).
const ALLOWED_EMAIL_LITERALS = new Set([]);
const ALLOWED_PHONE_LITERALS = new Set([]);
const ALLOWED_NAME_LITERALS = new Set([]);
// Documented example / placeholder credentials that are intentionally present
// in source (e.g. sample keys inside an integration guide). Prefer obvious
// dummy values (your_api_key_here) over adding entries here.
const ALLOWED_SECRET_LITERALS = new Set([
  // Sample API key shown in client/public/hmac-integration-guide.html next to
  // an explicit `sk_your_secret_key_here` placeholder. Documentation only —
  // not a live credential.
  "ak_04e2fd79a623089e745c7fa2bbd5c593cbc5b7b4eae2b1d891c56e819f6fd23a",
]);

const EMAIL_RE = /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const PHONE_NANP_RE = /\+1\d{10}\b/g;
const PHONE_MX_RE = /\+52\d{10}\b/g;
const NAME_RE = /\b(john\.doe|jane\.doe|john doe|jane doe)\b/gi;

function isPlaceholderNanp(num) {
  // +1 followed by 10 digits. Real NANP area codes never start with 0 or 1.
  const body = num.slice(2);
  return body[0] === "0" || body[0] === "1";
}
function isPlaceholderMx(num) {
  const body = num.slice(3);
  return body[0] === "0" || body[0] === "1";
}

function findFindings(text, sourceLabel) {
  const findings = [];
  // Emails
  for (const m of text.matchAll(EMAIL_RE)) {
    const full = m[0];
    const domain = m[2].toLowerCase();
    if (ALLOWED_EMAIL_LITERALS.has(full.toLowerCase())) continue;
    if (!BLOCKED_EMAIL_DOMAINS.has(domain)) continue;
    findings.push({ kind: "email", value: full, where: sourceLabel, index: m.index });
  }
  // NANP phones
  for (const m of text.matchAll(PHONE_NANP_RE)) {
    const v = m[0];
    if (ALLOWED_PHONE_LITERALS.has(v)) continue;
    if (isPlaceholderNanp(v)) continue;
    findings.push({ kind: "phone-us-ca", value: v, where: sourceLabel, index: m.index });
  }
  // Mexican phones
  for (const m of text.matchAll(PHONE_MX_RE)) {
    const v = m[0];
    if (ALLOWED_PHONE_LITERALS.has(v)) continue;
    if (isPlaceholderMx(v)) continue;
    findings.push({ kind: "phone-mx", value: v, where: sourceLabel, index: m.index });
  }
  // Placeholder names
  for (const m of text.matchAll(NAME_RE)) {
    const v = m[0];
    if (ALLOWED_NAME_LITERALS.has(v.toLowerCase())) continue;
    findings.push({ kind: "name", value: v, where: sourceLabel, index: m.index });
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Secret / credential detection
// ---------------------------------------------------------------------------

// Obvious dummy / placeholder / masked markers. If a candidate value contains
// any of these (case-insensitive) it is treated as a non-sensitive placeholder
// and skipped.
const DUMMY_VALUE_RE =
  /(your[_-]?|[_-]?here\b|example|sample|placeholder|change[_-]?me|dummy|redact|mask|to[_-]?do|fixme|fake|test[_-]?(key|token|secret|secretkey)|\bxxx+|<[^>]*>|\$\{|\bn\/?a\b|\.\.\.|•|…|\*{3,})/i;

// Value that is itself an env-var NAME (SCREAMING_SNAKE_CASE) — a reference,
// not a literal secret.
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{2,}$/;

// Known high-confidence credential formats. These are distinctive enough to
// scan for verbatim anywhere with near-zero false positives.
const KNOWN_SECRET_PATTERNS = [
  { kind: "secret-stripe-key", re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g },
  { kind: "secret-aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "secret-google-api-key", re: /\bAIza[0-9A-Za-z_\-]{35}\b/g },
  { kind: "secret-github-token", re: /\bgh[pousr]_[0-9A-Za-z]{36,}\b/g },
  { kind: "secret-gitlab-token", re: /\bglpat-[0-9A-Za-z_\-]{20}\b/g },
  { kind: "secret-slack-token", re: /\bxox[abprs]-[0-9A-Za-z-]{10,}\b/g },
];

const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;

// Connection strings with an embedded password: scheme://user:password@host
const CONNECTION_STRING_RE =
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|amqp):\/\/([^\s:/@"'`]+):([^\s:/@"'`]+)@/g;

// Generic "<secret-ish key> = / : '<value>'" assignment. Captures the quoted
// literal value so we can decide whether it actually looks sensitive.
const SECRET_ASSIGNMENT_RE =
  /\b(passwd|password|pwd|secret|secret[_-]?key|api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|encryption[_-]?key|session[_-]?secret|bearer[_-]?token)\b\s*[:=]\s*["'`]([^"'`\n]{6,})["'`]/gi;

// Common non-secret literal values that should never be treated as secrets
// even when assigned to a secret-ish key (types, enums, mime fragments, etc.).
const COMMON_NONSECRET_VALUES = new Set([
  "password",
  "secret",
  "token",
  "string",
  "boolean",
  "number",
  "object",
  "required",
  "optional",
  "true",
  "false",
  "null",
  "none",
  "undefined",
  "bearer",
  "basic",
  "hidden",
  "text",
  "value",
  "default",
]);

// Shannon entropy (bits per char) of a string — used to gate generic
// high-entropy values.
function shannonEntropy(str) {
  if (!str.length) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / str.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function isDummySecret(value) {
  if (!value) return true;
  const v = value.trim();
  if (v.length < 6) return true;
  if (ALLOWED_SECRET_LITERALS.has(v)) return true;
  if (DUMMY_VALUE_RE.test(v)) return true;
  if (ENV_NAME_RE.test(v)) return true; // env-var name reference
  // Single repeated char (e.g. "xxxxxxxx", "00000000", "********").
  if (/^(.)\1+$/.test(v)) return true;
  return false;
}

// Decide whether a generic secret-named assignment value is sensitive enough
// to report. Aims for low false positives: must look like an opaque token, not
// a word, sentence, mime type, path, or URL.
function looksLikeSecretValue(value) {
  const v = value.trim();
  if (isDummySecret(v)) return false;
  if (COMMON_NONSECRET_VALUES.has(v.toLowerCase())) return false;
  // Secrets do not contain whitespace, and must be printable, non-space ASCII.
  if (/\s/.test(v)) return false;
  if (!/^[\x21-\x7e]{8,}$/.test(v)) return false;
  // Skip mime types and relative/source paths (application/json, src/foo/bar).
  if (/^[\w.-]+\/[\w.+-]/.test(v) && !/:\/\//.test(v)) return false;
  if (/^\.{0,2}\//.test(v)) return false;
  // Skip plain URLs that carry no inline credentials.
  if (/^https?:\/\//i.test(v) && !/:\/\/[^/@\s]+:[^/@\s]+@/.test(v)) return false;
  // Anything left that is reasonably high-entropy looks like a real secret.
  // (The key name already told us this field is a password/secret/token.)
  return shannonEntropy(v) >= 2.5;
}

function findSecretFindings(text, sourceLabel) {
  const findings = [];
  // Known credential formats (verbatim, anywhere).
  for (const { kind, re } of KNOWN_SECRET_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const v = m[0];
      if (ALLOWED_SECRET_LITERALS.has(v)) continue;
      findings.push({ kind, value: v, where: sourceLabel, index: m.index });
    }
  }
  // Private key blocks.
  for (const m of text.matchAll(PRIVATE_KEY_RE)) {
    findings.push({ kind: "secret-private-key", value: m[0], where: sourceLabel, index: m.index });
  }
  // Connection strings with embedded credentials.
  for (const m of text.matchAll(CONNECTION_STRING_RE)) {
    const password = m[2];
    if (isDummySecret(password)) continue;
    if (COMMON_NONSECRET_VALUES.has(password.toLowerCase())) continue;
    // Masked passwords like "user:****@host".
    findings.push({
      kind: "secret-connection-string",
      value: m[0].replace(/:[^:@]+@$/, ":***@"),
      where: sourceLabel,
      index: m.index,
    });
  }
  // Generic secret-named assignments.
  for (const m of text.matchAll(SECRET_ASSIGNMENT_RE)) {
    const value = m[2];
    if (ALLOWED_SECRET_LITERALS.has(value.trim())) continue;
    if (!looksLikeSecretValue(value)) continue;
    findings.push({ kind: "secret-assignment", value: maskSecret(value), where: sourceLabel, index: m.index });
  }
  return findings;
}

function maskSecret(value) {
  const v = String(value);
  if (v.length <= 8) return "*".repeat(v.length);
  return `${v.slice(0, 4)}…${v.slice(-2)} (len ${v.length})`;
}

function lineForIndex(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

async function walk(dir, exts, out) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      await walk(p, exts, out);
    } else if (e.isFile()) {
      const lower = e.name.toLowerCase();
      if (exts.some((x) => lower.endsWith(x))) out.push(p);
    }
  }
}

async function scanFile(absPath, label) {
  const text = await readFile(absPath, "utf8");
  const findings = findFindings(text, label || relative(ROOT, absPath));
  return findings.map((f) => ({ ...f, line: lineForIndex(text, f.index) }));
}

async function scanRegion({ file, label, startRe, endRe }) {
  const abs = join(ROOT, file);
  const text = await readFile(abs, "utf8");
  const startMatch = startRe.exec(text);
  if (!startMatch) {
    throw new Error(`Could not locate region start for ${file} (${label}); update SOURCE_REGIONS.`);
  }
  const after = text.slice(startMatch.index);
  const endMatch = endRe.exec(after);
  if (!endMatch) {
    throw new Error(`Could not locate region end for ${file} (${label}); update SOURCE_REGIONS.`);
  }
  const slice = after.slice(0, endMatch.index + endMatch[0].length);
  const findings = findFindings(slice, `${file} :: ${label}`);
  // Translate slice index back to file line.
  const baseIndex = startMatch.index;
  return findings.map((f) => ({ ...f, line: lineForIndex(text, baseIndex + f.index) }));
}

// ---------------------------------------------------------------------------
// Source-tree secret scan
// ---------------------------------------------------------------------------

// Roots walked for hardcoded secrets. Secrets shouldn't exist anywhere, so we
// cover the whole first-party source tree plus root-level config.
const SECRET_SCAN_ROOTS = ["server", "client", "shared", "scripts", "public", "."];

// Text file extensions worth scanning for secrets.
const SECRET_SCAN_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".md",
  ".txt",
  ".html",
  ".css",
  ".scss",
  ".env",
  ".sh",
  ".bash",
  ".sql",
  ".toml",
  ".ini",
  ".conf",
]);

// Directory names skipped entirely.
const SECRET_SCAN_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".local",
  ".upm",
  ".config",
  "uploads",
  "attached_assets",
]);

// Specific files skipped (lockfiles, this script, env files that legitimately
// hold real secrets and are git-ignored).
const SECRET_SCAN_SKIP_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".env",
  basename(SELF_PATH),
]);

async function walkForSecrets(dir, out, depth = 0) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    // Skip hidden files/dirs (dotfiles), but keep `.env.example` which is a
    // documented placeholder file worth scanning.
    if (e.name.startsWith(".") && e.name !== ".env.example") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (SECRET_SCAN_SKIP_DIRS.has(e.name)) continue;
      await walkForSecrets(p, out, depth + 1);
    } else if (e.isFile()) {
      if (SECRET_SCAN_SKIP_FILES.has(e.name)) continue;
      const lower = e.name.toLowerCase();
      const dot = lower.lastIndexOf(".");
      const ext = dot >= 0 ? lower.slice(dot) : "";
      if (e.name === ".env.example" || SECRET_SCAN_EXTS.has(ext)) out.push(p);
    }
  }
}

async function scanSourceTreeForSecrets() {
  const seen = new Set();
  const files = [];
  // Walk declared sub-roots fully.
  for (const root of SECRET_SCAN_ROOTS.filter((r) => r !== ".")) {
    const abs = join(ROOT, root);
    try {
      await stat(abs);
    } catch {
      continue;
    }
    await walkForSecrets(abs, files);
  }
  // Plus root-level config files (non-recursive — sub-dirs handled above).
  try {
    const entries = await readdir(ROOT, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (SECRET_SCAN_SKIP_FILES.has(e.name)) continue;
      const lower = e.name.toLowerCase();
      const dot = lower.lastIndexOf(".");
      const ext = dot >= 0 ? lower.slice(dot) : "";
      if (e.name === ".env.example" || SECRET_SCAN_EXTS.has(ext)) files.push(join(ROOT, e.name));
    }
  } catch {}

  const out = [];
  for (const f of files) {
    const rel = relative(ROOT, f);
    if (rel === SELF_PATH) continue;
    if (seen.has(rel)) continue;
    seen.add(rel);
    let text;
    try {
      text = await readFile(f, "utf8");
    } catch {
      continue;
    }
    const findings = findSecretFindings(text, rel);
    out.push(...findings.map((x) => ({ ...x, line: lineForIndex(text, x.index) })));
  }
  return out;
}

// Public/unauthenticated endpoints to hit at runtime. Each entry is exercised
// with a live HTTP request and the response body is scanned for PII. /api-docs
// and /api/docs/openapi are wrapped in basic-auth (the documentation now lives
// behind the protected area), so we only hit them dynamically when basic-auth
// credentials are available; the curated base spec is still covered by the
// `openApiSpec` SOURCE_REGIONS scan above.
const RUNTIME_ENDPOINTS = [
  { method: "GET", path: "/api/docs/openapi", auth: true, label: "GET /api/docs/openapi" },
  { method: "GET", path: "/api/sim-profiles", auth: false, label: "GET /api/sim-profiles" },
  {
    method: "GET",
    path: "/api/invites/validate/__pii_check_nonexistent_token__",
    auth: false,
    label: "GET /api/invites/validate/:token",
    allowStatus: [200, 404],
  },
  { method: "GET", path: "/api-docs/", auth: true, label: "GET /api-docs (swagger)" },
];

async function fetchEndpoint(ep) {
  const url = BASE_URL + ep.path;
  const headers = {};
  if (ep.auth) {
    if (!BASIC_AUTH) {
      return { skipped: true, reason: "API_BASIC_AUTH_PASSWORD not set" };
    }
    headers.Authorization = BASIC_AUTH;
  }
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, { method: ep.method, headers, signal: controller.signal });
    const body = await res.text();
    return { status: res.status, body };
  } finally {
    clearTimeout(t);
  }
}

// Seeds a temporary invite with realistic-looking PII, hits the public
// validate endpoint with its token, scans the response, and asserts the
// real values do NOT appear in the body. Catches regressions where the
// masking is removed even though no literal PII exists in source.
async function scanInviteValidateFixture() {
  let pg;
  try {
    pg = await import("pg");
  } catch {
    console.warn("sensitive-info-check: pg module unavailable; skipping invite-validate fixture check.");
    return [];
  }
  if (!databaseUrl) {
    console.warn("sensitive-info-check: DATABASE_URL not set; skipping invite-validate fixture check.");
    return [];
  }
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl });
  const token = `__pii_check_${Date.now()}_${Math.random().toString(36).slice(2, 10)}__`;
  const realEmail = "leaktest.canary@gmail.com";
  const realInviter = "John Doe";
  const findings = [];
  try {
    await pool.query(
      `INSERT INTO invites (email, invited_by_name, role, status, token, expires_at)
       VALUES ($1, $2, 'user', 'pending', $3, NOW() + INTERVAL '1 day')`,
      [realEmail, realInviter, token]
    );
    const res = await fetch(`${BASE_URL}/api/invites/validate/${token}`, { signal: AbortSignal.timeout(10000) });
    const body = await res.text();
    if (res.status !== 200) {
      throw new Error(`fixture invite-validate returned ${res.status}: ${body.slice(0, 200)}`);
    }
    // Hard assertion: the real values must NOT appear verbatim.
    if (body.includes(realEmail)) {
      findings.push({
        kind: "leak",
        value: realEmail,
        where: "runtime fixture: GET /api/invites/validate/:token",
        line: 0,
      });
    }
    if (body.includes(realInviter)) {
      findings.push({
        kind: "leak",
        value: realInviter,
        where: "runtime fixture: GET /api/invites/validate/:token (invitedByName)",
        line: 0,
      });
    }
    // Pattern scan for any other unexpected PII in the response.
    findings.push(
      ...findFindings(body, "runtime fixture: GET /api/invites/validate/:token").map((f) => ({ ...f, line: 0 }))
    );
  } finally {
    try {
      await pool.query(`DELETE FROM invites WHERE token = $1`, [token]);
    } catch {}
    await pool.end().catch(() => {});
  }
  return findings;
}

async function scanRuntimeEndpoints() {
  const out = [];
  let serverUp = true;
  // Liveness probe
  try {
    const ping = await fetch(BASE_URL + "/api/docs/openapi", { method: "GET", signal: AbortSignal.timeout(5000) });
    serverUp = !!ping;
  } catch {
    serverUp = false;
  }
  if (!serverUp) {
    throw new Error(
      `sensitive-info-check: cannot reach app at ${BASE_URL}. ` +
        `Start the dev server (workflow "Start application") or set PII_CHECK_BASE_URL before running this check.`
    );
  }
  for (const ep of RUNTIME_ENDPOINTS) {
    let result;
    try {
      result = await fetchEndpoint(ep);
    } catch (err) {
      throw new Error(`sensitive-info-check: failed to reach ${ep.label} at ${BASE_URL}${ep.path}: ${err?.message || err}`);
    }
    if (result.skipped) {
      console.warn(`sensitive-info-check: skipping runtime check ${ep.label} (${result.reason}); source-region scan still covers it.`);
      continue;
    }
    if (ep.allowStatus && !ep.allowStatus.includes(result.status)) {
      throw new Error(`sensitive-info-check: ${ep.label} returned unexpected status ${result.status}`);
    }
    const findings = findFindings(result.body, `runtime: ${ep.label}`);
    out.push(...findings.map((f) => ({ ...f, line: 0 })));
  }
  return out;
}

async function main() {
  const allFindings = [];

  // PART A — Public PII surface ----------------------------------------------
  // Static files
  for (const { dir, exts } of SCAN_DIRS) {
    const abs = join(ROOT, dir);
    let exists = true;
    try {
      await stat(abs);
    } catch {
      exists = false;
    }
    if (!exists) continue;
    const files = [];
    await walk(abs, exts, files);
    for (const f of files) {
      const findings = await scanFile(f);
      allFindings.push(...findings);
    }
  }

  // Source regions
  for (const region of SOURCE_REGIONS) {
    const findings = await scanRegion(region);
    allFindings.push(...findings);
  }

  // Runtime: hit unauthenticated endpoints and scan response bodies.
  const runtimeFindings = await scanRuntimeEndpoints();
  allFindings.push(...runtimeFindings);

  // Runtime: seeded invite fixture proves masking is still applied.
  const fixtureFindings = await scanInviteValidateFixture();
  allFindings.push(...fixtureFindings);

  // PART B — Hardcoded secrets across the source tree ------------------------
  const secretFindings = await scanSourceTreeForSecrets();
  allFindings.push(...secretFindings);

  if (allFindings.length === 0) {
    console.log(
      "sensitive-info-check: PASS — no real-looking PII on the public surface and no hardcoded secrets in source."
    );
    process.exit(0);
  }

  console.error(`sensitive-info-check: FAIL — ${allFindings.length} suspected sensitive-info leak(s) found:\n`);
  for (const f of allFindings) {
    console.error(`  [${f.kind}] ${f.value}`);
    console.error(`           at ${f.where}:${f.line}`);
  }
  console.error(
    "\nPII: if a match is a legitimate placeholder, prefer a non-resolvable value\n" +
      "  (e.g. user@example.invalid, +10000000000, Jane Example) over allow-listing.\n" +
      "Secrets: never commit real credentials — move them to environment variables\n" +
      "  (process.env / Replit Secrets). For documented example/dummy values, prefer\n" +
      "  an obvious placeholder (your_api_key_here) or add to ALLOWED_SECRET_LITERALS.\n" +
      "To extend the allow-list, edit scripts/check-public-pii.mjs (see file header)."
  );
  process.exit(1);
}

// Only run the full check when invoked directly (e.g. `node scripts/...`).
// Importing the module (for unit tests) exposes the detectors without running.
import { fileURLToPath } from "node:url";
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("sensitive-info-check: ERROR", err);
    process.exit(2);
  });
}

export { findFindings, findSecretFindings, looksLikeSecretValue, isDummySecret };
