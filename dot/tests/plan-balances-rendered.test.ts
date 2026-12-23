import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PlanBalanceLines, StaffPlanBalances, SubscriberPlanBalances } from "../client/src/components/plan-balances";
import { planBalanceQueryKey, PlanBalanceRequestError, type PlanBalancesResponse } from "../client/src/lib/plan-balances";
import { byTestId, createUsageRenderer, text } from "./helpers/render-subscriber-usage";
import { readFileSync } from "node:fs";
import { DOMParser } from "@xmldom/xmldom";

(globalThis as { React?: typeof React }).React = React;

const observedAt = "2026-09-30T12:00:00.000Z";
const balances: PlanBalancesResponse = {
  unit: "KB",
  lines: [{
    lineKey: "owned-line-one", status: "fresh", updatedAt: observedAt, error: null,
    plans: [
      { userPlanId: "base-instance", planId: "base-template", displayName: "Base plan", status: "USERPLAN_ACTIVE", dataBalances: [
        { labelId: "standard", initialKB: 1048576, remainingKB: 1048576, unlimited: false },
        { labelId: "separate-label", initialKB: 1024, remainingKB: null, unlimited: false },
      ] },
      { userPlanId: "booster-instance", planId: "booster-template", displayName: "Booster", status: "USERPLAN_ACTIVE", dataBalances: [
        { labelId: null, initialKB: 524288, remainingKB: 0, unlimited: false },
      ] },
      { userPlanId: "unlimited-instance", planId: "unlimited-template", displayName: "Unlimited plan", status: "USERPLAN_ACTIVE", dataBalances: [
        { labelId: null, initialKB: null, remainingKB: null, unlimited: true },
      ] },
    ],
  }, {
    lineKey: "owned-line-two", status: "fresh", updatedAt: observedAt, error: null,
    plans: [{ userPlanId: "second-instance", planId: null, displayName: null, status: null, dataBalances: [] }],
  }],
};
const actor = { id: "staff-one", role: "agent" };
const future = () => new Date(Date.now() + 30 * 60_000).toISOString();

function renderCard(options: {
  staff?: boolean;
  cpniExpiresAt?: string;
  error?: Error;
  cachedActorId?: string;
  role?: string;
  cachedRole?: string;
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const role = options.role ?? actor.role;
  client.setQueryData(["/api/auth/user"], { ...actor, role });
  const key = planBalanceQueryKey(options.cachedActorId ?? actor.id, options.cachedRole ?? `${role}:${role}`, options.staff ? "customer-one" : undefined);
  client.setQueryData(key, balances);
  if (options.error) {
    client.getQueryCache().build(client, { queryKey: key }).setState({
      status: "error", fetchStatus: "idle", error: options.error, errorUpdatedAt: Date.now(),
    });
  }
  try {
    return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
      options.staff
        ? React.createElement(StaffPlanBalances, { userId: "customer-one", cpniExpiresAt: options.cpniExpiresAt })
        : React.createElement(SubscriberPlanBalances),
    ));
  } finally {
    client.clear();
  }
}

