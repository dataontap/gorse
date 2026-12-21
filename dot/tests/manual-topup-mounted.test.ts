import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/me" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  DocumentFragment: dom.window.DocumentFragment,
  CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent,
  MutationObserver: dom.window.MutationObserver, NodeFilter: dom.window.NodeFilter,
  HTMLInputElement: dom.window.HTMLInputElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(callback, 0),
  cancelAnimationFrame: clearTimeout,
});
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ManualTopUp } = await import("../client/src/components/ManualTopUp");
const { LanguageProvider } = await import("../client/src/components/LanguageProvider");
const { useToast } = await import("../client/src/hooks/use-toast");
const { getQueryFn } = await import("../client/src/lib/queryClient");
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; dom.window.close(); });

const base = {
  id: 1, planId: "global-payg", status: "active", metadata: {},
  expiresAt: new Date("2099-01-01T00:00:00Z"), serviceType: "wireless",
};
const invalidationKeys = [
  ["/api/v1/me/subscriptions"],
  ["/api/v1/me/line/plan-status"],
  ["/api/v1/me/plan-balances"],
  ["/api/v1/me/auto-reload", "my-account"],
];
const topUpOptions = {
  eligible: true, reason: null,
  plan: { id: base.planId, name: "Global PAYG", price: "2.00", currency: "USD" },
};
function ToastProbe() {
  const { toasts } = useToast();
  return React.createElement("output", { "data-testid": "toast" },
    toasts.map((toast) => React.createElement("span", { key: toast.id }, toast.title, " ", toast.description)));
}
async function flush() {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
async function mount(handler: () => Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const availabilityReads: string[] = [];
  globalThis.fetch = (async (input, init) => {
    if (String(input) === "/api/v1/me/subscriptions/topup-options") {
      availabilityReads.push(String(input));
      return Response.json(topUpOptions);
    }
    calls.push({ url: String(input), init });
    assert.equal(String(input), "/api/v1/me/subscriptions/topup");
    assert.equal(init?.method, "POST");
    return handler();
  }) as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity, queryFn: getQueryFn({ on401: "throw" }) } },
  });
  client.setQueryData(["/api/v1/catalog/plans"], []);
  client.setQueryData(["/api/v1/me/subscriptions/topup-options"], topUpOptions);
  for (const key of invalidationKeys) client.setQueryData(key, { seeded: true });
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(QueryClientProvider, { client },
      React.createElement(LanguageProvider, null,
        React.createElement(ManualTopUp, { subscriptions: [base], hasLine: true }),
        React.createElement(ToastProbe))));
  });
  const button = (id: string) => {
    const element = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    assert.ok(element, `Missing ${id}`);
    return element;
  };
  return {
    client, calls, availabilityReads, button,
    async click(id: string) {
      await act(async () => { button(id).click(); });
      await act(flush);
    },
    async dispose() {
      await act(async () => { root.unmount(); });
      client.clear();
      globalThis.fetch = originalFetch;
    },
  };
}

