// Task 906 isolated-view regression/performance harness.
// Serves only dist/public (plus a minimal synthetic test-source endpoint) on
// port 5001. It does not log in, touch app APIs, or mutate subscriber data.
// Run after the production build: node scripts/check-satellite-view.mjs
import express from "express";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const root = path.resolve("dist/public");
const port = Number(process.env.SATELLITE_PREVIEW_PORT || 5001);
const host = "127.0.0.1";
const base = `http://${host}:${port}`;
const browserPath = process.env.CHROMIUM_PATH ||
  "/nix/store/zi4f80l169xlmivz8vja8wlphq74qqk0-chromium-125.0.6422.141/bin/chromium";
const app = express();
app.use("/satellite-view.html", (_req, res, next) => {
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'");
  next();
});
app.get("/__synthetic-source", (_req, res) =>
  res.type("html").send("<!doctype html><title>synthetic source</title><p>Local synthetic test source</p>"));
app.use(express.static(root));
const server = await new Promise((resolve, reject) => {
  const s = app.listen(port, host, () => resolve(s));
  s.once("error", reject);
});

const id = randomUUID();
const now = Date.now();
const altitudeKm = 520;
const orbitSeconds = 2 * Math.PI * Math.sqrt((6371 + altitudeKm) ** 3 / 398600.4418);
const periodMs = 60000 * orbitSeconds / orbitSeconds;
const session = {
  version: 1, id, sequence: 1, updatedAt: now, altitudeKm, periodMs,
  clock: { anchorMs: now, elapsedMs: 1000, running: true, speed: 1, durationMs: periodMs * 10 },
  satellite: { id: "SAT-001", geo: false, inclRad: 0.925, raan: -104.75, u0: 0, train: true, theta: 0.39 },
};
const report = {
  preview: `${base}/satellite-view.html#${id}`,
  environment: {
    bundle: "dist/public via local Express static; no production deployment or compression claim",
    gpuFlags: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    chromium: browserPath,
    viewport: "1280x720 desktop; later 390x844 mobile emulation",
  },
  checks: {},
  measurements: {},
};
const summarizeResources = (items) => ({
  count: items.length,
  transferSizeBytes: items.reduce((sum, r) => sum + (r.transferSize || 0), 0),
  encodedBodyBytes: items.reduce((sum, r) => sum + (r.encodedBodySize || 0), 0),
  cesiumBundle: items.find((r) => /Cesium-/.test(r.name)) || null,
  imageryTiles: items.filter((r) => /NaturalEarthII\/\d+\/\d+\/\d+\.jpg/.test(r.name)),
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle",
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.addInitScript((s) => localStorage.setItem(`satellite-orbit:v1:${s.id}`, JSON.stringify(s)), session);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const response = await page.goto(`${base}/satellite-view.html#${id}`, { waitUntil: "domcontentloaded", timeout: 20000 });
  report.checks.productionStaticPage = response?.status() === 200;
  await page.waitForFunction(() => !!window.__satelliteMetrics, null, { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => window.__satelliteMetrics?.firstUsefulFrameMs != null, null, { timeout: 30000 }).catch(() => {});
  report.measurements.startup = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    metrics: window.__satelliteMetrics ?? null,
    canvasCount: document.querySelectorAll("canvas").length,
    status: document.querySelector("#status-title")?.textContent,
    usefulFrameSinceNavigationMs: window.__satelliteMetrics
      ? window.__satelliteMetrics.startedAt + (window.__satelliteMetrics.firstUsefulFrameMs || 0)
      : null,
  }));
  report.checks.usefulGlobeFrame = report.measurements.startup.metrics?.firstUsefulFrameMs != null;
  const coldResources = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((e) => ({
      name: e.name, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, durationMs: e.duration,
    })).filter((e) => new URL(e.name).origin === location.origin));
  report.measurements.coldResources = summarizeResources(coldResources);
  await page.screenshot({ path: "/tmp/satellite-view-desktop.png", fullPage: true });

  const pick = (o) => Object.fromEntries((o.metrics || [])
    .filter((m) => ["TaskDuration", "ScriptDuration", "JSHeapUsedSize"].includes(m.name))
    .map((m) => [m.name, m.value]));
  const state = async () => page.evaluate(() => ({
    connection: document.querySelector("#connection")?.textContent,
    name: document.querySelector("#satellite-name")?.textContent,
    lat: document.querySelector("#latitude")?.textContent,
    lon: document.querySelector("#longitude")?.textContent,
    elapsed: document.querySelector("#elapsed")?.textContent,
    metrics: window.__satelliteMetrics ?? null,
    visibility: document.visibilityState,
    canvases: document.querySelectorAll("canvas").length,
  }));
  let s0 = await state();
  let c0 = pick(await cdp.send("Performance.getMetrics"));
  let h0 = await cdp.send("Runtime.getHeapUsage");
  await page.waitForTimeout(5000);
  let s1 = await state();
  let c1 = pick(await cdp.send("Performance.getMetrics"));
  let h1 = await cdp.send("Runtime.getHeapUsage");
  report.measurements.desktopVisible5s = {
    start: s0, end: s1,
    taskDurationDeltaSeconds: (c1.TaskDuration || 0) - (c0.TaskDuration || 0),
    scriptDurationDeltaSeconds: (c1.ScriptDuration || 0) - (c0.ScriptDuration || 0),
    heapUsedStartBytes: h0.usedSize, heapUsedEndBytes: h1.usedSize,
    heapDeltaBytes: h1.usedSize - h0.usedSize,
  };

  // A second same-origin page acts only as a local synthetic authority.
  const source = await context.newPage();
  await source.goto(`${base}/__synthetic-source`, { waitUntil: "domcontentloaded" });
  await source.evaluate((initial) => {
    const id = initial.id, channel = new BroadcastChannel(`satellite-orbit:${id}`);
    let s = structuredClone(initial), sequence = s.sequence;
    const tick = () => {
      const t = Date.now();
      s.sequence = ++sequence; s.updatedAt = t;
      s.clock = { ...s.clock, anchorMs: t, elapsedMs: Math.min(s.clock.durationMs, s.clock.elapsedMs + 1000) };
      channel.postMessage({ type: "state", state: s });
      channel.postMessage({ type: "alive" });
    };
    tick();
    window.__satelliteFeed = setInterval(tick, 1000);
    window.__satelliteFeedChannel = channel;
  }, session);
  await page.waitForFunction(() => document.querySelector("#connection")?.textContent.includes("Synchronized"), null, { timeout: 5000 }).catch(() => {});
  const beforeHidden = await state();
  await page.bringToFront();
  const hiddenSource = await source.evaluate(() => document.visibilityState);
  const beforeTrack = await state();
  await page.waitForTimeout(5000);
  const afterTrack = await state();
  report.measurements.foregroundSource5s = {
    sourceVisibility: hiddenSource, viewerVisibility: afterTrack.visibility,
    start: beforeTrack, end: afterTrack,
    coordinatesChanged: beforeTrack.lat !== afterTrack.lat || beforeTrack.lon !== afterTrack.lon,
    framesAdvanced: (afterTrack.metrics?.renderFrameCount || 0) - (beforeTrack.metrics?.renderFrameCount || 0),
  };
  report.checks.hiddenSourceSimulated = hiddenSource !== "visible";
  report.checks.validSessionSync = String(beforeHidden.connection).includes("Synchronized");

  await source.evaluate((id) => {
    clearInterval(window.__satelliteFeed);
    const stale = JSON.parse(localStorage.getItem(`satellite-orbit:v1:${id}`));
    stale.sequence = 1; stale.updatedAt = Date.now();
    stale.clock = { ...stale.clock, anchorMs: Date.now(), elapsedMs: 1000, running: false };
    const c = new BroadcastChannel(`satellite-orbit:${id}`);
    c.postMessage({ type: "state", state: stale }); c.close();
  }, id);
  const staleStart = await state();
  await page.waitForTimeout(1500);
  const staleEnd = await state();
  report.measurements.staleMessage = { start: staleStart, end: staleEnd };
  report.checks.staleSequenceRejected =
    staleStart.metrics?.connection === "connected" &&
    staleEnd.elapsed !== "00:01" && staleEnd.metrics?.connection === "connected";

  await source.evaluate((id) => {
    const raw = JSON.parse(localStorage.getItem(`satellite-orbit:v1:${id}`));
    window.__satelliteFeedChannel.close();
    raw.sequence = 9000; raw.updatedAt = Date.now(); raw.satellite = { ...raw.satellite, id: "SAT-999" };
    const c = new BroadcastChannel(`satellite-orbit:${id}`);
    c.postMessage({ type: "state", state: raw }); c.close();
  }, id);
  await page.waitForTimeout(250);
  report.measurements.identityAfterRetargetMessage = await state();
  report.checks.identityRetargetRejected =
    report.measurements.identityAfterRetargetMessage.name.trim() === "SAT-001";

  const quality = page.locator("#quality");
  if (await quality.isEnabled()) {
    await quality.check().catch(() => {});
    report.measurements.reducedQuality = await page.evaluate(() => ({
      checked: document.querySelector("#quality")?.checked,
      metric: window.__satelliteMetrics?.reducedQuality,
      capText: document.querySelector("#quality-note")?.textContent,
    }));
  }
  const manual = page.locator("#follow");
  report.checks.manualAvailable = await manual.isEnabled();
  if (await manual.isEnabled()) {
    await manual.click();
    report.measurements.manualMode = await page.evaluate(() => ({
      button: document.querySelector("#follow")?.textContent,
      mode: window.__satelliteMetrics?.mode,
    }));
    await page.locator("#follow").click();
    report.measurements.returnFollowMode = await page.evaluate(() => window.__satelliteMetrics?.mode);
  }

  await source.close();
  await page.waitForFunction(() => document.querySelector("#connection")?.textContent.includes("Detached"), null, { timeout: 10000 }).catch(() => {});
  const detachedStart = await state();
  await page.waitForTimeout(2000);
  const detachedEnd = await state();
  report.measurements.sourceClosed = {
    start: detachedStart, end: detachedEnd,
    clockAdvanced: detachedStart.elapsed !== detachedEnd.elapsed,
  };
  await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForFunction(() => !!window.__satelliteMetrics, null, { timeout: 10000 }).catch(() => {});
  report.measurements.reloadRestore = await state();
  report.checks.reloadRestoresIdentity = report.measurements.reloadRestore.name.trim() === "SAT-001";

  const invalidId = randomUUID();
  const invalid = await context.newPage();
  await invalid.goto(`${base}/satellite-view.html#${invalidId}`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await invalid.waitForFunction(() => document.querySelector("#satellite-name")?.textContent !== "Awaiting session", null, { timeout: 5000 }).catch(() => {});
  report.measurements.invalidSession = await invalid.evaluate(() => ({
    name: document.querySelector("#satellite-name")?.textContent,
    lat: document.querySelector("#latitude")?.textContent,
    status: document.querySelector("#status-title")?.textContent,
  }));
  report.checks.invalidIdNoSubstitute = report.measurements.invalidSession.name.trim() !== "SAT-001";

  const missing = await context.newPage();
  const missingSession = { ...session, id: randomUUID(), updatedAt: Date.now() };
  await missing.addInitScript((s) => localStorage.setItem(`satellite-orbit:v1:${s.id}`, JSON.stringify(s)), missingSession);
  await missing.route("**/satellite-assets/Assets/Textures/NaturalEarthII/**", (route) => route.abort());
  await missing.goto(`${base}/satellite-view.html#${missingSession.id}`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await missing.waitForFunction(() => !!window.__satelliteMetrics, null, { timeout: 10000 }).catch(() => {});
  await missing.waitForTimeout(5000);
  report.measurements.missingImagery = await missing.evaluate(() => ({
    metrics: window.__satelliteMetrics ?? null,
    status: document.querySelector("#status-title")?.textContent,
    description: document.querySelector("#status-description")?.textContent,
    canvasCount: document.querySelectorAll("canvas").length,
  }));
  report.checks.missingImageryObserved = !!report.measurements.missingImagery.metrics;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  report.measurements.mobileViewport = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight,
    documentWidth: document.documentElement.scrollWidth,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    metrics: window.__satelliteMetrics ?? null,
  }));
  await page.screenshot({ path: "/tmp/satellite-view-mobile.png", fullPage: true });
  const warmResources = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((e) => ({
      name: e.name, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, durationMs: e.duration,
    })).filter((e) => new URL(e.name).origin === location.origin));
  report.measurements.warmResources = summarizeResources(warmResources);
  report.measurements.transferCaveat =
    "Local Express static resource timing; no compression middleware or production deployment/CDN. Compare cold and cache-warm entries only.";

  const browserCdp = await browser.newBrowserCDPSession();
  const gpu = await browserCdp.send("SystemInfo.getInfo").catch((e) => ({ error: e.message }));
  report.environment.gpuInfo = gpu.gpu?.devices?.map((d) => ({
    vendor: d.vendorString, device: d.deviceString,
  })) || gpu.error;
  report.environment.renderer = "Chromium SwiftShader flags requested; software rendering, not physical GPU.";
  report.measurements.screenshots = {
    desktop: "/tmp/satellite-view-desktop.png",
    mobileEmulation: "/tmp/satellite-view-mobile.png",
  };
  const noGlBrowser = await chromium.launch({
    executablePath: browserPath, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-webgl", "--disable-webgl2"],
  });
  try {
    const noGlContext = await noGlBrowser.newContext({ viewport: { width: 1280, height: 720 } });
    const noGl = await noGlContext.newPage();
    const noGlSession = { ...session, id: randomUUID(), updatedAt: Date.now() };
    await noGl.addInitScript((s) => localStorage.setItem(`satellite-orbit:v1:${s.id}`, JSON.stringify(s)), noGlSession);
    await noGl.goto(`${base}/satellite-view.html#${noGlSession.id}`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await noGl.waitForTimeout(5000);
    report.measurements.webglDisabled = await noGl.evaluate(() => ({
      metrics: window.__satelliteMetrics ?? null,
      status: document.querySelector("#status-title")?.textContent,
      description: document.querySelector("#status-description")?.textContent,
      canvasCount: document.querySelectorAll("canvas").length,
    }));
  } catch (e) {
    report.measurements.webglDisabled = { testError: e.message };
  } finally {
    await noGlBrowser.close();
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.checks.productionStaticPage || !report.checks.invalidIdNoSubstitute ||
      !report.checks.identityRetargetRejected) process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}
