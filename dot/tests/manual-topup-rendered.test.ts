import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  byTestId,
  createUsageRenderer,
  text,
  type QueryResponse,
} from "./helpers/render-subscriber-usage";

let renderer: Awaited<ReturnType<typeof createUsageRenderer>>;
before(async () => { renderer = await createUsageRenderer(); });
after(async () => { await renderer?.dispose(); });

const plan = {
  id: "global-payg",
  planIdentifier: "PLAN-PAYG-GLOBAL-001",
  name: "Global PAYG",
  price: "2.00",
  currency: "USD",
  generalDataAmount: 1,
  generalDataUnit: "GB",
};
const base = {
  id: 10,
  planId: plan.id,
  planName: plan.name,
  status: "active",
  serviceType: "wireless",
  metadata: {},
  activatedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2099-01-01T00:00:00Z",
  effectiveExpiresAt: null as string | null,
  generalDataAmount: 1,
  generalDataUnit: "GB",
};

function queries(subs = [base], line: QueryResponse = {
  queryKey: ["/api/me/line"], data: { hasLine: true, line: { phoneNumber: "+15555550100" } },
}, options: QueryResponse = {
  queryKey: ["/api/v1/me/subscriptions/topup-options"],
  data: { eligible: true, reason: null, plan },
}, catalog: QueryResponse = { queryKey: ["/api/v1/catalog/plans"], data: [] }): QueryResponse[] {
  return [
    { queryKey: ["/api/v1/me/subscriptions"], data: subs },
    { queryKey: ["/api/v1/me/invoices"], data: [] },
    { queryKey: ["/api/v1/me/fulfillment-orders"], data: [] },
    { queryKey: ["/api/v1/catalog/featured"], data: [] },
    line,
    options,
    catalog,
  ];
}

describe("manual top-up entry points", () => {
  for (const page of ["Home", "Plans"] as const) {
    it(`${page} displays server-derived line validity instead of expired base history`, () => {
      const subs = [{ ...base, expiresAt: "2000-01-01T00:00:00Z", effectiveExpiresAt: "2099-11-18T19:28:03Z" }];
      const view = renderer.render(page, queries(subs));
      const validity = byTestId(view, page === "Home" ? "text-active-sub-validity" : "text-line-validity-10");
      assert.ok(validity);
      assert.match(text(validity), /subscriber.plans.validUntil/);
      assert.doesNotMatch(text(validity), /expiredOn/);
      const original = renderer.render(page, queries([{ ...subs[0], effectiveExpiresAt: null }]));
      assert.match(text(byTestId(original, page === "Home" ? "text-active-sub-validity" : "history-subscription-10")!), /expiredOn/);
    });
    it(`${page} exposes a direct manual top-up independently of disabled or blocked auto-reload`, () => {
      for (const readiness of ["disabled", "awaiting_provider_setup", "ready"]) {
        const view = renderer.render(page, [
          ...queries(),
          { queryKey: ["/api/v1/me/auto-reload"], data: { readiness, policy: { enabled: false } } },
        ]);
        assert.ok(byTestId(view, "button-top-up"));
        assert.equal(byTestId(view, "button-top-up")?.hasAttribute("disabled"), false);
        assert.equal(byTestId(view, "dialog-top-up"), undefined, "Confirmation must not open on render");
      }
    });

    it(`${page} keeps top-up available when the public new-sales catalog is empty`, () => {
      const view = renderer.render(page, queries());
      assert.ok(byTestId(view, "button-top-up"));
      assert.equal(byTestId(view, "button-top-up")?.hasAttribute("disabled"), false);
      assert.ok(view.queryCalls.some(({ queryKey }) => queryKey[0] === "/api/v1/me/subscriptions/topup-options"));
    });

    it(`${page} fails closed for absent, pending or failed line/options lookups`, () => {
      const lineCases: QueryResponse[] = [
        { queryKey: ["/api/me/line"], data: { hasLine: false } },
        { queryKey: ["/api/me/line"] },
        { queryKey: ["/api/me/line"], error: new Error("Unavailable") },
        { queryKey: ["/api/me/line"], data: { hasLine: true }, error: new Error("Stale line") },
      ];
      for (const line of lineCases) {
        assert.equal(byTestId(renderer.render(page, queries([base], line)), "button-top-up"), undefined);
      }
      assert.equal(byTestId(renderer.render(page, queries([base], undefined, {
        queryKey: ["/api/v1/me/subscriptions/topup-options"],
      })), "button-top-up"), undefined);
      const view = renderer.render(page, queries([base], undefined, {
        queryKey: ["/api/v1/me/subscriptions/topup-options"],
        data: { eligible: true, reason: null, plan }, error: new Error("Stale availability"),
      }));
      assert.equal(byTestId(view, "button-top-up")?.hasAttribute("disabled"), true);
      assert.match(text(byTestId(view, "manual-top-up-unavailable")!), /Stale availability/);
      const failed = renderer.render(page, queries([base], undefined, {
        queryKey: ["/api/v1/me/subscriptions/topup-options"], error: new Error("Availability could not be loaded"),
      }));
      assert.equal(byTestId(failed, "button-top-up")?.hasAttribute("disabled"), true);
      assert.match(text(byTestId(failed, "manual-top-up-unavailable")!), /Availability could not be loaded/);
      assert.ok(byTestId(failed, "retry-top-up-options"));
    });

    it(`${page} shows an owned-plan button and explicit reason without bypassing backend readiness`, () => {
      const view = renderer.render(page, queries([base], undefined, {
        queryKey: ["/api/v1/me/subscriptions/topup-options"],
        data: { eligible: false, reason: "Catalog readiness is blocked", plan },
      }));
      assert.equal(byTestId(view, "button-top-up")?.hasAttribute("disabled"), true);
      assert.match(text(byTestId(view, "manual-top-up-unavailable")!), /Catalog readiness is blocked/);
    });

    it(`${page} excludes non-PAYG, broadband, top-up-only and terminal subscriptions`, () => {
      for (const overrides of [
        { planId: "another-plan" },
        { serviceType: "broadband" },
        { metadata: { topUp: true } },
        { status: "created" },
        { status: "terminated" },
        { status: "expired" },
        { status: "cancelled" },
      ]) {
        const view = renderer.render(page, queries([{ ...base, ...overrides }]));
        assert.equal(byTestId(view, "button-top-up"), undefined, JSON.stringify(overrides));
      }
    });

    it(`${page} uses server eligibility rather than display-only local validity dates`, () => {
      const view = renderer.render(page, queries([{ ...base, expiresAt: "2000-01-01T00:00:00Z" }]));
      assert.ok(byTestId(view, "button-top-up"));
      assert.equal(byTestId(view, "button-top-up")?.hasAttribute("disabled"), false);
    });
  }
});

