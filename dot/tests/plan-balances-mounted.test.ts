import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { planBalanceQueryKey, type PlanBalancesResponse } from "../client/src/lib/plan-balances";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/me" });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { StaffPlanBalances, SubscriberPlanBalances } = await import("../client/src/components/plan-balances");

const balances: PlanBalancesResponse = {
  unit: "KB",
  lines: [{
    lineKey: "owned-line", status: "fresh", updatedAt: new Date().toISOString(), error: null,
    plans: [{
      userPlanId: "unique-plan-instance", planId: "plan-template", displayName: "Plan", status: "USERPLAN_ACTIVE",
      dataBalances: [{ labelId: null, initialKB: 1048576, remainingKB: 1048576, unlimited: false }],
    }],
  }],
};
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; dom.window.close(); });

async function flush() {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function mount(options: {
  staff?: boolean;
  twoCards?: boolean;
  cached?: boolean;
  cpniExpiresAt?: string;
  handler: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    return options.handler(url, init);
  }) as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, gcTime: Infinity } },
  });
  client.setQueryData(["/api/auth/user"], { id: "actor-one", role: options.staff ? "admin" : "subscriber" });
  if (options.cached) {
    client.setQueryData(planBalanceQueryKey("actor-one", options.staff ? "admin:admin" : "subscriber:subscriber", options.staff ? "customer-one" : undefined), balances);
  }
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  const content = options.staff
    ? React.createElement(StaffPlanBalances, { userId: "customer-one", cpniExpiresAt: options.cpniExpiresAt })
    : React.createElement(React.Fragment, null, React.createElement(SubscriberPlanBalances), options.twoCards ? React.createElement(SubscriberPlanBalances) : null);
  await act(async () => { root.render(React.createElement(QueryClientProvider, { client }, content)); });
  await act(flush);
  return {
    calls, container, client,
    async dispose() {
      await act(async () => { root.unmount(); });
      client.clear();
      globalThis.fetch = originalFetch;
    },
  };
}

describe("mounted plan balance refresh and consent", { concurrency: false }, () => {
  it("shares one initial request and one refresh for two surfaces without calling the usage endpoint", async () => {
    let finishRefresh!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    const view = await mount({
      twoCards: true,
      handler: async (url) => url.includes("?refresh=1") ? pending : Response.json(balances),
    });
    try {
      assert.deepEqual(view.calls.map(({ url }) => url), ["/api/v1/me/plan-balances"]);
      assert.equal(view.container.querySelectorAll('[data-testid="plan-balance-lines"]').length, 2);
      await act(async () => {
        const buttons = view.container.querySelectorAll<HTMLButtonElement>('[data-testid="button-refresh-plan-balances"]');
        buttons.forEach((button) => button.click());
      });
      await act(flush);
      assert.deepEqual(view.calls.map(({ url }) => url), ["/api/v1/me/plan-balances", "/api/v1/me/plan-balances?refresh=1"]);
      await act(async () => { finishRefresh(Response.json(balances)); });
      await act(flush);
      assert.equal(view.container.querySelectorAll('[data-testid="plan-balance-lines"]').length, 2);
      assert.ok(view.calls.every(({ init }) => init?.credentials === "include"));
    } finally {
      await view.dispose();
    }
  });

  it("does not request or show staff balances until an audited acknowledgement succeeds", async () => {
    const view = await mount({
      staff: true,
      handler: async (url) => url.endsWith("/cpni-ack")
        ? Response.json({ ok: true, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() })
        : Response.json(balances),
    });
    try {
      assert.equal(view.calls.length, 0);
      assert.doesNotMatch(view.container.textContent ?? "", /unique-plan-instance/);
      const reason = view.container.querySelector<HTMLTextAreaElement>('[data-testid="input-balance-cpni-reason"]');
      assert.ok(reason);
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
        setter.call(reason, "Customer support ticket: check plan balance");
        reason.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      const acknowledge = view.container.querySelector<HTMLButtonElement>('[data-testid="button-balance-cpni-ack"]');
      assert.ok(acknowledge);
      assert.equal(acknowledge.disabled, false);
      await act(async () => { acknowledge.click(); });
      await act(flush);
      assert.equal(view.calls[0].url, "/api/agent-crm/users/customer-one/cpni-ack");
      assert.equal(view.calls[0].init?.method, "POST");
      assert.deepEqual(JSON.parse(view.calls[0].init?.body as string), { reason: "Customer support ticket: check plan balance" });
      assert.equal(view.calls[1].url, "/api/user360/users/customer-one/plan-balances");
      assert.equal(view.calls.length, 2);
      assert.match(view.container.textContent ?? "", /unique-plan-instance/);
      assert.match(view.container.textContent ?? "", /1 GB remaining/);
    } finally {
      await view.dispose();
    }
  });

  it("automatically hides an existing staff balance at CPNI expiry without a refresh", async () => {
    const expiresAt = Date.now() + 300;
    const view = await mount({
      staff: true, cached: true, cpniExpiresAt: new Date(expiresAt).toISOString(),
      handler: async () => Response.json(balances),
    });
    try {
      assert.match(view.container.textContent ?? "", /unique-plan-instance/);
      await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, expiresAt - Date.now()) + 30)); });
      assert.match(view.container.textContent ?? "", /CPNI acknowledgement required/);
      assert.doesNotMatch(view.container.textContent ?? "", /unique-plan-instance/);
      assert.equal(view.calls.length, 0);
    } finally {
      await view.dispose();
    }
  });

  it("drops visible prior balances when refresh returns an authorization failure", async () => {
    const view = await mount({
      cached: true,
      handler: async () => Response.json({ message: "Sign in again" }, { status: 401 }),
    });
    try {
      assert.match(view.container.textContent ?? "", /unique-plan-instance/);
      const button = view.container.querySelector<HTMLButtonElement>('[data-testid="button-refresh-plan-balances"]');
      assert.ok(button);
      await act(async () => { button.click(); });
      await act(flush);
      assert.match(view.container.textContent ?? "", /Sign in again/);
      assert.doesNotMatch(view.container.textContent ?? "", /unique-plan-instance|Showing last known/);
      assert.equal(view.calls.length, 1);
    } finally {
      await view.dispose();
    }
  });
});