#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Subscriber activity-feed privacy guard (Task #730)
 * --------------------------------------------------
 * The "My plans" line-activity history must only ever contain the signed-in
 * user's own events. This check locks that in:
 *
 *   1. Static: getOwnActionHistory filters BOTH sources by the caller's user
 *      id — agent_action_events by target_user_id, archived oxio_lines by
 *      user_id — and the endpoint resolves the caller from the session.
 *      Each ownership predicate is bound to its own query block, not just
 *      "appears somewhere in the function".
 *   2. Live: seed distinguishable action events + archived lines for the demo
 *      owner AND for a second fixture user (markers are generated per run and
 *      verified absent from the owner's PRE-seed feed, so real data can never
 *      collide), call /api/v1/me/oxio/history as the owner, and assert the
 *      owner's markers appear while none of the other user's markers leak.
 *
 * Cleanup is per-resource; any cleanup failure fails the whole check, and a
 * MARK-based sweep runs as a safety net so no fixture residue survives.
 *
 * Run: node scripts/check-history-scoping.mjs
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL.
 */
import { readFileSync } from "node:fs";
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

console.log(`history-scoping-check: base URL ${BASE_URL}\n`);

const MARK = `hist-scope-${randomUUID().slice(0, 8)}`;
let otherUserId = null;
let seeded = false;

