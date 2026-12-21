import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeTopUpSubmission, topUpPriceSnapshot, type TopUpSubmissionSteps } from "../server/topup-submission";
import { TOPUP_ORDER_PROVENANCE, withOrderPaymentProvenance } from "../server/order-payment-provenance";

function fixture(overrides: Partial<TopUpSubmissionSteps> = {}) {
  const calls: string[] = [];
  const steps: TopUpSubmissionSteps = {
    beforeSubmit: async () => { calls.push("check"); },
    approveMockPayment: async () => { calls.push("approve"); },
    persistSubmissionFence: async () => { calls.push("fence"); },
    submit: async () => { calls.push("post"); return {}; },
    confirm: async () => { calls.push("confirm"); return true; },
    markConfirmed: async () => { calls.push("marker"); },
    definitiveRejection: () => false,
    ...overrides,
  };
  return { calls, steps };
}

describe("shared real/isolated-fixture top-up submission", () => {
  it("orders the final check, mock approval, durable fence, POST and positive confirmation", async () => {
    const { calls, steps } = fixture();
    assert.equal((await executeTopUpSubmission(steps)).outcome, "confirmed");
    assert.deepEqual(calls, ["check", "approve", "fence", "post", "confirm", "marker"]);
  });
  it("a disabled policy or failed approval cannot reach the carrier", async () => {
    for (const step of ["beforeSubmit", "approveMockPayment", "persistSubmissionFence"] as const) {
      const { calls, steps } = fixture({ [step]: async () => { throw new Error("blocked"); } });
      const result = await executeTopUpSubmission(steps);
      assert.equal(result.outcome, "rejected");
      assert.equal(result.submitted, false);
      assert.ok(!calls.includes("post"));
    }
  });
  it("never equates a successful POST with delivery", async () => {
    const { steps, calls } = fixture({ confirm: async () => false });
    assert.equal((await executeTopUpSubmission(steps)).outcome, "unknown");
    assert.ok(!calls.includes("marker"));
  });
  it("keeps timeout, malformed reads and failed durable confirmation unknown", async () => {
    for (const overrides of [
      { submit: async () => { throw new Error("timeout"); }, confirm: async () => false },
      { confirm: async () => { throw new Error("malformed"); } },
      { markConfirmed: async () => { throw new Error("db lost"); } },
    ]) {
      assert.equal((await executeTopUpSubmission(fixture(overrides).steps)).outcome, "unknown");
    }
  });
  it("positive evidence wins even when the POST response was lost", async () => {
    const { steps } = fixture({ submit: async () => { throw new Error("timeout"); } });
    assert.equal((await executeTopUpSubmission(steps)).outcome, "confirmed");
  });
  it("only a definitive direct rejection permits terminal failure after submission", async () => {
    const { steps } = fixture({
      submit: async () => { throw new Error("definitive 400"); },
      confirm: async () => false, definitiveRejection: () => true,
    });
    assert.equal((await executeTopUpSubmission(steps)).outcome, "rejected");
  });
  it("captures valid catalog prices without inventing currency or price", () => {
    assert.deepEqual(topUpPriceSnapshot("8.5", "USD"), { amount: "8.50", currency: "USD" });
    for (const price of [null, undefined, "", "-1", "NaN", "1.234", "0", 0]) {
      assert.throws(() => topUpPriceSnapshot(price, "USD"));
    }
    assert.throws(() => topUpPriceSnapshot("5", null));
  });
  it("marks all mock orders as test/simulated and preserves automation source", () => {
    const order = withOrderPaymentProvenance(
      { source: "staff", metadata: { topUp: true } },
      { ...TOPUP_ORDER_PROVENANCE, source: "auto_reload" },
    );
    assert.equal(order.source, "auto_reload");
    assert.equal(order.paymentMode, "test");
    assert.equal(order.settlementStatus, "simulated");
    assert.equal(order.metadata?.paymentExecution, "simulated");
  });
});