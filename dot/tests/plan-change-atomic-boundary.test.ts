import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const storage = readFileSync(
  new URL("../server/storage.ts", import.meta.url),
  "utf8",
);
const catalog = readFileSync(
  new URL("../server/canonical-catalog.ts", import.meta.url),
  "utf8",
);

describe("plan-change durable boundary", () => {
  it("acknowledges the immutable intent without changing active subscription state", () => {
    const start = storage.indexOf("export async function changeSubscriptionPlan");
    const change = storage.slice(start, storage.indexOf("// ======================================", start + 1));

    assert.ok(start >= 0);
    assert.match(change, /transactionDb\.transaction\(async \(tx\)/);
    assert.match(change, /acknowledgeSubscriptionFulfillment\(\{[\s\S]*?\}, \{ database: tx \}\)/);
    assert.match(change, /subscriptionPlanChangeIntents/);
    assert.match(change, /eventType: "plan_change_requested"/);
    assert.doesNotMatch(change, /\.set\(\{ planId: newPlanId/);
    assert.doesNotMatch(change, /assignCanonicalSubscription\(subscriptionId/);
    assert.ok(
      change.indexOf("acknowledgeSubscriptionFulfillment") <
        change.indexOf("});\n\n  // The acknowledgement is durable now."),
      "fulfillment acknowledgement must be written before the transaction returns",
    );
  });

  it("uses an immutable local order identity and dispatches only after commit", () => {
    const start = storage.indexOf("export async function changeSubscriptionPlan");
    const change = storage.slice(start, storage.indexOf("// ======================================", start + 1));

    assert.match(
      change,
      /idempotencyKey: `subscription:\$\{subscriptionId\}:plan_change:order:\$\{order\.id\}`/,
    );
    assert.match(change, /requestIntentHash/);
    assert.match(change, /dispatchFulfillmentOrder/);
    assert.doesNotMatch(change, /provisionUserAsync/);
  });

  it("does not collapse repeated A-B-A-B requests onto a plan pair key", () => {
    const start = storage.indexOf("export async function changeSubscriptionPlan");
    const change = storage.slice(start, storage.indexOf("// ======================================", start + 1));
    const schema = readFileSync(new URL("../shared/schema.ts", import.meta.url), "utf8");
    assert.match(change, /localOrderId: order\.id/);
    assert.match(change, /subscriptionPlanChangeIntents\)\.values/);
    assert.match(schema, /unique\("subscription_plan_change_intents_order_uniq"\)/);
    assert.match(change, /idempotencyKey: `subscription:\$\{subscriptionId\}:plan_change:order:\$\{order\.id\}`/);
  });

  it("applies the active plan and assignment only from a confirmed outcome", () => {
    const orchestrator = readFileSync(
      new URL("../server/service-order-orchestrator.ts", import.meta.url),
      "utf8",
    );
    const outcome = orchestrator.slice(
      orchestrator.indexOf("export async function applyFulfillmentOperationOutcome"),
    );
    assert.match(outcome, /next === "confirmed"/);
    assert.match(outcome, /assignCanonicalSubscription\(intent\.subscriptionId/);
    assert.match(outcome, /PLAN_CHANGE_PRECONDITION_CHANGED/);
    assert.match(outcome, /status: "failed"/);
  });

  it("permits the canonical assignment helper to join its caller transaction", () => {
    assert.match(
      catalog,
      /assignCanonicalSubscription\([\s\S]*?database\?: any[\s\S]*?\): Promise<typeof catalogAssignments\.\$inferSelect \| null>/,
    );
    assert.match(catalog, /if \(!options\.database\) \{\s*return canonicalDb\.transaction/);
  });
});