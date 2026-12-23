import assert from "node:assert/strict";
import { it } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Exercise the real layout, portal hook, router, account and settings forms
// without a live session, carrier requests, or changes to anyone's consent.
it("routes Network 360, gates requests and keeps staff drill-down separate", async (t) => {
  const dom = new JSDOM('<main id="root"></main>', {
    url: "https://example.test/me/network",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  for (const key of [
    "window",
    "document",
    "navigator",
    "history",
    "location",
    "sessionStorage",
    "Event",
    "Node",
    "NodeFilter",
    "HTMLElement",
    "Element",
    "MutationObserver",
    "CustomEvent",
    "HTMLInputElement",
    "DocumentFragment",
    "MouseEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
  ]) {
    const value = w[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: /^[a-z]/.test(key) && typeof value === "function" ? value.bind(w) : value,
    });
  }
  let scrolled = "";
  w.HTMLElement.prototype.scrollIntoView = function () {
    scrolled = this.id;
  };
  const dir = await mkdtemp(resolve(import.meta.dirname, ".network-test-"));
  t.after(async () => {
    dom.window.close();
    await rm(dir, { recursive: true, force: true });
  });
  const stubs: Record<string, string> = {
    "@/components/LanguageProvider": `import {en} from '@/lib/translations/en'; import {fr} from '@/lib/translations/fr'; import {es} from '@/lib/translations/es';
      export const useLanguage=()=>({t:k=>({en,fr,es})[document.documentElement.lang||'en'][k]??k,language:document.documentElement.lang||'en'})`,
    "@/hooks/use-app-sign-out": "export const useAppSignOut=()=>()=>{}",
    "@/hooks/use-toast": "export const useToast=()=>({toast:msg=>globalThis.feedback=msg.title})",
    "@/components/LogoutConfirmDialog": "export const useLogoutConfirm=()=>({})",
    "@/components/coverage/NetworkCoverageOverview": "export const NetworkCoverageOverview=()=>null",
    "@/components/wnoc/satellite-orbit-map": "export const SatelliteOrbitMap=()=>null",
    "@/components/scoped-agents":
      "export const MyNetworkAgentChat=({initiallyExpanded})=><div data-expanded={initiallyExpanded}/>;",
    "@/components/my-network360": `export const Network360ConnectivityCard=()=>null,Network360CarriersCard=()=>null,Network360ObservabilityCard=()=> <div data-testid="diagnostics"/>`,
    "@/components/connectivity-event-tiles": "export const ConnectivityEventTiles=()=>null",
    "@/components/metric-info": "export const MetricInfo=()=>null",
    "@/lib/queryClient": `import {QueryClient} from '@tanstack/react-query';
      export const writes=[]; export const apiRequest=async (...args)=>{writes.push(args);return {json:()=>({})}};
      export const queryClient=new QueryClient({defaultOptions:{mutations:{gcTime:Infinity},queries:{retry:false,staleTime:Infinity,gcTime:Infinity,queryFn:({queryKey:[url]})=>{
        if (url === '/api/consent/me/offers') return {offers:[]};
        if (url === '/api/consent/me') return {categories:writes.map(([,path])=>({category:path.split('/').pop(),status:'granted'}))};
        return new Promise(()=>{});
      }}}})`,
  };
  for (const name of ["NotificationCenter", "ThemeToggle", "LanguageSelector", "SystemLogo"])
    stubs["@/components/" + name] = `export const ${name}=()=>null`;
  const outfile = resolve(dir, "views.mjs");
  await build({
    stdin: {
      resolveDir: resolve(import.meta.dirname, ".."),
      contents: `
    export {default as Network,LegacyOverviewRedirect} from './client/src/pages/me-network';
    export {StaffUser360} from './client/src/pages/user360';
    export {queryClient,writes} from '@/lib/queryClient';
  `,
    },
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    jsx: "automatic",
    outfile,
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "fixtures",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) =>
            a.path in stubs ? { path: a.path, namespace: "fixture" } : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
            contents: stubs[a.path],
            loader: "jsx",
            resolveDir: resolve(import.meta.dirname, ".."),
          }));
        },
      },
    ],
  });
  globalThis.fetch = async () => Response.json({ scopes: [], items: [] });
  const { createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { queryClient: q, writes, Network, LegacyOverviewRedirect, StaffUser360 } = await import(outfile);
  const root = createRoot(document.getElementById("root")!);
  t.after(() => {
    root.unmount();
    q.clear();
  });
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const wait = async (check: () => unknown) => {
    for (let i = 0; i < 100 && !check(); i++) await delay(10);
    assert.ok(check(), String(check));
  };
  const render = (page: any) => root.render(h(QueryClientProvider, { client: q }, h(page)));
  const side = { countries: [], dataGb: 0 };
  const account = {
    viewer: "self",
    user: { email: "fixture@example.test" },
    usage: { totals: side, roaming: side, nonRoaming: side },
    dataLabels: [],
  };
  const seed = () => {
    q.setQueryData(["/api/auth/user"], { role: "user", id: "fixture" });
    q.setQueryData(["/api/user360/me"], account);
    q.setQueryData(["/api/consent/me"], { categories: [] });
    q.setQueryData(["/api/v1/me/network/services"], {
      hasSubscription: true,
      subscription: { id: 1 },
      services: [{ key: "advancedRouting" }],
    });
    q.setQueryData(
      ["/api/v1/me/subscriptions", 1, "snapshots"],
      [
        { id: 1, name: "First", snapshotData: { sms: 5 } },
        { id: 2, name: "Second", snapshotData: { sms: 10 } },
      ],
    );
  };
  const reset = async () => {
    root.render(null);
    await wait(() => !document.getElementById("root")!.children.length);
    q.clear();
    sessionStorage.clear();
  };
  const nav = "link-subscriber-nav-me-network";
  const overview = "card-u360-identity",
    settings = "service-advancedRouting";
  const selected = () => document.querySelector("[role=tablist] [aria-selected=true]")?.textContent;
  for (const network of [false, true])
    for (const user360 of [false, true]) {
      history.replaceState(null, "", "/me/network?tab=" + (user360 ? "settings" : "overview"));
      render(Network);
      await wait(() => document.querySelector("aside"));
      assert.equal(q.getQueryCache().find({ queryKey: ["/api/user360/me"] }), undefined);
      assert.equal(q.getQueryCache().find({ queryKey: ["/api/v1/me/network/services"] }), undefined);
      q.setQueryData(["/api/auth/user"], { role: "user", id: "fixture" });
      q.setQueryData(["/api/portal/context"], { preview: true, features: { network, user360 } });
      await wait(() => document.querySelector("h1"));
      assert.equal(!!byId(nav), network || user360);
      assert.equal(!!byId("diagnostics"), network);
      assert.equal(!!document.querySelector("#my-network-agent"), network || user360);
      assert.equal(!!document.querySelector("[role=tablist]"), network && user360);
      assert.equal(!!q.getQueryCache().find({ queryKey: ["/api/user360/me"] }), user360 && !network);
      assert.equal(!!q.getQueryCache().find({ queryKey: ["/api/v1/me/network/services"] }), network);
      await reset();
    }
  seed();
  q.setQueryData(["/api/portal/context"], { preview: false, features: { network: false, user360: false } });
  history.replaceState(null, "", "/me/user360?from=portal#my-network-agent");
  const length = history.length;
  render(LegacyOverviewRedirect);
  await wait(() => location.pathname === "/me/network");
  assert.equal(history.length, length);
  assert.equal(location.search, "?from=portal&tab=overview");
  render(Network);
  await wait(() => scrolled === "my-network-agent");
  assert.ok(document.querySelector("#my-network-agent [data-expanded=true]"));
  assert.equal(document.querySelectorAll("h1").length, 1);
  assert.equal(byId(nav)?.getAttribute("aria-current"), "page");
  byId("button-open-mobile-nav")!.click();
  await wait(() => document.querySelector("#subscriber-mobile-menu"));
  assert.equal(document.querySelectorAll("#subscriber-mobile-menu a[aria-current=page]").length, 1);
  byId("button-close-mobile-nav")!.click();
  await wait(() => !document.querySelector("#subscriber-mobile-menu"));
  assert.ok(byId(overview));
  assert.equal(selected(), "Overview");
  const consent = document.querySelector<HTMLElement>("[data-testid^=switch-consent-]")!;
  consent.click();
  await wait(() => writes.length === 1);
  assert.deepEqual(writes[0], [
    "POST",
    "/api/consent/me/" + consent.dataset.testid!.slice(15),
    { action: "grant" },
  ]);
  await wait(() => !!(globalThis as any).feedback && consent.getAttribute("aria-checked") === "true");
  byId("switch-u360-email")!.click();
  await wait(() => byId("switch-u360-email")?.getAttribute("aria-checked") === "false");
  document
    .querySelectorAll("[role=tab]")[1]
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await wait(() => byId(settings));
  assert.equal(selected(), "Network settings");
  assert.equal(location.search, "?from=portal&tab=settings");
  assert.equal(document.querySelectorAll("#my-network-agent").length, 1);
  assert.equal(document.querySelectorAll("[data-testid=diagnostics]").length, 1);
  byId("select-a-1")!.click();
  await delay(10);
  byId("select-b-2")!.click();
  await wait(() => document.querySelector("main table")?.textContent?.includes("Sms"));
  history.back();
  await wait(() => selected() === "Overview");
  assert.equal(byId("switch-u360-email")?.getAttribute("aria-checked"), "false");
  history.forward();
  await wait(() => selected() === "Network settings");
  await reset();
  seed();
  q.setQueryData(["/api/portal/context"], { preview: false });
  render(Network);
  await wait(() => byId(settings));
  assert.equal(selected(), "Network settings");
  for (const [lang, title, tab] of [
    ["fr", "Réseau 360", "Paramètres réseau"],
    ["es", "Red 360", "Ajustes de red"],
  ]) {
    await reset();
    document.documentElement.lang = lang;
    seed();
    q.setQueryData(["/api/portal/context"], { preview: false });
    render(Network);
    await wait(() => byId(settings));
    assert.equal(selected(), tab);
    assert.equal(byId(nav)?.textContent, title);
    assert.equal(document.querySelector("h1")?.textContent, title);
  }
  await reset();
  history.replaceState(null, "", "/staff/user360/fixture");
  q.setQueryData(["/api/user360/users", "fixture"], { ...account, viewer: "staff" });
  render(StaffUser360);
  await wait(() => byId("button-u360-cpni"));
  assert.equal(byId("heading-staff-user360")?.textContent, "User 360");
  assert.ok(byId("card-u360-diagnostics"));
  assert.ok(!document.querySelector("#my-network-agent"));
});
