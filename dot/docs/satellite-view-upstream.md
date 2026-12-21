# Isolated orbit viewer: upstream and provider audit

## Scope and provenance

Audited `bilawalsidhu/gods-eye-view` at exact revision
`064d51f7be2675f1c69e16068e9c49d1a60144d1`.

Inspected directly at that revision:

- `src/app/viewer.js`: `createApplicationViewer` disables stock controls, accepts a caller-owned credit container, constructs a Cesium Viewer and destroys it on initialization failure. These are the selectively adapted patterns in `client/src/satellite-view/main.ts`.
- `src/camera.js`: `Cartesian3.fromDegrees` plus `camera.setView` and radian orientation are the minimal camera patterns used. No presets, fly-in, delayed descent or city-level camera movements were retained.
- `package.json`: upstream uses Cesium and numerous unrelated dependencies. No upstream dependency graph, package, integration wrapper or additional dependency was imported. Parent owns this application's exact Cesium pin.
- `LICENSE`: source-code MIT grant, with explicit exclusions for datasets, models and third-party runtime sources.

The adapted implementation differs deliberately: read-only shared synthetic session geometry, no external services, ellipsoid terrain, local Natural Earth reference imagery, no effects, capped custom render loop, hidden-tab suspension, optional lower resolution and accessible native controls. No upstream dataset, local-data directory, model, real satellite propagation, Google layer, feed, tracking utility or proprietary asset was downloaded or copied into the application.

## Imagery decision

Natural Earth terms were verified directly at
<https://www.naturalearthdata.com/about/terms-of-use/>.
They state all versions of Natural Earth raster and vector data are public domain and explicitly permit commercial use. The chosen assets are the Cesium engine's bundled `Assets/Textures/NaturalEarthII` tiles, served locally under `/satellite-assets/Assets/Textures/NaturalEarthII/`. Attribution remains visible: “Made with Natural Earth.” These are static reference textures, not current imagery, satellite video, terrain, or commercial high-resolution photography.

No remote provider is activated and no credentials are required. The Cesium Viewer starts with `baseLayer: false` and explicit `EllipsoidTerrainProvider`; no default Ion, Bing or world-terrain layer is constructed. Skybox and atmosphere are disabled. A missing tile, metadata failure, or 12-second provider-load timeout replaces imagery with Cesium's generated `GridImageryProvider` and an explicit “no imagery” notice. Future providers must be separately audited and are not implemented.

Cesium 1.127.0 is pinned with engine 15.0.0 and widgets 11.0.0; zip.js is constrained to 2.7.57 because later exports removed the engine's zip-no-worker entry. The build copies Cesium LICENSE.md, ThirdParty.json and this notice into satellite-assets. Do not substitute unrelated upstream imagery or datasets into the assets directory.

The viewer-only CSP permits `unsafe-eval`: the bundled Knockout UI dependency uses indirect eval to obtain the global object. `wasm-unsafe-eval` alone does not cover this. Ordinary app routes do not inherit this exception. Inline scripts are allowed only in development for Vite's injected preamble; production permits same-origin scripts only. No third-party imagery host is allowed. The bundled NaturalEarthII imagery is low resolution and visibly blurry at 520 km; this is disclosed in the viewer, not presented as high-resolution satellite observation.

## Parent integration contract

- Standalone `client/satellite-view.html`, module entry `client/src/satellite-view/main.ts`; no main React app imported.
- Install and pin Cesium, include this HTML as a separate production build input, and serve it explicitly rather than through the main SPA fallback. Include the viewer CSS/engine chunks only on this entry.
- Serve pinned engine `Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` resources under `/satellite-assets/`; Cesium `buildModuleUrl.setBaseUrl` is configured before viewer construction. All imagery requests are same-origin.
- Supply `client/src/lib/satellite-session.ts` with the delegated session interface/functions. Session UUID is the sole URL hash value. BroadcastChannel name is `satellite-orbit:<uuid>`. Viewer only sends `{type:"hello"}`; source owns state and heartbeats. No subscriber identity, credentials or arbitrary endpoints travel in the URL.
- Accepted state must validate, match UUID, and increase sequence. Storage is validated recovery state, not a heartbeat. `alive` establishes liveness after validated recovery; `closed` or about seven seconds without heartbeat marks detached. Viewer continues the last clock to its configured duration and never writes session storage or source controls. Reload/restart is explicit.
- A matching validated state resumes after initial waiting; a malformed URL never initializes the engine. A missing session displays restart instructions. Read-only playback is explicit; manual exploration restores the exact configured orbit height on return.
- Follow camera height is `altitudeKm * 1000` above WGS84 ellipsoid, not above terrain. Heading zero, pitch −π/2, roll zero. There is no automatic descent.
- Rendering is manually scheduled, capped at 30 fps or 15 fps in reduced quality. Lower quality defaults on narrow screens, reduced-motion preference or at most four logical CPUs. Static paused scenes stop drawing once local tiles settle; interaction, resize, source updates and tile arrival request frames. Hidden pages cancel their frame scheduler without changing the logical clock. Page teardown disconnects channel/listeners/observer, cancels timers and destroys Cesium.
- Parent owns route security headers: allow same-origin resources, required Cesium workers, and any necessary `blob:` worker policy narrowly on this entry. Do not permit arbitrary third-party services. Local CSS uses installed system fonts, not web-font requests.

## Observability and verification boundary

`window.__satelliteMetrics` exposes render frame count, first rendered frame latency, first useful frame latency, latest render timestamp, mode, quality, visibility, connection, imagery source, errors and `sample()`. First useful frame is recorded only after an installed imagery/graticule layer has rendered and globe tiles have settled. Latencies begin at viewer module execution, not navigation; use Navigation/Resource Timing alongside these fields for cold end-to-end timing. `sample()` includes same-origin asset resource timings and transfer/encoded sizes. It does not claim hardware CPU or GPU measurements.

No tests, builds, browser runs or performance measurements were executed by the frontend delegate, as requested. Parent must verify exact pinned API compatibility, dev/production asset paths, all synchronization workflows, accessibility, WebGL fallback, hidden/paused frame counts, transfer sizes, baseline main-bundle delta, deployment growth and desktop/mobile CPU/memory/frame-rate behavior. No estimate is presented as a measurement.

## Preserved upstream MIT notice

MIT License

Copyright (c) 2026 Bilawal Sidhu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Upstream's notice explicitly limits this grant to code; third-party data and models retain their own terms. No excluded data/models are used here.
