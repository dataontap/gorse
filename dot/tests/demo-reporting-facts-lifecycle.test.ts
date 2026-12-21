import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const service = readFileSync(
  resolve(import.meta.dirname, "../server/demo-data-service.ts"),
  "utf8",
);
const migration = readFileSync(
  resolve(import.meta.dirname, "../migrations/0020_brandiq_reporting_facts.sql"),
  "utf8",
);
const roundTrip = readFileSync(
  resolve(import.meta.dirname, "../scripts/check-demo-seed.mjs"),
  "utf8",
);

describe("BrandIQ demo reporting facts lifecycle", () => {
  it("seeds explicitly tagged, brand-scoped facts with stable source identities", () => {
    assert.match(service, /DEMO_REPORTING_FACT_SOURCE\s*=\s*"brandiq-demo-lifecycle-v1"/);
    assert.match(service, /SELECT b\.organization_id, b\.id, d\.event_type/);
    assert.match(service, /d\.period_key\s*\|\|\s*'-fact-'\s*\|\|\s*lpad\(d\.ordinal::text,\s*2,\s*'0'\),\s*'demo'/);
    assert.match(service, /'current-day'[\s\S]*'previous-day'[\s\S]*'previous-month'[\s\S]*'previous-year'/);
    assert.match(
      service,
      /ON CONFLICT \(organization_id, brand_id, source_system, source_event_id, event_type\)\s*DO NOTHING/,
    );
  });

  it("clears every explicitly tagged demo fact and includes it in status", () => {
    assert.match(
      service,
      /DELETE FROM reporting_facts f\s*WHERE f\.provenance = 'demo'/,
    );
    assert.doesNotMatch(
      service,
      /DELETE FROM reporting_facts\s*WHERE\s+source_system = \$1/,
    );
    assert.match(service, /areas: \{ alerts, kpiUsers, invoices, campaignTemplates, reportingFacts \}/);
    assert.match(service, /SET LOCAL app\.brandiq_demo_cleanup = 'on'/);
    assert.match(service, /lower\(email\) LIKE '%@wnoc-demo\.example'/);
    assert.match(service, /f\.provenance IN \('live','backfill'\)/);
    assert.ok(
      (service.match(/f\.source_system = 'subscription_events'/g) ?? []).length >= 2,
      "legacy live-labelled subscription events participate in both status and clear",
    );
    assert.match(migration, /'user_subscriptions','subscription_events','device_history'/);
  });

  it("keeps live and backfill facts immutable while permitting demo cleanup", () => {
    assert.match(migration, /IF TG_OP = 'DELETE' AND \(OLD\.provenance = 'demo' OR OLD\.event_type = 'coverage_started'\) THEN/);
    assert.match(migration, /RAISE EXCEPTION 'reporting_facts is append-only/);
  });

  it("covers reporting facts in baseline and residue round-trip validation", () => {
    assert.match(roundTrip, /"reporting_facts"/);
    assert.match(
      roundTrip,
      /reportingFacts:[\s\S]*provenance = 'demo'/,
    );
    assert.match(roundTrip, /clear removed BrandIQ reporting facts/);
  });
});