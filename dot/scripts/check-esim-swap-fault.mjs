#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * eSIM swap stale-activation-code guard (Task #728)
 * -------------------------------------------------
 * Real production incident: after a SIM swap, OXIO's line GET paired the NEW
 * ICCID with the OLD, already-consumed activation code. LPA codes are
 * single-use and profile-bound, so the served QR installed a dead profile.
 *
 *   1. Static: the swap flow snapshots pre-swap credentials, records the raw
 *      swap response in the audit event, prefers the swap response's
 *      credentials over a stale follow-up GET, and flags the fault.
 *   2. Static: periodic sync AND the shared refresh path run the same
 *      detection after their guarded canonical writes (flag + clear).
 *   3. Static: the env-safe fields gate blanks activation creds and reports
 *      simCredentialFault; subscriber payload + staff line surfaces honor it;
 *      operators are notified once per fault episode via notifyOperational.
 *   4. Behavioral: isStaleActivationCode truth table (tsx runner).
 *   5. Live: a flagged fixture line is served WITHOUT installable creds on
 *      subscriber + staff + CRM surfaces (fault flag present); an unflagged
 *      control line still serves its creds.
 *
 * Run: node scripts/check-esim-swap-fault.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL.
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE_URL = process.env.SUBSCRIBER_CHECK_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
const TEST_LOGIN_EMAIL = process.env.SUBSCRIBER_CHECK_EMAIL || "demo-owner@oxio.local";

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

