import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SupportKpiResponse, SupportKpiScopesResponse } from "../shared/support-kpis";
import {
  ScopedSupportKpis,
  supportKpiQueryKey,
  supportKpiRequestParams,
  supportKpiWindow,
  type SupportKpiScope,
} from "../client/src/components/scoped-support-kpis";
import { LanguageProvider } from "../client/src/components/LanguageProvider";

(globalThis as { React?: typeof React }).React = React;

const ids = {
  org: "11111111-1111-4111-8111-111111111111",
  brand: "22222222-2222-4222-8222-222222222222",
  project: "33333333-3333-4333-8333-333333333333",
  cohort: "44444444-4444-4444-8444-444444444444",
  snapshot: "55555555-5555-4555-8555-555555555555",
};
const now = new Date("2026-04-18T12:00:00.000Z");
const scope: SupportKpiScope = { organizationId: ids.org, brandId: ids.brand, projectId: ids.project, cohortId: ids.cohort, snapshotId: ids.snapshot, environment: "production" };
const scopes: SupportKpiScopesResponse = {
  organizations: [{ id: ids.org, label: "North region" }],
  brands: [{ id: ids.brand, organizationId: ids.org, label: "Signal Works" }],
  projects: [{ id: ids.project, brandId: ids.brand, environment: "production", label: "April migration" }],
  cohorts: [{ id: ids.cohort, projectId: ids.project, label: "Wave one" }],
  snapshots: [{ id: ids.snapshot, projectId: ids.project, cohortId: ids.cohort, version: 3, environment: "production", label: "Freeze" }],
};
const unavailable: SupportKpiResponse = {
  generatedAt: now.toISOString(), scope: { ...scope, organizationId: ids.org, brandId: ids.brand, projectId: ids.project, cohortId: ids.cohort, snapshotId: ids.snapshot, environment: "production", breadcrumbs: ["Migration reporting", "Canonical frozen population"], snapshot: { id: ids.snapshot, cohortId: ids.cohort, version: 3 }, snapshotVersions: [{ id: ids.snapshot, cohortId: ids.cohort, version: 3 }] },
  window: { start: "2026-04-17T12:00:00.000Z", end: now.toISOString(), previousStart: "2026-04-16T12:00:00.000Z", previousEnd: "2026-04-17T12:00:00.000Z", timezone: "UTC", granularity: "hour" },
  population: { definition: "Verified, deduplicated active customers.", historicalSemantics: "fixed_current_population", provenance: "Canonical subscription attribution." },
  coverage: { status: "unavailable", eligibleSnapshotMembers: 0, canonicalLinkedMembers: 0, unlinkedMembers: 0, ambiguousCustomers: 0, syntheticMembersExcluded: 7, reason: "No reliable eligible-customer denominator is available." },
  cards: { eligibleCustomers: 0, customersWithTickets: 0, affectedCustomerPct: null, tickets: 0, ticketsPer100Customers: null, repeatContactCustomers: 0, activeTickets: 0, resolvedTickets: 0, resolutionEligibleTickets: 0, resolutionDurationEligibleTickets: 0, resolutionRatePct: null, avgResolutionHours: null, slaEligibleTickets: 0, slaMetTickets: 0, slaMetRatePct: null },
  previous: { eligibleCustomers: 0, customersWithTickets: 0, affectedCustomerPct: null, tickets: 0, ticketsPer100Customers: null, repeatContactCustomers: 0, activeTickets: 0, resolvedTickets: 0, resolutionEligibleTickets: 0, resolutionDurationEligibleTickets: 0, resolutionRatePct: null, avgResolutionHours: null, slaEligibleTickets: 0, slaMetTickets: 0, slaMetRatePct: null },
  comparison: { affectedCustomerPercentagePointChange: null, ticketsPer100CustomersChange: null, ticketsChangePct: null },
  trend: [], breakdowns: { organization: [], brand: [], project: [], cohort: [], category: [{ key: "activation", tickets: 4, customers: 2 }], status: [{ key: "open", tickets: 3, customers: 2 }] },
};

const populated: SupportKpiResponse = {
  ...unavailable,
  scope: {
    ...unavailable.scope,
    snapshotVersions: [
      { id: ids.snapshot, cohortId: ids.cohort, version: 2 },
      { id: ids.snapshot, cohortId: ids.cohort, version: 3 },
    ],
  },
  coverage: {
    ...unavailable.coverage,
    status: "partial",
    eligibleSnapshotMembers: 11,
    canonicalLinkedMembers: 8,
    unlinkedMembers: 3,
    reason: "Three frozen members do not have canonical links.",
  },
  cards: {
    ...unavailable.cards,
    eligibleCustomers: 8,
    customersWithTickets: 1,
    affectedCustomerPct: 12.5,
    tickets: 20,
    ticketsPer100Customers: 250,
    repeatContactCustomers: 1,
    activeTickets: 4,
    resolvedTickets: 16,
    resolutionEligibleTickets: 14,
    resolutionDurationEligibleTickets: 13,
    resolutionRatePct: 80,
    avgResolutionHours: 11.5,
    slaEligibleTickets: 12,
    slaMetTickets: 10,
    slaMetRatePct: 83.3,
  },
  comparison: {
    affectedCustomerPercentagePointChange: 2.5,
    ticketsPer100CustomersChange: 20,
    ticketsChangePct: 10,
  },
  trend: [{
    start: "2026-04-18T00:00:00.000Z",
    tickets: 20,
    customersWithTickets: 1,
    affectedCustomerPct: 12.5,
    ticketsPer100Customers: 250,
  }],
};

