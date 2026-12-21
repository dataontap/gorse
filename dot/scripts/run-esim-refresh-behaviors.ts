/**
 * Task #739: behavioral tests for refreshUserLinesBoundedWithFetcher.
 *
 * Proves the four properties the production refreshUserLinesBounded must hold:
 *
 *   1. stale_code_replaced   – stale mirror + fresh upstream result → "refreshed"
 *                              (the upstream fetch ran and the stale mirror would
 *                              be overwritten with the carrier's live value)
 *   2. timeout_path          – slow upstream fetch + short deadline → "timeout"
 *   3. inflight_dedupe       – two concurrent forced refreshes share ONE upstream
 *                              call (the second caller joins the in-flight promise)
 *   4. failure_backoff       – upstream error → "failed"; immediate retry returns
 *                              "failed" again without calling upstream a second time
 *
 * Each case uses an isolated ForegroundRefreshState so no shared module state
 * leaks between them.
 *
 * Prints a JSON array as the last line for scripts/check-esim-swap-fault.mjs.
 */
import {
  makeForegroundRefreshState,
  refreshUserLinesBoundedWithFetcher,
  foregroundStatusFromRefresh,
  type LineRefreshResult,
  type BoundedRefreshStatus,
} from "../server/oxio-line-refresh";

const USER = "test-user-739";

type CaseResult = { name: string; got: unknown; ok: boolean; detail?: string };
const results: CaseResult[] = [];

function pass(name: string): void {
  results.push({ name, got: "ok", ok: true });
}

