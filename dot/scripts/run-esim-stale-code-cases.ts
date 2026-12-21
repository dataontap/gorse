/**
 * Task #739: DB-backed behavioral proof that a stale activation code in the
 * local mirror is actually overwritten by the live carrier value.
 *
 * This exercises the REAL persistence path — refreshOxioLinesForUserWithFetcher
 * runs all the DB writes (oxio_lines upsert + guarded mirror reconciliation)
 * exactly as production does, but with the OXIO HTTP call replaced by a mock
 * fetcher that returns a controlled carrier payload containing a fresh code.
 *
 * What is proved:
 *  1. stale_code_in_canonical  – oxio_lines.activation_code starts as STALE,
 *     ends as FRESH after the refresh (canonical row overwritten).
 *  2. stale_code_in_mirror     – users.oxio_activation_code starts as STALE,
 *     ends as FRESH after the mirror reconciliation.
 *  3. result_flags_mirrored    – the LineRefreshResult says mirrored=true so
 *     the caller knows the mirror is now carrier-verified.
 *  4. iccid_also_updated       – the ICCID in both the canonical row and the
 *     mirror is the carrier's current value, not the stale snapshot.
 *
 * Prints a JSON array as the last line for check-esim-swap-fault.mjs.
 * Requires DATABASE_URL to be set.
 */

import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  refreshOxioLinesForUserWithFetcher,
  type LineRefreshResult,
} from "../server/oxio-line-refresh";
import {
  getOxioConfig,
  type OxioLinesListResponse,
  type OxioLineResponse,
} from "../server/oxio-client";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  process.stderr.write("DATABASE_URL is required\n");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });
const q = (text: string, params?: unknown[]) => pool.query(text, params);

type CaseResult = { name: string; ok: boolean; detail?: string };
const results: CaseResult[] = [];
const pass = (name: string) => results.push({ name, ok: true });
const fail = (name: string, detail: string) => results.push({ name, ok: false, detail });

// ─── Fixture constants ───────────────────────────────────────────────────────
const MARK = `stale-code-739-${randomUUID().slice(0, 8)}`;
const STALE_ICCID = "8910000000000000001";
const STALE_CODE = "1$old.smdp.carrier.example$STALE-CODE-739";
const FRESH_ICCID = "8910000000000000002";
const FRESH_CODE = "1$rsp.carrier.example$FRESH-CODE-739";

const userId = randomUUID();
const lineId = `${MARK}-line`;
const endUserId = `${MARK}-enduser`;
const email = `${MARK}@oxio.local`;
const activeBaseUrl = getOxioConfig().baseUrl;

let setupDone = false;

async function setup() {
  // Insert a user whose mirror holds the stale activation code.
  // The fixture identity is explicitly current for this test process. Task
  // #797 correctly rejects blank/legacy environments, while this test is
  // scoped to the line persistence path and injects all carrier responses.
  // oxio_line_updated_at set   → mirror version-guard gets a real timestamp
  //   (not NULL), preventing neon-http from coercing a null parameter to ""
  //   which would cause a "invalid input syntax for type timestamp" error.
  await q(
    `INSERT INTO users
       (id, email, role, name, enabled, oxio_end_user_id, oxio_line_id,
        oxio_activation_code, oxio_iccid, oxio_line_status, oxio_line_country,
        esim_requested_at, oxio_last_sync_env, oxio_line_updated_at)
      VALUES ($1,$2,'user',$3,true,$4,$5,$6,$7,'ACTIVATED','US',NOW(),$8,
             NOW() - interval '10 minutes')`,
    [userId, email, MARK, endUserId, lineId, STALE_CODE, STALE_ICCID, activeBaseUrl],
  );

  // Insert the canonical oxio_lines row with the same stale code.
  // oxio_environment is set to match whatever getOxioConfig() returns so
  // env-safe field gating does not filter it out in downstream assertions.
  await q(
    `INSERT INTO oxio_lines
       (user_id, oxio_end_user_id, line_id, country_code,
        iccid, activation_code, status, oxio_environment, created_at, updated_at)
     VALUES ($1,$2,$3,'US',$4,$5,'ACTIVATED',$6,NOW(),NOW())`,
    [userId, endUserId, lineId, STALE_ICCID, STALE_CODE, activeBaseUrl],
  );

  setupDone = true;
}

async function cleanup() {
  await q(`DELETE FROM oxio_lines WHERE user_id = $1`, [userId]);
  await q(`DELETE FROM users WHERE id = $1`, [userId]);
}

