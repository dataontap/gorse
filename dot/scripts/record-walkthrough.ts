/**
 * Owner Admin Walkthrough recorder (Task #161).
 *
 * Drives Playwright Chromium through the OXIO admin portal as the seeded
 * `demo-owner@oxio.local` Owner, captures a silent ~60s WebM, transcodes it to
 * MP4 + a poster JPG via FFmpeg, and inserts a fresh `media_assets` row
 * titled "Owner Admin Walkthrough" so it appears in the Library as a
 * published video. Per-stop interactions (scrolling, hovering, clicking
 * common controls) are added so the recording shows live UI rather than a
 * static page.
 *
 * Prerequisites (see scripts/RECORD_WALKTHROUGH.md):
 *   1. Dev server running on http://localhost:5000 with NODE_ENV !== production
 *      AND ENABLE_TEST_LOGIN=1 (so /api/dev/test-login is reachable).
 *   2. Playwright + Chromium installed.
 *   3. ffmpeg available on PATH (Replit nix runtime ships one).
 *
 * Run:
 *   npm run record:walkthrough
 *   # or:
 *   npx tsx scripts/record-walkthrough.ts
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

import { sessionPool } from "@shared/db";
import { writeAssetFileAsync } from "../server/media-storage";

const BASE_URL = process.env.WALKTHROUGH_BASE_URL || "http://localhost:5000";
const TEST_LOGIN_EMAIL = process.env.WALKTHROUGH_EMAIL || "demo-owner@oxio.local";
const ASSET_TITLE = "Owner Admin Walkthrough";
const SEED_KEY = "owner-walkthrough-v1";
const VIDEO_WIDTH = 1280;
const VIDEO_HEIGHT = 720;

interface Step {
  label: string;
  /** Path to navigate to. */
  path: string;
  /** Total dwell time (ms) including the per-action waits inside `interact`. */
  dwellMs: number;
  /** Realistic, page-aware interactions. Each helper is wrapped in try/catch
   *  by the runner so a missing element never aborts the walkthrough. */
  interact?: (page: Page) => Promise<void>;
}

const STEPS: Step[] = [
  {
    label: "Login",
    path: "/login",
    dwellMs: 3500,
    interact: async (page) => {
      // Hover the primary CTA so the recording shows it lit up.
      await hoverFirstVisible(page, [
        'button:has-text("Sign in")',
        'button:has-text("Log in")',
        'a:has-text("Sign in")',
      ]);
      await page.waitForTimeout(800);
    },
  },
  {
    label: "Home",
    path: "/",
    dwellMs: 8000,
    interact: async (page) => {
      await scrollPage(page, { steps: 3, downBy: 250 });
      await hoverFirstVisible(page, ["nav a", "[data-testid='sidebar'] a"]);
      await scrollPage(page, { steps: 2, downBy: -200 });
    },
  },
  {
    label: "Service Templates",
    path: "/admin/service-templates",
    dwellMs: 8500,
    interact: async (page) => {
      await scrollPage(page, { steps: 2, downBy: 220 });
      await hoverFirstVisible(page, [
        'button:has-text("New")',
        'button:has-text("Create")',
        "table tbody tr",
        "[data-testid^='template']",
      ]);
      await scrollPage(page, { steps: 2, downBy: 200 });
    },
  },
  {
    label: "Business Planning",
    path: "/admin/business-planning",
    dwellMs: 8500,
    interact: async (page) => {
      await scrollPage(page, { steps: 3, downBy: 220 });
      await hoverFirstVisible(page, [
        "table tbody tr",
        "[data-testid^='plan']",
        "[role='row']",
      ]);
      await scrollPage(page, { steps: 2, downBy: -180 });
    },
  },
  {
    label: "Brand Management",
    path: "/admin/brand-management",
    dwellMs: 8500,
    interact: async (page) => {
      await scrollPage(page, { steps: 2, downBy: 240 });
      await hoverFirstVisible(page, [
        "[data-testid^='brand']",
        "table tbody tr",
        "article",
      ]);
      await scrollPage(page, { steps: 2, downBy: 200 });
    },
  },
  {
    label: "Media Content",
    path: "/admin/media-content",
    dwellMs: 8500,
    interact: async (page) => {
      await scrollPage(page, { steps: 2, downBy: 220 });
      await hoverFirstVisible(page, [
        "[data-testid^='media']",
        "[data-testid^='asset']",
        "img, video",
        "article",
      ]);
      await scrollPage(page, { steps: 2, downBy: 220 });
    },
  },
  {
    label: "Activity Dashboard",
    path: "/activity-dashboard",
    dwellMs: 8500,
    interact: async (page) => {
      await scrollPage(page, { steps: 3, downBy: 240 });
      await hoverFirstVisible(page, [
        "[data-testid^='kpi']",
        "[data-testid^='metric']",
        "canvas",
        "svg",
      ]);
      await scrollPage(page, { steps: 2, downBy: -200 });
    },
  },
];