describe("rendered carrier plan balance component", () => {
  it("shows staff one data-left figure per line, and leaves the subscriber card unchanged", () => {
    const staff = renderCard({ staff: true, cpniExpiresAt: future() });
    assert.match(staff, /data-testid="plan-balance-total-0"[^>]*>Unlimited \+ 1 GB/);
    assert.match(staff, /data-testid="plan-balance-total-1"[^>]*>Unknown/);
    assert.doesNotMatch(renderCard(), /plan-balance-total-/);
  });

  it("groups each line, plan instance and data label without merging base plans or boosters", () => {
    const html = renderCard();
    for (const value of ["owned-line-one", "owned-line-two", "base-instance", "booster-instance", "base-template", "booster-template", "separate-label"]) {
      assert.match(html, new RegExp(value));
    }
    assert.match(html, /1 GB/);
    assert.match(html, /512 MB/);
    assert.match(html, /0 KB/);
    assert.match(html, /Unknown/);
    assert.match(html, /Unlimited/);
    assert.match(html, /Initial allocation/);
    assert.match(html, /not daily consumption or wallet funds/);
    assert.equal((html.match(/data-testid="plan-balance-entry-/g) ?? []).length, 4);
    assert.equal((html.match(/data-testid="plan-balance-plan-/g) ?? []).length, 4);
    assert.doesNotMatch(html, /1\.5 GB|used today|consumed/i);
  });

  it("shows remaining and initial allocations as separate fields with stale provider evidence", () => {
    const stale: PlanBalancesResponse = {
      ...balances,
      lines: [{ ...balances.lines[0], status: "stale", error: "Carrier request failed" }],
    };
    const html = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data: stale }));
    assert.match(html, /1 GB/);
    assert.match(html, /Stale/);
    assert.match(html, /last known balance/);
    assert.match(html, /Carrier request failed/);
    assert.match(html, /Updated/);
  });

  it("stacks terminated allocations by plan below current plans, collapsed by default", () => {
    const base = balances.lines[0].plans[0];
    const data: PlanBalancesResponse = { unit: "KB", lines: [{
      ...balances.lines[0],
      plans: [
        { ...base, userPlanId: "old-one", status: "USERPLAN_TERMINATED" },
        { ...base, userPlanId: "current-one", status: "USERPLAN_ACTIVE" },
        { ...base, userPlanId: "old-two", status: "EXPIRED" },
        { ...base, userPlanId: "queued-one", status: "USERPLAN_QUEUED" },
        { ...base, userPlanId: "unknown-one", status: null },
      ],
    }] };
    const html = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data }));
    const doc = new DOMParser().parseFromString(html, "text/html");
    const details = Array.from(doc.getElementsByTagName("details"));
    assert.equal(details.length, 2, "one history disclosure and one plan stack");
    assert.ok(details.every((element) => !element.hasAttribute("open")));
    assert.match(details[0].textContent ?? "", /Terminated plans \(2\)/);
    assert.match(details[0].textContent ?? "", /Historical allocations only/);
    assert.match(details[1].textContent ?? "", /old-one/);
    assert.match(details[1].textContent ?? "", /old-two/);
    assert.doesNotMatch(details[0].textContent ?? "", /current-one|queued-one|unknown-one/);
    for (const id of ["current-one", "queued-one", "unknown-one"]) {
      assert.ok(html.indexOf(id) < html.indexOf('data-testid="plan-balance-history-0"'));
    }
    assert.match(html, /data-testid="plan-balance-plan-0-0"/, "original row identity retained");
  });

  it("summarizes queued plans total and active + queued combined total", () => {
    const data: PlanBalancesResponse = {
      unit: "KB",
      lines: [{
        ...balances.lines[0],
        plans: [
          {
            userPlanId: "active-1", planId: "payg", displayName: "GLOBAL PAYG", status: "USERPLAN_ACTIVE",
            dataBalances: [{ labelId: "00000000-0000-0000-0000-000000000000", initialKB: 1048576, remainingKB: 524288, unlimited: false }],
          },
          {
            userPlanId: "queued-1", planId: "payg", displayName: "GLOBAL PAYG", status: "USERPLAN_QUEUED",
            dataBalances: [{ labelId: "00000000-0000-0000-0000-000000000000", initialKB: 1048576, remainingKB: 1048576, unlimited: false }],
          },
          {
            userPlanId: "queued-2", planId: "payg", displayName: "GLOBAL PAYG", status: "USERPLAN_PENDING",
            dataBalances: [{ labelId: "00000000-0000-0000-0000-000000000000", initialKB: 1048576, remainingKB: 1048576, unlimited: false }],
          },
        ],
      }],
    };
    const html = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data }));
    assert.match(html, /data-testid="plan-balance-queued-summary-0"/);
    assert.match(html, /Queued plans total.*\(2\)/);
    assert.match(html, /data-testid="plan-balance-queued-total-0">2 GB</);
    assert.match(html, /data-testid="plan-balance-combined-total-0">2\.5 GB</);
    assert.match(html, /512 MB/);
  });

  it("keeps terminal-only lines accessible and does not merge unidentified plans or different lines", () => {
    const base = balances.lines[0].plans[0];
    const data: PlanBalancesResponse = { unit: "KB", lines: [
      { ...balances.lines[0], plans: [
        { ...base, userPlanId: "no-template-one", planId: null, status: "CANCELLED" },
        { ...base, userPlanId: "no-template-two", planId: null, status: "USERPLAN_CANCELED" },
      ] },
      { ...balances.lines[1], plans: [{ ...base, userPlanId: "other-line-old", status: "TERMINATED" }] },
    ] };
    const html = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data }));
    assert.equal((html.match(/data-testid="plan-balance-history-stack-/g) ?? []).length, 3);
    assert.equal((html.match(/data-testid="plan-balance-history-\d"/g) ?? []).length, 2);
    assert.doesNotMatch(html, /No carrier plans found/);
    assert.match(html, /no-template-one/);
    assert.match(html, /no-template-two/);
    assert.match(html, /other-line-old/);
  });

  it("never presents unavailable carrier amounts as zero or active unlimited allowances", () => {
    const unavailable: PlanBalancesResponse = {
      ...balances,
      lines: [{ ...balances.lines[0], status: "unavailable", updatedAt: null, error: "Carrier unavailable" }],
    };
    const html = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data: unavailable }));
    assert.match(html, /Unknown/);
    assert.match(html, /Remaining data balance unavailable/);
    assert.doesNotMatch(html, />0 KB|>1 GB|>Unlimited</);
    const empty = renderToStaticMarkup(React.createElement(PlanBalanceLines, { data: { unit: "KB", lines: [] } }));
    assert.match(empty, /No carrier lines available/);
    assert.doesNotMatch(empty, /0 KB/);
  });

  it("preserves prior balances as stale on a request failure", () => {
    const html = renderCard({ error: new PlanBalanceRequestError("Balance refresh failed", 503) });
    assert.match(html, /Balance refresh failed/);
    assert.match(html, /Showing last known balances/);
    assert.match(html, /Stale/);
    assert.match(html, /1 GB/);
  });

  it("hides cached balances before or after CPNI acknowledgement expiry", () => {
    for (const expiry of [undefined, new Date(Date.now() - 1000).toISOString(), "not-a-date"]) {
      const html = renderCard({ staff: true, cpniExpiresAt: expiry });
      assert.match(html, /CPNI acknowledgement required/);
      assert.match(html, /Business reason/);
      assert.doesNotMatch(html, /base-instance|owned-line-one|>1 GB|Updated/);
    }
    const html = renderCard({ staff: true, cpniExpiresAt: future() });
    assert.match(html, /base-instance/);
    assert.match(html, /1 GB/);
    assert.doesNotMatch(html, /CPNI acknowledgement required/);
  });

  it("hides prior balances on 401, 403 and 428, even with current local consent", () => {
    for (const status of [401, 403, 428]) {
      const html = renderCard({ staff: true, cpniExpiresAt: future(), error: new PlanBalanceRequestError(`denied ${status}`, status) });
      assert.doesNotMatch(html, /base-instance|owned-line-one|>1 GB|Showing last known/);
      assert.match(html, status === 428 ? /CPNI acknowledgement required/ : new RegExp(`denied ${status}`));
    }
  });

  it("never renders another actor or role's cached values", () => {
    assert.doesNotMatch(renderCard({ cachedActorId: "other-actor" }), /base-instance|owned-line-one|>1 GB/);
    assert.doesNotMatch(renderCard({ cachedRole: "owner:owner" }), /base-instance|owned-line-one|>1 GB/);
    const unauthorized = renderCard({ staff: true, role: "subscriber", cpniExpiresAt: future() });
    assert.match(unauthorized, /do not have permission/);
    assert.doesNotMatch(unauthorized, /base-instance|owned-line-one|>1 GB/);
  });

  it("wires both staff detail surfaces to the same CPNI-protected component", () => {
    const admin = readFileSync(new URL("../client/src/pages/admin-user-profile.tsx", import.meta.url), "utf8");
    const crm = readFileSync(new URL("../client/src/pages/agent/agent-crm.tsx", import.meta.url), "utf8");
    assert.match(admin, /<StaffPlanBalances userId=\{user\.id\}/);
    assert.match(crm, /<StaffPlanBalances userId=\{u\.id\} cpniExpiresAt=\{detail\.ackExpiresAt\} onAcknowledge=\{onReAck\}/);
  });
});