// ─── Carrier mocks ───────────────────────────────────────────────────────────
// Both mocks return the same fresh carrier payload. mockListLinesFn is used for
// the initial line listing; mockGetLineFn covers the per-attempt conflict
// re-fetch path so the test never makes real OXIO HTTP calls.
const freshLinePayload: OxioLineResponse = {
  lineId,
  status: "ACTIVATED",
  sim: {
    simType: "EMBEDDED",
    iccid: FRESH_ICCID,
    activationCode: FRESH_CODE,
  },
  phoneNumbers: [{ phoneNumber: "+15550001111", isPrimary: true }],
};

const mockListLinesFn = async (_endUserId: string): Promise<OxioLinesListResponse> => ({
  lines: [freshLinePayload],
  totalCount: 1,
});

// Inject so that the guarded-write retry loop never calls the real getLine API.
const mockGetLineFn = async (_lineId: string): Promise<OxioLineResponse> => freshLinePayload;

// ─── Run ─────────────────────────────────────────────────────────────────────
try {
  await setup();

  // Confirm baseline: DB holds the stale code before the refresh.
  const beforeLine = await q(
    `SELECT activation_code, iccid FROM oxio_lines WHERE line_id = $1`,
    [lineId],
  );
  const beforeUser = await q(
    `SELECT oxio_activation_code, oxio_iccid FROM users WHERE id = $1`,
    [userId],
  );
  if (
    beforeLine.rows[0]?.activation_code !== STALE_CODE ||
    beforeUser.rows[0]?.oxio_activation_code !== STALE_CODE
  ) {
    fail("baseline_stale_code_present", "fixture did not seed a stale code as expected");
  } else {
    pass("baseline_stale_code_present");
  }

  // ── Run the real refresh with mock carrier ──────────────────────────────
  let result: LineRefreshResult;
  try {
    result = await refreshOxioLinesForUserWithFetcher(userId, mockListLinesFn, {
      getLineFn: mockGetLineFn,
    });
  } catch (err: any) {
    // If the refresh itself throws, surface the error and mark all remaining
    // cases as failed so the check script surfaces a clear message.
    fail("refresh_ran_without_error", err?.message ?? String(err));
    fail("stale_code_in_canonical", "refresh threw — cannot verify");
    fail("stale_code_in_mirror", "refresh threw — cannot verify");
    fail("result_flags_mirrored", "refresh threw — cannot verify");
    fail("iccid_also_updated", "refresh threw — cannot verify");
    console.log(JSON.stringify(results));
    await cleanup();
    await pool.end();
    process.exit(1);
  }

  pass("refresh_ran_without_error");

  // ── Case 1: result reports mirrored=true ────────────────────────────────
  if (result.mirrored === true && result.upserted >= 1) {
    pass("result_flags_mirrored");
  } else {
    fail(
      "result_flags_mirrored",
      `expected mirrored=true upserted>=1; got mirrored=${result.mirrored} upserted=${result.upserted}`,
    );
  }

  // ── Case 2: canonical oxio_lines row now carries the fresh code ─────────
  const afterLine = await q(
    `SELECT activation_code, iccid FROM oxio_lines WHERE line_id = $1`,
    [lineId],
  );
  const canonicalCode = afterLine.rows[0]?.activation_code ?? null;
  const canonicalIccid = afterLine.rows[0]?.iccid ?? null;
  if (canonicalCode === FRESH_CODE) {
    pass("stale_code_in_canonical");
  } else {
    fail(
      "stale_code_in_canonical",
      `oxio_lines.activation_code: expected ${FRESH_CODE}, got ${canonicalCode}`,
    );
  }

  // ── Case 3: user mirror now carries the fresh code ──────────────────────
  const afterUser = await q(
    `SELECT oxio_activation_code, oxio_iccid FROM users WHERE id = $1`,
    [userId],
  );
  const mirrorCode = afterUser.rows[0]?.oxio_activation_code ?? null;
  const mirrorIccid = afterUser.rows[0]?.oxio_iccid ?? null;
  if (mirrorCode === FRESH_CODE) {
    pass("stale_code_in_mirror");
  } else {
    fail(
      "stale_code_in_mirror",
      `users.oxio_activation_code: expected ${FRESH_CODE}, got ${mirrorCode}`,
    );
  }

  // ── Case 4: ICCID also updated in both places ───────────────────────────
  if (canonicalIccid === FRESH_ICCID && mirrorIccid === FRESH_ICCID) {
    pass("iccid_also_updated");
  } else {
    fail(
      "iccid_also_updated",
      `canonical=${canonicalIccid} mirror=${mirrorIccid} (expected ${FRESH_ICCID} in both)`,
    );
  }
} catch (err: any) {
  fail("unexpected_error", err?.stack ?? String(err));
} finally {
  if (setupDone) await cleanup().catch(() => {});
  await pool.end();
}

// ─── Output ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const f of failed) {
  process.stderr.write(`  ✗ ${f.name}${f.detail ? ` — ${f.detail}` : ""}\n`);
}
console.log(JSON.stringify(results));
if (failed.length > 0) process.exit(1);