function renderResponse(response: SupportKpiResponse, initialView: "trend" | "breakdown" = "trend") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const window = supportKpiWindow("24", now);
  client.setQueryData(["/api/crm/support-kpis/scopes", "owner-7", "owner"], scopes);
  client.setQueryData(supportKpiQueryKey("owner-7", "owner", "24", false, {}, window), response);
  return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(LanguageProvider, null, React.createElement(ScopedSupportKpis, { timeRange: "24", isLive: false, actorId: "owner-7", actorRole: "owner", now, initialView }))));
}

function render(initialView: "trend" | "breakdown" = "trend") {
  return renderResponse(unavailable, initialView);
}

function renderUnauthorizedWithOwnerCache() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const window = supportKpiWindow("24", now);
  client.setQueryData(["/api/crm/support-kpis/scopes", "owner-7", "owner"], scopes);
  client.setQueryData(supportKpiQueryKey("owner-7", "owner", "24", false, {}, window), populated);
  return renderToString(React.createElement(
    QueryClientProvider,
    { client },
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(ScopedSupportKpis, {
        timeRange: "24",
        isLive: false,
        actorId: "owner-7",
        actorRole: "agent",
        now,
      }),
    ),
  ));
}

describe("scoped support KPI rendered UI", () => {
  it("keeps each scope dimension, actor, environment, and time window in cache identity", () => {
    const current = supportKpiWindow("24", now);
    const next = supportKpiWindow("24", new Date("2026-04-18T12:01:00.000Z"));
    assert.match(supportKpiRequestParams(scope, current), /environment=production/);
    assert.notDeepEqual(supportKpiQueryKey("owner-7", "owner", "24", false, scope, current), supportKpiQueryKey("admin-8", "owner", "24", false, scope, current));
    assert.notDeepEqual(supportKpiQueryKey("owner-7", "owner", "24", false, scope, current), supportKpiQueryKey("owner-7", "owner", "24", false, { ...scope, cohortId: undefined, snapshotId: undefined }, current));
    assert.notDeepEqual(supportKpiQueryKey("owner-7", "owner", "24", true, scope, current), supportKpiQueryKey("owner-7", "owner", "24", true, scope, next));
    assert.notDeepEqual(supportKpiQueryKey("owner-7", "owner", "24", false, scope, current), supportKpiQueryKey("owner-7", "admin", "24", false, scope, current));
    for (const dimension of ["organizationId", "brandId", "projectId", "cohortId", "snapshotId", "environment"] as const) {
      assert.notDeepEqual(
        supportKpiQueryKey("owner-7", "owner", "24", false, scope, current),
        supportKpiQueryKey("owner-7", "owner", "24", false, { ...scope, [dimension]: undefined }, current),
      );
    }
    assert.equal(supportKpiWindow("24", now).granularity, "hour");
    assert.equal(supportKpiWindow("720", now).granularity, "day");
  });

  it("renders unavailable zero-denominator handling and sanitized snapshot scope", () => {
    const html = render();
    assert.match(html, /Population unavailable/);
    assert.match(html, /Unavailable/);
    assert.match(html, /Snapshot.*v3/);
    assert.match(html, /No ticket subjects, identifiers, or subscriber drilldowns/);
    assert.doesNotMatch(html, /ticketNumber|<table/i);
  });

  it("renders trend and aggregate breakdown modes without customer drilldown", () => {
    assert.match(render("trend"), /No trend buckets in this window/);
    const html = render("breakdown");
    assert.match(html, /Aggregate concentrations/);
    for (const dimension of ["Organization", "Brand", "Project", "Cohort", "Category", "Status"]) {
      assert.match(html, new RegExp(`By ${dimension}`));
    }
  });

  it("renders denominators, snapshot versions, linked coverage, UTC incidence, and absolute frequency", () => {
    const html = renderResponse(populated);
    assert.match(html, /11\.5 h/);
    assert.match(html, /14 resolution-eligible/);
    assert.match(html, /13 resolution-duration eligible/);
    assert.match(html, /tickets created in the selected window/);
    assert.match(html, /12 SLA-eligible/);
    assert.match(html, /available versions v2, v3/);
    assert.match(html, /8[\s\S]*canonically linked,[\s\S]*3[\s\S]*unlinked/);
    assert.match(html, /Apr 18, 12:00 AM UTC/);
    assert.match(html, /width:12\.5%/);
    assert.doesNotMatch(html, /width:250%/);
    assert.match(html, /\+20\.0 tickets per 100/);
    assert.doesNotMatch(html, /\+20\.0 pp/);
  });

  it("does not render an owner cache for an unauthorized role", () => {
    const html = renderUnauthorizedWithOwnerCache();
    assert.match(html, /Support reporting is restricted/);
    assert.doesNotMatch(html, /Eligible customers/);
  });
});