import { after, it } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const dom = new JSDOM('<div id="root"></div>', { url: "https://example.org/admin", pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
// Exercise the real provider, gate, auth fetch and bridge. Stub only external
// identity, navigation, notifications and unrelated workspace/dialog trees.
const bundle = await build({
  stdin: {
    contents: `export {AuthBridge} from '@/components/AuthBridge';
    export {BrandWorkspaceGate} from '@/components/BrandWorkspaceGate';
    export {LanguageProvider} from '@/components/LanguageProvider';
    export {getQueryFn} from '@/lib/queryClient';`,
    resolveDir: process.cwd(),
  },
  write: false,
  platform: "node",
  packages: "external",
  format: "esm",
  bundle: true,
  jsx: "automatic",
  alias: { "@": process.cwd() + "/client/src" },
  plugins: [
    {
      name: "fixtures",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(?:@clerk\/react|wouter|@\/(?:pages\/brand-workspace|components\/(?:RequestAccessDialog|BrandWorkspaceSwitcher|LogoutConfirmDialog)|hooks\/(?:use-app-sign-out|use-brand-workspace|use-toast)))$/,
          },
          (args) => ({ path: args.path, namespace: "fixtures" }),
        );
        b.onLoad({ filter: /.*/, namespace: "fixtures" }, () => ({
          contents: `
      export const useAuth=()=>({isLoaded:true,isSignedIn:true,userId:window.subject});
      export const useLocation=()=>[window.location.pathname,()=>{}], useClerk=()=>({});
      export const useLogoutConfirm=()=>({}), useAppSignOut=()=>()=>{}, toast=()=>{};
      export const RequestAccessDialog=()=> 'Request access', ReturnToOwner=()=>null;
      export const WORKSPACE_EVENT='workspace', isWorkspaceTransitioning=()=>false,
        useWorkspaceTabSync=()=>{}, WorkspaceLoading=()=>null; export default ()=>null;`,
        }));
      },
    },
  ],
});
const file = new URL(`./.recovery-${randomUUID()}.mjs`, import.meta.url);
await writeFile(file, bundle.outputFiles[0].text);
const { AuthBridge, BrandWorkspaceGate, LanguageProvider, getQueryFn } = await import(file.href).finally(() =>
  unlink(file),
);
const original = globalThis.fetch;
after(() => {
  globalThis.fetch = original;
  window.close();
});
const key = ["/api/auth/user"];
const ok = () => Response.json({ id: "local", role: "admin", oxioEndUserId: null, oxioSyncStatus: "failed" });
const revoked = () => Response.json({ code: "identity_revoked", message: "Revoked" }, { status: 403 });
const empty = () => new Response(null, { status: 204 });
const down = () => new Response("Starting", { status: 503 });
const find = (test: string) => document.querySelector(`[data-testid="${test}"]`) as HTMLElement | null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function flush() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await wait(6);
    });
}
async function mount(t: any, handler: (url: string) => Response | Promise<Response>, path = "/admin") {
  window.history.replaceState({}, "", path);
  window.subject = "A";
  window.sessionStorage.clear();
  globalThis.fetch = async (url) => handler(String(url));
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity, queryFn: getQueryFn({ on401: "throw" }) },
    },
  });
  const root = createRoot(document.querySelector("#root")!);
  const render = async () => {
    await act(async () =>
      root.render(
        h(
          QueryClientProvider,
          { client },
          h(
            LanguageProvider,
            null,
            h(
              AuthBridge,
              null,
              path !== "/admin" ? "Public site" : h(BrandWorkspaceGate, null, "Private dashboard"),
            ),
          ),
        ),
      ),
    );
    await flush();
  };
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
  });
  await render();
  return {
    render,
    poll: async () => {
      await act(async () => {
        await client.refetchQueries({ queryKey: key });
      });
      await flush();
    },
  };
}