function fail(name: string, detail: string, got?: unknown): void {
  results.push({ name, got: got ?? "—", ok: false, detail });
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: a refreshFn that immediately returns a successful result (as if OXIO
// returned a fresh activation code and the mirror was reconciled).
// ─────────────────────────────────────────────────────────────────────────────
function successRefreshFn(callSpy: { count: number }) {
  return async (_userId: string): Promise<LineRefreshResult> => {
    callSpy.count++;
    return { upserted: 1, total: 1, phoneNumber: "+15550001111", mirrored: true };
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 1: stale mirror + fresh upstream → "refreshed"
//
// Scenario: the user's local DB mirror holds a stale activation code. The
// upstream refreshFn (mocking the real OXIO call + DB write) returns
// mirrored=true, meaning the canonical row was updated with OXIO's live value
// and written back to the users mirror. The bounded helper must report
// "refreshed" so buildEsimActivationPayload knows to re-read the user row
// (which now carries the carrier's fresh activation code).
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  const spy = { count: 0 };
  const status = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: true, timeoutMs: 5000, oxioConfigured: true },
    successRefreshFn(spy),
    state,
  );
  if (status === "refreshed" && spy.count === 1) {
    pass("stale_code_replaced");
  } else {
    fail("stale_code_replaced", `expected refreshed + 1 upstream call, got status=${status} calls=${spy.count}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 1b: verify foregroundStatusFromRefresh contract — only a run that set
// mirrored=true counts as "refreshed"; everything else is "failed".
// ─────────────────────────────────────────────────────────────────────────────
{
  const mirrored: LineRefreshResult = { upserted: 1, total: 1, phoneNumber: "+1555", mirrored: true };
  const notMirrored: LineRefreshResult = { upserted: 1, total: 1, phoneNumber: null, mirrored: false };
  const s1 = foregroundStatusFromRefresh(mirrored);
  const s2 = foregroundStatusFromRefresh(notMirrored);
  if (s1 === "refreshed" && s2 === "failed") {
    pass("status_mapping_contract");
  } else {
    fail("status_mapping_contract", `expected refreshed+failed, got ${s1}+${s2}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 2: timeout path
//
// Scenario: OXIO is reachable but slow — the upstream call takes longer than
// the caller's deadline. The bounded helper must return "timeout" so
// buildEsimActivationPayload can flag the details as possibly outdated. The
// upstream call continues in the background (dedupe map keeps the promise alive
// so the next request can join it).
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  // Upstream never resolves within the test's 10 ms window.
  let resolveNever!: () => void;
  const neverFn = async (_userId: string): Promise<LineRefreshResult> => {
    await new Promise<void>((r) => { resolveNever = r; });
    return { upserted: 1, total: 1, phoneNumber: null, mirrored: true };
  };
  const status = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: true, timeoutMs: 10, oxioConfigured: true },
    neverFn,
    state,
  );
  // Resolve the dangling promise so Node can GC it.
  resolveNever?.();
  if (status === "timeout") {
    pass("timeout_path");
  } else {
    fail("timeout_path", `expected timeout, got ${status}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 3: in-flight dedupe
//
// Scenario: a subscriber hammers the eSIM dialog refresh button. Two concurrent
// calls with force=true must share ONE upstream OXIO call — the second caller
// joins the in-flight promise instead of issuing a parallel request.
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  const spy = { count: 0 };
  // Both callers share the SAME state, so the second sees the first's in-flight.
  const [s1, s2] = await Promise.all([
    refreshUserLinesBoundedWithFetcher(
      USER,
      { force: true, timeoutMs: 5000, oxioConfigured: true },
      successRefreshFn(spy),
      state,
    ),
    refreshUserLinesBoundedWithFetcher(
      USER,
      { force: true, timeoutMs: 5000, oxioConfigured: true },
      successRefreshFn(spy),
      state,
    ),
  ]);
  if (s1 === "refreshed" && s2 === "refreshed" && spy.count === 1) {
    pass("inflight_dedupe");
  } else {
    fail(
      "inflight_dedupe",
      `expected both refreshed + 1 call; got s1=${s1} s2=${s2} calls=${spy.count}`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 4: failure backoff
//
// Scenario: OXIO is down. The first call throws → "failed". An immediate retry
// (e.g. another refresh click) must also return "failed" without making a
// second upstream call — the failure backoff window prevents hammering a broken
// carrier API.
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  const spy = { count: 0 };
  const failingFn = async (_userId: string): Promise<LineRefreshResult> => {
    spy.count++;
    throw new Error("OXIO upstream error (simulated)");
  };
  // First call: upstream throws → "failed".
  const s1 = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: true, timeoutMs: 5000, oxioConfigured: true },
    failingFn,
    state,
  );
  // Second call: backoff window not yet expired → "failed" without hitting upstream.
  const s2 = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: true, timeoutMs: 5000, oxioConfigured: true },
    failingFn,
    state,
  );
  if (s1 === "failed" && s2 === "failed" && spy.count === 1) {
    pass("failure_backoff");
  } else {
    fail(
      "failure_backoff",
      `expected failed+failed + 1 upstream call; got s1=${s1} s2=${s2} calls=${spy.count}`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 5: oxio not configured → "skipped" (no upstream call)
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  const spy = { count: 0 };
  const status = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: true, timeoutMs: 5000, oxioConfigured: false },
    successRefreshFn(spy),
    state,
  );
  if (status === "skipped" && spy.count === 0) {
    pass("oxio_not_configured_skipped");
  } else {
    fail("oxio_not_configured_skipped", `expected skipped + 0 calls; got ${status} calls=${spy.count}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Case 6: success TTL throttle (non-force)
//
// After a successful refresh, a non-forced call within the TTL window must be
// skipped (no upstream call). This is the normal page-load path after a recent
// forced refresh.
// ─────────────────────────────────────────────────────────────────────────────
{
  const state = makeForegroundRefreshState();
  const spy = { count: 0 };
  // Seed the state as if a recent success just happened.
  state.lastSuccess.set(USER, Date.now());
  const status = await refreshUserLinesBoundedWithFetcher(
    USER,
    { force: false, timeoutMs: 5000, oxioConfigured: true },
    successRefreshFn(spy),
    state,
  );
  if (status === "skipped" && spy.count === 0) {
    pass("success_ttl_throttle");
  } else {
    fail("success_ttl_throttle", `expected skipped + 0 calls; got ${status} calls=${spy.count}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Output
// ─────────────────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  for (const f of failed) {
    process.stderr.write(`  ✗ ${f.name}${f.detail ? ` — ${f.detail}` : ""}\n`);
  }
}
console.log(JSON.stringify(results));
if (failed.length > 0) process.exit(1);
