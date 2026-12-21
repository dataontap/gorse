import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import AdminAutoReloadLiveTest, {
  autoReloadLiveTestQueryKey,
  type AutoReloadBrand,
  type AutoReloadLiveTestStatus,
} from "../client/src/pages/admin-auto-reload-live-test";

(globalThis as { React?: typeof React }).React = React;

// Render-only fixture: no carrier, customer payment, or application API is invoked.
const state: AutoReloadLiveTestStatus = {
  available: true, state: "active", reason: "Approved test brand only.",
  thresholdRemainingPercent: 10, maxTopUpsPerLine: null,
  paymentMode: "mock", carrierMode: "live", expiresAt: null,
  cohortCount: 4, eligibleCount: 2, completedCount: 0, pendingCount: 1, blockedCount: 1,
  lastCallbackAt: null, lastEvaluationAt: null, canEvaluate: true, canCancel: true,
  globalAutomaticPurchasesEnabled: false,
  items: [{
    reference: "opaque-test-item", state: "pending_reconciliation", reason: "Carrier outcome unknown.",
    amount: "2.00", currency: "USD", orderId: "test-order-42",
  }, {
    reference: "excluded-test-item", state: "excluded", reason: "Opted out.",
    amount: null, currency: null, orderId: null,
  }],
};

const brand: AutoReloadBrand = {
  id: "production:brand/one", name: "Fieldwork Mobile", enabled: true, version: 3,
  environment: "production",
  carrierBrandId: "11111111-1111-4111-8111-111111111111",
  triggerId: "22222222-2222-4222-8222-222222222222",
  usageTriggerId: "33333333-3333-4333-8333-333333333333",
  thresholdPercent: 10, reloadGB: 1, readinessReason: null,
};

function render(next = state, options: {
  role?: string; viewAsRole?: string; actorId?: string; cachedActorId?: string;
  cachedRole?: string; error?: string; brand?: Partial<AutoReloadBrand>; empty?: boolean;
} = {}) {
  const actorId = options.actorId ?? "owner-one";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const role = options.role ?? "owner";
  client.setQueryData(["/api/auth/user"], { id: actorId, role, viewAsRole: options.viewAsRole });
  const accountKey = autoReloadLiveTestQueryKey(options.cachedActorId ?? actorId,
    options.cachedRole ?? options.viewAsRole ?? role);
  const currentBrand = { ...brand, ...options.brand };
  client.setQueryData([...accountKey, "list"], { brands: options.empty ? [] : [
    currentBrand, { ...brand, id: "production:native", name: "Unbranded individual lines" },
  ] });
  const key = [...accountKey, "detail", currentBrand.id];
  client.setQueryData(key, { brand: currentBrand, status: next });
  if (options.error) {
    client.getQueryCache().find({ queryKey: key })!.setState({ status: "error", error: new Error(options.error) });
  }
  const page = React.createElement(AdminAutoReloadLiveTest);
  try {
    return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
      React.createElement(Router, { ssrPath: "/admin/auto-reload-live-test" },
        page)));
  } finally { client.clear(); }
}

function button(html: string, testId: string) {
  const match = html.match(new RegExp(`<button\\b[^>]*data-testid="${testId}"[^>]*>`));
  assert.ok(match, `Expected button ${testId}`);
  return match[0];
}

