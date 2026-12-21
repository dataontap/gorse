import assert from "node:assert/strict";
import { before, after, it } from "node:test";
import { createUsageRenderer, byTestId } from "./helpers/render-subscriber-usage";
let renderer: Awaited<ReturnType<typeof createUsageRenderer>>;
before(async () => { renderer = await createUsageRenderer(); });
after(async () => { await renderer.dispose(); });
const queryKey = ["/api/v1/me/network/services"];
it("shows a retryable error rather than no services, including failed stale refreshes", () => {
  for (const data of [undefined, { hasSubscription: true, services: [{ key: "data", provisioned: true }] }]) {
    const view = renderer.render("Network", [{ queryKey, data, error: new Error("Database unavailable") }]);
    assert.ok(byTestId(view, "network-services-error"));
    assert.ok(byTestId(view, "retry-network-services"));
    assert.equal(byTestId(view, "service-data"), undefined);
  }
});
it("shows services on success and no error for a genuine empty account", () => {
  const view = renderer.render("Network", [{ queryKey, data: {
    hasSubscription: true, subscription: { id: 27, status: "active", planName: "Fixture PAYG" },
    services: [{ key: "data", provisioned: true, amount: 1, unit: "GB" }],
  } }]);
  assert.ok(byTestId(view, "service-data"));
  assert.equal(byTestId(view, "network-services-error"), undefined);
  assert.equal(byTestId(renderer.render("Network", [{ queryKey, data: { hasSubscription: false, services: [] } }]), "network-services-error"), undefined);
});
