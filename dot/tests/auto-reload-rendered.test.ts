import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { AutoReloadSettings } from "../client/src/components/AutoReloadSettings";
import { autoReloadLiveStatusQueryKey, autoReloadQueryKey, optionalReloadLimit, type AutoReloadLiveStatus } from "../client/src/lib/auto-reload";
import type { AutoReloadState } from "@shared/auto-reload";

(globalThis as { React?: typeof React }).React = React;

const state: AutoReloadState = {
  policy: {
    version: 3, enabled: true, thresholdPercent: 20, reloadGB: 1,
    maxReloads: null, maxSpendMinor: null, resetPeriod: "month", updatedAt: "2026-10-01T00:00:00Z",
  },
  readiness: "awaiting_provider_setup",
  blockedReason: "Carrier allocation semantics require verification.",
  providerContract: "unverified",
  receiver: { authenticationConfigured: false, receiptReady: false, automaticPurchaseReady: false },
  funding: { mode: "mock", status: "ready", label: "Test method • Auto-approved", collectsRealMoney: false },
  history: [],
  limits: { periodStart: "2026-10-01T00:00:00Z", reloadsReserved: 0, spendReservedMinor: 0, currency: "USD" },
  lastEligibility: null,
  nextEligibility: "After verified provider recovery.",
};

const unavailableLive: AutoReloadLiveStatus = {
  available: false, state: "unavailable", reason: null, thresholdRemainingPercent: 10,
  maxTopUpsPerLine: null, paymentMode: "mock", carrierMode: "live", expiresAt: null,
  cohortCount: 0, eligibleCount: 0, completedCount: 0, pendingCount: 0, blockedCount: 0,
  lastCallbackAt: null, lastEvaluationAt: null, canEvaluate: false, canCancel: false,
  globalAutomaticPurchasesEnabled: false, items: [],
};
const activeLive: AutoReloadLiveStatus = {
  ...unavailableLive, available: true, state: "active",
  cohortCount: 2, eligibleCount: 1, completedCount: 1, pendingCount: 1,
  items: [{
    reference: "own-pending-item", state: "pending_reconciliation", reason: "Carrier outcome unknown.",
    amount: "2.00", currency: "USD", orderId: "own-order",
  }, {
    reference: "own-completed-item", state: "completed", reason: null,
    amount: "2.00", currency: "USD", orderId: "completed-order",
  }],
};

function render(next = state, actorId = "account-one", cachedActorId = actorId, live = unavailableLive, liveError?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["/api/auth/user"], { id: actorId, role: "subscriber" });
  client.setQueryData(autoReloadQueryKey(cachedActorId), next);
  const liveKey = autoReloadLiveStatusQueryKey(cachedActorId);
  client.setQueryData(liveKey, live);
  if (liveError) client.getQueryCache().find({ queryKey: liveKey })!.setState({ status: "error", error: new Error(liveError) });
  try {
    return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
      React.createElement(Router, { ssrPath: "/me/usage" }, React.createElement(AutoReloadSettings))));
  } finally { client.clear(); }
}