async function fetchHistory(cookie) {
  const res = await fetch(`${BASE_URL}/api/v1/me/oxio/history?limit=100`, {
    headers: { Cookie: cookie },
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json, raw: JSON.stringify(json?.data?.events || []) };
}

// Random, per-run last-4 markers. `baselineRaw` is the owner's PRE-seed feed;
// regenerate until the marker cannot collide with anything already shown.
function pickMarker(baselineRaw, taken) {
  for (let i = 0; i < 200; i++) {
    const last4 = String(1000 + Math.floor(Math.random() * 9000));
    if (taken.has(last4)) continue;
    if (baselineRaw.includes(last4)) continue;
    taken.add(last4);
    return last4;
  }
  throw new Error("could not pick a collision-free last-4 marker");
}

try {
  console.log("[0] static source checks");
  const actionsSrc = readFileSync("server/oxio-agent-actions.ts", "utf8");
  const subSrc = readFileSync("server/routes-subscriber.ts", "utf8");

  const histStart = actionsSrc.indexOf("export async function getOwnActionHistory");
  assert(histStart >= 0, "getOwnActionHistory exists");
  const histFn = actionsSrc.slice(histStart, actionsSrc.indexOf("\n}", histStart) + 2);

  // Bind the ownership predicate to the action-event query block itself.
  const evQueryStart = histFn.indexOf("agentActionEvents.findMany");
  const evQuery = evQueryStart >= 0 ? histFn.slice(evQueryStart, histFn.indexOf("});", evQueryStart) + 3) : "";
  assert(
    evQueryStart >= 0 && /where:.*targetUserId,\s*user\.id\)/s.test(evQuery),
    "action-event query block itself filters by targetUserId = user.id",
  );
  assert(
    (histFn.match(/findMany/g) || []).length === 1,
    "history path issues exactly one agent-event query (no second, unscoped one)",
  );

  // Bind the ownership predicate to the archived-line query block itself.
  const archStart = histFn.indexOf(".from(oxioLines)");
  const archQuery = archStart >= 0 ? histFn.slice(archStart, histFn.indexOf(";", archStart)) : "";
  assert(
    archStart >= 0 && /\.where\([^;]*oxioLines\.userId,\s*user\.id\)/s.test(archQuery),
    "archived-line query block itself filters by oxioLines.userId = user.id",
  );

  const routeStart = subSrc.indexOf('subscriberRouter.get("/me/oxio/history"');
  assert(routeStart >= 0, "GET /me/oxio/history route exists");
  const routeBlock = subSrc.slice(routeStart, subSrc.indexOf("});", routeStart) + 3);
  assert(
    /getUserId\(req\)/.test(routeBlock) && /resolveTargetUser\(userId\)/.test(routeBlock),
    "history route resolves the target from the SESSION user, not request params",
  );
  assert(
    !/req\.(query|params|body)\.(userId|targetUserId|user_id)/.test(routeBlock),
    "history route accepts no caller-supplied user id",
  );

  console.log("\n[1] live: feed contains only the caller's events");
  await waitForServer();
  const cookie = await loginCookie(TEST_LOGIN_EMAIL);
  ok(`signed in via dev test-login as ${TEST_LOGIN_EMAIL}`);

  const ownerRes = await q(`SELECT id FROM users WHERE lower(email) = lower($1)`, [TEST_LOGIN_EMAIL]);
  const ownerId = ownerRes.rows[0]?.id;
  if (!ownerId) throw new Error("demo owner user not found");

  // Baseline BEFORE seeding — markers are chosen to be absent from it.
  const baseline = await fetchHistory(cookie);
  assert(baseline.status === 200, `pre-seed history returns 200 (${baseline.status})`);
  const taken = new Set();
  const OWNER_L4 = pickMarker(baseline.raw, taken);
  const OTHER_EV_L4 = pickMarker(baseline.raw, taken);
  const OTHER_PH_L4 = pickMarker(baseline.raw, taken);
  const OTHER_IC_L4 = pickMarker(baseline.raw, taken);
  const OWNER_PH = `+1555010${OWNER_L4}`;
  const OTHER_EV_PH = `+1555010${OTHER_EV_L4}`;
  const OTHER_PH = `+1555010${OTHER_PH_L4}`;
  const OWNER_ICCID = `891065061000000${OWNER_L4}F`;
  const OTHER_ICCID = `891065061000000${OTHER_IC_L4}F`;
  ok(`per-run markers picked (owner ${OWNER_L4}; other ${OTHER_EV_L4}/${OTHER_PH_L4}/${OTHER_IC_L4}) — verified absent pre-seed`);

  otherUserId = randomUUID();
  await q(
    `INSERT INTO users (id, email, role, name, enabled) VALUES ($1, $2, 'user', $3, true)`,
    [otherUserId, `${MARK}@oxio.local`, MARK],
  );

  // Seed one visible action event per user; metadata carries MARK for sweep.
  for (const [uid, ph] of [[ownerId, OWNER_PH], [otherUserId, OTHER_EV_PH]]) {
    await q(
      `INSERT INTO agent_action_events (action_id, category, actor_user_id, target_user_id, status, metadata)
       VALUES ('sim.swap', 'line', $1, $1, 'succeeded', $2::jsonb)`,
      [uid, JSON.stringify({ phoneNumber: ph, checkMark: MARK })],
    );
  }
  // Seed one archived line per user with the per-run last-4 markers.
  for (const [uid, ph, iccid, suffix] of [
    [ownerId, OWNER_PH, OWNER_ICCID, "own"],
    [otherUserId, OTHER_PH, OTHER_ICCID, "other"],
  ]) {
    await q(
      `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, country_code, phone_number, iccid, status, archived_at, archive_reason, created_at, updated_at)
       VALUES ($1, $2, $3, 'US', $4, $5, 'ACTIVATED', NOW(), 'history-scoping check fixture', NOW(), NOW())`,
      [uid, `${MARK}-enduser-${suffix}`, `${MARK}-line-${suffix}`, ph, iccid],
    );
  }
  seeded = true;
  ok("seeded action events + archived lines for owner and a second fixture user");

  const after = await fetchHistory(cookie);
  assert(after.status === 200, `history endpoint returns 200 (${after.status})`);
  const events = after.json?.data?.events || [];
  assert(Array.isArray(events) && events.length > 0, `history returned events (${events.length})`);

  assert(
    events.some((e) => e.actionId === "sim.swap" && e.phoneNumber === OWNER_PH),
    "owner's seeded action event is present",
  );
  assert(
    events.some((e) => e.actionId === "line.archived" && String(e.phoneNumber || "").endsWith(OWNER_L4)),
    "owner's seeded archived line is present (masked last-4)",
  );
  assert(!after.raw.includes(OTHER_EV_PH), "other user's action-event phone number does NOT leak");
  assert(!after.raw.includes(OTHER_PH_L4), "other user's archived phone last-4 does NOT leak");
  assert(!after.raw.includes(`${OTHER_IC_L4}F`), "other user's archived ICCID last-4 does NOT leak");
  assert(
    !after.raw.includes(otherUserId) && !after.raw.includes("actorUserId"),
    "no user ids or actor attribution in the payload",
  );

  // Unauthenticated callers get no feed at all.
  const anon = await fetch(`${BASE_URL}/api/v1/me/oxio/history`);
  assert(anon.status === 401 || anon.status === 403, `unauthenticated request is rejected (${anon.status})`);
} catch (err) {
  fail("unexpected error", err?.stack || String(err));
} finally {
  // Per-resource cleanup: continue past individual failures, count each one
  // as a check failure, then run a MARK-based sweep as a safety net.
  const cleanup = async (label, text, params) => {
    try {
      await q(text, params);
    } catch (e) {
      fail(`cleanup: ${label}`, e?.message || String(e));
    }
  };
  if (seeded || otherUserId) {
    await cleanup("seeded action events", `DELETE FROM agent_action_events WHERE metadata->>'checkMark' = $1`, [MARK]);
    await cleanup("seeded archived lines", `DELETE FROM oxio_lines WHERE line_id LIKE $1`, [`${MARK}-line-%`]);
    await cleanup("fixture user", `DELETE FROM users WHERE email = $1`, [`${MARK}@oxio.local`]);
    // Residue audit: the check FAILS if anything marked survived.
    try {
      const residue = await q(
        `SELECT (SELECT COUNT(*)::int FROM agent_action_events WHERE metadata->>'checkMark' = $1)
              + (SELECT COUNT(*)::int FROM oxio_lines WHERE line_id LIKE $2)
              + (SELECT COUNT(*)::int FROM users WHERE email = $3) AS n`,
        [MARK, `${MARK}-line-%`, `${MARK}@oxio.local`],
      );
      assert(residue.rows[0].n === 0, "cleanup left zero test residue", `${residue.rows[0].n} row(s) remain`);
    } catch (e) {
      fail("cleanup residue audit", e?.message || String(e));
    }
  }
  await pool.end();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll history scoping checks passed.");