it("hides private content after failed poll, reconnects without carrier data and refuses revocation", async (t) => {
  const interval = globalThis.setInterval;
  let poll!: () => void;
  t.mock.method(globalThis, "setInterval", (fn: () => void, ms: number) => {
    if (ms === 15000) poll = fn;
    return interval(fn, ms);
  });
  let response = ok;
  const view = await mount(t, () => response());
  assert.match(document.body.textContent!, /Private dashboard/);
  response = () => {
    throw new TypeError("Failed to fetch");
  };
  await act(async () => {
    poll();
  });
  await flush();
  assert.ok(find("auth-recovery"));
  assert.doesNotMatch(document.body.textContent!, /Private|Request access|Failed to fetch/);
  response = ok;
  window.dispatchEvent(new window.Event("online"));
  await flush();
  assert.match(document.body.textContent!, /Private dashboard/);
  assert.equal(window.location.pathname, "/admin");
  response = revoked;
  await view.poll();
  assert.ok(find("auth-access-denied"));
  assert.match(document.body.textContent!, /Revoked/);
  assert.equal(find("button-auth-retry"), null);
});
it("recovers from startup errors by manual refresh", async (t) => {
  let response = down;
  await mount(t, () => response());
  assert.ok(find("auth-recovery"));
  response = ok;
  await act(async () => find("button-auth-retry")!.click());
  await flush();
  assert.match(document.body.textContent!, /Private dashboard/);
});
it("automatically retries a missed initial check", async (t) => {
  let tries = 0;
  await mount(t, () => (++tries === 1 ? down() : ok()));
  await act(async () => {
    await wait(1300);
  });
  await flush();
  assert.match(document.body.textContent!, /Private dashboard/);
});
it("keeps the public website available", async (t) => {
  await mount(t, down, "/website");
  assert.equal(document.body.textContent, "Public site");
});
it("links on expected 204 once and reads the confirmed user", async (t) => {
  let posts = 0;
  await mount(t, (url) => {
    if (url === key[0]) return posts ? ok() : empty();
    posts++;
    return Response.json({ id: "local", role: "admin", linked: true });
  });
  assert.equal(posts, 1);
  assert.match(document.body.textContent!, /Private dashboard/);
});
it("does not replay an ambiguous invitation on focus or recovery", async (t) => {
  let posts = 0,
    accepted = false;
  await mount(t, (url) => {
    if (url === key[0]) {
      window.sessionStorage.setItem("pendingInviteToken", "test");
      return accepted ? ok() : empty();
    }
    posts++;
    return down();
  });
  assert.ok(find("auth-recovery"));
  window.dispatchEvent(new window.Event("focus"));
  await flush();
  assert.equal(posts, 1);
  accepted = true;
  window.dispatchEvent(new window.Event("online"));
  await flush();
  assert.equal(posts, 1);
  assert.match(document.body.textContent!, /Private dashboard/);
});
it("ignores late links after a switch", async (t) => {
  let finish!: (r: Response) => void;
  const view = await mount(t, (url) =>
    window.subject === "B"
      ? revoked()
      : url === key[0]
        ? empty()
        : new Promise((r) => {
            finish = r;
          }),
  );
  window.subject = "B";
  await view.render();
  finish(Response.json({ linked: true, id: "old", role: "admin", returnTo: "/old" }));
  await flush();
  assert.equal(window.sessionStorage.getItem("postLoginReturnTo"), null);
  assert.ok(find("auth-access-denied"));
});
it("keeps sign-in available for invitation links during startup", async (t) => {
  await mount(t, down, "/sign-in");
  assert.equal(document.body.textContent, "Public site");
});
it("does not relink a verified account after a missed session cookie", async (t) => {
  let response = ok,
    posts = 0;
  const view = await mount(t, (url) => {
    if (url !== key[0]) posts++;
    return response();
  });
  response = empty;
  await view.poll();
  assert.ok(find("auth-recovery"));
  assert.equal(posts, 0);
  response = ok;
  window.dispatchEvent(new window.Event("focus"));
  await flush();
  assert.match(document.body.textContent!, /Private dashboard/);
  assert.equal(posts, 0);
});
it("does not mistake invalid successful responses for a valid account", async (t) => {
  await mount(t, () => Response.json({}));
  assert.ok(find("auth-recovery"));
  assert.doesNotMatch(document.body.textContent!, /Private dashboard/);
});

it("stays on the linking indicator during a slow successful post-link check", async (t) => {
  let finish!: (response: Response) => void;
  let linked = false;
  await mount(t, (url) => {
    if (url === key[0]) return linked ? new Promise<Response>((resolve) => { finish = resolve; }) : empty();
    linked = true;
    return Response.json({ linked: true, id: "local", role: "admin" });
  });
  assert.ok(find("auth-linking"));
  assert.equal(find("auth-recovery"), null);
  finish(ok());
  await flush();
  assert.match(document.body.textContent!, /Private dashboard/);
});

it("does not label an HTML gateway refusal as an account denial", async (t) => {
  await mount(t, () => new Response("<html>Unavailable</html>", { status: 403 }));
  assert.ok(find("auth-recovery"));
  assert.equal(find("auth-access-denied"), null);
});
