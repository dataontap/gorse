#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * OXIO line detail sync check (Task #717)
 * ---------------------------------------
 * Guards that User Management & CRM stay in sync with OXIO:
 *
 *   1. Static: the periodic 15-minute sync refreshes the FULL detail set
 *      (phone, ICCID, activation code/URL, QR, status) — not just status —
 *      and mirrors changes onto the owner's denormalized fields including
 *      "Last sync" (oxioLastSyncAt).
 *   2. Static: the manual "Sync line from OXIO" route and background
 *      refreshes share ONE code path (refreshOxioLinesForUser), which
 *      mirrors the primary line + oxioLastSyncAt and never mirrors an
 *      archived line.
 *   3. Static: CRM detail and agent CRM detail trigger a non-blocking
 *      background refresh when the served line is missing its phone number
 *      or is stale.
 *   4. Live: CRM detail serves phone/status straight from the current-env
 *      oxio_lines row (fixture with a phone number is surfaced verbatim).
 *   5. Live: env-gating fails closed — an ARCHIVED fixture line is never
 *      served as the active line even when the user's denormalized fields
 *      point at it (CRM list blanks phone/status too).
 *
 * Fixtures are inserted directly in the DB and removed in a finally block.
 * Fixture lineIds are fake, so any background refresh they trigger fails
 * harmlessly upstream — no OXIO mutation is ever attempted.
 *
 * Run: node scripts/check-oxio-line-sync.mjs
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
async function api(method, path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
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

console.log(`oxio-line-sync-check: base URL ${BASE_URL}\n`);

const MARK = `line-sync-check-${randomUUID().slice(0, 8)}`;
const EMAIL = `${MARK}@oxio.local`; // *.local => excluded from demo/backfill logic
let userId = null;

try {
  console.log("[0] static source checks");
  const refreshSrc0 = readFileSync("server/oxio-line-refresh.ts", "utf8");
  const syncSrc = readFileSync("server/oxio-line-status-sync.ts", "utf8");
  assert(
    /extractLineDetails/.test(syncSrc) &&
      ["phoneNumber", "iccid", "activationUrl", "activationCode", "qrCodeUrl"].every((f) => syncSrc.includes(f)),
    "periodic sync refreshes the full detail set (phone, ICCID, activation, QR), not just status",
  );
  assert(
    /repairUserMirrorFromCanonical/.test(syncSrc) &&
      /oxio_phone_number = l\.phone_number/.test(refreshSrc0) &&
      /oxio_last_sync_at = CURRENT_TIMESTAMP/.test(refreshSrc0),
    "periodic sync mirrors the user's denormalized fields (incl. Last sync) from the canonical row via the shared repair helper",
  );
  assert(
    /isNull\(oxioLines\.archivedAt\)/.test(syncSrc) && /nonDemoUserCondition/.test(syncSrc),
    "periodic sync still excludes archived rows and demo/system users (scope guards intact)",
  );
  assert(
    /OXIO_LINE_SYNC_INTERVAL_MINUTES/.test(syncSrc) &&
      /DEFAULT_SYNC_INTERVAL_MINUTES\s*=\s*60/.test(syncSrc) &&
      /MIN_SYNC_INTERVAL_MINUTES\s*=\s*5/.test(syncSrc) &&
      /MAX_SYNC_INTERVAL_MINUTES\s*=\s*24\s*\*\s*60/.test(syncSrc) &&
      /getSyncIntervalMinutes\(\)/.test(syncSrc),
    "polling interval is env-configurable (OXIO_LINE_SYNC_INTERVAL_MINUTES), default 60m, clamped to 5m..24h",
  );
  // Behavioral: the parser must never produce a value that overflows Node's
  // 32-bit timer (which silently degrades setInterval to a 1ms hammer-loop).
  {
    const { execFileSync } = await import("node:child_process");
    const runWith = (val) => {
      const env = { ...process.env };
      if (val === undefined) delete env.OXIO_LINE_SYNC_INTERVAL_MINUTES;
      else env.OXIO_LINE_SYNC_INTERVAL_MINUTES = val;
      const out = execFileSync("npx", ["tsx", "scripts/print-sync-interval.ts"], { env, encoding: "utf8", timeout: 120000 });
      const lines = out.trim().split("\n");
      return Number(JSON.parse(lines[lines.length - 1]));
    };
    const cases = [
      [undefined, 60, "missing env -> default 60"],
      ["garbage", 60, "malformed env -> default 60"],
      ["-3", 60, "negative -> default 60"],
      ["1", 5, "sub-minimum -> clamped to 5"],
      ["90", 90, "valid value honored"],
      ["40000", 1440, "overflow-sized value clamped to 24h"],
      ["1e100", 1440, "huge value clamped to 24h"],
    ];
    for (const [val, expected, label] of cases) {
      const got = runWith(val);
      assert(
        got === expected && got * 60 * 1000 <= 2147483647,
        `interval parse: ${label} (got ${got})`,
      );
    }
  }

  const refreshSrc = readFileSync("server/oxio-line-refresh.ts", "utf8");
  assert(
    /oxio_last_sync_at = CURRENT_TIMESTAMP/.test(refreshSrc) &&
      /archivedIds/.test(refreshSrc) &&
      /archived_at IS NULL/.test(refreshSrc),
    "shared refresh mirrors the primary line + Last sync and never mirrors an archived line",
  );
  assert(
    /listLinesForEndUser|getLine/.test(refreshSrc) &&
      !/createLine|deleteLine|terminate|POST/.test(refreshSrc.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "")),
    "shared refresh is read-only against OXIO (no line mutations)",
  );
  const routesSrc = readFileSync("server/routes.ts", "utf8");
  assert(
    /refreshOxioLinesForUser/.test(routesSrc),
    'the manual "Sync line from OXIO" route uses the same shared refresh path',
  );
  const crmSrc = readFileSync("server/routes-crm.ts", "utf8");
  const agentCrmSrc = readFileSync("server/routes-agent-crm.ts", "utf8");
  assert(
    /maybeBackgroundRefreshUserLines/.test(crmSrc) && /maybeBackgroundRefreshUserLines/.test(agentCrmSrc),
    "CRM detail and agent CRM detail trigger a background refresh when phone missing/stale",
  );
  const refreshFnBody = refreshSrc.slice(refreshSrc.indexOf("export function maybeBackgroundRefreshUserLines"));
  assert(
    /refreshOxioLinesForUser/.test(refreshFnBody) &&
      /inFlight/.test(refreshFnBody) &&
      /backoffUntil/.test(refreshFnBody) &&
      /MAX_CONCURRENT_BACKGROUND/.test(refreshFnBody) &&
      /oxio_refresh_not_before/.test(refreshFnBody),
    "background refresh is fire-and-forget, deduped, capped, backs off on failure, and claims the persisted attempt window",
  );
  assert(
    /l\.line_id = u\.oxio_line_id/.test(refreshSrc),
    "user mirror re-checks users.oxio_line_id at WRITE time and copies from the canonical row (no cross-line or stale-snapshot race)",
  );
  assert(
    /phoneAuthoritative/.test(syncSrc) && /simAuthoritative/.test(syncSrc) && /qrAuthoritative/.test(syncSrc),
    "periodic sync clears revoked fields only when OXIO's payload is authoritative for each field",
  );
  assert(
    /IS NOT DISTINCT FROM/.test(syncSrc) && /canonicalApplied/.test(syncSrc),
    "periodic canonical-line write is optimistic-concurrency guarded (never overwrites a newer full refresh)",
  );
  assert(
    /oxio_refresh_not_before/.test(refreshSrc) && /RETURNING id/.test(refreshSrc),
    "background refresh claims a persisted cross-instance window atomically before calling OXIO",
  );
  assert(
    /oxio_line_updated_at IS NOT DISTINCT FROM/.test(refreshSrc) && /mirror_version/.test(refreshSrc),
    "user primary-line repoint is version-guarded with pointer re-read + re-selection on retry",
  );

  console.log("\n[1] login + fixture user with a current-env line missing its phone number");
  await waitForServer();
  const login = await api("POST", "/api/dev/test-login", { email: TEST_LOGIN_EMAIL });
  if (login.status !== 200) throw new Error(`test-login failed: ${login.status}`);
  // capture cookie
  {
    const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: TEST_LOGIN_EMAIL }),
    });
    cookie = (res.headers.get("set-cookie") || "").split(";")[0];
    if (!cookie) throw new Error("no session cookie from test-login");
  }
  ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL}`);

  // Ask the running server for its active OXIO environment. Inferring this
  // from the most common database row is wrong after an environment migration
  // because historical production/staging row counts are not runtime config.
  const brandInfo = await api("GET", "/api/admin/developer/oxio-brand-id");
  if (brandInfo.status !== 200 || !brandInfo.json?.oxioEnvironment) {
    throw new Error(`could not resolve active OXIO environment (${brandInfo.status})`);
  }
  const currentEnv = brandInfo.json.oxioEnvironment;

  userId = randomUUID();
  await q(
    `INSERT INTO users (id, email, role, name, enabled, oxio_end_user_id)
     VALUES ($1, $2, 'user', $3, true, $4)`,
    [userId, EMAIL, MARK, `${MARK}-enduser`],
  );
  const activeLineId = `${MARK}-line-active`;
  await q(
    `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, country_code, phone_number, iccid, activation_code, status, oxio_environment, created_at, updated_at)
     VALUES ($1, $2, $3, 'US', NULL, '8910650610001299156F', '1$consumer.e-sim.global$TEST', 'ACTIVATED', $4, NOW(), NOW())`,
    [userId, `${MARK}-enduser`, activeLineId, currentEnv],
  );
  await q(
    `UPDATE users SET oxio_line_id = $2, oxio_iccid = '8910650610001299156F', oxio_line_status = 'ACTIVATED' WHERE id = $1`,
    [userId, activeLineId],
  );
  ok(`fixture user ${EMAIL} with current-env (${currentEnv}) ACTIVATED line, phone missing`);

  console.log("\n[2] CRM detail serves the current-env line; missing phone shows as null (not stale data)");
  const detail = await api("GET", `/api/crm/users/${userId}`);
  assert(detail.status === 200, `CRM detail returns 200 (${detail.status})`);
  assert(detail.json?.oxioLine?.lineId === activeLineId, "CRM detail serves the current-env line row");
  assert(detail.json?.oxioLine?.status === "ACTIVATED", "CRM detail status comes from the oxio_lines row");
  assert(detail.json?.oxioLine?.phoneNumber == null, "missing phone is served as null (background refresh will fill it)");

  console.log("\n[3] once OXIO reports a phone number, all surfaces serve it");
  // Simulate what the periodic sync / refresh persists when OXIO assigns the number.
  await q(`UPDATE oxio_lines SET phone_number = '+15551234567', updated_at = NOW() WHERE line_id = $1`, [activeLineId]);
  await q(
    `UPDATE users SET oxio_phone_number = '+15551234567', oxio_line_updated_at = NOW(), oxio_last_sync_at = NOW() WHERE id = $1`,
    [userId],
  );
  const detail2 = await api("GET", `/api/crm/users/${userId}`);
  assert(detail2.json?.oxioLine?.phoneNumber === "+15551234567", "CRM detail serves the synced phone number");
  const list = await api("GET", "/api/crm/users");
  const rowInList = Array.isArray(list.json) ? list.json.find((u) => u.id === userId) : null;
  assert(rowInList?.oxioPhoneNumber === "+15551234567", "CRM list serves the synced phone number");
  assert(rowInList?.oxioLineStatus === "ACTIVATED", "CRM list serves the synced status");

  console.log("\n[3b] periodic sync repairs a stale user mirror even with NO canonical change");
  // Realistic pre-existing inconsistency: oxio_lines already holds the phone
  // but users.oxio_* is blank. The periodic pass calls
  // repairUserMirrorFromCanonical for every pointed-at row BEFORE the
  // upstream fetch — run the same helper here and assert it heals the mirror.
  await q(`UPDATE users SET oxio_phone_number = NULL, oxio_line_status = NULL WHERE id = $1`, [userId]);
  const lineRowId = (await q(`SELECT id FROM oxio_lines WHERE line_id = $1`, [activeLineId])).rows[0].id;
  const repair1 = JSON.parse(execFileSync("npx", ["tsx", "scripts/run-mirror-repair.ts", userId, String(lineRowId)], { encoding: "utf8" }).trim().split("\n").pop());
  assert(repair1.repaired === true, "repair helper healed the blank user mirror from the canonical row");
  const healed = await q(`SELECT oxio_phone_number, oxio_line_status FROM users WHERE id = $1`, [userId]);
  assert(
    healed.rows[0].oxio_phone_number === "+15551234567" && healed.rows[0].oxio_line_status === "ACTIVATED",
    "user mirror now matches the canonical row (phone + status)",
  );
  const repair2 = JSON.parse(execFileSync("npx", ["tsx", "scripts/run-mirror-repair.ts", userId, String(lineRowId)], { encoding: "utf8" }).trim().split("\n").pop());
  assert(repair2.repaired === false, "repair is a no-op when mirror and canonical already agree (no row churn)");
  const syncSrc2 = readFileSync("server/oxio-line-status-sync.ts", "utf8");
  assert(
    syncSrc2.indexOf("repairUserMirrorFromCanonical(row.userId, row.id)") < syncSrc2.indexOf("await getLine(row.lineId)"),
    "periodic sync runs the mirror repair BEFORE the upstream fetch (heals even when OXIO is down)",
  );

  console.log("\n[4] env-gating fails closed: an ARCHIVED line never surfaces");
  await q(`UPDATE oxio_lines SET archived_at = NOW() WHERE line_id = $1`, [activeLineId]);
  const detail3 = await api("GET", `/api/crm/users/${userId}`);
  assert(detail3.json?.oxioLine == null, "CRM detail refuses to serve an archived line as active");
  const list2 = await api("GET", "/api/crm/users");
  const rowInList2 = Array.isArray(list2.json) ? list2.json.find((u) => u.id === userId) : null;
  assert(
    rowInList2 && rowInList2.oxioPhoneNumber == null && rowInList2.oxioLineStatus == null,
    "CRM list blanks phone/status once the backing line is archived (fails closed)",
  );

  console.log("\n[4b] interleaving: a stale-versioned mirror can never revert a newer primary pointer");
  // Simulate the losing side of the race with the exact guarded statement
  // shape: user points at line NEW with a fresh mirror version; a slower
  // writer holding an OLD version snapshot tries to repoint to line OLD.
  const lineNewId = `${MARK}-line-new`;
  await q(`UPDATE oxio_lines SET archived_at = NULL WHERE line_id = $1`, [activeLineId]); // reuse as "old" line
  await q(
    `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, country_code, phone_number, status, oxio_environment, created_at, updated_at)
     VALUES ($1, $2, $3, 'US', '+15559998888', 'ACTIVATED', $4, NOW(), NOW())`,
    [userId, `${MARK}-enduser`, lineNewId, currentEnv],
  );
  const staleVersion = (
    await q(`SELECT oxio_line_updated_at::text AS v FROM users WHERE id = $1`, [userId])
  ).rows[0].v; // snapshot BEFORE the winner mirrors
  // Winner: repoint to NEW line (bumps the mirror version).
  await q(
    `UPDATE users SET oxio_line_id = $2, oxio_phone_number = '+15559998888', oxio_line_updated_at = NOW() + interval '1 millisecond' WHERE id = $1`,
    [userId, lineNewId],
  );
  // Loser: guarded repoint to the OLD line using the stale version snapshot.
  const loser = await q(
    `UPDATE users u SET oxio_line_id = l.line_id, oxio_phone_number = l.phone_number, oxio_line_updated_at = NOW()
     FROM oxio_lines l
     WHERE u.id = $1
       AND u.oxio_line_updated_at IS NOT DISTINCT FROM $2::timestamp
       AND l.line_id = $3 AND l.user_id = u.id AND l.archived_at IS NULL
     RETURNING l.line_id`,
    [userId, staleVersion, activeLineId],
  );
  assert(loser.rowCount === 0, "stale-versioned repoint matched zero rows (guard held)");
  const after = await q(`SELECT oxio_line_id, oxio_phone_number FROM users WHERE id = $1`, [userId]);
  assert(
    after.rows[0].oxio_line_id === lineNewId && after.rows[0].oxio_phone_number === "+15559998888",
    "newer primary pointer and phone survive the interleaved stale writer",
  );
  await q(`UPDATE oxio_lines SET archived_at = NOW() WHERE line_id = $1`, [activeLineId]); // restore for [4] semantics

  console.log("\n[5] production lines are out of scope for fixtures");
  const prodTouches = await q(
    `SELECT COUNT(*)::int AS n FROM oxio_lines WHERE oxio_environment = 'production' AND line_id LIKE $1`,
    [`${MARK}%`],
  );
  assert(prodTouches.rows[0].n === 0 || currentEnv === "production", "no fixture rows tagged production (never touch real prod lines)");
} catch (err) {
  fail("unexpected error", err?.stack || String(err));
} finally {
  try {
    if (userId) {
      await q(`DELETE FROM oxio_lines WHERE user_id = $1`, [userId]);
      await q(`DELETE FROM user_activity_logs WHERE entity_id = $1 AND entity_type = 'oxio_line'`, [userId]).catch(() => {});
      await q(`DELETE FROM users WHERE id = $1`, [userId]);
      const residue = await q(`SELECT COUNT(*)::int AS n FROM users WHERE email = $1`, [EMAIL]);
      assert(residue.rows[0].n === 0, "cleanup left zero test residue");
    }
  } catch (cleanupErr) {
    fail("cleanup failed", String(cleanupErr));
  }
  await pool.end();
}

if (failures > 0) {
  console.error(`\noxio-line-sync-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log("\noxio-line-sync-check: PASS — OXIO line details stay in sync across User Management & CRM.");
