/** Browser/encoder half of the standalone synthetic recorder. Never mounted by the serving app. */
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { checkedScenario, screenSelector } from "./walkthrough-contract";
import { getDevTestLoginEmails, DEMO_OWNER_EMAIL } from "./special-access";


const VIDEO_WIDTH = 1280;
const VIDEO_HEIGHT = 720;

export interface CaptureAvailability {
  available: boolean;
  reason?: string;
  checks?: {
    testLogin: boolean;
    chromium: boolean;
    playwrightFfmpeg: boolean;
    ffmpeg: boolean;
    ffprobe: boolean;
  };
}

const nodeRequire = createRequire(import.meta.url);

function commandReady(command: string): boolean {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

function resolveFfprobe(): string {
  try {
    const probe = nodeRequire("ffprobe-static")?.path as string | undefined;
    if (probe && fs.existsSync(probe)) return probe;
  } catch {}
  return "ffprobe";
}

function resolvePlaywrightFfmpeg(): string | undefined {
  try {
    const registry = nodeRequire(path.join(path.dirname(nodeRequire.resolve("playwright-core/package.json")), "lib/server/registry/index.js")).registry;
    const executable = registry?.findExecutable("ffmpeg")?.executablePath() as string | undefined;
    if (executable && fs.existsSync(executable)) return executable;
  } catch {}
  return undefined;
}

/** Actionable, fail-closed preflight used before a run is inserted. */
export function captureAvailability(): CaptureAvailability {
  const checks = {
    testLogin: false,
    chromium: false,
    playwrightFfmpeg: false,
    ffmpeg: false,
    ffprobe: false,
  };
  if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1") {
    return {
      available: false,
      reason:
        "Walkthrough capture is disabled in production: use a development instance with ENABLE_TEST_LOGIN=1.",
      checks,
    };
  }
  if (process.env.ENABLE_TEST_LOGIN !== "1") {
    return {
      available: false,
      reason:
        "Dev test-login gate is off. Set ENABLE_TEST_LOGIN=1 on a development instance.",
      checks,
    };
  }
  checks.testLogin = true;
  const chromiumPath = resolveChromium();
  checks.chromium = !!chromiumPath;
  checks.playwrightFfmpeg = !!resolvePlaywrightFfmpeg();
  const ffmpeg = resolveFfmpeg();
  checks.ffmpeg = commandReady(ffmpeg);
  const ffprobe = resolveFfprobe();
  checks.ffprobe = commandReady(ffprobe);
  const missing = Object.entries(checks).filter(([, ready]) => !ready).map(([name]) => name);
  if (missing.length) {
    const remedies = [
      !checks.chromium ? "install Playwright Chromium or set CHROMIUM_PATH" : null,
      !checks.playwrightFfmpeg ? "run `npx playwright install ffmpeg`" : null,
      !checks.ffmpeg || !checks.ffprobe ? "install ffmpeg/ffprobe" : null,
    ].filter(Boolean);
    return {
      available: false,
      reason: `Walkthrough capture readiness failed: missing or unusable ${missing.join(", ")}. To fix: ${remedies.join("; ")}; then retry.`,
      checks,
    };
  }
  return { available: true, checks };
}

function log(msg: string) {
  console.log(`[walkthrough-capture] ${msg}`);
}

