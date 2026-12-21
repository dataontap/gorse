// Partner Billing overview navigation consistency guard.
//
// The Partner Billing Overview landing page (BillingOverview) renders one
// function card per entry in OVERVIEW_SECTIONS, and the tab strip (BillingTabs)
// renders one tab per entry in BILLING_TABS. Every overview card links to a tab
// by href. If a tab href is renamed in BILLING_TABS, or a section drifts out of
// sync in OVERVIEW_SECTIONS, an overview card would point at a route that no
// longer has a matching tab — the user clicks a card and lands on a page whose
// tab strip never highlights, or on a dead route.
//
// This test locks the two lists together so that kind of drift fails here
// (cheaply) instead of silently shipping. A companion end-to-end UI test
// (run via the testing skill) clicks through each card in a real browser.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  BILLING_TABS,
  OVERVIEW_SECTIONS,
} from "../client/src/pages/admin-partner-billing";

describe("Partner Billing overview navigation", () => {
  const tabHrefs = new Set(BILLING_TABS.map((t) => t.href));

  it("exposes Overview as the first tab at /admin/billing", () => {
    assert.equal(BILLING_TABS[0]?.href, "/admin/billing");
    assert.equal(BILLING_TABS[0]?.label, "Overview");
  });

  it("every overview section card links to a real billing tab", () => {
    for (const section of OVERVIEW_SECTIONS) {
      assert.ok(
        tabHrefs.has(section.href),
        `Overview section "${section.title}" links to ${section.href}, which has no matching entry in BILLING_TABS`,
      );
    }
  });

  it("overview cards cover every non-Overview billing tab exactly once", () => {
    // The Overview tab is the landing page itself, so it has no card; every
    // other tab should be reachable from exactly one overview card.
    const nonOverviewTabs = BILLING_TABS.filter(
      (t) => t.href !== "/admin/billing",
    ).map((t) => t.href);
    const sectionHrefs = OVERVIEW_SECTIONS.map((s) => s.href);

    assert.equal(
      new Set(sectionHrefs).size,
      sectionHrefs.length,
      "OVERVIEW_SECTIONS contains duplicate hrefs",
    );
    assert.deepEqual(
      [...sectionHrefs].sort(),
      [...nonOverviewTabs].sort(),
      "Overview cards and non-Overview tabs are out of sync",
    );
  });
});
