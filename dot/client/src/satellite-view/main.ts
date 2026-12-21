import "./viewer.css";
import "cesium/Build/Cesium/Widgets/widgets.css";
import type { Viewer, ImageryProvider } from "cesium";
import { elapsedAt, positionAt, type OrbitSession } from "../lib/satellite-session";
import { connectSession, type ConnectionState } from "./session";

/**
 * Minimal viewer/camera patterns adapted from gods-eye-view
 * 064d51f7be2675f1c69e16068e9c49d1a60144d1.
 * Copyright (c) 2026 Bilawal Sidhu, MIT.
 * Full preserved notice: docs/satellite-view-upstream.md.
 * No upstream datasets, models, services or application code are imported.
 */
type SatelliteMetrics = {
  startedAt: number;
  renderFrameCount: number;
  firstRenderMs: number | null;
  firstUsefulFrameMs: number | null;
  lastRenderAt: number | null;
  visible: boolean;
  reducedQuality: boolean;
  mode: "follow" | "manual";
  imagery: "loading" | "natural-earth" | "graticule";
  connection: ConnectionState;
  errors: string[];
  sample: () => Record<string, unknown>;
};
declare global {
  interface Window { __satelliteMetrics: SatelliteMetrics; CESIUM_BASE_URL: string; }
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing viewer element: ${id}`);
  return found as T;
}
const ui = {
  status: element("status-card"), kicker: element("status-kicker"),
  title: element("status-title"), description: element("status-description"),
  actions: element("status-actions"), follow: element<HTMLButtonElement>("follow"),
  quality: element<HTMLInputElement>("quality"), connection: element("connection"),
  name: element("satellite-name"), latitude: element("latitude"), longitude: element("longitude"),
  altitude: element("altitude"), elapsed: element("elapsed"), playback: element("playback"),
  timeNote: element("time-note"), progress: element<HTMLProgressElement>("progress"),
  help: element("interaction-help"), viewLabel: element("view-label"), reticle: element("reticle"),
  viewportNote: element("viewport-note"), providerAlert: element("provider-alert"),
};
const startedAt = performance.now();
const metrics: SatelliteMetrics = window.__satelliteMetrics = {
  startedAt, renderFrameCount: 0, firstRenderMs: null, firstUsefulFrameMs: null,
  lastRenderAt: null, visible: !document.hidden, reducedQuality: false, mode: "follow",
  imagery: "loading", connection: "connecting", errors: [],
  sample: () => ({
    sinceStartMs: performance.now() - startedAt,
    renderFrameCount: metrics.renderFrameCount,
    firstRenderMs: metrics.firstRenderMs,
    firstUsefulFrameMs: metrics.firstUsefulFrameMs,
    visible: metrics.visible, reducedQuality: metrics.reducedQuality,
    mode: metrics.mode, imagery: metrics.imagery, connection: metrics.connection,
    resources: performance.getEntriesByType("resource").filter(entry =>
      entry.name.includes("/satellite-assets/")).map(entry => {
      const resource = entry as PerformanceResourceTiming;
      return { name: resource.name, transferSize: resource.transferSize, encodedBodySize: resource.encodedBodySize, duration: resource.duration };
    }),
  }),
};
let state: OrbitSession | null = null;
let viewer: Viewer | null = null;
let disposed = false;
let failed = false;
let booting = false;
let following = true;
let dirty = true;
let raf = 0;
let lastFrame = -Infinity;
let lastTelemetry = -Infinity;
let interactionUntil = 0;
let firstRender = false;
let stopSession = () => {};
let sessionTimer = 0;
let imageryTimer = 0;
let resizeObserver: ResizeObserver | null = null;
const cleanupCallbacks: Array<() => void> = [];
const id = window.location.hash.slice(1);
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const weakDevice = window.matchMedia("(max-width: 767px), (prefers-reduced-motion: reduce)").matches
  || navigator.hardwareConcurrency <= 4;
ui.quality.checked = weakDevice;
metrics.reducedQuality = weakDevice;

function showStatus(title: string, description: string, error = false) {
  ui.status.hidden = false;
  ui.title.textContent = title;
  ui.description.textContent = description;
  ui.kicker.textContent = error ? "View unavailable" : "Preparing your viewpoint";
  ui.actions.hidden = !error;
}
function fatal(title: string, description: string) {
  failed = true;
  cancelAnimationFrame(raf);
  raf = 0;
  metrics.errors.push(title);
  ui.follow.disabled = true;
  showStatus(title, description, true);
}
function connectionChanged(value: ConnectionState) {
  metrics.connection = value;
  ui.connection.dataset.detached = String(value !== "connected");
  ui.connection.textContent = value === "connected" ? "Synchronized with source"
    : value === "detached" ? "Detached · local continuation" : "Checking source connection";
  updateTelemetry();
}
function getElapsed(session: OrbitSession): number {
  return Math.max(0, Math.min(session.clock.durationMs, elapsedAt(session.clock)));
}
function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function coordinate(value: number, positive: string, negative: string): string {
  return `${Math.abs(value).toFixed(3)}° ${value >= 0 ? positive : negative}`;
}
function position(session: OrbitSession, elapsed: number) {
  const point = positionAt(session.satellite, elapsed, session.periodMs, session.altitudeKm);
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon) || Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180) {
    throw new Error("Invalid simulated position");
  }
  return point;
}
function updateTelemetry() {
  if (!state) return;
  try {
    const elapsed = getElapsed(state);
    const point = position(state, elapsed);
    ui.latitude.textContent = coordinate(point.lat, "N", "S");
    ui.longitude.textContent = coordinate(point.lon, "E", "W");
    ui.altitude.textContent = `${state.altitudeKm.toLocaleString(undefined, { maximumFractionDigits: 1 })} km`;
    ui.elapsed.textContent = formatTime(elapsed);
    ui.progress.max = Math.max(1, state.clock.durationMs);
    ui.progress.value = elapsed;
    const complete = elapsed >= state.clock.durationMs;
    ui.playback.textContent = complete ? "COMPLETE" : state.clock.running ? "RUNNING" : "PAUSED";
    ui.timeNote.textContent = `${state.clock.speed}× playback · accelerated synthetic orbit. ${metrics.connection === "detached" ? "Source unavailable; continuing the last clock locally." : "Clock controls live in the source map."}${complete ? " Restart in the source map." : ""}`;
  } catch {
    fatal("This orbit cannot be rendered.", "The session contains an invalid position. Restart the simulation in the source map; this viewer will never substitute another orbit.");
  }
}
function wake() {
  dirty = true;
  if (!raf && !disposed && !failed && !document.hidden && viewer) raf = requestAnimationFrame(frame);
}
function frame(now: number) {
  raf = 0;
  if (disposed || failed || document.hidden || !viewer || !state) return;
  const limit = metrics.reducedQuality ? 15 : 30;
  const interval = 1000 / limit;
  if (now - lastFrame < interval) { raf = requestAnimationFrame(frame); return; }
  lastFrame = now - ((now - lastFrame) % interval || 0);
  if (!Number.isFinite(lastFrame)) lastFrame = now;
  const elapsed = getElapsed(state);
  const running = state.clock.running && elapsed < state.clock.durationMs;
  if (dirty || (running && following) || now < interactionUntil || !viewer.scene.globe.tilesLoaded) {
    try {
      // Deliberately no flyTo/descent: altitude is WGS84 ellipsoid height in metres.
      if (following) {
        const point = position(state, elapsed);
        setNadir(point.lon, point.lat, state.altitudeKm * 1000);
      }
      viewer.resize();
      viewer.render();
      dirty = false;
    } catch {
      fatal("The Earth renderer stopped.", "Your browser may have lost its graphics context. Retry the viewer or enable reduced quality after reloading.");
      return;
    }
  }
  if (now - lastTelemetry >= 250 || !running) { updateTelemetry(); lastTelemetry = now; }
  if (running || now < interactionUntil || dirty || !viewer.scene.globe.tilesLoaded) raf = requestAnimationFrame(frame);
}
let setNadir: (lon: number, lat: number, height: number) => void = () => {};

function setMode(follow: boolean) {
  following = follow;
  metrics.mode = follow ? "follow" : "manual";
  if (viewer) {
    viewer.camera.cancelFlight();
    viewer.scene.screenSpaceCameraController.enableInputs = !follow;
  }
  ui.follow.textContent = follow ? "Explore manually" : "Return to follow";
  ui.follow.setAttribute("aria-pressed", String(!follow));
  ui.viewLabel.textContent = follow ? "01 / Nadir follow" : "02 / Manual exploration";
  ui.reticle.hidden = !follow;
  ui.viewportNote.textContent = follow ? "Camera height above WGS84 ellipsoid · North up"
    : "Exploring freely · orbital telemetry continues independently";
  ui.help.textContent = follow ? "Following the selected satellite. Explore to pan, tilt and zoom; return to follow at any time."
    : "Drag to pan; wheel or pinch to zoom. Focus the globe: arrow keys pan, + / − zoom. Return to follow restores configured orbital altitude.";
  wake();
}
ui.follow.addEventListener("click", () => setMode(!following));
element("retry").addEventListener("click", () => window.location.reload());
ui.quality.addEventListener("change", () => {
  metrics.reducedQuality = ui.quality.checked;
  if (viewer) {
    viewer.resolutionScale = metrics.reducedQuality ? .65 : 1;
    viewer.scene.globe.maximumScreenSpaceError = metrics.reducedQuality ? 8 : 3;
  }
  element("quality-note").textContent = `Rendering capped at ${metrics.reducedQuality ? 15 : 30} fps. Hidden tabs do not draw.`;
  wake();
});

async function boot() {
  if (booting || viewer || disposed || failed || !state) return;
  booting = true;
  showStatus("Preparing the Earth.", "Loading the isolated renderer and bundled reference imagery. No external imagery service is used.");
  try {
    // Dynamic import keeps load failures inside this page's explicit error state.
    window.CESIUM_BASE_URL = "/satellite-assets/";
    const C = await import("cesium");
    if (disposed || failed) return;
    viewer = new C.Viewer(element("globe"), {
      baseLayer: false, terrainProvider: new C.EllipsoidTerrainProvider(),
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false,
      homeButton: false, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, vrButton: false, selectionIndicator: false, infoBox: false,
      skyBox: false, skyAtmosphere: false, scene3DOnly: true, useDefaultRenderLoop: false,
      creditContainer: element("credits"), msaaSamples: 1,
      contextOptions: { webgl: { alpha: false, antialias: false, preserveDrawingBuffer: false } },
    });
    const activeViewer = viewer;
    activeViewer.scene.globe.enableLighting = false;
    activeViewer.scene.globe.showGroundAtmosphere = false;
    activeViewer.scene.globe.baseColor = C.Color.fromCssColorString("#254b5b");
    activeViewer.scene.backgroundColor = C.Color.fromCssColorString("#152e3d");
    activeViewer.scene.fog.enabled = false;
    activeViewer.scene.postProcessStages.fxaa.enabled = false;
    activeViewer.scene.screenSpaceCameraController.enableInputs = false;
    activeViewer.scene.screenSpaceCameraController.inertiaSpin = 0;
    activeViewer.scene.screenSpaceCameraController.inertiaTranslate = 0;
    activeViewer.scene.screenSpaceCameraController.inertiaZoom = 0;
    activeViewer.resolutionScale = metrics.reducedQuality ? .65 : 1;
    activeViewer.scene.globe.maximumScreenSpaceError = metrics.reducedQuality ? 8 : 3;
    activeViewer.clock.shouldAnimate = false;
    activeViewer.canvas.tabIndex = 0;
    activeViewer.canvas.setAttribute("aria-label", "Earth viewpoint. Enable manual exploration to pan with arrow keys and zoom with plus or minus.");
    setNadir = (lon, lat, height) => activeViewer.camera.setView({
      destination: C.Cartesian3.fromDegrees(lon, lat, height),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    cleanupCallbacks.push(activeViewer.scene.postRender.addEventListener(() => {
      metrics.renderFrameCount++;
      metrics.lastRenderAt = performance.now();
      if (!firstRender) { firstRender = true; metrics.firstRenderMs = performance.now() - startedAt; }
      if (metrics.firstUsefulFrameMs === null && metrics.imagery !== "loading" && activeViewer.scene.globe.tilesLoaded) {
        metrics.firstUsefulFrameMs = performance.now() - startedAt;
        ui.status.hidden = true;
        window.clearTimeout(imageryTimer);
      }
    }));
    cleanupCallbacks.push(activeViewer.scene.renderError.addEventListener(() => {
      fatal("Graphics are unavailable.", "The WebGL renderer reported an error. Retry in a WebGL-enabled browser, or close other graphics-heavy tabs.");
    }));
    cleanupCallbacks.push(activeViewer.scene.globe.tileLoadProgressEvent.addEventListener(wake));
    let gridActive = false;
    const fallback = () => {
      if (disposed || failed || gridActive) return;
      gridActive = true;
      window.clearTimeout(imageryTimer);
      activeViewer.imageryLayers.removeAll(true);
      activeViewer.imageryLayers.addImageryProvider(new C.GridImageryProvider({
        cells: 12, color: C.Color.fromCssColorString("#779a9b"),
        backgroundColor: C.Color.fromCssColorString("#254b5b"),
        glowWidth: 0, canvasSize: 256,
      }));
      metrics.imagery = "graticule";
      metrics.errors.push("Local Natural Earth imagery unavailable; graticule fallback");
      ui.providerAlert.hidden = false;
      ui.providerAlert.textContent = "Reference imagery unavailable. Showing a generated coordinate grid only — no Earth imagery. Orbital position and camera height are unchanged. Reload to retry local imagery.";
      element("imagery-note").textContent = "Generated graticule / no imagery";
      wake();
    };
    imageryTimer = window.setTimeout(fallback, 12000);
    // Never block controls or the fallback renderer on imagery metadata loading.
    void C.TileMapServiceImageryProvider.fromUrl(
        "/satellite-assets/Assets/Textures/NaturalEarthII/",
        { maximumLevel: 2, credit: new C.Credit("Made with Natural Earth · public-domain reference imagery") },
      ).then((provider: ImageryProvider) => {
      if (disposed || failed || gridActive) return;
      cleanupCallbacks.push(provider.errorEvent.addEventListener(fallback));
      activeViewer.imageryLayers.addImageryProvider(provider);
      metrics.imagery = "natural-earth";
      wake();
    }).catch(fallback);
    if (disposed || failed) return;
    ui.follow.disabled = false;
    const interact = () => { if (!following) { interactionUntil = performance.now() + 450; wake(); } };
    for (const event of ["pointerdown", "pointermove", "pointerup", "wheel", "touchmove"]) {
      activeViewer.canvas.addEventListener(event, interact, { passive: true });
      cleanupCallbacks.push(() => activeViewer.canvas.removeEventListener(event, interact));
    }
    const keyboard = (event: KeyboardEvent) => {
      if (following || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "=", "-"].includes(event.key)) return;
      event.preventDefault();
      const distance = Math.max(100, activeViewer.camera.positionCartographic.height * .08);
      const camera = activeViewer.camera;
      if (event.key === "ArrowUp") camera.moveUp(distance);
      else if (event.key === "ArrowDown") camera.moveDown(distance);
      else if (event.key === "ArrowLeft") camera.moveLeft(distance);
      else if (event.key === "ArrowRight") camera.moveRight(distance);
      else if (event.key === "-") camera.zoomOut(distance);
      else camera.zoomIn(distance);
      interact();
    };
    activeViewer.canvas.addEventListener("keydown", keyboard);
    cleanupCallbacks.push(() => activeViewer.canvas.removeEventListener("keydown", keyboard));
    resizeObserver = new ResizeObserver(wake);
    resizeObserver.observe(element("globe"));
    if (metrics.reducedQuality) element("quality-note").textContent = "Reduced rendering · capped at 15 fps. Hidden tabs do not draw.";
    wake();
  } catch (error) {
    console.error("Isolated Earth renderer initialization failed", error);
    fatal("Earth view could not start.", "WebGL may be disabled or the viewer assets could not load. Enable hardware acceleration, close other graphics-heavy tabs, then retry. Your source simulation is unchanged.");
  } finally { booting = false; }
}
function visibilityChanged() {
  metrics.visible = !document.hidden;
  if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
  else { lastFrame = -Infinity; wake(); updateTelemetry(); }
}
document.addEventListener("visibilitychange", visibilityChanged);
function dispose() {
  if (disposed) return;
  disposed = true;
  cancelAnimationFrame(raf);
  window.clearTimeout(sessionTimer);
  window.clearTimeout(imageryTimer);
  stopSession();
  resizeObserver?.disconnect();
  document.removeEventListener("visibilitychange", visibilityChanged);
  cleanupCallbacks.splice(0).forEach(cleanup => cleanup());
  if (viewer && !viewer.isDestroyed()) viewer.destroy();
  viewer = null;
}
window.addEventListener("pagehide", dispose, { once: true });
window.addEventListener("pageshow", event => { if (event.persisted && disposed) window.location.reload(); });

if (!validId) {
  fatal("No valid orbit session.", "Open a satellite's simulated view from the source map. This link has no valid session identifier; no replacement orbit will be created.");
} else {
  sessionTimer = window.setTimeout(() => {
    if (!state) showStatus("This session is unavailable.", "Keep the source map open or restart its simulation, then open the selected satellite again. Stored state may have expired or browser storage may be blocked.", true);
  }, 8000);
  stopSession = connectSession(id, next => {
    if (disposed || failed) return;
    state = next;
    window.clearTimeout(sessionTimer);
    // Identity is synthetic and validated upstream; textContent avoids HTML injection.
    const satellite = next.satellite as unknown as Record<string, unknown>;
    ui.name.textContent = String(satellite.name ?? satellite.id ?? "Selected satellite");
    updateTelemetry();
    if (!failed) { void boot(); wake(); }
  }, connectionChanged);
}
