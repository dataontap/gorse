import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  aggregateRows,
  average,
  categoryFor,
  compare,
  compareCurrencies,
  currencies,
  nps,
  type SafeReportFact,
} from "../server/brandiq-report-aggregation";
import { buildCalendarReportWindow, calendarBucket } from "../server/reporting-windows";
import { BRANDIQ_REPORT_KEYS, brandIqReportCatalogue, brandIqReportRegistry } from "../shared/report-registry";
import { buildReportCataloguePdf } from "../server/routes-brandiq-reports";
import { buildReportSummaries } from "../client/src/components/BrandIqReportSuite";
import {
  coverageState,
  effectiveLiveCoverageStart,
  hasCompleteDemoOnlyCoverage,
} from "../server/brandiq-report-service";
import {
  isReportableImeiMetadata,
  isServiceSubscriptionCancellation,
  reportingProvenanceForEmail,
  shouldBackfillServiceCancellation,
} from "../server/reporting-capture";

const root = resolve(import.meta.dirname, "..");
const source = (path: string) => readFileSync(resolve(root, path), "utf8");

function fact(overrides: Partial<SafeReportFact> = {}): SafeReportFact {
  return {
    occurredAt: new Date("2024-01-01T00:00:00Z"), provenance: "live",
    action: null, category: null, reasonCode: null, outcome: null, feature: null,
    simType: null, deviceType: null, purchaseType: null, activationType: null,
    disconnectionType: null, feedbackType: null, planCode: null,
    planNameSnapshot: null, chargeType: null, amountMinor: null, currency: null,
    metricValue: null, ...overrides,
  };
}

describe("Task #811 calendar report windows", () => {
  it("uses half-open calendar day, month, and year boundaries including leap day", () => {
    const day = buildCalendarReportWindow("day", "2024-02-29", "UTC");
    assert.equal(day.start.toISOString(), "2024-02-29T00:00:00.000Z");
    assert.equal(day.end.toISOString(), "2024-03-01T00:00:00.000Z");
    assert.equal(day.previousStart.toISOString(), "2024-02-28T00:00:00.000Z");

    const month = buildCalendarReportWindow("month", "2024-02", "UTC");
    assert.equal(month.start.toISOString(), "2024-02-01T00:00:00.000Z");
    assert.equal(month.end.toISOString(), "2024-03-01T00:00:00.000Z");
    const year = buildCalendarReportWindow("year", "2024", "UTC");
    assert.equal(year.end.toISOString(), "2025-01-01T00:00:00.000Z");
    assert.throws(() => buildCalendarReportWindow("day", "2023-02-29", "UTC"), /valid calendar date/);
  });

  it("uses local midnight across the 23-hour spring and 25-hour fall DST days", () => {
    const spring = buildCalendarReportWindow("day", "2024-03-10", "America/New_York");
    assert.equal(spring.start.toISOString(), "2024-03-10T05:00:00.000Z");
    assert.equal(spring.end.toISOString(), "2024-03-11T04:00:00.000Z");
    assert.equal(spring.end.getTime() - spring.start.getTime(), 23 * 60 * 60 * 1000);
    const fall = buildCalendarReportWindow("day", "2024-11-03", "America/New_York");
    assert.equal(fall.start.toISOString(), "2024-11-03T04:00:00.000Z");
    assert.equal(fall.end.toISOString(), "2024-11-04T05:00:00.000Z");
    assert.equal(fall.end.getTime() - fall.start.getTime(), 25 * 60 * 60 * 1000);
    assert.equal(calendarBucket(new Date("2024-11-03T05:30:00Z"), "day", "America/New_York"), "2024-11-03T01:00");
  });

  it("uses the first valid instant for skipped or repeated midnight boundaries", () => {
    const skipped = buildCalendarReportWindow("day", "2024-09-08", "America/Santiago");
    assert.equal(skipped.start.toISOString(), "2024-09-08T04:00:00.000Z");
    assert.equal(skipped.end.getTime() - skipped.start.getTime(), 23 * 60 * 60 * 1000);

    const repeated = buildCalendarReportWindow("day", "2024-11-03", "America/Havana");
    assert.equal(repeated.start.toISOString(), "2024-11-03T04:00:00.000Z");
    assert.equal(repeated.end.getTime() - repeated.start.getTime(), 25 * 60 * 60 * 1000);
  });
});

