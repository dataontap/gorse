import { it } from "node:test";
import assert from "node:assert/strict";
import { sourceStatusClass } from "../client/src/lib/observability-status";

it("renders disconnected and unverified sources without healthy styling", () => {
  assert.match(sourceStatusClass("disconnected"), /red-/);
  assert.match(sourceStatusClass("unverified"), /amber-/);
  assert.match(sourceStatusClass("unknown"), /amber-/);
  assert.match(sourceStatusClass("connected"), /emerald-/);
  assert.doesNotMatch(sourceStatusClass("not healthy"), /emerald-/);
});