let cookie = "";
async function api(method, path, body, useCookie = cookie) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(useCookie ? { Cookie: useCookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

async function loginCookie(email) {
  const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (res.status !== 200) throw new Error(`test-login ${email} failed: ${res.status}`);
  const c = (res.headers.get("set-cookie") || "").split(";")[0];
  if (!c) throw new Error("no session cookie from test-login");
  return c;
}

async function waitForServer(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`).catch(() => fetch(BASE_URL));
      if (r) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server at ${BASE_URL} did not become reachable within ${timeoutMs / 1000}s`);
}

const pool = new pg.Pool({ connectionString: databaseUrl });
const q = (text, params) => pool.query(text, params);

console.log(`esim-swap-fault-check: base URL ${BASE_URL}\n`);

const MARK = `swap-fault-check-${randomUUID().slice(0, 8)}`;
const EMAIL = `${MARK}@oxio.local`;
let userId = null;
let ownerSnapshot = null;
let ownerRestored = false;
async function restoreOwner() {
  if (!ownerSnapshot || ownerRestored) return;
  await q(
    `UPDATE users SET oxio_line_id = $2, oxio_iccid = $3, oxio_phone_number = $4, oxio_activation_code = $5, oxio_line_status = $6, oxio_line_country = $7, esim_requested_at = $8, oxio_line_updated_at = $9, oxio_end_user_id = $10, oxio_last_sync_env = $11 WHERE id = $1`,
    [
      ownerSnapshot.id,
      ownerSnapshot.oxio_line_id,
      ownerSnapshot.oxio_iccid,
      ownerSnapshot.oxio_phone_number,
      ownerSnapshot.oxio_activation_code,
      ownerSnapshot.oxio_line_status,
      ownerSnapshot.oxio_line_country,
      ownerSnapshot.esim_requested_at,
      ownerSnapshot.oxio_line_updated_at,
      ownerSnapshot.oxio_end_user_id,
      ownerSnapshot.oxio_last_sync_env,
    ],
  );
  ownerRestored = true;
}

try {
  console.log("[0] static source checks");
  const faultSrc = readFileSync("server/oxio-sim-fault.ts", "utf8");
  const actionsSrc = readFileSync("server/oxio-agent-actions.ts", "utf8");
  const syncSrc = readFileSync("server/oxio-line-status-sync.ts", "utf8");
  const refreshSrc = readFileSync("server/oxio-line-refresh.ts", "utf8");
  const fieldsSrc = readFileSync("server/oxio-line-fields.ts", "utf8");
  const subSrc = readFileSync("server/routes-subscriber.ts", "utf8");
  const routesSrc = readFileSync("server/routes.ts", "utf8");
  const crmSrc = readFileSync("server/routes-crm.ts", "utf8");
  const schemaSrc = readFileSync("shared/schema.ts", "utf8");
  const indexSrc = readFileSync("server/index.ts", "utf8");

  assert(
    /simFaultAt: timestamp\("sim_fault_at"\)/.test(schemaSrc) &&
      /simFaultReason: text\("sim_fault_reason"\)/.test(schemaSrc) &&
      /ADD COLUMN IF NOT EXISTS sim_fault_at/.test(indexSrc) &&
      /ADD COLUMN IF NOT EXISTS sim_fault_reason/.test(indexSrc),
    "oxio_lines carries sim_fault_at/sim_fault_reason with an idempotent startup migration",
  );
  assert(
    /export function isStaleActivationCode/.test(faultSrc) &&
      /normalizeLpa/.test(faultSrc) &&
      /flagSimFault/.test(faultSrc) &&
      /clearSimFault/.test(faultSrc) &&
      /notifyOperational/.test(faultSrc) &&
      /sim_fault_at IS NULL/.test(faultSrc) &&
      /RETURNING line_id/.test(faultSrc),
    "single fault module: detector + idempotent flag (notify once) + clear",
  );
  const swapFn = actionsSrc.slice(actionsSrc.indexOf("const prevRow"), actionsSrc.indexOf("Swapped the SIM"));
  assert(
    /prevRow/.test(swapFn) &&
      /swapResponse: line/.test(actionsSrc) &&
      /staleActivationCode/.test(actionsSrc) &&
      /persisting the swap response/.test(actionsSrc) &&
      /faultSetForWrite\(existing, details\)/.test(actionsSrc) &&
      /flagSimFault/.test(actionsSrc),
    "swap flow snapshots pre-swap creds, audits the raw swap response, prefers swap-response creds over a stale GET, and persists containment atomically",
  );
  // Atomic containment: the fault fields must ride IN the same canonical
  // UPDATE that writes the credentials (faultSetForWrite spread into .set()),
  // with flagSimFault reduced to the once-only notification claim afterwards.
  assert(
    /faultSetForWrite\(row, details\)/.test(syncSrc) &&
      /\.\.\.faultSet,/.test(syncSrc) &&
      /flagSimFault/.test(syncSrc),
    "periodic sync persists fault containment atomically in its guarded canonical write",
  );
  assert(
    /faultSetForWrite\(existing, extractLineDetails\(lineForWrite\)\)/.test(refreshSrc) &&
      /\.\.\.lastFaultSet,/.test(refreshSrc) &&
      /flagSimFault/.test(refreshSrc),
    "shared refresh path persists fault containment atomically in its guarded canonical write",
  );
  assert(
    /export function faultSetForWrite/.test(faultSrc) &&
      /isStaleActivationCode\(prev, next\)/.test(faultSrc) &&
      /isFreshCredential\(prev, next\)/.test(faultSrc),
    "faultSetForWrite is the single atomic containment/clear predicate",
  );
  assert(
    /simCredentialFault: boolean/.test(fieldsSrc) &&
      /simFaultText/.test(fieldsSrc) &&
      /simCredentialFault \? null/.test(fieldsSrc),
    "env-safe fields gate blanks activation creds and reports simCredentialFault (::text cast — neon-http)",
  );
  assert(
    /safeLine\.simCredentialFault/.test(subSrc) && /simCredentialFault: true/.test(subSrc),
    "subscriber eSIM payload returns the fault flag instead of a dead QR (and never masks it with demo fallbacks)",
  );
  assert(
    /simCredentialFault: safeLine\.simCredentialFault/.test(routesSrc) && /simFaultReason/.test(routesSrc),
    "line views + admin line list expose the fault and withhold creds",
  );
  assert(/simCredentialFault/.test(crmSrc), "CRM detail withholds creds on a flagged line");
  const clientDialog = readFileSync("client/src/pages/me-plans.tsx", "utf8");
  const adminProfile = readFileSync("client/src/pages/admin-user-profile.tsx", "utf8");
  const adminLines = readFileSync("client/src/pages/admin-line-management.tsx", "utf8");
  const en = readFileSync("client/src/lib/translations/en.ts", "utf8");
  assert(
    /simCredentialFault/.test(clientDialog) && /esim-fault-panel/.test(clientDialog) && /subscriber\.esim\.faultHeading/.test(en),
    "subscriber dialog renders a warning panel (translated) instead of a dead QR",
  );
  assert(
    /oxio-line-sim-fault-badge/.test(adminProfile) && /lpa-sim-fault-warning/.test(adminLines),
    "staff surfaces show the fault (user profile badge + line-management warning)",
  );

  console.log("\n[0c] static: Task #738 live re-fetch + mobile-fit dialog");
  {
    const dialogSrc = readFileSync("client/src/components/ui/dialog.tsx", "utf8");
    const refreshSrc738 = readFileSync("server/oxio-line-refresh.ts", "utf8");
    assert(
      /export async function refreshUserLinesBounded/.test(refreshSrc738) &&
        /FOREGROUND_SUCCESS_TTL_MS/.test(refreshSrc738) &&
        /Promise\.race/.test(refreshSrc738),
      "bounded+throttled foreground refresh exists in the shared refresh module",
    );
    assert(
      /refreshUserLinesBounded\(userId, \{ force: !!opts\.forceRefresh \}\)/.test(subSrc) &&
        /liveSync/.test(subSrc) &&
        /req\.query\.refresh === "1"/.test(subSrc),
      "eSIM payload builder re-fetches live from OXIO (with ?refresh=1 force) and reports liveSync",
    );
    assert(
      !/[^:]min-w-\[500px\]/.test(dialogSrc) && /sm:min-w-\[500px\]/.test(dialogSrc),
      "shared dialog no longer forces a 500px minimum width on mobile (sm-only)",
    );
    const dlgClient = readFileSync("client/src/pages/me-plans.tsx", "utf8");
    assert(
      /dialog-esim"[\s\S]{0,200}/.test(dlgClient) && /max-h-\[90dvh\] overflow-y-auto" data-testid="dialog-esim"/.test(dlgClient),
      "eSIM dialog content scrolls within the viewport on small screens",
    );
    assert(
      /esim-stale-warning/.test(dlgClient) && /button-refresh-esim/.test(dlgClient) && /liveSync/.test(dlgClient),
      "subscriber dialog surfaces stale-details warning with an explicit refresh control",
    );
    for (const lang of ["en", "es", "fr"]) {
      const tr = readFileSync(`client/src/lib/translations/${lang}.ts`, "utf8");
      assert(
        /subscriber\.esim\.staleWarning/.test(tr) && /subscriber\.esim\.checkAgain/.test(tr) && /subscriber\.esim\.refreshed/.test(tr),
        `translations (${lang}) carry the refresh/stale strings`,
      );
    }
  }

  console.log("\n[0e] behavioral: bounded-refresh mechanics (timeout, dedupe, backoff — shared core)");
  {
    const out = execFileSync("npx", ["tsx", "scripts/run-esim-refresh-behaviors.ts"], { encoding: "utf8", timeout: 120000 });
    const lines = out.trim().split("\n");
    const cases = JSON.parse(lines[lines.length - 1]);
    const expected = {
      stale_code_replaced: true,
      status_mapping_contract: true,
      timeout_path: true,
      inflight_dedupe: true,
      failure_backoff: true,
      oxio_not_configured_skipped: true,
      success_ttl_throttle: true,
    };
    for (const c of cases) {
      assert(
        c.ok === expected[c.name],
        `bounded-refresh: ${c.name}`,
        c.detail ?? `got ok=${c.ok}`,
      );
    }
    assert(cases.length === Object.keys(expected).length, "all bounded-refresh behavior cases ran");
    // Both refreshUserLinesBounded (production) and refreshUserLinesBoundedWithFetcher (tests)
    // must delegate to the same _runBoundedRefreshCore — verified structurally here.
    const refreshSrc739 = readFileSync("server/oxio-line-refresh.ts", "utf8");
    assert(
      /_runBoundedRefreshCore/.test(refreshSrc739) &&
        /return _runBoundedRefreshCore\(userId, opts, refreshOxioLinesForUser, _prodRefreshState\)/.test(refreshSrc739) &&
        /return _runBoundedRefreshCore\(userId, opts, refreshFn, state\)/.test(refreshSrc739),
      "production and injectable bounded refresh delegate to the same _runBoundedRefreshCore (no duplication)",
    );
    assert(
      /export async function refreshOxioLinesForUserWithFetcher/.test(refreshSrc739) &&
        /return refreshOxioLinesForUserWithFetcher\(userId, listLinesForEndUser\)/.test(refreshSrc739),
      "refreshOxioLinesForUser delegates to refreshOxioLinesForUserWithFetcher (injectable real persistence path)",
    );
  }

  console.log("\n[0f] behavioral: stale activation code is overwritten by the live carrier value (DB-backed)");
  {
    const out = execFileSync("npx", ["tsx", "scripts/run-esim-stale-code-cases.ts"], {
      encoding: "utf8",
      timeout: 120000,
      env: {
        ...process.env,
        OXIO_ENV: "staging",
        OXIO_BASE_URL: "https://api-staging.brandvno.com",
      },
    });
    const lines = out.trim().split("\n");
    const cases = JSON.parse(lines[lines.length - 1]);
    const expected = {
      baseline_stale_code_present: true,
      refresh_ran_without_error: true,
      result_flags_mirrored: true,
      stale_code_in_canonical: true,
      stale_code_in_mirror: true,
      iccid_also_updated: true,
    };
    for (const c of cases) {
      assert(
        c.ok === expected[c.name],
        `stale-code: ${c.name}`,
        c.detail ?? `got ok=${c.ok}`,
      );
    }
    assert(cases.length === Object.keys(expected).length, "all stale-code replacement cases ran");
  }

  console.log("\n[0d] behavioral: foreground refresh verification mapping");
  {
    const out = execFileSync("npx", ["tsx", "scripts/run-foreground-status-cases.ts"], { encoding: "utf8", timeout: 120000 });
    const lines = out.trim().split("\n");
    const cases = JSON.parse(lines[lines.length - 1]);
    const expected = {
      mirrored_line_is_refreshed: "refreshed",
      zero_lines_not_verified: "failed",
      lines_but_none_eligible_not_verified: "failed",
      mirrored_without_phone_still_refreshed: "refreshed",
    };
    for (const c of cases) {
      assert(c.got === expected[c.name], `foreground status: ${c.name} -> ${expected[c.name]}`, `got ${c.got}`);
    }
    assert(cases.length === Object.keys(expected).length, "all foreground status cases ran");
    // Only a mirror-reconciled run may claim success in the bounded helper.
    const refreshSrc738b = readFileSync("server/oxio-line-refresh.ts", "utf8");
    assert(
      /foregroundStatusFromRefresh\(r\)/.test(refreshSrc738b) && /mirrored: mirrorReconciled/.test(refreshSrc738b),
      "bounded refresh reports refreshed ONLY when a current eligible line was reconciled",
    );
  }

  console.log("\n[0b] behavioral: stale-code detector truth table");
  {
    const out = execFileSync("npx", ["tsx", "scripts/run-sim-fault-cases.ts"], { encoding: "utf8", timeout: 120000 });
    const lines = out.trim().split("\n");
    const cases = JSON.parse(lines[lines.length - 1]);
    const expected = {
      iccid_changed_code_same: true,
      iccid_changed_code_same_prefix_variant: true,
      iccid_changed_code_new: false,
      iccid_same: false,
      next_missing_code: false,
      prev_missing_iccid: false,
      next_missing_iccid: false,
      url_fallback_stale: true,
      normalize_strips_prefix: true,
      fresh_prefix_variant_not_fresh: false,
      fresh_new_code: true,
      fresh_url_only_stale: false,
      fresh_url_only_new: true,
      fresh_missing_code_not_fresh: false,
      fresh_no_prior_credential_not_fresh: false,
    };
    for (const c of cases) {
      assert(c.got === expected[c.name], `detector: ${c.name} -> ${expected[c.name]}`, `got ${c.got}`);
    }
    assert(cases.length === Object.keys(expected).length, "all detector cases ran");
  }

  console.log("\n[1] live: flagged line is served WITHOUT installable credentials");
  await waitForServer();
  // Serialize with the other DB-mutating checks (demo-seed counts row
  // baselines and this check creates/deletes a fixture user mid-run, which
  // cascades to subscription rows). Same session-level advisory lock family.
  await q(`SELECT pg_advisory_lock(662001)`);
  ok("acquired cross-check advisory lock (662001)");
  cookie = await loginCookie(TEST_LOGIN_EMAIL);
  ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL}`);

  const oxioStatus = await api("GET", "/api/admin/developer/oxio/status");
  if (oxioStatus.status !== 200 || !["staging", "production"].includes(oxioStatus.json?.environment)) {
    throw new Error(`Could not resolve the running app's OXIO environment (HTTP ${oxioStatus.status})`);
  }
  const currentEnv = oxioStatus.json.environment;
  const currentBaseUrl = oxioStatus.json.baseUrl;

  userId = randomUUID();
  await q(
    `INSERT INTO users
       (id, email, role, name, enabled, oxio_end_user_id, oxio_last_sync_env, oxio_line_updated_at)
     VALUES ($1, $2, 'user', $3, true, $4, $5, NOW())`,
    [userId, EMAIL, MARK, `${MARK}-enduser`, currentBaseUrl],
  );
  const faultLineId = `${MARK}-line-fault`;
  const NEW_ICCID = "8910650610009999172F";
  const OLD_CODE = "1$consumer.e-sim.global$STALE-TEST";
  await q(
    `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, country_code, phone_number, iccid, activation_code, qr_code_url, status, oxio_environment, sim_fault_at, sim_fault_reason, created_at, updated_at)
     VALUES ($1, $2, $3, 'US', '+15550001111', $4, $5, 'https://example.com/qr.png', 'ACTIVATED', $6, NOW(), 'check fixture: stale post-swap activation code', NOW(), NOW())`,
    [userId, `${MARK}-enduser`, faultLineId, NEW_ICCID, OLD_CODE, currentEnv],
  );
  // Denormalized user mirror still holds the (dead) creds — the gate must win.
  await q(
    `UPDATE users SET oxio_line_id = $2, oxio_iccid = $3, oxio_phone_number = '+15550001111', oxio_activation_code = $4, oxio_line_status = 'ACTIVATED', oxio_line_country = 'US', esim_requested_at = NOW() WHERE id = $1`,
    [userId, faultLineId, NEW_ICCID, OLD_CODE],
  );
  ok(`fixture user ${EMAIL} with flagged current-env (${currentEnv}) line`);

  // Staff line view
  const staffView = await api("GET", `/api/users/${userId}/line`);
  assert(staffView.status === 200, `staff line view returns 200 (${staffView.status})`);
  assert(staffView.json?.line?.simCredentialFault === true, "staff line view reports simCredentialFault");
  assert(
    !staffView.json?.line?.activationCode && !staffView.json?.line?.activationUrl && !staffView.json?.line?.qrCodeUrl && !staffView.json?.line?.qrCodeDataUrl,
    "staff line view withholds activation code / URL / QR",
  );
  assert(staffView.json?.line?.iccid === NEW_ICCID, "staff line view still shows the ICCID (identity, not a credential)");

  // CRM detail
  const crm = await api("GET", `/api/crm/users/${userId}`);
  assert(crm.json?.oxioLine?.simCredentialFault === true, "CRM detail reports simCredentialFault");
  assert(
    !crm.json?.oxioLine?.activationCode && !crm.json?.oxioLine?.activationUrl && !crm.json?.oxioLine?.qrCodeUrl && !crm.json?.oxioLine?.qrCodeDataUrl,
    "CRM detail withholds activation code / URL / QR",
  );

  // Admin line list
  const adminList = await api("GET", `/api/admin/oxio-lines?userId=${userId}`);
  const adminRow = Array.isArray(adminList.json) ? adminList.json.find((l) => l.lineId === faultLineId) : null;
  assert(adminRow?.simCredentialFault === true, "admin line list reports simCredentialFault");
  assert(!adminRow?.activationCode && !adminRow?.qrCodeDataUrl, "admin line list withholds activation code / QR");

  // Admin line DETAIL (raw row endpoint) must apply the same gate
  const rowIdRes = await q(`SELECT id FROM oxio_lines WHERE line_id = $1`, [faultLineId]);
  const adminDetail = await api("GET", `/api/admin/oxio-lines/${rowIdRes.rows[0].id}`);
  assert(adminDetail.status === 200, `admin line detail returns 200 (${adminDetail.status})`);
  assert(adminDetail.json?.simCredentialFault === true, "admin line detail reports simCredentialFault");
  assert(
    !adminDetail.json?.activationCode && !adminDetail.json?.activationUrl && !adminDetail.json?.qrCodeUrl,
    "admin line detail withholds activation code / URL / QR",
  );

  // Subscriber payload: dev test-login only allows the demo owner, so point
  // the OWNER's denormalized line fields at the flagged fixture line for the
  // duration of this call (snapshotted and restored below in finally).
  const ownerRowRes = await q(
    `SELECT id, oxio_line_id, oxio_iccid, oxio_phone_number, oxio_activation_code, oxio_line_status, oxio_line_country, esim_requested_at, oxio_line_updated_at, oxio_end_user_id, oxio_last_sync_env
       FROM users WHERE lower(email) = lower($1)`,
    [TEST_LOGIN_EMAIL],
  );
  ownerSnapshot = ownerRowRes.rows[0] || null;
  if (!ownerSnapshot) {
    fail("demo owner user exists for the subscriber-payload check");
  } else {
    // oxio_line_updated_at = NOW() so the Task #738 pre-serve live refresh is
    // throttled (mirror is fresh) and cannot repoint the owner mid-check.
    await q(
      `UPDATE users SET oxio_line_id = $2, oxio_iccid = $3, oxio_phone_number = '+15550001111', oxio_activation_code = $4, oxio_line_status = 'ACTIVATED', oxio_line_country = 'US', esim_requested_at = NOW(), oxio_line_updated_at = NOW() WHERE id = $1`,
      [ownerSnapshot.id, faultLineId, NEW_ICCID, OLD_CODE],
    );
    const esim = await api("GET", `/api/v1/me/line/esim-activation`);
    assert(esim.status === 200, `subscriber esim-activation returns 200 (${esim.status})`);
    assert(esim.json?.simCredentialFault === true, "subscriber payload reports simCredentialFault");
    assert(
      !esim.json?.activationCode && !esim.json?.qrCodeDataUrl && !esim.json?.universalLink,
      "subscriber payload withholds LPA / QR / universal link (no demo fallback masking)",
    );
    // Task #738: payload reports the live-sync outcome; the freshly-written
    // mirror throttles the refresh so this check never round-trips to OXIO.
    assert(
      typeof esim.json?.liveSync === "string",
      `subscriber payload reports liveSync (${esim.json?.liveSync})`,
    );
    // Resend must fail CLOSED on a flagged line — before any OXIO fetch, so
    // it can neither leak the dead code nor overwrite the fault evidence.
    const resend = await api("POST", `/api/v1/me/oxio/resend-esim`, {});
    assert(resend.status === 400, `resend-esim on a flagged line is refused (${resend.status})`);
    assert(resend.json?.data?.simCredentialFault === true, "resend-esim refusal reports simCredentialFault");
    assert(
      !resend.json?.data?.activationCode && !resend.json?.data?.activationUrl && !resend.json?.data?.qrCodeDataUrl,
      "resend-esim refusal carries no activation credentials",
    );
    // Restore the owner immediately (finally also restores on error).
    await restoreOwner();
  }

  console.log("\n[1b] live: unverifiable refresh is reported, never claimed as carrier-verified");
  if (ownerSnapshot) {
    // Point the owner at the fixture line with a bogus OXIO end-user id and a
    // STALE mirror timestamp: the pre-serve refresh must run, fail upstream
    // (or find no eligible line), and the payload must say so — not "refreshed".
    await q(
      `UPDATE users SET oxio_line_id = $2, oxio_iccid = $3, oxio_phone_number = '+15550001111', oxio_activation_code = $4, oxio_line_status = 'ACTIVATED', oxio_line_country = 'US', esim_requested_at = NOW(), oxio_line_updated_at = NOW() - interval '1 hour', oxio_end_user_id = $5, oxio_last_sync_env = NULL WHERE id = $1`,
      [ownerSnapshot.id, faultLineId, NEW_ICCID, OLD_CODE, `${MARK}-bogus-enduser`],
    );
    // Fault flag is still set from section [1] — clear it so the unverified
    // path (not the fault path) is what's under test here.
    await q(`UPDATE oxio_lines SET sim_fault_at = NULL, sim_fault_reason = NULL WHERE line_id = $1`, [faultLineId]);
    const esimStale = await api("GET", `/api/v1/me/line/esim-activation?refresh=1`);
    assert(esimStale.status === 200, `esim-activation with unverifiable refresh returns 200 (${esimStale.status})`);
    assert(
      ["failed", "timeout"].includes(esimStale.json?.liveSync),
      `unverifiable refresh reports failed/timeout liveSync (${esimStale.json?.liveSync}) — client shows the stale warning`,
    );
    ownerRestored = false; // owner was re-mutated above — restore again
    await restoreOwner();
  }

  console.log("\n[2] live: unflagged control line still serves its credentials");
  await q(`UPDATE oxio_lines SET sim_fault_at = NULL, sim_fault_reason = NULL WHERE line_id = $1`, [faultLineId]);
  const staffView2 = await api("GET", `/api/users/${userId}/line`);
  assert(staffView2.json?.line?.simCredentialFault === false, "cleared line no longer reports a fault");
  assert(staffView2.json?.line?.activationCode === OLD_CODE, "cleared line serves its activation code again");
} catch (err) {
  fail("unexpected error", err?.stack || String(err));
} finally {
  try {
    await restoreOwner();
    if (userId) {
      await q(`DELETE FROM oxio_lines WHERE user_id = $1`, [userId]);
      await q(`DELETE FROM users WHERE id = $1`, [userId]);
    }
  } catch (cleanupErr) {
    console.error("cleanup failed:", cleanupErr);
  }
  await q(`SELECT pg_advisory_unlock_all()`).catch(() => {});
  await pool.end();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll eSIM swap fault checks passed.");