describe("Task #811 aggregation privacy and comparison behavior", () => {
  it("classifies only aggregate dimensions and never emits source identifiers", () => {
    assert.equal(categoryFor(fact({ planNameSnapshot: "Unlimited", planCode: "plan-secret", chargeType: "top_up" }), "plan"), "Unlimited · top_up");
    assert.equal(categoryFor(fact({ outcome: null, reasonCode: "declined" }), "outcome"), "unclassified · declined");
    const serialized = JSON.stringify(aggregateRows(
      [fact({ feature: "5G", action: "add" })], [fact({ feature: "5G", action: "remove" })], "feature",
    ));
    assert.doesNotMatch(serialized, /sourceEventId|sourceEntityDigest|MSISDN|IMEI|ICCID|IMSI/i);
  });

  it("keeps currencies separate, uses exact minor-unit arithmetic, and handles unavailable comparisons", () => {
    const current = [fact({ currency: "USD", amountMinor: "9007199254740993" }), fact({ currency: "CAD", amountMinor: "25" })];
    const previous = [fact({ currency: "USD", amountMinor: "3" }), fact({ currency: "EUR", amountMinor: "7" })];
    assert.deepEqual(currencies(current), { CAD: "25", USD: "9007199254740993" });
    assert.deepEqual(compareCurrencies(current, previous), {
      CAD: { currentMinor: "25", previousMinor: "0", absoluteChangeMinor: "25", percentChange: null },
      EUR: { currentMinor: "0", previousMinor: "7", absoluteChangeMinor: "-7", percentChange: -100 },
      USD: { currentMinor: "9007199254740993", previousMinor: "3", absoluteChangeMinor: "9007199254740990", percentChange: 300239975158033000 },
    });
    assert.deepEqual(compareCurrencies(current, previous, { current: false, previous: true }), {
      CAD: { currentMinor: null, previousMinor: "0", absoluteChangeMinor: null, percentChange: null },
      EUR: { currentMinor: null, previousMinor: "7", absoluteChangeMinor: null, percentChange: null },
      USD: { currentMinor: null, previousMinor: "3", absoluteChangeMinor: null, percentChange: null },
    });
    assert.deepEqual(compare(2, 0), { current: 2, previous: 0, absoluteChange: 2, percentChange: null });
    assert.deepEqual(compare(null, 2), { current: null, previous: 2, absoluteChange: null, percentChange: null });
  });

  it("renders previous-only currencies as covered zero or unavailable with monetary change", () => {
    const report = brandIqReportRegistry.find((item) => item.key === "revenue-by-plan")!;
    const covered = buildReportSummaries({
      summary: {
        amountsByCurrency: {},
        previousAmountsByCurrency: { USD: "1250" },
        currencyComparisons: {
          USD: { currentMinor: "0", previousMinor: "1250", absoluteChangeMinor: "-1250", percentChange: -100 },
        },
      },
    }, report);
    assert.deepEqual(covered.find((item) => item.label === "Value (USD)"), {
      key: "amountsByCurrency", label: "Value (USD)", value: 0, previous: 12.5, delta: -12.5,
    });
    const unavailable = buildReportSummaries({
      summary: {
        amountsByCurrency: {},
        previousAmountsByCurrency: { USD: "1250" },
        currencyComparisons: {
          USD: { currentMinor: null, previousMinor: "1250", absoluteChangeMinor: null, percentChange: null },
        },
      },
    }, report);
    assert.equal(unavailable.find((item) => item.label === "Value (USD)")?.value, null);
    assert.equal(unavailable.find((item) => item.label === "Value (USD)")?.previous, 12.5);
  });

  it("never lets mixed demo rows certify missing live coverage", () => {
    const brands = ["brand-a"];
    assert.equal(hasCompleteDemoOnlyCoverage([{ brandId: "brand-a", provenance: "demo" }], brands), true);
    assert.equal(hasCompleteDemoOnlyCoverage([
      { brandId: "brand-a", provenance: "demo" },
      { brandId: "brand-a", provenance: "live" },
    ], brands), false);
    assert.equal(
      coverageState([fact({ provenance: "demo" }), fact({ provenance: "live" })], new Date("2026-01-01"), new Date("2026-02-01"), null, false),
      "partial",
    );
  });

  it("restarts live activation coverage after unresolved legacy attribution", () => {
    const effective = effectiveLiveCoverageStart(["brand-a"], [
      { brandId: "brand-a", eventType: "coverage_started", occurredAt: new Date("2026-01-01T00:00:00Z") },
      { brandId: "brand-a", eventType: "coverage_gap", occurredAt: new Date("2026-01-15T12:00:00Z") },
    ]);
    assert.equal(effective?.toISOString(), "2026-01-15T12:00:00.000Z");
    assert.equal(coverageState([], new Date("2026-01-01"), new Date("2026-02-01"), effective, false), "partial");
    assert.equal(coverageState([], new Date("2026-02-01"), new Date("2026-03-01"), effective, false), "complete");
    assert.equal(
      coverageState([fact({ provenance: "demo" })], new Date("2026-01-01"), new Date("2026-02-01"), effective, false),
      "partial",
      "known live gaps override demo fixture completeness for the affected window",
    );
  });

  it("classifies only live-service subscription cancellations as disconnections", () => {
    assert.equal(isServiceSubscriptionCancellation({}, "active"), true);
    assert.equal(isServiceSubscriptionCancellation({ topUp: true }, "active"), false);
    assert.equal(isServiceSubscriptionCancellation({ reservationToken: "opaque" }, "active"), false);
    assert.equal(isServiceSubscriptionCancellation({}, "created"), false);
    assert.equal(isServiceSubscriptionCancellation({}, "pending_activation"), false);
    assert.equal(isServiceSubscriptionCancellation({}, null), false);
    assert.equal(shouldBackfillServiceCancellation({
      status: "cancelled",
      metadata: {},
      hasQualifyingCancellationInt: 0,
    }), false, "a creation-only backfill candidate cannot emit an unrelated cancellation");
    assert.equal(shouldBackfillServiceCancellation({
      status: "cancelled",
      metadata: {},
      hasQualifyingCancellationInt: 1,
    }), true);
  });

  it("keeps browser fingerprints out of verified IMEI history and labels demo helpers", () => {
    assert.equal(isReportableImeiMetadata({ userAgent: "Browser A" }), false);
    assert.equal(isReportableImeiMetadata({ identitySource: "browser_fingerprint" }), false);
    assert.equal(isReportableImeiMetadata({ identitySource: "carrier_verified" }), true);
    assert.equal(isReportableImeiMetadata(null), true);
    assert.equal(reportingProvenanceForEmail("subscriber@wnoc-demo.example"), "demo");
    assert.equal(reportingProvenanceForEmail("SUBSCRIBER@WNOC-DEMO.EXAMPLE"), "demo");
    assert.equal(reportingProvenanceForEmail("subscriber@example.com"), "live");
  });

  it("calculates average and NPS only from eligible finite metrics", () => {
    const rows = [
      fact({ metricValue: "5", feedbackType: "csat" }), fact({ metricValue: "9", feedbackType: "nps" }),
      fact({ metricValue: "6", feedbackType: "nps" }), fact({ metricValue: "not-a-number", feedbackType: "nps" }),
    ];
    assert.equal(average(rows), 20 / 3);
    assert.equal(nps(rows), 0);
    assert.equal(nps([fact({ feedbackType: "csat", metricValue: "5" })]), null);
    assert.deepEqual(
      aggregateRows([], [fact({ deviceType: "phone", action: "paired" })], "device_type", { current: false, previous: true }),
      [{
        category: "phone · paired", current: null, previous: 1, absoluteChange: null, percentChange: null,
        amountsByCurrency: {}, previousAmountsByCurrency: {}, currencyComparisons: {},
        averageMetric: null, previousAverageMetric: null,
      }],
    );
    assert.deepEqual(
      aggregateRows(
        [fact({ purchaseType: "plan", currency: "USD", amountMinor: "500", metricValue: "5" })],
        [],
        "purchase_type",
        { current: false, previous: false },
      ),
      [{
        category: "plan", current: null, previous: null, absoluteChange: null, percentChange: null,
        amountsByCurrency: {}, previousAmountsByCurrency: {}, currencyComparisons: {
          USD: { currentMinor: null, previousMinor: null, absoluteChangeMinor: null, percentChange: null },
        },
        averageMetric: null, previousAverageMetric: null,
      }],
    );
  });
});

