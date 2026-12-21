import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fetchPlanBalances,
  formatDataBalanceKB,
  isPlanBalanceAccessDenied,
  planBalanceEndpoint,
  planBalanceQueryKey,
  PlanBalanceRequestError,
} from "../client/src/lib/plan-balances";

describe("carrier balance presentation and requests", () => {
  it("uses KB binary conversion, preserving genuine zero and unknown", () => {
    assert.equal(formatDataBalanceKB(1048576), "1 GB");
    assert.equal(formatDataBalanceKB(524288), "512 MB");
    assert.equal(formatDataBalanceKB(1572864), "1.5 GB");
    assert.equal(formatDataBalanceKB(1024), "1 MB");
    assert.equal(formatDataBalanceKB(1), "1 KB");
    assert.equal(formatDataBalanceKB(0), "0 KB");
    assert.equal(formatDataBalanceKB(0.001), "<0.01 KB");
    for (const value of [null, undefined, NaN, Infinity, -1]) {
      assert.equal(formatDataBalanceKB(value), "Unknown");
    }
  });

  it("isolates actor, role-preview and target cache identities", () => {
    const key = planBalanceQueryKey("actor-1", "owner:owner", "customer-1");
    assert.notDeepEqual(key, planBalanceQueryKey("actor-2", "owner:owner", "customer-1"));
    assert.notDeepEqual(key, planBalanceQueryKey("actor-1", "owner:agent", "customer-1"));
    assert.notDeepEqual(key, planBalanceQueryKey("actor-1", "owner:owner", "customer-2"));
    assert.notDeepEqual(key, planBalanceQueryKey("actor-1", "owner:owner"));
    assert.equal(planBalanceEndpoint(), "/api/v1/me/plan-balances");
    assert.equal(planBalanceEndpoint("user/id"), "/api/user360/users/user%2Fid/plan-balances");
  });

  it("uses the live endpoint with refresh and rejects unknown units instead of interpreting them", async () => {
    const original = globalThis.fetch;
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    let unit = "KB";
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json({
        unit,
        lines: [{
          lineKey: "owned-line",
          status: "fresh",
          updatedAt: null,
          error: null,
          plans: [{
            userPlanId: "instance-1", planId: null, displayName: null, status: null,
            dataBalances: [{ labelId: null, initialKB: 1048576, remainingKB: 1048576, unlimited: false }],
            outstandingBalance: "999",
            payments: [{ private: "not for display" }],
          }],
        }],
      });
    }) as typeof fetch;
    try {
      const response = await fetchPlanBalances(planBalanceEndpoint(), true);
      assert.equal(response.lines[0].plans[0].dataBalances[0].remainingKB, 1048576);
      assert.equal("payments" in response.lines[0].plans[0], false);
      assert.equal("outstandingBalance" in response.lines[0].plans[0], false);
      assert.equal(calls[0].url, "/api/v1/me/plan-balances?refresh=1");
      assert.equal(calls[0].init?.credentials, "include");
      assert.equal(calls[0].init?.cache, "no-store");
      unit = "MB";
      await assert.rejects(fetchPlanBalances(planBalanceEndpoint()), /units are unknown/);
      assert.equal(calls[1].url, "/api/v1/me/plan-balances");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("preserves auth and CPNI failures as access errors, never empty/zero balances", async () => {
    const original = globalThis.fetch;
    try {
      for (const status of [401, 403, 428]) {
        globalThis.fetch = (async () => Response.json({ message: `denied ${status}` }, { status })) as typeof fetch;
        await assert.rejects(fetchPlanBalances(planBalanceEndpoint("customer")), (error: unknown) => {
          assert.ok(error instanceof PlanBalanceRequestError);
          assert.equal(error.status, status);
          assert.equal(error.message, `denied ${status}`);
          assert.equal(isPlanBalanceAccessDenied(error), true);
          return true;
        });
      }
      assert.equal(isPlanBalanceAccessDenied(new PlanBalanceRequestError("provider down", 503)), false);
      assert.equal(isPlanBalanceAccessDenied(null), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});