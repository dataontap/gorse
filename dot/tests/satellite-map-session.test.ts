import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { validateSession, storageKey } from "../client/src/lib/satellite-session";

test("select before Play then change altitude/GEO: detach old session and synchronize fresh UUID", async () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://example.test/wnoc" });
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  });
  const channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: any;
    closed = false;
    messages: any[] = [];
    constructor(public name: string) { channels.push(this); }
    postMessage(message: any) { this.messages.push(structuredClone(message)); }
    close() { this.closed = true; }
  }
  Object.assign(globalThis, { BroadcastChannel: FakeChannel });
  Object.assign(dom.window, { BroadcastChannel: FakeChannel });
  dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as any;
  const React = await import("react");
  (globalThis as any).React = React;
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { SatelliteOrbitMap } = await import("../client/src/components/wnoc/satellite-orbit-map");
  const { SATELLITE_USAGE_MOCK } = await import("../client/src/lib/satellite-usage-mock");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const click = async (testId: string) => {
    const element = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    assert.ok(element, testId);
    await act(async () => { element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  };
  const linkId = () => {
    const link = container.querySelector<HTMLAnchorElement>('a[href^="/satellite-view.html#"]');
    assert.ok(link);
    return link.hash.slice(1);
  };
  const stored = (id: string) => validateSession(JSON.parse(localStorage.getItem(storageKey(id))!));
  try {
    await act(async () => root.render(React.createElement(SatelliteOrbitMap, { satellites: SATELLITE_USAGE_MOCK.topSatellites })));
    await click("satellite-marker-SAT-001");
    const firstId = linkId();
    assert.equal(stored(firstId)?.altitudeKm, 520);
    const input = container.querySelector<HTMLInputElement>('[data-testid="input-altitude-km"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "900");
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.equal(container.querySelector('a[href^="/satellite-view.html#"]'), null);
    assert.ok(channels[0].closed);
    assert.deepEqual(channels[0].messages.at(-1), { type: "closed" });
    assert.equal(stored(firstId)?.altitudeKm, 520, "detached recovery retains original valid orbit");
    await click("satellite-marker-SAT-001");
    const secondId = linkId();
    assert.notEqual(secondId, firstId);
    assert.equal(stored(secondId)?.altitudeKm, 900);
    await click("button-altitude-geo");
    assert.ok(channels[1].closed);
    assert.equal(container.querySelector('a[href^="/satellite-view.html#"]'), null);
    assert.ok(stored(secondId));
    await click("satellite-marker-SAT-001");
    const thirdId = linkId();
    assert.notEqual(thirdId, secondId);
    assert.equal(stored(thirdId)?.altitudeKm, 35786);
    assert.equal(stored(thirdId)?.satellite.geo, true);
    await click("button-play-simulation");
    assert.equal(stored(thirdId)?.clock.running, true);
    assert.equal(stored(thirdId)?.clock.durationMs, stored(thirdId)!.periodMs * 10);
    for (const channel of channels) {
      for (const message of channel.messages) if (message.type === "state") assert.ok(validateSession(message.state));
    }
    assert.equal(channels[0].messages.filter(m => m.type === "state").length, 0, "no incompatible clock published before detaching");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
