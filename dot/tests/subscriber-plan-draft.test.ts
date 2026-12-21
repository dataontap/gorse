import { test } from "node:test";
import assert from "node:assert/strict";
import {
  choosePlan,
  draftKey,
  matchingLines,
  shareSummary,
  draftChanges,
} from "../client/src/lib/subscriber-plan-draft";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
const first = { id: 1, planId: "sample", status: "active", planName: "North America" };
const second = { ...first, id: 2, hasCurrentOxioLine: true };
const line = { subscriptionId: 1, lineId: "private", planId: "sample", environment: "test" };
test("defaults to current wireless line and honors owned explicit subscription", () => {
  const select = (params: string) =>
    choosePlan(
      [first, second, { ...first, id: 3, status: "cancelled" }, { ...first, id: 4, serviceType: "broadband" }],
      new URLSearchParams(params),
    ).chosen;
  assert.equal(select(""), second);
  assert.equal(select("id=other&subscriptionId=3"), second);
  assert.equal(select("id=sample&subscriptionId=1"), first);
  assert.deepEqual(matchingLines([line, { ...line, planId: "other" }, { ...line, subscriptionId: 2 }], first), [
    line,
  ]);
  assert.equal(
    new Set([
      draftKey("a", first, line),
      draftKey("b", first, line),
      draftKey("a", second),
      draftKey("a", first),
      draftKey("a", first, { ...line, lineId: "other" }),
    ]).size,
    5,
  );
});
test("share text excludes private fields and draft stores edits only", () => {
  const base = {
    userId: "private",
    communicationsRouting: { target: "private" },
    webhookUrl: "private",
    price: "35",
    country: ["CA"],
    dataBlocks: [{ amount: "10", unit: "GB", label: "private" }],
  };
  const changes = draftChanges(base, { ...base, price: "40", userId: "other" });
  assert.deepEqual(changes, { price: "40" });
  const text = shareSummary({ ...base, ...changes });
  assert.doesNotMatch(text, /private/);
  for (const expected of ["40", "CA", "GB"]) assert.ok(text.includes(expected));
});
test("subscriber wizard opens live first, saves and restores a browser draft without a plan write", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: "https://example.test/create-plan?source=subscriber&id=sample",
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const w = dom.window;
  t.after(() => w.close());
  const writes: string[] = [];
  Object.assign(w, {
    structuredClone,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    fetch: async (path: string, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") writes.push(path);
      if (path.includes("templates")) return Response.json([]);
      return Response.json(
        path.includes("subscriptions")
          ? [first]
          : path.includes("scopes")
            ? { scopes: [line] }
            : path.includes("communications")
              ? { plan: {}, requested: {} }
              : {
                  id: "sample",
                  name: "North America",
                  channels: ["SellerApp", "BrandAPI", "PORTAL"],
                  country: ["US"],
                  price: "30",
                  status: "active",
                  currency: "USD",
                },
      );
    },
  });
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
 import React from 'react';import {createRoot} from 'react-dom/client';import {QueryClientProvider,QueryClient} from '@tanstack/react-query';import {TooltipProvider} from './client/src/components/ui/tooltip';import CreatePlan from './client/src/pages/create-plan';
 const q=new QueryClient({defaultOptions:{queries:{queryFn:async()=>[],retry:false,staleTime:Infinity}}});q.setQueryData(['/api/auth/user'],{id:'fixture',role:'admin'});q.setQueryData(['/api/plans/sample'],{name:'Admin plan',applyDeviceManagement:true,id:'sample',country:['Canada'],status:'active',price:'10',currency:'USD'});
 const root=createRoot(document.querySelector('#root'));window.mount=(id)=>root.render(<QueryClientProvider client={q}><TooltipProvider><CreatePlan key={id}/></TooltipProvider></QueryClientProvider>);window.mount(1);`,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
    loader: { ".svg": "dataurl", ".png": "dataurl" },
  });
  w.innerWidth = 390;
  w.eval(bundle.outputFiles[0].text);
  const doc = w.document;
  const wait = async (fn: () => unknown) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(doc.body.textContent?.slice(0, 400));
  };
  const button = (s: string) =>
    Array.from(doc.querySelectorAll("button")).find((b) => b.textContent?.trim() === s)!;
  await wait(() => doc.querySelector('[data-testid="step-6-summary"]'));
  assert.match(doc.body.textContent!, /North America/);
  assert.doesNotMatch(doc.body.textContent!, /Deploy Plan|Save Current|Choose exact/);
  const menu = (step: number) => doc.querySelector<HTMLButtonElement>(`[aria-label^="Step ${step}:"]`)!;
  const jump = async (step: number, selector = `[data-testid="button-edit-step-${step}"]`) => {
    const main = doc.querySelector("main")!;
    main.scrollTop = 950;
    doc.querySelector<HTMLButtonElement>(selector)!.click();
    await wait(() => doc.body.textContent?.includes(`Step ${step} of 6:`) && main.scrollTop === 0);
    assert.match(menu(step).getAttribute("aria-label")!, /current/);
  };
  const summary = async () => {
    menu(6).click();
    await wait(() => doc.querySelector('[data-testid="step-6-summary"]'));
  };
  await jump(2);
  await summary();
  await jump(1);
  const input = () => doc.querySelector<HTMLInputElement>('input[name="name"]');
  await wait(input);
  assert.equal(input()!.value, "North America");
  assert.ok(!input()!.matches(":disabled"));
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(input(), "Draft A");
  input()!.dispatchEvent(new w.Event("input", { bubbles: true }));
  await summary();
  await jump(1);
  assert.equal(input()!.value, "Draft A");
  button("Save draft").click();
  await wait(() => doc.body.textContent?.includes("Edit draft"));
  assert.equal(JSON.parse(w.localStorage.getItem(draftKey("fixture", first, line))!).changes.name, "Draft A");
  w.mount(2);
  await wait(() => button("Open draft") && doc.querySelector('[data-testid="step-6-summary"]'));
  await jump(1);
  await wait(input);
  assert.equal(input()!.value, "North America");
  button("Open draft").click();
  await wait(() => input()?.value === "Draft A");
  for (let step = 2; step <= 6; step++) {
    button("Next").click();
    await wait(() => doc.body.textContent?.includes(`Step ${step} of 6:`));
    if (step === 5 || step === 6) {
      for (const label of ["Client APP", "TaaS API", "Admin Portal"]) assert.ok(doc.body.textContent?.includes(label));
      assert.doesNotMatch(doc.body.textContent!, /OXIO\/Client APP|BrandVNO API|BrandVNO Portal/);
    }
  }
  button("Share").click();
  await wait(() => doc.querySelector("textarea[readonly]"));
  assert.match(doc.querySelector<HTMLTextAreaElement>("textarea[readonly]")!.value, /Channels: Client APP, TaaS API, Admin Portal/);
  assert.doesNotMatch(doc.querySelector<HTMLTextAreaElement>("textarea[readonly]")!.value, /private|Draft A/);
  w.history.replaceState({}, "", "/create-plan?id=sample&mode=edit");
  w.innerWidth = 1200;
  w.mount(3);
  await wait(() => doc.body.textContent?.includes("Save Current"));
  assert.match(doc.body.textContent!, /Summary & Deploy/);
  assert.doesNotMatch(doc.body.textContent!, /Explore my plan/);
  for (let step = 1; step <= 5; step++) {
    await jump(step);
    await summary();
  }
  await jump(1, '[aria-label="Edit device management"]');
  await summary();
  await jump(5, '[aria-label="Edit KYC requirements"]');
  await summary();
  await jump(5, '[aria-label="Edit tax allocation"]');
  w.history.replaceState({}, "", "/create-plan");
  w.mount(4);
  await wait(() => doc.body.textContent?.includes("Create Plan"));
  await summary();
  await jump(2);
  assert.deepEqual(writes, []);
});
