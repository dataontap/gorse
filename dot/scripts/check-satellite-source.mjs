// Development-only source-map integration; no business data mutations.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: execFileSync("which", ["chromium"]).toString().trim(),
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const base = process.env.SATELLITE_BASE_URL || `https://${process.env.REPLIT_DEV_DOMAIN}`;
const out = {};
fs.mkdirSync("generated-artifacts/satellite", { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  assert.equal((await context.request.post(`${base}/api/dev/test-login`, { data: {} })).status(), 200);
  const source = await context.newPage();
  await source.goto(`${base}/me/network`);
  await source.getByTestId("button-play-simulation").waitFor({ timeout: 30000 }).catch(async e => {
    console.error("Source location", source.url(), await source.locator("body").innerText()); throw e;
  });
  await source.getByTestId("button-play-simulation").click();
  await source.getByTestId("button-satellite-playpause").click();
  const marker = source.getByTestId("satellite-marker-SAT-001");
  await marker.click();
  const href = await source.getByRole("link", { name: /Live view/ }).getAttribute("href");
  const view = await context.newPage();
  view.on("pageerror", e => console.error("viewer error", e.message));
  view.on("console", e => { if (e.type() === "error") console.error(e.text()); });
  await view.goto(`${base}${href}`);
  await view.waitForFunction(() => window.__satelliteMetrics?.firstUsefulFrameMs !== null && window.__satelliteMetrics?.firstUsefulFrameMs !== undefined, null, { timeout: 25000 }).catch(async e => {
    console.error(await view.locator("body").innerText()); throw e;
  });
  out.startup = await view.evaluate(() => window.__satelliteMetrics.sample());
  await view.screenshot({ path: "generated-artifacts/satellite/cape-paused.jpg" });
  await source.getByTestId("button-satellite-playpause").click();
  await view.waitForFunction(() => document.querySelector("#playback").textContent === "RUNNING");
  const a = await view.locator("#latitude").textContent();
  await view.waitForTimeout(1500);
  assert.notEqual(await view.locator("#latitude").textContent(), a);
  await source.getByTestId("button-satellite-playpause").click();
  await view.waitForFunction(() => document.querySelector("#playback").textContent === "PAUSED");
  const b = await view.locator("#latitude").textContent();
  await view.waitForTimeout(1000);
  assert.equal(await view.locator("#latitude").textContent(), b);
  await source.getByTestId("button-satellite-playpause").click();
  // Headless Chromium cannot hide tabs natively. Exercise the actual visibility
  // listener with an explicitly labeled emulated document.hidden transition.
  await source.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const c = await view.locator("#latitude").textContent();
  await view.waitForTimeout(1500);
  assert.notEqual(await view.locator("#latitude").textContent(), c);
  await view.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const frames = await view.evaluate(() => window.__satelliteMetrics.renderFrameCount);
  await view.waitForTimeout(1500);
  assert.equal(await view.evaluate(() => window.__satelliteMetrics.renderFrameCount), frames);
  await view.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  out.sourceControls = "real source Run/pause/resume and emulated hidden-source time advance passed";
  out.hiddenRendering = "emulated document.hidden transition: zero frames over 1.5 seconds";
  const cdp = await context.newCDPSession(view);
  await cdp.send("Performance.enable");
  const sample = async () => ({ frames: await view.evaluate(() => window.__satelliteMetrics.renderFrameCount),
    metrics: Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value])) });
  await view.getByRole("button", { name: "Explore manually" }).click();
  const desktopStart = await sample();
  for (let i = 0; i < 20; i++) {
    await view.locator("canvas").first().press("ArrowRight");
    await view.waitForTimeout(200);
  }
  const desktopEnd = await sample();
  out.desktopInteraction = { frames: desktopEnd.frames - desktopStart.frames,
    seconds: desktopEnd.metrics.Timestamp - desktopStart.metrics.Timestamp,
    taskSeconds: desktopEnd.metrics.TaskDuration - desktopStart.metrics.TaskDuration };
  await view.getByRole("button", { name: "Return to follow" }).click();
  await view.setViewportSize({ width: 390, height: 844 });
  await view.locator("#quality").check();
  const before = await sample();
  await view.waitForTimeout(5000);
  const after = await sample();
  out.mobileEmulation = { fps: (after.frames - before.frames) / 5,
    taskSeconds: after.metrics.TaskDuration - before.metrics.TaskDuration,
    heapDelta: after.metrics.JSHeapUsedSize - before.metrics.JSHeapUsedSize };
  await view.getByRole("button", { name: "Explore manually" }).click();
  const start = await sample();
  for (let i = 0; i < 20; i++) {
    await view.locator("canvas").first().press("ArrowRight");
    await view.waitForTimeout(200);
  }
  const end = await sample();
  out.mobileInteraction = { frames: end.frames - start.frames, seconds: end.metrics.Timestamp - start.metrics.Timestamp,
    taskSeconds: end.metrics.TaskDuration - start.metrics.TaskDuration };
  await view.getByRole("button", { name: "Return to follow" }).click();
  await source.close();
  await view.waitForFunction(() => window.__satelliteMetrics.connection === "detached");
  out.detached = true;
  console.log(JSON.stringify(out, null, 2));
} finally { await browser.close(); }