let renderer: Awaited<ReturnType<typeof createUsageRenderer>>;
before(async () => { renderer = await createUsageRenderer(); });
after(async () => { await renderer?.dispose(); });

for (const page of ["Home", "Usage"] as const) {
  it(`renders live per-plan carrier balances in /me ${page}, independently of local subscriptions`, () => {
    const selfActor = { id: "subscriber-one", role: "subscriber" };
    const key = planBalanceQueryKey(selfActor.id, "subscriber:subscriber");
    const result = renderer.render(page, [
      { queryKey: ["/api/auth/user"], data: selfActor },
      { queryKey: ["/api/v1/me/subscriptions"], data: [] },
      { queryKey: ["/api/v1/me/invoices"], data: [] },
      { queryKey: ["/api/me/line"], data: { hasLine: true, line: {} } },
      { queryKey: ["/api/v1/me/oxio/history"], data: { data: { events: [] } } },
      { queryKey: ["/api/v1/me/oxio/port-in-status"], data: {} },
      { queryKey: ["/api/v1/me/preferences"], data: null },
      { queryKey: key, data: balances },
    ]);
    const card = byTestId(result, "card-plan-balances");
    assert.ok(card);
    assert.match(text(card), /1 GB remaining/);
    assert.match(text(card), /Plan ID: base-template/);
    assert.match(text(card), /User plan ID: booster-instance/);
    assert.deepEqual(result.queryCalls.filter(({ queryKey }) => queryKey[0] === "/api/v1/me/plan-balances"), [{ queryKey: key, enabled: true }]);
  });
}