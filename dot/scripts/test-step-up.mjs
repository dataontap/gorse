#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Integration tests for the step-up security gate (/api/v1/me/security).
 *
 * Covers the review-required behaviors:
 *   (a) verify-before-activate for backup contacts — the backup email only
 *       activates after the code sent to the NEW address is proven, and the
 *       backup phone is stored UNVERIFIED (no SMS proof of possession yet);
 *   (b) audit payloads include the step-up method for both step-up attempts
 *       and protected-setting mutations.
 *
 * Requires the dev server running with ENABLE_TEST_LOGIN=1 and DATABASE_URL
 * set (uses the neon-http driver for audit-row assertions). Run with:
 *
 *   node scripts/test-step-up.mjs
 */
import { neon } from "@neondatabase/serverless";

const BASE = process.env.TEST_BASE_URL || "http://localhost:5000";
const API = `${BASE}/api/v1/me/security`;

if (!databaseUrl) {
  console.error("DATABASE_URL is required for audit-log assertions");
  process.exit(1);
}
const sqlDb = neon(databaseUrl);

let pass = 0;
let fail = 0;
const failures = [];

function check(cond, label, extra) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    failures.push(label);
    console.log(`  ✗ ${label}${extra ? ` — ${JSON.stringify(extra)}` : ""}`);
  }
}

// Minimal cookie jar (connect.sid session cookie).
let cookie = "";
async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  let json = null;
  try {
    json = await res.json();
  } catch {
    // non-JSON body
  }
  return { status: res.status, json };
}

const startedAt = new Date().toISOString();

// --- 0. Unauthenticated access is refused outright -------------------------
{
  const r = await req("GET", "/api/v1/me/security/recovery");
  check(r.status === 401, "unauthenticated recovery read → 401", r);
}

// --- 1. Login (dev test login) ---------------------------------------------
const login = await req("POST", "/api/dev/test-login", {});
check(login.status === 200, "dev test-login succeeds", login);
const me = await req("GET", "/api/auth/user");
const userId = me.json?.id ?? me.json?.user?.id;
check(!!userId, "authenticated user id resolved", me.json);

// --- 2. Gate: protected endpoints demand step-up (428) ----------------------
for (const [method, path, body] of [
  ["GET", "/recovery", undefined],
  ["POST", "/recovery/backup-email", { email: "x@example.net" }],
  ["POST", "/recovery/backup-phone", { phone: "+15550001111" }],
  ["GET", "/geolocation", undefined],
]) {
  const r = await req(method, `${API.replace(BASE, "")}${path}`, body);
  check(
    r.status === 428 && r.json?.code === "STEP_UP_REQUIRED",
    `locked ${method} ${path} → 428 STEP_UP_REQUIRED`,
    r,
  );
}

// --- 3. Email OTP: wrong code burns an attempt, right code elevates ---------
const start = await req("POST", `${API.replace(BASE, "")}/step-up/email/start`, {});
check(start.status === 200 && !!start.json?.devCode, "OTP start returns devCode in dev", start);
const devCode = start.json.devCode;
const wrongCode = devCode === "000000" ? "111111" : "000000";

const bad = await req("POST", `${API.replace(BASE, "")}/step-up/email/verify`, { code: wrongCode });
check(bad.status === 400, "wrong OTP → 400 (attempt burned, not elevated)", bad);

const stillLocked = await req("GET", `${API.replace(BASE, "")}/recovery`);
check(stillLocked.status === 428, "still locked after wrong OTP", stillLocked);

const good = await req("POST", `${API.replace(BASE, "")}/step-up/email/verify`, { code: devCode });
check(good.status === 200 && good.json?.elevated === true, "correct OTP → elevated", good);
check(good.json?.method === "email_otp", "elevation reports method email_otp", good);

const unlocked = await req("GET", `${API.replace(BASE, "")}/recovery`);
check(unlocked.status === 200, "recovery readable while elevated", unlocked);

// --- 4. Verify-before-activate: backup email -------------------------------
const newEmail = `step-up-test-${Date.now()}@example.net`;
const emStart = await req("POST", `${API.replace(BASE, "")}/recovery/backup-email`, { email: newEmail });
check(emStart.status === 200 && !!emStart.json?.devCode, "backup-email change issues code to NEW address", emStart);

