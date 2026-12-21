import test from "node:test";
import assert from "node:assert/strict";
import { simulationStartSchema } from "../shared/migration-simulation";

test("HTTP generation accepts confirmation, never caller-asserted database headroom", () => {
  const request = {
    scenarioVersion: "synthetic-population-v2",
    capacityConfirmed: true,
    catalogRevisionIds: ["11111111-1111-4111-8111-111111111111"],
  };
  assert.equal(simulationStartSchema.safeParse(request).success, true);
  assert.equal(simulationStartSchema.safeParse({
    ...request,
    capacity: {
      measuredAvailableBytes: Number.MAX_SAFE_INTEGER,
      measuredAt: "2026-09-14T15:00:00.000Z",
      measurementContext: "A caller-authored claim is not server capacity.",
      explicitOverrideReason: "A textual reason cannot verify a storage quota.",
    },
  }).success, false);
});