describe("mounted manual top-up confirmation", { concurrency: false }, () => {
  it("opens priced mock confirmation and cancels without any purchase", async () => {
    const view = await mount(async () => { throw new Error("Cancel must not purchase"); });
    try {
      await view.click("button-top-up");
      assert.match(document.querySelector('[data-testid="dialog-top-up"]')!.textContent!, /\$2\.00/);
      assert.match(document.querySelector('[data-testid="dialog-top-up"]')!.textContent!, /no money is collected/);
      assert.match(document.querySelector('[data-testid="dialog-top-up"]')!.textContent!, /Carrier delivery is confirmed separately/);
      await view.click("button-top-up-cancel");
      assert.equal(document.querySelector('[data-testid="dialog-top-up"]'), null);
      assert.equal(view.calls.length, 0);
    } finally { await view.dispose(); }
  });

  it("submits exactly once across same-frame and pending clicks, then refreshes caches and owned options", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const view = await mount(() => pending);
    try {
      await view.click("button-top-up");
      await act(async () => {
        view.button("button-top-up-confirm").click();
        view.button("button-top-up-confirm").click();
      });
      await act(flush);
      assert.equal(view.calls.length, 1);
      assert.equal(view.calls[0].init?.credentials, "include");
      assert.equal(view.button("button-top-up-confirm").disabled, true);
      assert.equal(view.button("button-top-up-cancel").disabled, true);
      await view.click("button-top-up-confirm");
      assert.equal(view.calls.length, 1);
      await act(async () => { finish(Response.json({ oxioPlan: { outcome: "attached" } })); });
      await act(flush);
      assert.equal(document.querySelector('[data-testid="dialog-top-up"]'), null);
      assert.match(document.querySelector('[data-testid="toast"]')!.textContent!, /Carrier attachment confirmed/);
      assert.match(document.querySelector('[data-testid="toast"]')!.textContent!, /no money was collected/);
      for (const key of invalidationKeys) assert.equal(view.client.getQueryState(key)?.isInvalidated, true);
      assert.equal(view.availabilityReads.length, 1);
    } finally { await view.dispose(); }
  });

  it("allows successive newly confirmed manual purchases immediately after success", async () => {
    let purchase = 0;
    const view = await mount(async () => Response.json({
      subscriptionId: ++purchase, orderId: purchase, oxioPlan: { outcome: "attached" },
    }));
    try {
      for (let expected = 1; expected <= 3; expected++) {
        assert.equal(view.button("button-top-up").disabled, false);
        await view.click("button-top-up");
        assert.equal(view.calls.length, expected - 1, "Opening a new confirmation does not purchase");
        await view.click("button-top-up-confirm");
        assert.equal(view.calls.length, expected);
        assert.equal(document.querySelector('[data-testid="dialog-top-up"]'), null);
        assert.equal(view.button("button-top-up").disabled, false);
      }
      assert.equal(purchase, 3);
    } finally { await view.dispose(); }
  });

  it("does not call unconfirmed carrier delivery added data", async () => {
    const view = await mount(async () => Response.json({ oxioPlan: { outcome: "skipped" } }));
    try {
      await view.click("button-top-up");
      await view.click("button-top-up-confirm");
      const toast = document.querySelector('[data-testid="toast"]')!.textContent!;
      assert.match(toast, /Mock top-up recorded/);
      assert.match(toast, /Carrier delivery is not confirmed/);
      assert.doesNotMatch(toast, /Data top-up added/);
    } finally { await view.dispose(); }
  });

  it("shows the explicit server failure and retains confirmation for a deliberate retry", async () => {
    const view = await mount(async () => Response.json({ message: "Carrier outcome remains uncertain." }, { status: 409 }));
    try {
      await view.click("button-top-up");
      await view.click("button-top-up-confirm");
      assert.equal(view.calls.length, 1);
      assert.match(document.querySelector('[data-testid="toast"]')!.textContent!, /Carrier outcome remains uncertain/);
      assert.ok(document.querySelector('[data-testid="dialog-top-up"]'));
      assert.equal(view.button("button-top-up-confirm").disabled, false);
    } finally { await view.dispose(); }
  });

  it("lets a user buy and queue multiple allotments after explicit confirmation", async () => {
    let purchase = 0;
    const view = await mount(async () => Response.json({
      subscriptionId: ++purchase, orderId: purchase, oxioPlan: { outcome: "attached" },
    }));
    try {
      await view.click("button-top-up");
      await view.click("button-top-up-qty-3");
      assert.equal(document.querySelector('[data-testid="top-up-total-price"]')?.textContent, "$6.00");
      assert.equal(view.calls.length, 0, "Selecting a quantity must not submit before confirm");
      await view.click("button-top-up-confirm");
      assert.equal(view.calls.length, 3);
      assert.equal(purchase, 3);
      assert.equal(document.querySelector('[data-testid="dialog-top-up"]'), null);
      assert.match(document.querySelector('[data-testid="toast"]')!.textContent!, /3 data top-ups queued on your line \(\+3 GB\)/);
    } finally { await view.dispose(); }
  });

  it("stops immediately on partial multi-allotment failure and reports completed count", async () => {
    let calls = 0;
    const view = await mount(async () => {
      calls += 1;
      if (calls === 1) return Response.json({ subscriptionId: 1, orderId: 1, oxioPlan: { outcome: "attached" } });
      return Response.json({ message: "Carrier temporarily unavailable." }, { status: 503 });
    });
    try {
      await view.click("button-top-up");
      await view.click("button-top-up-qty-3");
      await view.click("button-top-up-confirm");
      assert.equal(view.calls.length, 2, "Must stop after the failed second request");
      assert.ok(document.querySelector('[data-testid="dialog-top-up"]'));
      assert.match(document.querySelector('[data-testid="toast"]')!.textContent!, /Completed 1 of 3 allotments before stopping/);
    } finally { await view.dispose(); }
  });
});