describe("Task #811 registry, catalogue, and API/UI contracts", () => {
  it("has a complete canonical registry with field metadata and matching tooltip definitions", () => {
    assert.equal(brandIqReportRegistry.length, BRANDIQ_REPORT_KEYS.length);
    assert.deepEqual(brandIqReportRegistry.map((report) => report.key), [...BRANDIQ_REPORT_KEYS]);
    for (const report of brandIqReportRegistry) {
      assert.ok(report.fields.length > 0, `${report.key} has fields`);
      assert.match(report.privacy, /aggregate|excluded|never/i);
      for (const field of report.fields) {
        assert.ok(field.label && field.definition && field.formula && field.source && field.freshness);
      }
    }
    assert.ok(brandIqReportCatalogue.length > brandIqReportRegistry.length);
    for (const existingTitle of ["Executive business snapshot", "Subscriber behavior watchlist", "Traffic and engagement intelligence", "Financial and operational health"]) {
      assert.ok(brandIqReportCatalogue.some((report) => report.title === existingTitle));
    }
    const metrics = source("client/src/lib/metric-definitions.ts");
    assert.match(metrics, /for \(const report of brandIqReportCatalogue\)/);
    assert.match(metrics, /brandiq-report-\$\{report\.key\}-\$\{metric\.key\}/);
    assert.match(source("client/src/components/BrandIqReportSuite.tsx"), /<MetricHelp report=\{report\} metricKey=\{metric\.key\}/);
  });

  it("builds a nonempty PDF catalogue from every registry report and preserves route parity", async () => {
    const pdf = await buildReportCataloguePdf();
    assert.ok(pdf.subarray(0, 5).equals(Buffer.from("%PDF-")));
    const document = await PDFDocument.load(pdf);
    assert.ok(document.getPageCount() >= 1);
    assert.equal(document.getTitle(), "BrandIQ Report Catalogue");
    assert.equal((await document.getPages()).length > 0, true);

    assert.match(source("server/routes.ts"), /app\.use\("\/api\/admin\/brandiq\/reports", brandIqReportsRouter\)/);
    const ui = source("client/src/components/BrandIqReportSuite.tsx");
    assert.match(ui, /\/api\/admin\/brandiq\/reports\/\$\{encodeURIComponent\(report\.key\)\}/);
    assert.match(ui, /href="\/api\/admin\/brandiq\/reports\/catalogue\.pdf"/);
  });

  it("enforces the append-only idempotency event shape and demo lifecycle isolation", () => {
    const schema = source("shared/schema.ts");
    const migration = source("migrations/0020_brandiq_reporting_facts.sql");
    const capture = source("server/reporting-capture.ts");
    const service = source("server/brandiq-report-service.ts");
    const demo = source("server/demo-data-service.ts");
    assert.match(schema, /organizationId, table\.brandId, table\.sourceSystem, table\.sourceEventId, table\.eventType/);
    assert.match(migration, /reporting_facts_source_event_uniq[\s\S]*ON reporting_facts\(organization_id, brand_id, source_system, source_event_id, event_type\)/);
    assert.match(migration, /reporting_facts is append-only/);
    assert.match(service, /onConflictDoNothing\(\)/);
    assert.match(capture, /sourceEntityDigest: digest\(entity\)/);
    assert.match(demo, /WHERE f\.provenance = 'demo'/);
    assert.match(demo, /await clearDemoReportingFacts\(\);/);
    assert.match(demo, /areas: \{ alerts, kpiUsers, invoices, campaignTemplates, reportingFacts \}/);
  });

  it("captures only aggregate feedback and transition-safe lifecycle facts after canonical writes", () => {
    const capture = source("server/reporting-capture.ts");
    const storage = source("server/storage.ts");
    assert.match(capture, /feedbackType, metricValue: String\(response\.score\)/);
    assert.doesNotMatch(capture, /PLAN_FEATURE_TOGGLES|capturePlanFeatureChanges/);
    assert.match(capture, /sourceEventId: `\$\{record\.id\}:\$\{eventType\}:\$\{occurredAt\.getTime\(\)\}`/);
    assert.doesNotMatch(capture, /activationType: "subscription"/);
    assert.match(capture, /eventType: "customer_feedback"/);
    assert.match(capture, /errorReason is intentionally excluded/);
    assert.match(storage, /captureFeedbackResponse[\s\S]{0,180}"csat"/);
    assert.match(storage, /captureFeedbackResponse[\s\S]{0,180}"nps"/);
    assert.doesNotMatch(storage, /capturePlanFeatureChanges/);
    assert.match(storage, /before\[0\]\?\.subscriptionId !== record\.subscriptionId/);
    assert.match(storage, /capturePortRequest\(request\)/);
  });

  it("installs transactional capture triggers and keeps live/backfill cancellation idempotent", () => {
    const ddl = source("server/brandiq-reporting-ddl.ts");
    const capture = source("server/reporting-capture.ts");
    const startup = source("server/index.ts");
    const activityLogger = source("server/middleware/activity-logger.ts");
    for (const table of [
      "users", "device_history", "orders", "payments", "subscription_events",
      "csat_responses", "nps_responses", "port_requests", "oxio_lines",
    ]) {
      assert.match(ddl, new RegExp(`(?:ON |'${table}')`), `${table} participates in transactional fact capture`);
    }
    assert.match(ddl, /AFTER INSERT OR UPDATE ON payments/);
    assert.match(ddl, /AFTER UPDATE OF status, cancelled_at ON user_subscriptions/);
    assert.match(ddl, /'user_subscriptions', NEW\.id \|\| ':cancelled'/);
    assert.match(ddl, /stamp_brandiq_line_activation_observed/);
    assert.match(ddl, /'INITIATING','PENDING','PENDING_ACTIVATION','CREATED','PROVISIONING'/);
    assert.match(ddl, /'coverage_gap', CURRENT_TIMESTAMP/);
    assert.match(ddl, /activation:pending-attribution-v2/);
    assert.match(capture, /COALESCE\(s\.metadata->>'topUp', 'false'\) <> 'true'/);
    assert.match(capture, /hasQualifyingCancellationInt/);
    assert.match(ddl, /AFTER UPDATE OF connectivity_prefs ON users/);
    assert.match(ddl, /'users'[\s\S]*'roaming_enabled'/);
    assert.doesNotMatch(ddl, /CREATE TRIGGER brandiq_facts_plans/);
    assert.match(ddl, /OLD\.iccid IS DISTINCT FROM NEW\.iccid[\s\S]*NEW\.last_sim_type IN \('eSIM','pSIM'\)/);
    assert.match(ddl, /COALESCE\(NEW\.metadata, '\{\}'::jsonb\) \? 'userAgent'/);
    assert.match(activityLogger, /identitySource:\s*"browser_fingerprint"/);
    assert.match(startup, /imei_change:verified-hardware-v2/);
    assert.match(ddl, /NEW\.status,''\)\) = 'DEACTIVATED'/);
    assert.match(ddl, /s\.id = NEW\.target_subscription_id[\s\S]*b\.id = NEW\.target_brand_id/);
    assert.doesNotMatch(ddl, /s\.user_id = NEW\.submitted_by/);
    assert.match(ddl, /ON CONFLICT DO NOTHING/g);
    assert.match(capture, /sourceSystem: "user_subscriptions"[\s\S]{0,160}sourceEventId: `\$\{sub\.id\}:cancelled`/);
    assert.match(capture, /lower\(u\.email\) NOT LIKE '%@wnoc-demo\.example'[\s\S]*AND \(\s*\(s\.created_at[\s\S]*\)\s*OR \(\s*s\.status = 'cancelled'[\s\S]*\)\s*\)/);
    assert.match(ddl, /'user_subscriptions', NEW\.subscription_id \|\| ':cancelled'/);
    assert.match(startup, /\.update\(BRANDIQ_CANONICAL_CAPTURE_DDL\)/);
  });
});