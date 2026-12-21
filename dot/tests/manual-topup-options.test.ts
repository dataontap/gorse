import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getGlobalPaygTopUpOptions, TopUpError } from "../server/topup";

const plan = { id: "global-payg", name: "Global PAYG", price: "2.00", currency: "USD" };
const base = { id: 17, planId: plan.id, status: "active", metadata: {} };
const line = { id: "canonical-line", lineId: "owned-carrier-line", status: "ACTIVATED" };
type Readers = NonNullable<Parameters<typeof getGlobalPaygTopUpOptions>[1]>;

function fixture(overrides: Partial<Readers> = {}) {
  const calls: string[] = [];
  const readers: Readers = {
    getPlan: async () => { calls.push("plan"); return { ...plan, internalCarrierConfiguration: "not-for-subscribers" }; },
    getSubscriptions: async (userId) => {
      assert.equal(userId, "authenticated-owner");
      calls.push("subscriptions");
      return [base];
    },
    resolveLine: async (userId, subscriptionId) => {
      assert.equal(userId, "authenticated-owner");
      assert.equal(subscriptionId, base.id);
      calls.push("line");
      return line;
    },
    assertReady: async (planId) => {
      assert.equal(planId, plan.id);
      calls.push("readiness");
    },
    ...overrides,
  };
  return { readers, calls };
}

describe("owned manual top-up options (read-only)", () => {
  it("uses canonical owned-plan eligibility and price without depending on a public catalog listing", async () => {
    const { readers, calls } = fixture();
    assert.deepEqual(await getGlobalPaygTopUpOptions("authenticated-owner", readers), {
      eligible: true, reason: null, plan,
    });
    assert.deepEqual(calls, ["plan", "subscriptions", "line", "readiness"]);
  });

  it("rejects missing authentication before performing any reads", async () => {
    const { readers, calls } = fixture();
    await assert.rejects(getGlobalPaygTopUpOptions("", readers), (error) =>
      error instanceof TopUpError && error.statusCode === 401,
    );
    assert.deepEqual(calls, []);
  });

  it("cannot invent a canonical plan or price", async () => {
    const missing = fixture({ getPlan: async () => null });
    assert.deepEqual(await getGlobalPaygTopUpOptions("authenticated-owner", missing.readers), {
      eligible: false, reason: "Global PAYG plan not found in the catalog", plan: null,
    });
    assert.deepEqual(missing.calls, []);
    const unpriced = fixture({ getPlan: async () => ({ ...plan, price: null }) });
    const options = await getGlobalPaygTopUpOptions("authenticated-owner", unpriced.readers);
    assert.equal(options.eligible, false);
    assert.match(options.reason!, /price and currency must be configured/);
    assert.ok(!unpriced.calls.includes("readiness"));
  });

  it("requires an active non-top-up owned Global PAYG base", async () => {
    for (const override of [
      { status: "created" }, { status: "expired" }, { status: "terminated" },
      { status: "cancelled" }, { planId: "different-plan" }, { metadata: { topUp: true } },
    ]) {
      const { readers, calls } = fixture({ getSubscriptions: async () => [{ ...base, ...override }] });
      const options = await getGlobalPaygTopUpOptions("authenticated-owner", readers);
      assert.equal(options.eligible, false);
      assert.match(options.reason!, /active Global PAYG subscription/);
      assert.ok(!calls.includes("line"));
      assert.ok(!calls.includes("readiness"));
    }
  });

  it("requires an unambiguous active current-environment canonical line", async () => {
    for (const target of [null, { ...line, status: "SUSPENDED" }]) {
      const { readers, calls } = fixture({ resolveLine: async () => target });
      const options = await getGlobalPaygTopUpOptions("authenticated-owner", readers);
      assert.equal(options.eligible, false);
      assert.match(options.reason!, /active line|ACTIVE line/);
      assert.ok(!calls.includes("readiness"));
    }
  });

  it("keeps the canonical price and explicit blocker visible without bypassing readiness", async () => {
    const { readers } = fixture({ assertReady: async () => {
      throw new TopUpError("Catalog readiness is blocked", 409);
    } });
    assert.deepEqual(await getGlobalPaygTopUpOptions("authenticated-owner", readers), {
      eligible: false, reason: "Catalog readiness is blocked", plan,
    });
  });

  it("never turns an unexpected availability failure into authorization", async () => {
    const { readers } = fixture({ assertReady: async () => { throw new Error("Read failed"); } });
    await assert.rejects(getGlobalPaygTopUpOptions("authenticated-owner", readers), /Read failed/);
  });
});