// Not active before verification:
const midRead = await req("GET", `${API.replace(BASE, "")}/recovery`);
check(midRead.json?.backupEmail !== newEmail, "new backup email NOT active before verification", midRead.json);

const emBad = await req("POST", `${API.replace(BASE, "")}/recovery/backup-email/verify`, { code: emStart.json.devCode === "000000" ? "111111" : "000000" });
check(emBad.status === 400, "wrong backup-email code rejected", emBad);

const emStart2 = await req("POST", `${API.replace(BASE, "")}/recovery/backup-email`, { email: newEmail });
const emGood = await req("POST", `${API.replace(BASE, "")}/recovery/backup-email/verify`, { code: emStart2.json.devCode });
check(
  emGood.status === 200 && emGood.json?.backupEmailVerified === true && emGood.json?.backupEmail === newEmail,
  "backup email activates only after code proof (verified=true)",
  emGood,
);

// --- 5. Backup phone: stored but UNVERIFIED (no SMS possession proof) -------
const newPhone = "+1555000" + String(Date.now()).slice(-4);
const phStart = await req("POST", `${API.replace(BASE, "")}/recovery/backup-phone`, { phone: newPhone });
check(phStart.status === 200 && !!phStart.json?.devCode, "backup-phone change issues code", phStart);
const phGood = await req("POST", `${API.replace(BASE, "")}/recovery/backup-phone/verify`, { code: phStart.json.devCode });
check(
  phGood.status === 200 && phGood.json?.backupPhoneVerified === false,
  "backup phone stored as UNVERIFIED (no SMS proof of possession)",
  phGood,
);
const phRead = await req("GET", `${API.replace(BASE, "")}/recovery`);
check(
  phRead.json?.backupPhone === newPhone && phRead.json?.backupPhoneVerified === false,
  "recovery read reflects unverified backup phone",
  phRead.json,
);

// --- 6. Geolocation while elevated + Lock now re-locks -----------------------
const geo = await req("GET", `${API.replace(BASE, "")}/geolocation`);
check(geo.status === 200, "geolocation readable while elevated", geo);

const lock = await req("POST", `${API.replace(BASE, "")}/step-up/clear`, {});
check(lock.status === 200, "lock-now succeeds", lock);
const relocked = await req("GET", `${API.replace(BASE, "")}/recovery`);
check(relocked.status === 428, "recovery locked again after lock-now", relocked);

// --- 7. Audit rows carry the step-up method ---------------------------------
// (small delay so async audit writes land)
await new Promise((r) => setTimeout(r, 1500));
const rows = await sqlDb`
  SELECT action, metadata
  FROM user_activity_logs
  WHERE user_id = ${userId}
    AND created_at >= ${startedAt}
    AND (action LIKE 'step_up_%' OR action LIKE 'recovery_%' OR action = 'geolocation_viewed')
`;
const byAction = new Map();
for (const row of rows) {
  if (!byAction.has(row.action)) byAction.set(row.action, []);
  byAction.get(row.action).push(row.metadata);
}
function methodOf(m) {
  const meta = typeof m === "string" ? JSON.parse(m) : m;
  return meta?.method ?? meta?.stepUpMethod ?? null;
}
for (const action of [
  "step_up_code_sent",
  "step_up_failed",
  "step_up_success",
]) {
  const metas = byAction.get(action) || [];
  check(
    metas.length > 0 && metas.every((m) => methodOf(m) === "email_otp"),
    `audit: ${action} logged with method=email_otp`,
    metas,
  );
}
for (const action of [
  "recovery_email_change_started",
  "recovery_email_verify_failed",
  "recovery_email_changed",
  "recovery_phone_change_started",
  "recovery_phone_changed",
  "geolocation_viewed",
]) {
  const metas = byAction.get(action) || [];
  check(
    metas.length > 0 && metas.every((m) => methodOf(m) === "email_otp"),
    `audit: ${action} logged with stepUpMethod=email_otp`,
    metas,
  );
}

// --- Summary -----------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("Failures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
