import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = (name: string) => readFileSync(resolve(import.meta.dirname, `../server/${name}`), "utf8");
const sliceBetween = (value: string, start: string, end: string) => {
  const from = value.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const to = value.indexOf(end, from + start.length);
  return value.slice(from, to < 0 ? undefined : to);
};

describe("Task 836 mounted purchase entrypoints", () => {
  it("keeps the staff subscription POST on the shared create-or-get boundary", () => {
    const staff = source("routes-staff-subscriber.ts");
    const handler = sliceBetween(
      staff,
      'post("/:userId/subscriptions"',
      'get("/:userId/subscriptions/:id"',
    );
    assert.match(handler, /createOrGetSubscription/);
    assert.doesNotMatch(handler, /createUserSubscription|status:\s*["']completed["']/);
    const routes = source("routes.ts");
    assert.match(routes, /app\.use\("\/api\/v1\/subscribers", staffSubscriberRouter\)/);
  });

  it("does not let self-service activation bypass fulfillment confirmation", () => {
    const subscriber = source("routes-subscriber.ts");
    const handler = sliceBetween(
      subscriber,
      'post("/me/subscriptions/:id/activate"',
      'post("/me/subscriptions/:id/suspend"',
    );
    assert.doesNotMatch(handler, /transitionSubscriptionState/);
    assert.match(handler, /getConfirmedSubscriptionFulfillment/);
    assert.match(handler, /res\.status\(202\)/);
  });

  it("does not let the staff activation convenience endpoint write active", () => {
    const staff = source("routes-staff-subscriber.ts");
    const handler = sliceBetween(
      staff,
      'post("/:userId/subscriptions/:id/activate"',
      'post("/:userId/subscriptions/:id/suspend"',
    );
    assert.doesNotMatch(handler, /transitionSubscriptionState/);
    assert.match(handler, /getConfirmedSubscriptionFulfillment/);
    assert.match(handler, /res\.status\(202\)/);
  });

  it("keeps PAYG pending until the shared fulfillment parent and worker agree", () => {
    const payg = source("payg-offer.ts");
    const handler = payg.slice(payg.indexOf("export async function acceptGlobalPaygOffer"));
    assert.match(handler, /createOrGetSubscription/);
    assert.doesNotMatch(handler, /transitionSubscriptionState/);
    assert.match(handler, /getConfirmedSubscriptionFulfillment/);
    assert.match(handler, /status:\s*202/);
  });

  it("keeps ACP controlled activation honest when carrier fulfillment is pending", () => {
    const activation = source("acp-activation.ts");
    const orchestrator = source("acp-activation-orchestrator.ts");
    assert.match(activation, /createOrGetSubscription/);
    assert.match(activation, /getConfirmedSubscriptionFulfillment/);
    assert.match(orchestrator, /response\(202,/);
    assert.match(orchestrator, /pending.*carrier fulfillment|carrier fulfillment.*pending/i);
  });
});