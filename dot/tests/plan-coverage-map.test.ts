import { it } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { ROAMING_COUNTRIES } from "../client/src/lib/constants";
import { countryKey, includesCountry } from "../client/src/components/plan-wizard/coverage-countries";

it("renders saved codes, live edits and active all-country roaming in the shared plan map", async (t) => {
  const dom = new JSDOM('<div id="root"></div>');
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    navigator: window.navigator,
    SVGElement: window.SVGElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(window.SVGSVGElement.prototype, "clientWidth", { value: 290 });
  Object.defineProperty(window.SVGSVGElement.prototype, "viewBox", {
    value: { baseVal: { width: 290, height: 145, x: 0, y: 0 } },
  });
  const React = await import("react");
  Object.assign(globalThis, { React });
  const { act, createElement: h } = React;
  const { createRoot } = await import("react-dom/client");
  const { useForm, FormProvider } = await import("react-hook-form");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { default: WorldMap } = await import("../client/src/components/plan-wizard/world-map");
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(
    ["/api/supported-roaming-countries"],
    [
      { countryName: "Germany", isActive: true },
      { countryName: "Mexico", isActive: false },
    ],
  );
  let form: any;
  function Wizard() {
    form = useForm({
      defaultValues: {
        country: [],
        enableRoaming: true,
        roamingCoverage: "specificCountries",
        selectedRoamingCountries: ["US", "CA", "MX"],
      },
    });
    return h(FormProvider, { ...form }, h(WorldMap));
  }
  const root = createRoot(document.querySelector("#root")!);
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    window.close();
  });
  await act(async () => root.render(h(QueryClientProvider, { client }, h(Wizard))));
  const fill = (code: string) => document.querySelector(`[data-country="${code}"]`)?.getAttribute("fill");
  for (const code of ["US", "CA", "MX"]) assert.equal(fill(code), "#10B981");
  assert.ok(includesCountry(["US"], "United States"));
  const northAmerica = document.querySelector("svg g")?.getAttribute("transform");
  await act(async () => {
    form.setValue("country", ["United States", "Canada"]);
    form.setValue("selectedRoamingCountries", ["us", "Japan", "IR"]);
  });
  assert.equal(fill("US"), "#8B5CF6");
  assert.equal(fill("CA"), "#3B82F6");
  assert.equal(fill("MX"), "#E5E7EB");
  assert.equal(fill("JP"), "#10B981");
  assert.equal(fill("IR"), "#000000");
  assert.notEqual(document.querySelector("svg g")?.getAttribute("transform"), northAmerica);
  await act(async () =>
    form.setValue(
      "selectedRoamingCountries",
      ROAMING_COUNTRIES.map((c) => c.value),
    ),
  );
  for (const { value } of ROAMING_COUNTRIES)
    assert.ok(["#10B981", "#8B5CF6", "#000000"].includes(fill(countryKey(value))!), value);
  await act(async () => form.setValue("roamingCoverage", "allCountries"));
  assert.equal(fill("DE"), "#10B981");
  assert.equal(fill("MX"), "#E5E7EB");
  await act(async () => form.setValue("enableRoaming", false));
  assert.equal(fill("DE"), "#E5E7EB");
  assert.equal(fill("US"), "#3B82F6");
});