function log(msg: string) {
  console.log(`[record-walkthrough] ${msg}`);
}

async function hoverFirstVisible(page: Page, selectors: string[]) {
  for (const sel of selectors) {
    try {
      const handle = page.locator(sel).first();
      if (await handle.isVisible({ timeout: 500 }).catch(() => false)) {
        await handle.hover({ timeout: 1500 }).catch(() => {});
        return;
      }
    } catch {
      // try next
    }
  }
}

async function scrollPage(page: Page, opts: { steps: number; downBy: number }) {
  for (let i = 0; i < opts.steps; i++) {
    await page.mouse.wheel(0, opts.downBy).catch(() => {});
    await page.waitForTimeout(450);
  }
}

async function preflight() {
  const res = await fetch(`${BASE_URL}/login`).catch((e) => {
    throw new Error(`Dev server not reachable at ${BASE_URL}: ${e?.message || e}`);
  });
  if (res.status >= 500) {
    throw new Error(`Dev server returned ${res.status} for /login`);
  }
  const probe = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: TEST_LOGIN_EMAIL }),
  });
  if (probe.status === 404) {
    throw new Error(
      "/api/dev/test-login returned 404. Start the dev server with " +
        "ENABLE_TEST_LOGIN=1 and NODE_ENV != production.",
    );
  }
  if (!probe.ok) {
    throw new Error(`/api/dev/test-login pre-check failed: ${probe.status} ${await probe.text()}`);
  }
  return probe;
}