function resolveChromium(): string | undefined {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  try {
    const p = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    if (p && fs.existsSync(p)) return p;
  } catch {}
  try {
    const p = nodeRequire("playwright").chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return undefined;
}

function resolveFfmpeg(): string {
  try {
    const ffStatic = nodeRequire("ffmpeg-static") as string | null;
    if (ffStatic && fs.existsSync(ffStatic)) return ffStatic;
  } catch {}
  return "ffmpeg";
}

function runFfmpeg(args: string[]) {
  const r = spawnSync(resolveFfmpeg(), args, { stdio: ["ignore", "ignore", "pipe"] });
  if (r.status !== 0) {
    const stderr = (r.stderr || "").toString().slice(-500);
    throw new Error(`ffmpeg exited with status ${r.status}: ${stderr}`);
  }
}

async function loginAndGetCookies(email: string, origin: string): Promise<
  { name: string; value: string; domain: string; path: string }[]
> {
  const res = await fetch(`${origin}/api/dev/test-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (res.status === 404) {
    throw new Error("Dev test-login gate is unavailable (404). Capture refused.");
  }
  if (!res.ok) {
    throw new Error(`dev test-login failed: ${res.status} ${await res.text()}`);
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("dev test-login did not return a Set-Cookie header");
  const url = new URL(origin);
  const cookies: { name: string; value: string; domain: string; path: string }[] = [];
  for (const raw of setCookie.split(/,(?=\s*[A-Za-z0-9_\-]+=)/)) {
    const [pair] = raw.split(";");
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    if (!name) continue;
    cookies.push({ name, value: pair.slice(eq + 1).trim(), domain: url.hostname, path: "/" });
  }
  if (!cookies.find((c) => c.name === "connect.sid")) {
    throw new Error("dev test-login did not set a connect.sid cookie");
  }
  return cookies;
}

interface RecordingResult {
  webmPath: string;
  screenshots: Buffer[]; // one PNG per step, in order
  cleanup: () => void;
}

/**
 * The ONLY account a capture may log in as: the seeded demo owner. There is
 * deliberately no fallback to other allowlisted addresses — a custom
 * DEV_TEST_LOGIN_EMAILS could contain real operator accounts, and recording
 * one would put real PII into persistent walkthrough footage. Fail closed.
 */
export function resolveDemoCaptureEmail(): string | null {
  const allowed = getDevTestLoginEmails();
  return allowed.includes(DEMO_OWNER_EMAIL) ? DEMO_OWNER_EMAIL : null;
}

async function recordScenario(scenario: ReturnType<typeof checkedScenario>, origin: string): Promise<RecordingResult> {
  // Only ever log in as the seeded demo owner account (never a fallback).
  const demoEmail = resolveDemoCaptureEmail();
  if (!demoEmail) {
    throw new Error(
      `Capture refused: seeded demo account ${DEMO_OWNER_EMAIL} is not in the dev test-login allowlist; refusing to record any other account`,
    );
  }

  const { chromium } = await import("playwright");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "walkthrough-"));
  const cookies = await loginAndGetCookies(demoEmail, origin);

  let browser: any = null;
  let context: any = null;
  try {
    browser = await chromium.launch({
      executablePath: resolveChromium(),
      args: ["--no-sandbox"],
    });
    context = await browser.newContext({
      viewport: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
      recordVideo: { dir: tmpDir, size: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT } },
      deviceScaleFactor: 1, serviceWorkers: "block",
    });
    await context.route("**/*", (route: any) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addCookies(cookies);

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(20_000);

    // Subscriber/admin scenarios: apply the session-scoped role-view override
    // so the demo owner session renders the target role's experience without
    // ever logging in as a real subscriber.
    if (scenario.role === "user" || scenario.role === "tester" || scenario.role === "admin") {
      const rv = await page.request.post(`${origin}/api/auth/role-view`, {
        data: { role: scenario.role },
      });
      if (!rv.ok()) {
        throw new Error(`role-view override to '${scenario.role}' failed: ${rv.status()}`);
      }
    }

    const screenshots: Buffer[] = [];
    for (const step of scenario.steps) {
      const target = `${origin}${step.path}`;
      log(`→ ${scenario.slug}: ${step.label} (${step.path})`);
      const started = Date.now();
      const response = await page.goto(target, { waitUntil: "domcontentloaded" });
      if (!response?.ok()) throw new Error("Step navigation failed");
      const screen = screenSelector(step.path, scenario.role);
      await page.locator(screen.selector).first().waitFor({state:"visible"});
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      const identity = await page.request.get(`${origin}/api/auth/user`);
      if (!identity.ok() || (await identity.json()).role !== scenario.role || page.url() !== origin + screen.path) throw new Error("Unexpected step identity or route");
      await page.mouse.move(VIDEO_WIDTH / 2, VIDEO_HEIGHT / 3).catch(() => {});

      // Only local reviewed interactions; never execute selectors from a request.
      if (step.scroll) {
        const per = Math.trunc(step.scroll / 3) || step.scroll;
        for (let i = 0; i < 3 && per !== 0; i++) {
          await page.mouse.wheel(0, per).catch(() => {});
          await page.waitForTimeout(400);
        }
      }

      if (step.path === "/me/plans") {
        const customize = page.locator('[data-testid^="button-customize-"]').first();
        await customize.scrollIntoViewIfNeeded();
      }
      // Screenshot after the page settled and interactions ran.
      if (page.url() !== origin + screen.path || !await page.locator(screen.selector).first().isVisible()) throw new Error("Step changed before capture");
      screenshots.push(await page.screenshot({ type: "png" }));

      const dwell = step.dwellMs ?? 6000;
      const remaining = dwell - (Date.now() - started);
      if (remaining > 0) await page.waitForTimeout(remaining);
    }

    const videoHandle = page.video();
    await context.close();
    context = null;
    if (!videoHandle) throw new Error("no video handle was produced");
    const webmPath = await videoHandle.path();
    return {
      webmPath,
      screenshots,
      cleanup: () => {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      },
    };
  } catch (error) {
    fs.rmSync(tmpDir, {recursive:true, force:true}); throw error;
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}

interface Transcoded { mp4: Buffer; poster: Buffer; durationSeconds: number }

function transcode(webmPath: string): Transcoded {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "walkthrough-out-"));
  try {
    const mp4Path = path.join(outDir, "walkthrough.mp4");
    const posterPath = path.join(outDir, "walkthrough-thumbnail.jpg");
    runFfmpeg([
      "-y", "-i", webmPath, "-an",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-preset", "veryfast", "-crf", "23",
      "-movflags", "+faststart",
      mp4Path,
    ]);
    let durationSeconds = 0;
    const probe = spawnSync(
      resolveFfprobe(),
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", mp4Path],
      { encoding: "utf8" },
    );
    if (probe.status === 0) {
      durationSeconds = Math.round(parseFloat((probe.stdout || "0").trim()) || 0);
    }
    const thumbAt = Math.max(1, Math.min(12, Math.floor(durationSeconds / 4) || 1));
    runFfmpeg(["-y", "-ss", String(thumbAt), "-i", mp4Path, "-frames:v", "1", "-q:v", "3", posterPath]);
    return {
      mp4: fs.readFileSync(mp4Path),
      poster: fs.readFileSync(posterPath),
      durationSeconds,
    };
  } finally {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
  }
}


// This entry point is used by the standalone recorder, never the serving app.
export async function captureFixture(raw: unknown, origin: string, processing = async () => {}) {
  const scenario = checkedScenario(raw);
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !captureAvailability().available) throw new Error("Synthetic recorder unavailable");
  const recording = await recordScenario(scenario, origin);
  try { await processing(); return {...transcode(recording.webmPath), screenshots:recording.screenshots}; }
  finally { recording.cleanup(); }
}
