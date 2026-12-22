import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

// Members pay for data on Stripe. The button must never submit a purchase itself.
it("the top-up button only opens checkout, and the simulated purchase address is closed", () => {
  const button = readFileSync(new URL("../client/src/components/ManualTopUp.tsx", import.meta.url), "utf8");
  assert.match(button, /\/checkout\?plan=global-payg/);
  assert.doesNotMatch(button, /"POST"|subscriptions\/topup"/);
  const routes = readFileSync(new URL("../server/routes-subscriber.ts", import.meta.url), "utf8");
  const start = routes.indexOf('subscriberRouter.post("/me/subscriptions/topup"');
  const route = routes.slice(start, routes.indexOf("});", routes.indexOf("402", start)));
  assert.match(route, /status\(402\)/);
  assert.doesNotMatch(routes, /performGlobalPaygTopUp\(/);
});