describe("multi-brand automatic top-up rendered UI", () => {
  it("describes default-on policies without claiming runtime readiness or delivery", () => {
    const html = render();
    assert.match(html, /Automatic top-ups — brand policies/);
    assert.match(html, /Brand policies default to ON/);
    assert.match(html, /not proof that automation is runtime-ready/);
    assert.match(html, /real carrier 1 GB plan/);
    assert.match(html, /can incur carrier costs/);
    assert.match(html, /Customer payment is mocked/);
    assert.match(html, /10% remaining-data threshold/);
    assert.match(html, /no per-line top-up cap/);
    assert.match(html, /Eligible Global PAYG lines/);
    assert.match(html, /opt-outs and exclusions are respected/);
    assert.match(html, /does not bypass the threshold/);
    assert.match(html, /legitimate repeat depletion cycles/);
    assert.match(html, /Until disabled/);
    assert.match(html, /Fieldwork Mobile/);
    assert.match(html, /Unbranded individual lines/);
    assert.doesNotMatch(button(html, "button-evaluate-live-test"), /\sdisabled=/);
    assert.doesNotMatch(button(html, "button-toggle-brand-policy"), /\sdisabled=/);
    assert.match(button(html, "button-save-brand-policy"), /\sdisabled=/);
    assert.match(html, /Pause automation/);
    assert.match(html, /value="11111111-1111-4111-8111-111111111111"/);
  });

  it("shows only backend counts and opaque item outcomes, not assumed delivery", () => {
    const html = render();
    assert.match(html, /data-testid="live-test-completedCount">0</);
    assert.match(html, /data-testid="live-test-pendingCount">1</);
    assert.match(html, /data-testid="live-test-blockedCount">1</);
    assert.match(html, /opaque-test-item/);
    assert.match(html, /pending_reconciliation/);
    assert.match(html, /Carrier outcome unknown/);
    assert.match(html, /Opted out/);
    assert.match(html, /2\.00/);
    assert.match(html, /USD/);
    assert.match(html, /test-order-42/);
    assert.match(html, /href="\/admin\/orders"/);
    assert.match(html, /Not reported/);
    assert.match(html, /No callback reported/);
    assert.match(html, /No evaluation reported/);
    assert.match(html, /does not prove carrier delivery/);
    assert.match(html, /cannot undo already submitted purchases/);
  });

  it("separates saved enabled preference from runtime availability and evaluation permission", () => {
    const unavailable = render({ ...state, available: false, reason: "Not configured." });
    assert.match(unavailable, /Runtime unavailable/);
    assert.match(unavailable, /Not configured/);
    assert.match(button(unavailable, "button-evaluate-live-test"), /\sdisabled=/);
    assert.doesNotMatch(button(unavailable, "button-toggle-brand-policy"), /\sdisabled=/);
    assert.match(button(render({ ...state, canEvaluate: false }), "button-evaluate-live-test"), /\sdisabled=/);
    assert.match(button(render(state, { brand: { readinessReason: "Usage trigger binding is missing" } }),
      "button-evaluate-live-test"), /\sdisabled=/);
    const paused = render(state, { brand: { enabled: false } });
    assert.match(paused, /Resume automation/);
    assert.match(button(paused, "button-evaluate-live-test"), /\sdisabled=/);
  });

  it("makes refresh failures explicit and blocks actions against stale status", () => {
    const html = render(state, { error: "Status service unavailable." });
    assert.match(html, /role="alert"/);
    assert.match(html, /Status service unavailable/);
    assert.match(html, /Showing the last received status/);
    assert.match(button(html, "button-evaluate-live-test"), /\sdisabled=/);
    assert.match(button(html, "button-toggle-brand-policy"), /\sdisabled=/);
  });

  it("permits owner/admin/partner and applies effective preview permissions", () => {
    for (const role of ["owner", "admin", "partner"]) {
      const html = render(state, { role });
      assert.match(html, /opaque-test-item/);
      assert.doesNotMatch(button(html, "button-toggle-brand-policy"), /\sdisabled=/);
      const input = html.match(/<input\b[^>]*id="brand-carrierBrandId"[^>]*>/)?.[0];
      assert.ok(input);
      assert.equal(/\sdisabled=/.test(input), role === "partner");
    }
    const preview = render(state, { viewAsRole: "partner" });
    assert.match(preview, /Partners can save the enabled preference only/);
    assert.match(preview.match(/<input\b[^>]*id="brand-triggerId"[^>]*>/)![0], /\sdisabled=/);
    for (const role of ["user", "tester", "agent"]) {
      const html = render(state, { role });
      assert.match(html, /Owner, admin, or partner access is required/);
      assert.doesNotMatch(html, /opaque-test-item|button-evaluate-live-test/);
    }
    assert.doesNotMatch(render(state, { viewAsRole: "tester" }), /opaque-test-item/);
  });

  it("isolates cached brands and status by account, effective role, and organization", () => {
    const html = render(state, { actorId: "owner-two", cachedActorId: "owner-one" });
    assert.doesNotMatch(html, /opaque-test-item|button-evaluate-live-test/);
    assert.doesNotMatch(render(state, { viewAsRole: "partner", cachedRole: "owner" }), /opaque-test-item/);
    assert.notDeepEqual(autoReloadLiveTestQueryKey("a", "partner", "org-a"),
      autoReloadLiveTestQueryKey("a", "partner", "org-b"));
  });

  it("composes an empty organization state", () => {
    const html = render(state, { empty: true });
    assert.match(html, /No accessible brands/);
    assert.match(html, /Reload brands/);
    assert.doesNotMatch(html, /opaque-test-item|button-evaluate-live-test/);
  });

  it("renders a deadline only when the server supplies one", () => {
    assert.match(render({ ...state, expiresAt: "2026-11-01T12:00:00Z" }), /Deadline/);
    const withoutExpiry = { ...state };
    delete withoutExpiry.expiresAt;
    const html = render(withoutExpiry);
    assert.match(html, /Until disabled/);
    assert.doesNotMatch(html, /Deadline/);
  });
});

