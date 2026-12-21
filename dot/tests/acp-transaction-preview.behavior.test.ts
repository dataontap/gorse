import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  runAcpTransactionPreview,
  type AcpPreviewDependencies,
} from "../server/acp-transaction-preview";
import {
  resolveSimulatedFreeEsimProgress,
  validateFreeEsimCheckoutTransition,
} from "../server/free-esim-checkout";

class FakePreviewDependencies implements AcpPreviewDependencies {
  calls = { discover: 0, payment: 0, checkout: 0, connectivity: 0 };
  products: unknown = { plans: [{ planId: "demo-plan-b" }, { planId: "demo-plan-a" }] };
  quote: unknown = {
    planId: "demo-plan-a",
    subtotalCents: 0,
    taxCents: 0,
    totalCents: 0,
    currency: "USD",
    paymentRequired: false,
  };

  async discoverProducts() {
    this.calls.discover += 1;
    return this.products;
  }
  async getPaymentQuote() {
    this.calls.payment += 1;
    return this.quote;
  }
  validateCheckoutTransition(status: Parameters<typeof validateFreeEsimCheckoutTransition>[0], action: Parameters<typeof validateFreeEsimCheckoutTransition>[1]) {
    this.calls.checkout += 1;
    return validateFreeEsimCheckoutTransition(status, action);
  }
  progressConnectivity(status: Parameters<typeof resolveSimulatedFreeEsimProgress>[0]) {
    this.calls.connectivity += 1;
    return resolveSimulatedFreeEsimProgress(status);
  }
}

const activeKey = { keyPrefix: "acp_demo", isActive: true, permissions: ["profile:read"] };

describe("ACP safe transaction preview", () => {
  it("runs the real internal validators with deterministic demo data and no canonical adapters", async () => {
    const dependencies = new FakePreviewDependencies();
    const result = await runAcpTransactionPreview(activeKey, dependencies);
    assert.equal(result.overall, "success");
    assert.deepEqual(result.steps.map(step => step.status), ["success", "success", "success", "success"]);
    assert.deepEqual(dependencies.calls, { discover: 1, payment: 1, checkout: 4, connectivity: 4 });
    assert.deepEqual(result.safeguards, {
      paymentProviderContacted: false,
      paymentMethodCharged: false,
      credentialsIncluded: false,
      productionProvisioningAttempted: false,
    });
  });

  it("returns actionable blocked steps and never reaches commerce without profile discovery permission", async () => {
    const dependencies = new FakePreviewDependencies();
    const result = await runAcpTransactionPreview(
      { ...activeKey, permissions: [] },
      dependencies,
    );
    assert.equal(result.overall, "failure");
    assert.match(result.steps[0].detail, /Grant profile:read/);
    assert.deepEqual(result.steps.slice(1).map(step => step.status), ["blocked", "blocked", "blocked"]);
    assert.deepEqual(dependencies.calls, { discover: 0, payment: 0, checkout: 0, connectivity: 0 });
  });

  it("fails the payment step independently when the internal quote is not exactly zero-dollar USD", async () => {
    const dependencies = new FakePreviewDependencies();
    dependencies.quote = {
      planId: "demo-plan-a",
      subtotalCents: 100,
      taxCents: 0,
      totalCents: 100,
      currency: "USD",
      paymentRequired: true,
    };
    const result = await runAcpTransactionPreview(activeKey, dependencies);
    assert.deepEqual(result.steps.map(step => step.status), ["success", "failure", "blocked", "blocked"]);
    assert.equal(dependencies.calls.checkout, 0);
    assert.equal(dependencies.calls.connectivity, 0);
  });

  it("keeps summaries redacted and the HTTP route owner-only", async () => {
    const dependencies = new FakePreviewDependencies();
    const result = await runAcpTransactionPreview(activeKey, dependencies);
    assert.match(result.summary, /acp_demo••••/);
    for (const forbidden of ["demo-plan-a", "resumeToken", "authorization", "iccid", "activationCode", "subscriptionId", "lineId"]) {
      assert.equal(result.summary.toLowerCase().includes(forbidden.toLowerCase()), false);
    }
    const adminSource = readFileSync(resolve(import.meta.dirname, "../server/acp-activation-admin.ts"), "utf8");
    const previewRoute = adminSource.slice(adminSource.indexOf('router.post("/preview"'), adminSource.indexOf('router.put("/invitation-policy'));
    assert.match(previewRoute, /getEffectiveRole\(req\) !== "owner"/);
    assert.match(previewRoute, /internalTestCommerceService\.searchEsimPlans/);
    assert.match(previewRoute, /validateFreeEsimCheckoutTransition/);
    assert.match(previewRoute, /resolveSimulatedFreeEsimProgress/);
    assert.doesNotMatch(previewRoute, /stripe|shopify|oxio-client|activateForAcp|createFreeEsimCheckout/);
  });
});