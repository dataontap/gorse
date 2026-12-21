import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminBossDiagnostics, {
  bossDiagnosticsQueryKey,
  bossDiagnosticsRequestParams,
  bossDiagnosticsScopeUrl,
  readBossDiagnosticsScope,
  type ScopeState,
} from "../client/src/pages/admin-boss-diagnostics";

const brandId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const globalScope: ScopeState = { mode: "global", page: 1, pageSize: 25 };

function render(role: "available_to_owner" | "unavailable_to_effective_role") {
  // Wouter's browser Link reads location even during server rendering. This
  // synthetic location is deliberately local and never performs navigation.
  (globalThis as { location?: URL }).location = new URL("http://localhost/admin/boss-diagnostics");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["/api/admin/boss/diagnostics", "options"], {
    globalContexts: [{ brandId, brandName: "Authorized Brand", environment: "staging" }],
    projects: role === "available_to_owner" ? [{ id: projectId, name: "Authorized project", brandId, environment: "staging" }] : [],
    projectSelection: role,
    authority: "read_only",
  });
  client.setQueryData(bossDiagnosticsQueryKey(globalScope), {
    generatedAt: "2026-01-01T00:00:00.000Z",
    scope: { mode: "global" },
    sharedIntegration: [{ scope: { brandId, environment: "staging" }, status: "unknown", state: "unknown", provenance: { source: "boss_brand_configuration", observedAt: null, freshnessSeconds: null, coverage: null, reason: "configuration_is_not_network_health_evidence" } }],
    migration: { state: "unavailable", reason: "select_an_owner_authorized_immutable_cohort_snapshot" },
    issues: [],
    nextIssueCursor: null,
  });
  return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(AdminBossDiagnostics)));
}

describe("BOSS scoped diagnostics UI", () => {
  it("uses all scope fields in request identity and converts pages to opaque issue cursors", () => {
    const cohort: ScopeState = { mode: "cohort", environment: "staging", brandId, projectId, cohortId: "cohort-id", snapshotId: "snapshot-id", category: "membership_eligibility", stage: "membership", component: "immutable_cohort", page: 3, pageSize: 25 };
    assert.notDeepEqual(bossDiagnosticsQueryKey(globalScope), bossDiagnosticsQueryKey(cohort));
    assert.match(bossDiagnosticsScopeUrl(cohort).toString(), /mode=cohort/);
    assert.match(bossDiagnosticsScopeUrl(cohort).toString(), /issueCursor=50/);
    assert.match(bossDiagnosticsScopeUrl(cohort).toString(), /issueLimit=25/);
  });

  it("retains an incomplete project scope without requesting or broadening it, and uses cursor fields", () => {
    const previousWindow = (globalThis as { window?: Window }).window;
    try {
      (globalThis as { window?: Window }).window = {
        location: new URL("http://localhost/admin/boss-diagnostics?mode=project&page=3&pageSize=100") as unknown as Location,
      } as Window;
      assert.deepEqual(readBossDiagnosticsScope(), {
        mode: "project",
        invalidScopeReason: "Unsupported or repeated diagnostics parameter \"page\".",
        rawSearch: "mode=project&page=3&pageSize=100",
        page: 1,
        pageSize: 25,
      });
      assert.match(bossDiagnosticsRequestParams({ mode: "project", page: 2, pageSize: 50 }).toString(), /mode=project/);
      assert.doesNotMatch(bossDiagnosticsRequestParams({ mode: "project", page: 2, pageSize: 50 }).toString(), /projectId=/);
    } finally {
      if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
      else (globalThis as { window?: Window }).window = previousWindow;
    }
  });

  it("keeps a validated observation window in scope identity and request parameters", () => {
    const base: ScopeState = {
      mode: "project",
      projectId,
      from: "2026-04-01T00:00:00.000Z",
      to: "2026-04-02T00:00:00.000Z",
      page: 1,
      pageSize: 25,
    };
    assert.match(bossDiagnosticsRequestParams(base).toString(), /from=2026-04-01T00%3A00%3A00.000Z/);
    assert.match(bossDiagnosticsRequestParams(base).toString(), /to=2026-04-02T00%3A00%3A00.000Z/);
    assert.notDeepEqual(bossDiagnosticsQueryKey(base), bossDiagnosticsQueryKey({ ...base, to: "2026-04-03T00:00:00.000Z" }));
  });

  it("renders authorized global evidence read-only and does not expose migration selection to non-owners", () => {
    const html = render("unavailable_to_effective_role");
    assert.match(html, /Global authorized scope/);
    assert.match(html, /Shared BOSS\/Kloudville integration context/);
    assert.match(html, /read-only/i);
    assert.doesNotMatch(html, /button-diagnostics-migration/);
  });

  it("renders Owner migration selection with responsive layout classes using fixtures only", () => {
    const html = render("available_to_owner");
    assert.match(html, /button-diagnostics-migration/);
    assert.match(html, /sm:grid-cols-2/);
    assert.match(html, /lg:grid-cols-4/);
  });

  it("keeps every scope dimension in distinct query identities so a late prior response cannot render under a new scope", () => {
    const staging: ScopeState = { mode: "global", environment: "staging", brandId, page: 1, pageSize: 25 };
    const production: ScopeState = { ...staging, environment: "production" };
    const otherBrand: ScopeState = { ...staging, brandId: "33333333-3333-4333-8333-333333333333" };
    assert.notDeepEqual(bossDiagnosticsQueryKey(staging), bossDiagnosticsQueryKey(production));
    assert.notDeepEqual(bossDiagnosticsQueryKey(staging), bossDiagnosticsQueryKey(otherBrand));
    assert.match(bossDiagnosticsRequestParams(staging).toString(), /environment=staging/);
    assert.match(bossDiagnosticsRequestParams(staging).toString(), /brandId=11111111/);
  });

  it("preserves safe issue filters and opaque cursor pagination while deriving project environment and brand server-side", () => {
    const cohort: ScopeState = {
      mode: "cohort", environment: "production", brandId, projectId, cohortId: "44444444-4444-4444-8444-444444444444",
      snapshotId: "55555555-5555-4555-8555-555555555555", category: "membership_eligibility",
      stage: "membership", component: "immutable_cohort", correlation: "cohort_issue_aaaaaaaaaaaaaaaaaaaaaaaa", page: 2, pageSize: 50,
    };
    const visibleUrl = bossDiagnosticsScopeUrl(cohort).toString();
    const requestUrl = bossDiagnosticsRequestParams(cohort).toString();
    assert.match(visibleUrl, /environment=production/);
    assert.match(visibleUrl, /brandId=11111111/);
    assert.match(requestUrl, /issueCursor=50/);
    assert.match(requestUrl, /category=membership_eligibility/);
    assert.match(requestUrl, /correlation=cohort_issue_aaaaaaaaaaaaaaaaaaaaaaaa/);
    assert.doesNotMatch(requestUrl, /environment=|brandId=/);
  });

  it("does not render controls that could write BOSS, rollout, or migration state", () => {
    const html = render("available_to_owner");
    assert.doesNotMatch(html, /Tester network|Save controls|Emergency disable|Catalog fulfillment|Rollout gate/);
    assert.match(html, /cannot approve, change a rollout, or submit a network operation/);
  });
});