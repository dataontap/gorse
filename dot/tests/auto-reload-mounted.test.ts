import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import type { AutoReloadState } from "@shared/auto-reload";
import { AUTO_RELOAD_LIVE_STATUS_ENDPOINT, autoReloadLiveStatusQueryKey, autoReloadQueryKey, type AutoReloadLiveStatus } from "../client/src/lib/auto-reload";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/me/usage" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  location: dom.window.location, history: dom.window.history,
  addEventListener: dom.window.addEventListener.bind(dom.window),
  removeEventListener: dom.window.removeEventListener.bind(dom.window),
  dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  DocumentFragment: dom.window.DocumentFragment,
  Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { AutoReloadSettings } = await import("../client/src/components/AutoReloadSettings");

const state: AutoReloadState = {
  policy: {
    version: 1, enabled: true, thresholdPercent: 20, reloadGB: 1,
    maxReloads: null, maxSpendMinor: null, resetPeriod: "month", updatedAt: "2026-10-01T00:00:00Z",
  },
  readiness: "awaiting_provider_setup", blockedReason: "Provider contract unverified.", providerContract: "unverified",
  receiver: { authenticationConfigured: false, receiptReady: false, automaticPurchaseReady: false },
  funding: { mode: "mock", status: "ready", label: "Test method", collectsRealMoney: false },
  history: [],
  limits: { periodStart: "2026-10-01T00:00:00Z", reloadsReserved: 0, spendReservedMinor: 0, currency: "USD" },
  lastEligibility: null, nextEligibility: "Awaiting provider setup.",
};
const unavailableLive: AutoReloadLiveStatus = {
  available: false, state: "unavailable", reason: null, thresholdRemainingPercent: 10,
  maxTopUpsPerLine: null, paymentMode: "mock", carrierMode: "live", expiresAt: null,
  cohortCount: 0, eligibleCount: 0, completedCount: 0, pendingCount: 0, blockedCount: 0,
  lastCallbackAt: null, lastEvaluationAt: null, canEvaluate: false, canCancel: false,
  globalAutomaticPurchasesEnabled: false, items: [],
};
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; dom.window.close(); });

async function flush() {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function mount(handler: (init?: RequestInit) => Promise<Response>, cached = true, live = unavailableLive) {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init });
    if (String(input) === AUTO_RELOAD_LIVE_STATUS_ENDPOINT) return Response.json(live);
    return handler(init);
  }) as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity, refetchOnWindowFocus: false } },
  });
  client.setQueryData(["/api/auth/user"], { id: "my-account" });
  client.setQueryData(autoReloadLiveStatusQueryKey("my-account"), live);
  if (cached) client.setQueryData(autoReloadQueryKey("my-account"), state);
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(QueryClientProvider, { client }, React.createElement(AutoReloadSettings))); });
  await act(flush);
  const button = (testId: string) => {
    const element = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    assert.ok(element, `Missing ${testId}`);
    return element;
  };
  const click = async (testId: string) => {
    await act(async () => { button(testId).click(); });
    await act(flush);
  };
  return {
    client, container, calls, button, click,
    async input(testId: string, value: string) {
      const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
      assert.ok(input);
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    async dispose() {
      await act(async () => { root.unmount(); });
      client.clear();
      globalThis.fetch = originalFetch;
    },
  };
}

