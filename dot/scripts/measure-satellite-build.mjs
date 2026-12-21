// Build with NODE_ENV=production npm run build before each measurement.
// Capture --baseline before changes; then --compare <baseline.json>.
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
const root = "dist/public";
const walk = p => fs.readdirSync(p, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(path.join(p, e.name)) : [path.join(p, e.name)]);
const files = walk(root);
const size = p => ({ path: p, bytes: fs.statSync(p).size, gzip: gzipSync(fs.readFileSync(p)).length });
const entryFiles = (html, includeDynamic = false) => {
  const seen = new Set();
  const visit = p => {
    if (seen.has(p) || !fs.existsSync(p)) return;
    seen.add(p);
    const text = fs.readFileSync(p, "utf8");
    // Static imports only: dynamic Cesium import is deliberately excluded.
    const refs = p.endsWith(".html")
      ? [...text.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(m => root + m[1])
      : [...text.matchAll(/(?:from|import)\s*["'](\.\/[^"']+\.js)["']/g)].map(m => path.join(path.dirname(p), m[1]));
    refs.forEach(visit);
    if (includeDynamic && p.endsWith(".js")) {
      for (const m of text.matchAll(/import\(["'](\.\/[^"']+\.js)["']\)/g)) visit(path.join(path.dirname(p), m[1]));
    }
  };
  visit(path.join(root, html));
  return [...seen].map(size);
};
const main = entryFiles("index.html", true);
const viewer = fs.existsSync(path.join(root, "satellite-view.html")) ? entryFiles("satellite-view.html") : [];
const result = {
  measuredAt: new Date().toISOString(),
  totalDeployedBytes: files.reduce((n, p) => n + fs.statSync(p).size, 0),
  main, mainJsGzip: main.filter(x => x.path.endsWith(".js")).reduce((n, x) => n + x.gzip, 0),
  viewerEntry: viewer,
  cesium: files.filter(p => /\/Cesium-[^/]+\.js$/.test(p)).map(size),
  resourceBytes: files.filter(p => p.includes("/satellite-assets/")).reduce((n, p) => n + fs.statSync(p).size, 0),
};
if (process.argv[2] === "--compare") {
  const baseline = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
  // Supports the pre-change snapshot captured before adding this script.
  const baselineJs = baseline.mainJsGzip ?? baseline.js.reduce((n, x) => n + x.gzip, 0);
  result.mainJsDeltaGzip = result.mainJsGzip - baselineJs;
  result.deployedGrowthBytes = result.totalDeployedBytes - (baseline.totalDeployedBytes ?? baseline.bytes);
  result.mainBudgetPass = result.mainJsDeltaGzip <= 20000;
}
console.log(JSON.stringify(result, null, 2));
