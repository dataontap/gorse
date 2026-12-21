#!/usr/bin/env node
/**
 * Re-render the OXIO features infographics (Task #165)
 * ----------------------------------------------------
 * The English and Spanish OXIO features infographics live as static HTML
 * in `exports/` and are committed alongside their pre-rendered 1400x1800
 * JPG twins (one copy in `exports/` for downloadable hand-off, one in
 * `client/public/` so the app can serve it directly).
 *
 * Whenever the HTML copy or styling changes, both JPGs need to be
 * regenerated to stay in sync. This script does that in one command:
 *
 *   node scripts/render-infographic.mjs
 *
 * It uses headless Chromium (via `puppeteer-core`) to load each HTML file
 * at exactly 1400x1800, screenshot it as a high-quality JPG, and write the
 * result to both the `exports/` and `client/public/` copies so they always
 * match.
 *
 * Chromium binary lookup order:
 *   1. $PUPPETEER_EXECUTABLE_PATH (override for CI / non-Replit hosts)
 *   2. $CHROMIUM_PATH
 *   3. `which chromium` / `which chromium-browser` / `which google-chrome`
 *
 * Add a new infographic by appending an entry to TARGETS below.
 */

import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const WIDTH = 1400;
const HEIGHT = 1800;
const JPEG_QUALITY = 92;

const TARGETS = [
  {
    label: "OXIO features infographic (EN)",
    htmlSource: "exports/oxio-features-infographic.html",
    outputs: [
      "exports/oxio-features-infographic.jpg",
      "client/public/oxio-features-infographic.jpg",
    ],
  },
  {
    label: "OXIO features infographic (ES)",
    htmlSource: "exports/oxio-features-infographic-es.html",
    outputs: [
      "exports/oxio-features-infographic-es.jpg",
      "client/public/oxio-features-infographic-es.jpg",
    ],
  },
];

function findChromium() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROMIUM_PATH,
  ].filter(Boolean);

  for (const which of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    try {
      const found = execSync(`command -v ${which}`, { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
      if (found) candidates.push(found);
    } catch {
      // not on PATH, keep looking
    }
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }

  throw new Error(
    "Could not find a Chromium binary. Install one (e.g. `chromium` from nixpkgs) " +
      "or set PUPPETEER_EXECUTABLE_PATH to a Chromium/Chrome executable."
  );
}

async function renderOne(browser, target) {
  const htmlAbs = path.join(repoRoot, target.htmlSource);
  if (!existsSync(htmlAbs)) {
    throw new Error(`HTML source not found: ${target.htmlSource}`);
  }

  const page = await browser.newPage();
  try {
    await page.setViewport({
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
    });

    await page.goto(pathToFileURL(htmlAbs).href, {
      waitUntil: "networkidle0",
      timeout: 30_000,
    });

    // Make sure web fonts (if any) and layout have settled before snapping.
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
    });

    const buffer = await page.screenshot({
      type: "jpeg",
      quality: JPEG_QUALITY,
      clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
    });

    const { writeFile, mkdir } = await import("node:fs/promises");
    for (const out of target.outputs) {
      const outAbs = path.join(repoRoot, out);
      await mkdir(path.dirname(outAbs), { recursive: true });
      await writeFile(outAbs, buffer);
      console.log(`  wrote ${out} (${buffer.length.toLocaleString()} bytes)`);
    }
  } finally {
    await page.close();
  }
}

async function main() {
  const executablePath = findChromium();
  console.log(`Using Chromium at: ${executablePath}`);

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
    ],
  });

  try {
    for (const target of TARGETS) {
      console.log(`\nRendering: ${target.label}`);
      console.log(`  source : ${target.htmlSource}`);
      await renderOne(browser, target);
    }
    console.log("\nDone. All infographics re-rendered.");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("\nFailed to render infographic(s):");
  console.error(err);
  process.exit(1);
});