async function loginAndGetCookies(): Promise<{ name: string; value: string; domain: string; path: string }[]> {
  const res = await fetch(`${BASE_URL}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: TEST_LOGIN_EMAIL }),
  });
  if (!res.ok) {
    throw new Error(`dev test-login failed: ${res.status} ${await res.text()}`);
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("dev test-login did not return a Set-Cookie header");
  }
  const url = new URL(BASE_URL);
  const cookies: { name: string; value: string; domain: string; path: string }[] = [];
  const rawCookies = setCookie.split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
  for (const raw of rawCookies) {
    const [pair] = raw.split(";");
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;
    cookies.push({ name, value, domain: url.hostname, path: "/" });
  }
  if (!cookies.find((c) => c.name === "connect.sid")) {
    throw new Error("dev test-login did not set a connect.sid cookie");
  }
  return cookies;
}

async function recordWebm(): Promise<{ webmPath: string; cleanup: () => void }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "walkthrough-"));
  log(`recording into ${tmpDir}`);

  const cookies = await loginAndGetCookies();
  log(`obtained ${cookies.length} session cookie(s)`);

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  try {
    browser = await chromium.launch({ args: ["--no-sandbox"] });
    context = await browser.newContext({
      viewport: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
      recordVideo: { dir: tmpDir, size: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT } },
      deviceScaleFactor: 1,
    });
    await context.addCookies(cookies);

    const page: Page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(20_000);

    for (const step of STEPS) {
      const target = `${BASE_URL}${step.path}`;
      log(`→ ${step.label} (${step.path})`);
      const stepStarted = Date.now();
      try {
        await page.goto(target, { waitUntil: "domcontentloaded" });
      } catch (err: any) {
        log(`  goto failed for ${step.path}: ${err?.message || err} — continuing`);
      }
      await page
        .waitForLoadState("networkidle", { timeout: 5_000 })
        .catch(() => {});

      // Move the mouse into view so subsequent hovers register meaningfully.
      await page.mouse.move(VIDEO_WIDTH / 2, VIDEO_HEIGHT / 3).catch(() => {});

      if (step.interact) {
        try {
          await step.interact(page);
        } catch (err: any) {
          log(`  interact failed for ${step.label}: ${err?.message || err} — continuing`);
        }
      }

      // Top up the remaining dwell so each step is at least `dwellMs` long
      // even when interactions complete quickly.
      const elapsed = Date.now() - stepStarted;
      const remaining = step.dwellMs - elapsed;
      if (remaining > 0) {
        await page.waitForTimeout(remaining);
      }
    }

    const videoHandle = page.video();
    await context.close();
    context = null;
    if (!videoHandle) throw new Error("no video handle was produced");
    const webmPath = await videoHandle.path();
    return {
      webmPath,
      cleanup: () => {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      },
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}

function resolveFfmpeg(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ffStatic = require("ffmpeg-static") as string | null;
    if (ffStatic && fs.existsSync(ffStatic)) return ffStatic;
  } catch {}
  return "ffmpeg";
}

function runFfmpeg(args: string[]) {
  const bin = resolveFfmpeg();
  log(`ffmpeg ${args.join(" ")}`);
  const r = spawnSync(bin, args, { stdio: ["ignore", "inherit", "inherit"] });
  if (r.status !== 0) {
    throw new Error(`ffmpeg exited with status ${r.status}`);
  }
}

interface Transcoded { mp4Path: string; thumbPath: string; durationSeconds: number }

async function transcode(webmPath: string, outDir: string): Promise<Transcoded> {
  fs.mkdirSync(outDir, { recursive: true });
  const mp4Path = path.join(outDir, "owner-admin-walkthrough.mp4");
  const thumbPath = path.join(outDir, "owner-admin-walkthrough-thumbnail.jpg");

  runFfmpeg([
    "-y",
    "-i", webmPath,
    "-an",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-preset", "veryfast",
    "-crf", "23",
    "-movflags", "+faststart",
    mp4Path,
  ]);

  // Probe duration so the DB row reflects the actual length, not just
  // the sum of dwell times.
  const probe = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", mp4Path],
    { encoding: "utf8" },
  );
  let durationSeconds = 0;
  if (probe.status === 0) {
    durationSeconds = Math.round(parseFloat((probe.stdout || "0").trim()) || 0);
  }

  const thumbAt = Math.max(1, Math.min(12, Math.floor(durationSeconds / 4) || 12));
  runFfmpeg([
    "-y",
    "-ss", String(thumbAt),
    "-i", mp4Path,
    "-frames:v", "1",
    "-q:v", "3",
    thumbPath,
  ]);

  return { mp4Path, thumbPath, durationSeconds };
}

async function ingestIntoMediaLibrary(
  mp4Path: string,
  thumbPath: string,
  durationSeconds: number,
): Promise<string> {
  const mp4Bytes = fs.readFileSync(mp4Path);
  const thumbBytes = fs.readFileSync(thumbPath);
  const mp4Filename = "owner-admin-walkthrough.mp4";
  const thumbFilename = "owner-admin-walkthrough-thumbnail.jpg";

  // Idempotency: drop any prior asset with our seed key (or matching title).
  // Use the regular pg Pool (`sessionPool`) instead of drizzle's neon-http
  // `db.execute` — the latter intermittently returns a null `rows` field
  // against the local helium-proxied DB and crashes inside the neon driver.
  const existing = await sessionPool.query<{ id: string }>(
    `SELECT id
       FROM media_assets
      WHERE (generation_params->>'seedKey') = $1 OR title = $2`,
    [SEED_KEY, ASSET_TITLE],
  );
  if (existing.rows.length > 0) {
    log(`removing ${existing.rows.length} prior walkthrough asset(s)`);
    for (const row of existing.rows) {
      await sessionPool.query(`DELETE FROM media_assets WHERE id = $1`, [row.id]);
    }
  }

  const newId = randomUUID();
  const storageKey = path.posix.join("media", newId, mp4Filename);
  const thumbnailKey = path.posix.join("media", newId, thumbFilename);

  const description =
    "Silent ~60s screen recording of the OXIO admin portal walkthrough: " +
    "Login → Home → Service Templates → Business Planning → Brand Management → Media Content → Activity Dashboard. " +
    "Recorded headlessly by scripts/record-walkthrough.ts.";
  const prompt =
    "Owner Admin Walkthrough: Login → Home → Service Templates → Business Planning → " +
    "Brand Management → Media Content → Activity Dashboard.";
  const generationParams = {
    seedKey: SEED_KEY,
    width: VIDEO_WIDTH,
    height: VIDEO_HEIGHT,
    steps: STEPS.map((s) => ({ label: s.label, path: s.path, dwellMs: s.dwellMs })),
    recordedAt: new Date().toISOString(),
    account: TEST_LOGIN_EMAIL,
  };

  // INSERT the parent row FIRST so the subsequent media_blobs writes don't
  // hit the FK violation that `persistBlob` silently swallows. The asset is
  // marked `ready` and `is_published` immediately because the file bytes
  // are already on the local filesystem (we wrote them above) and will be
  // written to disk + media_blobs in the next step.
  await sessionPool.query(
    `INSERT INTO media_assets (
        id, title, description, prompt, media_type, provider, status,
        storage_key, thumbnail_key, mime_type, size_bytes, duration_seconds,
        generation_params, is_published, published_at
     ) VALUES (
        $1, $2, $3, $4, 'video', 'playwright-walkthrough-recorder', 'ready',
        $5, $6, 'video/mp4', $7, $8,
        $9::jsonb, true, NOW()
     )`,
    [
      newId,
      ASSET_TITLE,
      description,
      prompt,
      storageKey,
      thumbnailKey,
      mp4Bytes.length,
      durationSeconds,
      JSON.stringify(generationParams),
    ],
  );

  // Now persist disk + media_blobs. The FK is satisfied so blobs land in DB.
  await writeAssetFileAsync(newId, mp4Filename, mp4Bytes);
  await writeAssetFileAsync(newId, thumbFilename, thumbBytes);

  return newId;
}

async function verifyIngest(id: string) {
  const cookies = await loginAndGetCookies();
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const fetchOpts = { headers: { Cookie: cookieHeader } };
  const checks = [
    { url: `${BASE_URL}/api/media/${id}`,           expectCType: "application/json" },
    { url: `${BASE_URL}/api/media/${id}/file`,      expectCType: "video/mp4" },
    { url: `${BASE_URL}/api/media/${id}/thumbnail`, expectCType: "image/" },
  ];
  for (const c of checks) {
    const r = await fetch(c.url, fetchOpts);
    const ct = r.headers.get("content-type") || "";
    if (!r.ok || !ct.startsWith(c.expectCType)) {
      throw new Error(
        `verify failed: ${c.url} -> HTTP ${r.status} ctype=${ct}`,
      );
    }
    log(`  ✓ ${c.url} -> ${r.status} ${ct}`);
  }
}

async function main() {
  log(`base url: ${BASE_URL}`);
  await preflight();

  const { webmPath, cleanup } = await recordWebm();
  log(`raw webm: ${webmPath} (${fs.statSync(webmPath).size} bytes)`);

  const outDir = path.join(process.cwd(), "uploads", "walkthrough-tmp");
  let mp4Path: string;
  let thumbPath: string;
  let durationSeconds: number;
  try {
    ({ mp4Path, thumbPath, durationSeconds } = await transcode(webmPath, outDir));
    log(`mp4: ${mp4Path} (${fs.statSync(mp4Path).size} bytes, ${durationSeconds}s)`);
    log(`thumbnail: ${thumbPath} (${fs.statSync(thumbPath).size} bytes)`);
  } finally {
    cleanup();
  }

  const id = await ingestIntoMediaLibrary(mp4Path, thumbPath, durationSeconds);
  log(`ingested as media asset ${id} (title: "${ASSET_TITLE}")`);

  // Tidy up the staging files now that the bytes live under uploads/media/<id>/.
  try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}

  log("verifying live endpoints…");
  await verifyIngest(id);

  log("done");
}

main().then(
  async () => {
    try { await sessionPool.end(); } catch {}
    process.exit(0);
  },
  async (err) => {
    console.error("[record-walkthrough] FAILED:", err);
    try { await sessionPool.end(); } catch {}
    process.exit(1);
  },
);
