import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  OBSERVABILITY_STALE_BUCKET,
  buildDimensionSqlPredicate,
  buildLegacyCompatibleDimensionSqlPredicate,
  validateObservationDimensionFacts,
  validateRegisteredDimensionFilters,
} from "../shared/observability-dimensions";

describe("typed observability dimensions", () => {
  it("uses real primitive schemas and keeps browser OS separate from verified service telemetry", () => {
    const facts = validateObservationDimensionFacts([
      {
        dimension: "sourceLoad", value: 42.5, observedAt: "2026-01-01T00:00:00.000Z",
        provenance: "verified_service_telemetry", quality: "verified",
      },
      {
        dimension: "incidentExposure", value: false, observedAt: "2026-01-01T00:00:00.000Z",
        provenance: "operator_verified", quality: "verified",
      },
      {
        dimension: "serviceActivationDate", value: "2025-12-01T00:00:00.000Z",
        observedAt: "2026-01-01T00:00:00.000Z",
        provenance: "operator_verified", quality: "verified",
      },
      {
        dimension: "browserDeviceOs", value: "Android 14", observedAt: "2026-01-01T00:00:00.000Z",
        provenance: "browser", quality: "probable",
      },
    ]);
    assert.equal(facts[0].value, 42.5);
    assert.equal(facts[1].value, false);
    assert.ok((facts[2].value as unknown) instanceof Date);
    assert.throws(() => validateObservationDimensionFacts([{
      dimension: "deviceOs", value: "Android 14", observedAt: "2026-01-01T00:00:00.000Z",
      provenance: "browser", quality: "verified",
    }]));
    assert.equal(validateObservationDimensionFacts([{
      dimension: "deviceOs", value: "Android 14", observedAt: "2026-01-01T00:00:00.000Z",
      provenance: "verified_service_telemetry", quality: "verified",
    }])[0].dimension, "deviceOs");
  });

  it("rejects duplicate facts and invalid operators or cardinality", () => {
    assert.throws(() => validateObservationDimensionFacts([
      { dimension: "geography", value: "MX", observedAt: new Date(), provenance: "source_declared", quality: "probable" },
      { dimension: "geography", value: "CA", observedAt: new Date(), provenance: "source_declared", quality: "probable" },
    ]));
    assert.throws(() => validateRegisteredDimensionFilters([{
      dimension: "sourceLoad", operator: "contains", values: [1],
    }]));
    assert.throws(() => validateRegisteredDimensionFilters([{
      dimension: "incidentExposure", operator: "in", values: [true, false, true],
    }]));
  });

  it("builds bounded parameterized typed/legacy JSON predicates with explicit stale buckets", () => {
    const typed = buildDimensionSqlPredicate([{
      dimension: "sourceLoad", operator: "gte", values: [80],
    }, {
      dimension: "deviceOs", operator: "is", values: [OBSERVABILITY_STALE_BUCKET],
    }], {
      parameterOffset: 3,
      now: new Date("2026-01-02T00:00:00.000Z"),
    });
    assert.match(typed.sql, /dimensions -> \$4 ->> 'value'/);
    assert.match(typed.sql, /::numeric/);
    assert.match(typed.sql, /INTERVAL '86400 seconds'/);
    assert.deepEqual(typed.parameters, [
      "sourceLoad", "2026-01-02T00:00:00.000Z", "80",
      "deviceOs", "2026-01-02T00:00:00.000Z",
    ]);
    assert.doesNotMatch(typed.sql, /sourceLoad|deviceOs|80/);

    const legacy = buildLegacyCompatibleDimensionSqlPredicate([{
      dimension: "incidentExposure", operator: "eq", values: ["true"],
    }], { now: new Date("2026-01-02T00:00:00.000Z") });
    assert.match(legacy.sql, /COALESCE\(dimensions -> \$1 ->> 'value', dimensions ->> \$1\)/);
    assert.match(legacy.sql, /dimensions -> \$1 ->> 'quality' IN \('verified','probable'\)/);
    assert.deepEqual(legacy.parameters, ["incidentExposure", "2026-01-02T00:00:00.000Z", "true"]);
  });

  it("allows ordinary device OS filters only for fresh verified service telemetry and classifies flat legacy values as unknown", () => {
    const predicate = buildDimensionSqlPredicate([{
      dimension: "deviceOs", operator: "eq", values: ["Android 14"],
    }], { now: new Date("2026-01-02T00:00:00.000Z") });
    assert.match(predicate.sql, /->> 'provenance' = 'verified_service_telemetry'/);
    assert.match(predicate.sql, /->> 'quality' IN \('verified','probable'\)/);

    const browserPredicate = buildDimensionSqlPredicate([{
      dimension: "browserDeviceOs", operator: "eq", values: ["Android 14"],
    }], { now: new Date("2026-01-02T00:00:00.000Z") });
    assert.match(browserPredicate.sql, /->> 'provenance' = 'browser'/);

    const unknown = buildLegacyCompatibleDimensionSqlPredicate([{
      dimension: "deviceOs", operator: "eq", values: ["Android 14"],
    }], { now: new Date("2026-01-02T00:00:00.000Z") });
    // The fallback remains readable for compatibility, but lacks fact
    // freshness/quality and thus cannot pass this ordinary current predicate.
    assert.match(unknown.sql, /dimensions -> \$1 ->> 'quality' IN \('verified','probable'\)/);
    assert.match(unknown.sql, /->> 'observedAt'/);

    const unknownBucket = buildDimensionSqlPredicate([{
      dimension: "deviceOs", operator: "is", values: ["unknown"],
    }]);
    assert.match(unknownBucket.sql, /->> 'quality' IS NULL/);
    assert.match(unknownBucket.sql, /->> 'observedAt' IS NULL/);
  });
});