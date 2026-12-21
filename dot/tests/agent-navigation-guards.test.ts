import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/agent" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  location: dom.window.location, history: dom.window.history,
  sessionStorage: dom.window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const React = await import("react");
(globalThis as any).React = React;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { Router } = await import("wouter");
const { memoryLocation } = await import("wouter/memory-location");
const { AgentRoute } = await import("../client/src/components/AgentRoute");
const { SubscriberRoute } = await import("../client/src/components/SubscriberRoute");
const { AdminRoute } = await import("../client/src/components/AdminRoute");

after(() => dom.window.close());

async function renderGuard(
  Guard: typeof AgentRoute,
  role: string,
  path: string,
  preview?: { realRole: string; viewAsRole: string },
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["/api/auth/user"], { id: "navigation-fixture", role, ...preview });
  const { hook, history } = memoryLocation({ path, record: true });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client },
        React.createElement(Router, { hook },
          React.createElement(Guard, null, React.createElement("div", null, "protected-content")))));
    });
    return { content: container.textContent, history: [...history] };
  } finally {
    await act(async () => root.unmount());
    container.remove();
    client.clear();
  }
}

describe("Agent workspace navigation guards", () => {
  it("permits direct workspace and account round trips for genuine staff", async () => {
    for (const role of ["agent", "admin", "owner"]) {
      for (const path of ["/agent", "/agent/my-tickets", "/agent/tickets/1"]) {
        const result = await renderGuard(AgentRoute, role, path);
        assert.equal(result.content, "protected-content");
        assert.deepEqual(result.history, [path]);
      }
      assert.equal((await renderGuard(SubscriberRoute, role, "/me")).content, "protected-content");
    }
  });

  it("allows Agent preview in both portals but redirects straight out of admin pages", async () => {
    for (const realRole of ["owner", "admin"]) {
      const preview = { realRole, viewAsRole: "agent" };
      assert.equal((await renderGuard(SubscriberRoute, "agent", "/me", preview)).content, "protected-content");
      assert.equal((await renderGuard(AgentRoute, "agent", "/agent", preview)).content, "protected-content");
      const blocked = await renderGuard(AdminRoute, "agent", "/admin/role-management", preview);
      assert.equal(blocked.content, "");
      assert.deepEqual(blocked.history, ["/admin/role-management", "/me"]);
    }
  });

  it("never grants real-role workspace privileges to lower-role previews", async () => {
    for (const realRole of ["owner", "admin"]) {
      for (const role of ["user", "tester", "partner", "curp"]) {
        const result = await renderGuard(AgentRoute, role, "/agent", { realRole, viewAsRole: role });
        assert.equal(result.content, "");
        assert.equal(result.history.at(-1), role === "user" || role === "tester" ? "/me" : "/");
      }
    }
  });

  it("keeps unauthorized genuine roles and CURP account restrictions unchanged", async () => {
    for (const role of ["user", "tester", "partner", "curp"]) {
      assert.equal((await renderGuard(AgentRoute, role, "/agent")).content, "");
    }
    assert.equal((await renderGuard(SubscriberRoute, "curp", "/me")).content, "");
    assert.equal((await renderGuard(SubscriberRoute, "partner", "/me")).content, "protected-content");
  });
});
