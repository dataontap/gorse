import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requireAdmin } from "../server/middleware/auth";
import {
  bossAdminRouter,
  catalogFulfillmentDiagnosticsQuerySchema,
  catalogFulfillmentScopeSchema,
} from "../server/routes-boss";
import {
  fulfillmentMatchesScope,
  hasUnambiguousSafeRetry,
  isSafeCatalogFulfillmentRetry,
} from "../server/catalog-fulfillment-remediation";

const brandId = "8a3c75af-7013-4b55-a776-586d0e51f9a1";
const operationId = "3c4c20d8-6160-4380-81f1-b988663f3f10";

describe("catalog fulfillment remediation safety", () => {
  it("requires exact brand and environment on diagnostics and remediation API inputs", () => {
    const valid = { brandId, environment: "staging" };
    assert.deepEqual(catalogFulfillmentDiagnosticsQuerySchema.parse(valid), valid);
    assert.deepEqual(catalogFulfillmentScopeSchema.parse(valid), valid);
    assert.equal(catalogFulfillmentDiagnosticsQuerySchema.safeParse({ brandId }).success, false);
    assert.equal(catalogFulfillmentDiagnosticsQuerySchema.safeParse({ brandId, environment: "preview" }).success, false);
    assert.equal(catalogFulfillmentDiagnosticsQuerySchema.safeParse({ brandId, environment: "staging", extra: "no" }).success, false);
    assert.equal(catalogFulfillmentScopeSchema.safeParse({ brandId, environment: "production", brand: brandId }).success, false);
  });

  it("places every catalog fulfillment endpoint behind the existing admin middleware", () => {
    const paths = [
      "/catalog-fulfillment/diagnostics",
      "/catalog-fulfillment/diagnostics/refresh",
      "/catalog-fulfillment/catalog/refresh",
      "/catalog-fulfillment/orders/:fulfillmentOrderId/poll",
      "/catalog-fulfillment/orders/:fulfillmentOrderId/retry",
      "/catalog-fulfillment/orders/:fulfillmentOrderId/manual-resolution",
      "/catalog-fulfillment/observations/:observationId/acknowledge",
    ];
    const stack = (bossAdminRouter as any).stack as Array<any>;
    for (const path of paths) {
      const layer = stack.find((candidate) => candidate.route?.path === path);
      assert.ok(layer, `route ${path} is registered`);
      assert.equal(layer.route.stack[0]?.handle, requireAdmin, `${path} requires admin`);
    }
  });

  it("permits retry only for one active original BOSS/OXIO operation", () => {
    const base = {
      id: operationId,
      target: "boss",
      status: "in_progress",
      externalOperationId: null,
      idempotencyKey: "durable-original-idempotency-key",
    };
    assert.equal(isSafeCatalogFulfillmentRetry("acknowledged", base), true);
    assert.equal(isSafeCatalogFulfillmentRetry("confirmed", base), false, "terminal parents cannot retry");
    assert.equal(isSafeCatalogFulfillmentRetry("acknowledged", { ...base, externalOperationId: "known-external-order" }), false,
      "known external operations must be re-polled rather than resent");
    assert.equal(isSafeCatalogFulfillmentRetry("acknowledged", { ...base, target: "direct_hss" }), false,
      "unverified direct targets cannot be retried");
    assert.equal(isSafeCatalogFulfillmentRetry("acknowledged", { ...base, idempotencyKey: null }), false,
      "a retry can never manufacture an idempotency key");
    assert.equal(hasUnambiguousSafeRetry(operationId, [base]), true);
    assert.equal(hasUnambiguousSafeRetry(operationId, [
      base,
      { ...base, id: "f26854e9-9e75-4294-999c-77e8d8b65e24", target: "oxio" },
    ]), false, "a retry cannot choose between sibling operations");
  });

  it("rejects ambient cross-environment remediation targets", () => {
    assert.equal(
      fulfillmentMatchesScope({ brandId, environment: "production" }, { brandId, environment: "staging" }),
      false,
    );
    assert.equal(
      fulfillmentMatchesScope({ brandId, environment: "staging" }, { brandId, environment: "staging" }),
      true,
    );
  });
});