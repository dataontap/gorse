import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { supportKpiQuerySchema, supportKpiScopesResponseSchema } from "../shared/support-kpis";

const IDS = {
  org: "11111111-1111-4111-8111-111111111111",
  brand: "22222222-2222-4222-8222-222222222222",
  project: "33333333-3333-4333-8333-333333333333",
  cohort: "44444444-4444-4444-8444-444444444444",
  snapshot: "55555555-5555-4555-8555-555555555555",
};
const window = { start: "2026-01-01T00:00:00.000Z", end: "2026-01-08T00:00:00.000Z" };

test("support KPI contract accepts a bounded immutable snapshot request", () => {
  const parsed = supportKpiQuerySchema.parse({
    ...window, projectId: IDS.project, cohortId: IDS.cohort, snapshotId: IDS.snapshot,
    environment: "staging", granularity: "hour",
  });
  assert.equal(parsed.granularity, "hour");
  assert.equal(parsed.snapshotId, IDS.snapshot);
});

test("support KPI contract rejects dangerous scope combinations and unbounded hourly windows", () => {
  assert.throws(() => supportKpiQuerySchema.parse({ ...window, snapshotId: IDS.snapshot }));
  assert.throws(() => supportKpiQuerySchema.parse({
    start: "2026-01-01T00:00:00.000Z", end: "2026-02-02T00:00:00.000Z", granularity: "hour",
  }));
  assert.throws(() => supportKpiQuerySchema.parse({ ...window, start: window.end, end: window.start }));
});

test("scope selector contract contains only generated aggregate selector fields", () => {
  const result = supportKpiScopesResponseSchema.parse({
    organizations: [{ id: IDS.org, label: "Organization 1" }],
    brands: [{ id: IDS.brand, organizationId: IDS.org, label: "Brand 1" }],
    projects: [{ id: IDS.project, brandId: IDS.brand, environment: "staging", label: "Migration project 1" }],
    cohorts: [{ id: IDS.cohort, projectId: IDS.project, label: "Cohort 1" }],
    snapshots: [{ id: IDS.snapshot, projectId: IDS.project, cohortId: IDS.cohort, version: 1, environment: "staging", label: "Snapshot v1" }],
  });
  assert.equal("name" in result.projects[0], false);
  assert.equal("metadata" in result.snapshots[0], false);
});

test("CRM API mounts the aggregate contract behind the existing Admin gate", () => {
  const routeSource = readFileSync(new URL("../server/routes-crm.ts", import.meta.url), "utf8");
  assert.match(routeSource, /crmRouter\.get\("\/support-kpis\/scopes"/);
  assert.match(routeSource, /crmRouter\.get\("\/support-kpis"/);
  assert.match(routeSource, /supportKpiQuerySchema\.parse\(req\.query\)/);
  // The router's default middleware remains requireAdmin; no staff exception
  // is added for this projection.
  assert.match(routeSource, /return requireAdmin\(req, res, next\)/);
});