describe("brand policy interactions with an offline API fixture", () => {
  async function mount(role = "owner") {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/admin/auto-reload-live-test",
    });
    const globals = globalThis as Record<string, unknown>;
    const originals = new Map<string, unknown>();
    const setGlobal = (key: string, value: unknown) => {
      originals.set(key, globals[key]);
      Object.defineProperty(globals, key, { value, writable: true, configurable: true });
    };
    for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement",
      "HTMLButtonElement", "HTMLSelectElement", "Element", "Node", "NodeFilter", "DocumentFragment",
      "MutationObserver", "CustomEvent", "Event", "MouseEvent"]) {
      setGlobal(key, key === "window" ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
    }
    setGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
    setGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
    setGlobal("cancelAnimationFrame", clearTimeout);
    setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const requests: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
    const rows = [{ ...brand }, {
      ...brand, id: "production:native", name: "Unbranded individual lines",
      carrierBrandId: null, triggerId: null, usageTriggerId: null,
      readinessReason: "Carrier brand mapping is missing",
    }];
    let failSave = false;
    setGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      requests.push({ method, path, body });
      if (path === "/api/v1/admin/auto-reload-brands") return Response.json({ brands: rows });
      const row = rows.find(item => path.includes(encodeURIComponent(item.id)));
      assert.ok(row, `Unexpected fixture request: ${path}`);
      if (method === "PATCH") {
        if (failSave) return Response.json({ message: "Settings changed; reload before saving" }, { status: 409 });
        assert.equal(body.version, row.version);
        Object.assign(row, body, { version: row.version + 1 });
        return Response.json({ saved: true });
      }
      return Response.json(path.endsWith("/evaluate") ? state : {
        brand: row, status: { ...state, items: row.id === brand.id ? state.items : [] },
      });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["/api/auth/user"], { id: "fixture-actor", role });
    const key = autoReloadLiveTestQueryKey("fixture-actor", role);
    client.setQueryData([...key, "list"], { brands: rows });
    client.setQueryData([...key, "detail", brand.id], { brand: rows[0], status: state });
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client },
        React.createElement(Router, { hook: () => ["/admin/auto-reload-live-test", () => {}] },
          React.createElement(AdminAutoReloadLiveTest))));
    });
    const settle = async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    };
    return {
      container, requests, rows, settle, dom,
      failSave: () => { failSave = true; },
      click: async (testId: string) => {
        const button = dom.window.document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
        assert.ok(button, `Missing ${testId}`);
        assert.equal(button.disabled, false, `${testId} is disabled`);
        await act(async () => { button.click(); });
        await settle();
      },
      changeBinding: async (key: string, value: string) => {
        const input = container.querySelector<HTMLInputElement>(`#brand-${key}`)!;
        await act(async () => { Simulate.change(input, { target: { value } } as never); });
      },
      cleanup: async () => {
        await act(async () => root.unmount());
        client.clear();
        dom.window.close();
        for (const [key, value] of originals) {
          Object.defineProperty(globals, key, { value, writable: true, configurable: true });
        }
      },
    };
  }

  it("saves all integration fields and pauses/resumes without issuing a purchase", async () => {
    const ui = await mount();
    try {
      await ui.changeBinding("carrierBrandId", "44444444-4444-4444-8444-444444444444");
      await ui.changeBinding("triggerId", "55555555-5555-4555-8555-555555555555");
      await ui.changeBinding("usageTriggerId", "66666666-6666-4666-8666-666666666666");
      await ui.click("button-save-brand-policy");
      const saved = ui.requests.find(request => request.method === "PATCH")!;
      assert.equal(saved.path, "/api/v1/admin/auto-reload-brands/production%3Abrand%2Fone");
      assert.deepEqual(saved.body, {
        version: 3, enabled: true,
        carrierBrandId: "44444444-4444-4444-8444-444444444444",
        triggerId: "55555555-5555-4555-8555-555555555555",
        usageTriggerId: "66666666-6666-4666-8666-666666666666",
      });
      assert.match(ui.container.textContent!, /Version 4/);
      await ui.click("button-toggle-brand-policy");
      assert.equal(ui.rows[0].enabled, false);
      assert.match(ui.container.textContent!, /Resume automation/);
      await ui.click("button-toggle-brand-policy");
      assert.equal(ui.rows[0].enabled, true);
      await ui.click("button-evaluate-live-test");
      // Radix's SSR-loaded portal does not mount in this fixture. Opening the
      // confirmation alone must never issue a carrier evaluation.
      assert.equal(ui.requests.filter(request => request.method === "POST").length, 0);
    } finally { await ui.cleanup(); }
  });

  it("partners submit only the enabled preference and failures require explicit reload", async () => {
    const ui = await mount("partner");
    try {
      const input = ui.container.querySelector<HTMLInputElement>("#brand-carrierBrandId")!;
      assert.equal(input.disabled, true);
      await act(async () => { ui.container.querySelector<HTMLButtonElement>("#brand-auto-reload-enabled")!.click(); });
      await ui.click("button-save-brand-policy");
      assert.deepEqual(ui.requests.find(request => request.method === "PATCH")?.body,
        { version: 3, enabled: false });
      ui.failSave();
      await ui.click("button-toggle-brand-policy");
      assert.match(ui.container.textContent!, /Settings changed; reload before saving/);
      assert.equal(ui.container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-brand-policy"]')!.disabled, true);
      await ui.click("button-refresh-live-test");
      assert.equal(ui.container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-brand-policy"]')!.disabled, false);
    } finally { await ui.cleanup(); }
  });

  it("switching brand clears drafts, status items, and evaluation authorization", async () => {
    const ui = await mount();
    try {
      await ui.changeBinding("triggerId", "77777777-7777-4777-8777-777777777777");
      const select = ui.container.querySelector<HTMLSelectElement>("#auto-reload-brand")!;
      await act(async () => {
        select.value = "production:native";
        Simulate.change(select);
      });
      await ui.settle();
      assert.equal(ui.container.querySelector<HTMLInputElement>("#brand-triggerId")!.value, "");
      assert.doesNotMatch(ui.container.textContent!, /opaque-test-item/);
      assert.match(ui.container.textContent!, /Carrier brand mapping is missing/);
      assert.equal(ui.container.querySelector<HTMLButtonElement>('[data-testid="button-evaluate-live-test"]')!.disabled, true);
      await act(async () => {
        select.value = brand.id;
        Simulate.change(select);
      });
      await ui.settle();
      assert.equal(ui.container.querySelector<HTMLInputElement>("#brand-triggerId")!.value, brand.triggerId);
      assert.equal(ui.requests.filter(request => request.method === "PATCH" || request.method === "POST").length, 0);
    } finally { await ui.cleanup(); }
  });
});