describe("mounted auto-reload preferences", { concurrency: false }, () => {
  it("loads the canonical current-account endpoint and saves explicit opt-out with version and nullable caps", async () => {
    const updated = { ...state, policy: { ...state.policy, version: 2, enabled: false }, readiness: "disabled" };
    const view = await mount(async (init) => Response.json(init?.method === "PATCH" ? updated : state), false);
    try {
      assert.deepEqual(view.calls.map(({ url }) => url), ["/api/v1/me/auto-reload"]);
      assert.equal(view.button("button-save-auto-reload").disabled, true);
      await view.click("switch-auto-reload-enabled");
      await view.click("button-save-auto-reload");
      assert.equal(view.calls.length, 2);
      assert.deepEqual(JSON.parse(view.calls[1].init!.body as string), {
        version: 1, enabled: false, thresholdPercent: 20, maxReloads: null, maxSpendMinor: null, resetPeriod: "month",
      });
      assert.ok(view.calls.every(({ init }) => init?.credentials === "include"));
      assert.match(view.container.textContent ?? "", /New automatic requests are off/);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]')?.getAttribute("aria-checked"), "false");
      assert.ok(view.container.querySelector('[data-testid="link-auto-reload-manual"]'));
    } finally { await view.dispose(); }
  });

  it("submits optional count/spending caps and blocks invalid limits before network activity", async () => {
    const view = await mount(async () => Response.json({ ...state, policy: { ...state.policy, version: 2, maxReloads: 3, maxSpendMinor: 2500 } }));
    try {
      await view.input("input-auto-reload-count", "3");
      await view.input("input-auto-reload-spend", "2500");
      await view.click("button-save-auto-reload");
      assert.equal(view.calls.length, 1);
      assert.equal(JSON.parse(view.calls[0].init!.body as string).maxReloads, 3);
      assert.equal(JSON.parse(view.calls[0].init!.body as string).maxSpendMinor, 2500);
      await view.input("input-auto-reload-count", "1.5");
      await act(async () => {
        view.container.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      assert.equal(view.calls.length, 1);
      assert.match(view.container.textContent ?? "", /Reload count limit must be a positive whole number/);
    } finally { await view.dispose(); }
  });

  it("requires an explicit refetch after a version conflict without overwriting newer settings", async () => {
    const newer = { ...state, policy: { ...state.policy, version: 2, thresholdPercent: 30 } };
    const view = await mount(async (init) => init?.method === "PATCH"
      ? Response.json({ message: "Policy version conflict." }, { status: 409 })
      : Response.json(newer));
    try {
      await view.click("switch-auto-reload-enabled");
      await view.click("button-save-auto-reload");
      assert.equal(view.calls.length, 1);
      assert.match(view.container.textContent ?? "", /Your settings changed in another session/);
      assert.equal(view.button("button-save-auto-reload").disabled, true);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]')?.getAttribute("aria-checked"), "false");
      await view.click("button-auto-reload-refetch");
      assert.equal(view.calls.filter(({ url }) => url === "/api/v1/me/auto-reload").length, 2);
      assert.equal(view.calls.filter(({ url }) => url === AUTO_RELOAD_LIVE_STATUS_ENDPOINT).length, 1);
      assert.match(view.container.textContent ?? "", /30% remaining/);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]')?.getAttribute("aria-checked"), "true");
      assert.equal(view.container.querySelector('[data-testid="auto-reload-save-error"]'), null);
      assert.equal(view.button("button-save-auto-reload").disabled, true);
    } finally { await view.dispose(); }
  });

  it("does not overwrite a dirty draft when a newer background policy arrives", async () => {
    const view = await mount(async () => Response.json(state));
    try {
      await view.click("switch-auto-reload-enabled");
      await act(async () => {
        view.client.setQueryData(autoReloadQueryKey("my-account"), { ...state, policy: { ...state.policy, version: 4, thresholdPercent: 10 } });
      });
      await act(flush);
      assert.match(view.container.textContent ?? "", /Your settings changed in another session/);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]')?.getAttribute("aria-checked"), "false");
      assert.equal(view.button("button-save-auto-reload").disabled, true);
      assert.equal(view.calls.length, 0);
    } finally { await view.dispose(); }
  });

  it("hides cached account settings on refresh authorization failure", async () => {
    const view = await mount(async () => Response.json({ message: "Session expired." }, { status: 401 }));
    try {
      await view.click("button-refresh-auto-reload");
      assert.match(view.container.textContent ?? "", /Sign in to manage/);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]'), null);
      assert.equal(view.container.querySelector('[data-testid="auto-reload-funding"]'), null);
    } finally { await view.dispose(); }
  });

  it("saves live opt-out without overwriting the hidden normal-policy threshold or quotas", async () => {
    const normal: AutoReloadState = {
      ...state, policy: { ...state.policy, thresholdPercent: 30, maxReloads: 3, maxSpendMinor: 2500 },
    };
    const updated: AutoReloadState = {
      ...normal, readiness: "disabled", policy: { ...normal.policy, version: 2, enabled: false },
    };
    const live: AutoReloadLiveStatus = {
      ...unavailableLive, available: true, state: "active", cohortCount: 1, pendingCount: 1,
      items: [{
        reference: "own-live-item", state: "pending_reconciliation", reason: "Outcome unconfirmed.",
        amount: "2.00", currency: "USD", orderId: "own-order",
      }],
    };
    const view = await mount(async (init) => Response.json(init?.method === "PATCH" ? updated : normal), false, live);
    try {
      assert.equal(view.container.querySelector('[data-testid="select-auto-reload-threshold"]'), null);
      assert.equal(view.container.querySelector('[data-testid="input-auto-reload-count"]'), null);
      await view.click("switch-auto-reload-enabled");
      await view.click("button-save-auto-reload");
      const patch = view.calls.find(({ init }) => init?.method === "PATCH");
      assert.ok(patch);
      assert.deepEqual(JSON.parse(patch.init!.body as string), {
        version: 1, enabled: false, thresholdPercent: 30, maxReloads: 3, maxSpendMinor: 2500, resetPeriod: "month",
      });
      assert.match(view.container.textContent ?? "", /disabled by your saved opt-out/);
      assert.equal(view.container.querySelector('[data-testid="switch-auto-reload-enabled"]')?.getAttribute("aria-checked"), "false");
      assert.ok(view.calls.some(({ url }) => url === AUTO_RELOAD_LIVE_STATUS_ENDPOINT));
      assert.ok(view.calls.every(({ url }) => !url.includes("?")));
    } finally { await view.dispose(); }
  });
});