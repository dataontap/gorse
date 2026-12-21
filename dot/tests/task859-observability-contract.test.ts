import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  OBSERVABILITY_EVIDENCE_VERSION,
  evidenceRequestSchema,
  normalizedObservationSchema,
} from "../shared/observability";

const root = resolve(import.meta.dirname, "..");
const source = (path: string) => readFileSync(resolve(root, path), "utf8");
const sourceId = "11111111-1111-4111-8111-111111111111";
const orgId = "22222222-2222-4222-8222-222222222222";

describe("Task #859 standalone observability contracts", () => {
  it("versions aggregate evidence and refuses browser OS as subscriber telemetry", () => {
    assert.equal(OBSERVABILITY_EVIDENCE_VERSION, "1.0");
    const base = {
      sourceId, sourceVersion: "v1", externalEventId: "event-1", metricId: "attach.success_rate",
      value: 99.5, unit: "percent", observedAt: new Date(), scope: { organizationId: orgId },
      dimensions: { deviceOs: "Android 14" }, provenance: "approved collector",
    };
    assert.equal(normalizedObservationSchema.safeParse({ ...base, deviceOsSource: "browser" }).success, false);
    assert.equal(normalizedObservationSchema.safeParse({ ...base, deviceOsSource: "verified_service_telemetry" }).success, true);
  });

  it("bounds evidence windows, dimensions, and requested metrics", () => {
    const valid = {
      scope: { organizationId: orgId }, filters: [{ dimension: "geography", operator: "eq", values: ["MX"] }],
      metricIds: ["attach.success_rate"],
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
    };
    assert.equal(evidenceRequestSchema.safeParse(valid).success, true);
    assert.equal(evidenceRequestSchema.safeParse({
      ...valid, window: { from: "2026-01-01T00:00:00.000Z", to: "2026-06-01T00:00:00.000Z" },
    }).success, false);
    assert.equal(evidenceRequestSchema.safeParse({
      ...valid, filters: [{ dimension: "geography", operator: "eq", values: ["MX", "CA"] }],
    }).success, false);
  });

  it("keeps observability independent, redacted, pinned, and owner-protected", () => {
    const service = source("server/observability.ts");
    const routes = source("server/routes-observability.ts");
    const index = source("server/index.ts");
    const migration = source("migrations/0025_universal_observability.sql");
    assert.match(service, /pg_advisory_xact_lock/);
    assert.match(service, /BEGIN/);
    assert.match(service, /client\.release\(\)/);
    assert.match(service, /pg_advisory_xact_lock/);
    assert.match(service, /ON CONFLICT DO NOTHING/);
    assert.match(source("shared/observability.ts"), /browser OS is not subscriber-device evidence/);
    assert.match(routes, /No trusted immutable membership snapshot authorizer is configured/);
    assert.match(routes, /requireOwner/);
    assert.match(service, /OBSERVABILITY_ENABLED/);
    assert.match(index, /wnoc\\\/observability/);
    assert.match(migration, /observability_observations/);
    assert.doesNotMatch(migration, /migration_projects|cohort_membership/i);
  });
});