describe("grouped local subscription history", () => {
  it("stacks terminal-only and mixed groups separately from current allocations", () => {
    const subs = [
      base,
      { ...base, id: 11, status: "terminated", metadata: { topUp: true } },
      { ...base, id: 12, status: "cancelled" },
      { ...base, id: 13, status: "expired", planId: "old-only", planName: "Old plan" },
      { ...base, id: 14, status: "terminated", planId: "old-only", planName: "Old plan" },
    ];
    const view = renderer.render("Plans", queries(subs));
    const history = byTestId(view, "subscription-history");
    assert.ok(history);
    assert.equal(history.hasAttribute("open"), false);
    for (const [planId, ids] of [[plan.id, [11, 12]], ["old-only", [13, 14]]] as const) {
      const group = byTestId(history, `history-plan-stack-${planId}`);
      assert.ok(group);
      assert.equal(group.tagName, "details");
      assert.equal(group.hasAttribute("open"), false);
      assert.match(text(group), /2 past allocations/);
      for (const id of ids) assert.ok(byTestId(group, `history-subscription-${id}`));
    }
    assert.match(text(byTestId(view, "history-subscription-11")!), /subscriber.plans.topUpBadge/);
    assert.equal(byTestId(view, "plan-stack-old-only"), undefined, "History must never become an active stack");
    assert.equal(byTestId(byTestId(view, `plan-stack-${plan.id}`)!, "history-subscription-11"), undefined);
    assert.ok(byTestId(view, "button-top-up"), "Old allocations must not hide an eligible active base");
  });

  it("keeps a terminal-only account compact without purchase or lifecycle actions", () => {
    const view = renderer.render("Plans", queries([
      { ...base, status: "terminated" },
      { ...base, id: 11, status: "expired" },
    ]));
    assert.ok(byTestId(view, `history-plan-stack-${plan.id}`));
    assert.equal(byTestId(view, `plan-stack-${plan.id}`), undefined);
    assert.equal(byTestId(view, "button-top-up"), undefined);
    assert.equal(byTestId(view, `button-cancel-${base.id}`), undefined);
  });
});
it('Home and Plans show the ten-year term for the new PAYG purchase only', () => {
  const planId='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8';
  const paid={...base,planId,generalDataAmount:10,metadata:{validitySeconds:315360000},autoRenew:false};
  for(const page of ['Home','Plans'] as const){
    const key=page==='Home'?'text-active-sub-validity':'payg-validity';
    const view=renderer.render(page,queries([paid]));
    assert.match(text(byTestId(view,key)!),/subscriber.plans.paygValidity/);
    if(page==='Home') assert.equal(byTestId(view,'text-next-bill-amount'),undefined);
    const legacy=renderer.render(page,queries([{...paid,metadata:{}}]));
    assert.doesNotMatch(text(byTestId(legacy,key)??byTestId(legacy,'card-current-subs')!),/subscriber.plans.paygValidity/);
  }
});
