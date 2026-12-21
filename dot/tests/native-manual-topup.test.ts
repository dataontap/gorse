import assert from "node:assert/strict";
import { it } from "node:test";
import { canActivateNativeManualTopUp } from "../server/native-manual-topup";

const input = {
  status: "created", eventType: "topup_activated", verifiedPlan: true,
  metadata: { fulfillmentPath: "oxio_native_manual", topUp: true, source: "self_service",
    attachOutcome: "attached", lineId: "owned-line", reservationToken: "durable-token" },
};
it("activates only confirmed native manual carrier purchases", () => {
  assert.equal(canActivateNativeManualTopUp(input), true);
  assert.equal(canActivateNativeManualTopUp({ ...input, metadata: { ...input.metadata, source: "admin" } }), true);
  for (const metadata of [
    null, {}, { ...input.metadata, source: "auto_reload" },
    { ...input.metadata, fulfillmentPath: undefined },
    { ...input.metadata, topUp: false }, { ...input.metadata, attachOutcome: "unknown" },
    { ...input.metadata, attachOutcome: "skipped" }, { ...input.metadata, lineId: "" },
    { ...input.metadata, reservationToken: "" },
  ]) assert.equal(canActivateNativeManualTopUp({ ...input, metadata }), false);
  for (const change of [{ verifiedPlan: false }, { status: "cancelled" }, { eventType: "activated" }]) {
    assert.equal(canActivateNativeManualTopUp({ ...input, ...change }), false);
  }
});