describe("rendered automatic reload controls", () => {
  it("distinguishes configured Basic authentication from blocked provider receipt and purchases", () => {
    for (const authenticationConfigured of [true, false]) {
      const html = render({
        ...state,
        receiver: { authenticationConfigured, receiptReady: false, automaticPurchaseReady: false },
      });
      assert.match(html, authenticationConfigured ? /Webhook Basic authentication: Configured/ : /Webhook Basic authentication: Not configured/);
      assert.match(html, /Provider receipt and automatic purchases remain blocked/);
      assert.match(html, /Awaiting provider setup/);
      assert.match(html, /Automatic carrier writes are blocked/);
    }
  });

  it("shows default-on controls without claiming live readiness or payment collection", () => {
    const html = render();
    assert.match(html, /aria-checked="true"/);
    assert.match(html, /20% remaining/);
    assert.match(html, /80% consumed/);
    assert.match(html, /Awaiting provider setup/);
    assert.match(html, /Automatic carrier writes are blocked/);
    assert.match(html, /Provider contract: unverified/);
    assert.match(html, /Test saved-payment method/);
    assert.match(html, /Mock approvals always succeed/);
    assert.match(html, /no money is collected/);
    assert.match(html, /not consent to future real charges/);
    assert.match(html, /No count cap/);
    assert.match(html, /No spending cap/);
    assert.match(html, /No automatic reload attempts yet/);
    assert.match(html, /href="\/me\/plans"/);
    assert.doesNotMatch(html, /type="(?:password|credit-card)"/);
  });

  it("distinguishes disabled, ineligible and ready states and keeps the manual handoff", () => {
    for (const readiness of ["disabled", "ineligible", "ready"] as const) {
      const html = render({ ...state, readiness, policy: { ...state.policy, enabled: readiness !== "disabled" } });
      assert.match(html, readiness === "disabled" ? /Disabled/ : readiness === "ineligible" ? /Not eligible/ : /Ready/);
      assert.match(html, /Manage plans &amp; manual top-ups/);
      if (readiness === "disabled") {
        assert.match(html, /aria-checked="false"/);
        assert.match(html, /Already-submitted work is still reconciled/);
      }
      if (readiness === "ready") assert.match(html, /Mock payment approval alone never confirms carrier delivery/);
    }
  });

  it("shows simulated history, held limits and pending reconciliation separately", () => {
    const html = render({
      ...state,
      policy: { ...state.policy, maxReloads: 5, maxSpendMinor: 1000 },
      limits: { ...state.limits, reloadsReserved: 2, spendReservedMinor: 400 },
      lastEligibility: "Fresh fixture allocation was low.",
      history: [{
        id: "simulated-attempt", createdAt: "2026-10-01T11:00:00Z",
        status: "pending_reconciliation", reason: "Carrier outcome unknown.",
        priceMinor: 200, currency: "USD", paymentMode: "test", carrierMode: "simulated", reloadGB: 1,
      }],
    });
    assert.match(html, /Pending reconciliation/);
    assert.match(html, /\$2\.00 snapshot/);
    assert.match(html, /test payment · simulated carrier/);
    assert.match(html, /No replacement reload is authorized/);
    assert.match(html, /2 automatic reloads reserved \/ 5 cap/);
    assert.match(html, /\$4\.00 reserved \/ \$10\.00 cap/);
    assert.match(html, /Fresh fixture allocation was low/);
    assert.match(html, /After verified provider recovery/);
  });

  it("cannot render another account's cached policy", () => {
    const html = render({ ...state, blockedReason: "PRIVATE-CACHED-POLICY" }, "account-two", "account-one");
    assert.doesNotMatch(html, /PRIVATE-CACHED-POLICY/);
    assert.doesNotMatch(html, /switch-auto-reload-enabled/);
  });

  it("accepts blank limits as no cap, rejecting invalid and unsafe integers", () => {
    assert.equal(optionalReloadLimit("", "Cap"), null);
    assert.equal(optionalReloadLimit("  ", "Cap"), null);
    assert.equal(optionalReloadLimit("5", "Cap"), 5);
    for (const value of ["0", "-1", "1.5", "1e2", "abc", "9007199254740992"]) {
      assert.throws(() => optionalReloadLimit(value, "Cap"), /positive whole number/);
    }
  });

  it("shows self-scoped recurring live status without the contradictory legacy provider blocker", () => {
    const html = render({
      ...state, policy: { ...state.policy, thresholdPercent: 30, maxReloads: 2, maxSpendMinor: 1000 },
    }, "account-one", "account-one", activeLive);
    assert.match(html, /Recurring 1 GB top-ups/);
    assert.match(html, /Saved remaining threshold:/);
    assert.match(html, /Your saved threshold and limits apply/);
    assert.match(html, /real carrier data/);
    assert.match(html, /Customer payment is mocked/);
    assert.match(html, /legitimate repeat depletion cycles/);
    assert.match(html, /Your saved threshold and limits apply/);
    assert.match(html, /own-pending-item/);
    assert.match(html, /Carrier outcome unknown/);
    assert.match(html, /data-testid="auto-reload-live-completedCount">1</);
    assert.match(html, /data-testid="auto-reload-live-pendingCount">1</);
    assert.match(html, /own-order/);
    assert.match(html, /href="\/me\/plans"/);
    assert.doesNotMatch(html, /href="\/admin\/orders"/);
    assert.match(html, /switch-auto-reload-enabled/);
    assert.doesNotMatch(html, /select-auto-reload-threshold|input-auto-reload-count|input-auto-reload-spend|select-auto-reload-period/);
    assert.doesNotMatch(html, /Awaiting provider setup|Automatic carrier writes are blocked|Provider receipt and automatic purchases remain blocked|Simulated results|No automatic reload attempts yet/);
  });

  it("shows blocked and unknown line reasons without treating them as eligible or delivered", () => {
    const html = render(state, "account-one", "account-one", {
      ...activeLive, eligibleCount: 0, completedCount: 0, pendingCount: 0, blockedCount: 1,
      items: [{ ...activeLive.items[0], state: "blocked", reason: "Current carrier allocation is unknown.", orderId: null }],
    });
    assert.match(html, /blocked/);
    assert.match(html, /Current carrier allocation is unknown/);
    assert.match(html, /data-testid="auto-reload-live-eligibleCount">0</);
    assert.match(html, /data-testid="auto-reload-live-completedCount">0</);
    assert.match(html, /data-testid="auto-reload-live-blockedCount">1</);
    assert.match(html, /unknown outcomes are not completed/);
    assert.doesNotMatch(html, /Automatic carrier writes are blocked|Awaiting provider setup/);
  });

  it("keeps a saved opt-out visibly disabled while reconciling already-submitted live work", () => {
    const html = render({ ...state, policy: { ...state.policy, enabled: false } }, "account-one", "account-one", activeLive);
    assert.match(html, /aria-checked="false"/);
    assert.match(html, /Automatic top-ups are disabled by your saved opt-out/);
    assert.match(html, /Already-submitted work is still reconciled/);
    assert.match(html, /data-testid="badge-auto-reload-readiness">Disabled</);
    assert.match(html, /pending_reconciliation/);
  });

  it("does not claim live activity from stale status after a query error", () => {
    const html = render(state, "account-one", "account-one", activeLive, "Live status service unavailable.");
    assert.match(html, /Live status unavailable/);
    assert.match(html, /Live status service unavailable/);
    assert.match(html, /Live activity and carrier delivery are not confirmed/);
    assert.doesNotMatch(html, /Live test state:|own-pending-item|own-completed-item|auto-reload-live-completedCount/);
    assert.doesNotMatch(html, /Provider receipt and automatic purchases remain blocked/);
    const uncached = render(state, "account-one", "account-one", unavailableLive, "Live status service unavailable.");
    assert.match(uncached, /saved values are preserved/);
    assert.doesNotMatch(uncached, /select-auto-reload-threshold|input-auto-reload-count|input-auto-reload-spend/);
  });

  it("leaves normal settings unchanged for excluded-only live items and hides another account's live cache", () => {
    const excluded = render(state, "account-one", "account-one", {
      ...activeLive, items: [{ ...activeLive.items[0], state: "excluded", reason: "Not applicable." }],
    });
    assert.match(excluded, /select-auto-reload-threshold/);
    assert.match(excluded, /Awaiting provider setup/);
    assert.doesNotMatch(excluded, /auto-reload-live-status/);
    const otherAccount = render(state, "account-two", "account-one", activeLive);
    assert.doesNotMatch(otherAccount, /own-pending-item|own-completed-item|own-order/);
  });
});