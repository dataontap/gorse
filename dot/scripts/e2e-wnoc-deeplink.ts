/**
 * WNOC deep-link post-login return E2E (Task #507).
 *
 * Task #504 preserves an intended /wnoc/<tab> URL across the login round-trip:
 * RoleRoute stashes it in sessionStorage ("postLoginReturnTo") when an
 * unauthenticated visitor hits a guarded route, and PostLoginReturn (App.tsx)
 * replays it once the user is signed in and lands on "/". This script drives
 * real Playwright Chromium through that flow, cold (no cookies) each time:
 *
 *   1. /wnoc/network  -> login -> Network tab active, URL /wnoc/network
 *   2. /wnoc (bare)   -> login -> default (Intelligence) tab active
 *   3. /wnoc/bogus    -> login -> falls back to default tab without erroring
 *
 * Sign-in is performed IN-PAGE (fetch to the dev-only test-login, then
 * window.location.href = "/") to mirror the email/password flow's full-page
 * reload — the critical property is that sessionStorage must survive the
 * navigation and PostLoginReturn must consume it after auth.
 *
 * Prerequisites: dev server on :5000 with ENABLE_TEST_LOGIN=1 (the standard
 * `Start application` workflow), Nix chromium on PATH.
 *
 * Run: npx tsx scripts/e2e-wnoc-deeplink.ts
 */

import { execSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:5000";

function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

/** Sign in from the current page without losing sessionStorage, then follow
 * the same full-page navigation to "/" the password login performs. */
async function signInFromLoginPage(page: Page) {
  const status = await page.evaluate(async () => {
    const res = await fetch("/api/dev/test-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return res.status;
  });
  if (status !== 200) {
    fail(`test-login returned ${status} — start the dev server with ENABLE_TEST_LOGIN=1`);
  }
  await Promise.all([
    page.waitForLoadState("load"),
    page.evaluate(() => {
      window.location.href = "/";
    }),
  ]);
}

async function runScenario(
  browser: Browser,
  name: string,
  entryPath: string,
  expected: { path: string; activeTabTestId: string },
) {
  // Fresh context = cold, unauthenticated visitor with empty storage.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    const msg = String(err);
    // Vite's dev-only HMR client throws "ws://localhost:undefined" WebSocket
    // errors under the proxied preview; unrelated to app behavior.
    if (msg.includes("Failed to construct 'WebSocket'")) return;
    pageErrors.push(msg);
  });

  try {
    // 1. Cold deep link: RoleRoute should bounce us to /login and stash the URL.
    await page.goto(`${BASE_URL}${entryPath}`, { waitUntil: "networkidle" });
    await page
      .waitForURL("**/login", { timeout: 15000 })
      .catch(() => fail(`${name}: unauthenticated visit to ${entryPath} did not redirect to /login (at ${page.url()})`));
    const stashed = await page.evaluate(() => sessionStorage.getItem("postLoginReturnTo"));
    if (stashed !== entryPath) {
      fail(`${name}: expected sessionStorage postLoginReturnTo="${entryPath}", got ${JSON.stringify(stashed)}`);
    }

    // 2. Sign in (full-page reload to "/", like the password flow).
    await signInFromLoginPage(page);

    // 3. PostLoginReturn should replay the stashed URL.
    await page
      .waitForURL(`**${expected.path}`, { timeout: 15000 })
      .catch(() => fail(`${name}: after login expected URL ${expected.path}, got ${page.url()}`));

    // 4. The right tab must be active on the WNOC page.
    await page
      .waitForSelector('[data-testid="page-wnoc"]', { timeout: 15000 })
      .catch(() => fail(`${name}: WNOC page did not render after login (at ${page.url()})`));
    const tab = page.locator(`[data-testid="${expected.activeTabTestId}"]`);
    await tab.waitFor({ state: "visible", timeout: 15000 })
      .catch(() => fail(`${name}: tab trigger ${expected.activeTabTestId} not found`));
    // NOTE: each TabsTrigger is wrapped in a TooltipTrigger, whose own
    // data-state (open/closed) shadows the tab's active/inactive state, so we
    // assert on aria-selected instead.
    const selected = await tab.getAttribute("aria-selected");
    if (selected !== "true") {
      fail(`${name}: expected ${expected.activeTabTestId} to be active, aria-selected=${selected}`);
    }

    // 5. The stash must be consumed (one-shot).
    const leftover = await page.evaluate(() => sessionStorage.getItem("postLoginReturnTo"));
    if (leftover !== null) {
      fail(`${name}: postLoginReturnTo was not cleared after replay (still ${JSON.stringify(leftover)})`);
    }

    if (pageErrors.length > 0) {
      fail(`${name}: uncaught page errors: ${pageErrors.join(" | ")}`);
    }
    console.log(`PASS: ${name} (${entryPath} -> ${page.url().replace(BASE_URL, "")}, ${expected.activeTabTestId} active)`);
  } finally {
    await context.close();
  }
}

async function main() {
  const executablePath = execSync("which chromium").toString().trim();
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  try {
    // Non-default tab deep link.
    await runScenario(browser, "non-default tab", "/wnoc/network", {
      path: "/wnoc/network",
      activeTabTestId: "tab-network",
    });
    // Bare /wnoc default-tab link.
    await runScenario(browser, "bare default tab", "/wnoc", {
      path: "/wnoc",
      activeTabTestId: "tab-intelligence",
    });
    // Bogus segment falls back to the default tab without erroring.
    await runScenario(browser, "bogus segment fallback", "/wnoc/bogus", {
      path: "/wnoc/bogus",
      activeTabTestId: "tab-intelligence",
    });
    console.log("All WNOC deep-link scenarios passed.");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
