/**
 * Read-only browser regression for stacked subscriber plan allocations.
 *
 * The subscriptions response is intercepted with deterministic display-only
 * fixtures. No subscription, order, line, or carrier records are written.
 *
 * Run with the development workflow active:
 *   npm run check:e2e-task800
 */
import { accessSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL || "http://localhost:5000";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ✓ ${message}`);
}

const base = {
  userId: "task800-display-fixture",
  planId: "task800-payg",
  status: "active",
  planName: "GLOBAL PAYG",
  planPrice: "10.00",
  planCurrency: "USD",
  generalDataAmount: 1,
  generalDataUnit: "GB",
  serviceType: "wireless",
  metadata: {},
  cancelledAt: null,
  billingCycleEnd: null,
  autoRenew: false,
};

const futureDate = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const pastDate = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const subscriptions = [
  { ...base, id: 8001, activatedAt: pastDate(3), createdAt: pastDate(3), expiresAt: futureDate(27) },
  { ...base, id: 8002, activatedAt: pastDate(2), createdAt: pastDate(2), expiresAt: futureDate(28), metadata: { topUp: true } },
  { ...base, id: 8003, activatedAt: pastDate(1), createdAt: pastDate(1), expiresAt: futureDate(29), metadata: { topUp: true } },
  { ...base, id: 7999, status: "cancelled", activatedAt: pastDate(60), createdAt: pastDate(60), expiresAt: pastDate(30), cancelledAt: pastDate(40), metadata: { topUp: true } },
];

async function main() {
  let executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (!executablePath) {
    for (const candidate of ["/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
      try {
        accessSync(candidate);
        executablePath = candidate;
        break;
      } catch {}
    }
  }
  if (!executablePath) {
    executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  }

  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const login = await context.request.post(`${BASE}/api/dev/test-login`, {
      data: { email: "demo-owner@oxio.local" },
    });
    assert(login.ok(), `development login succeeds (${login.status()})`);
    const loginUser = await login.json();

    const page = await context.newPage();
    // The seeded login account is intentionally an owner. Present it as a
    // subscriber to the client-side role gate while retaining the real,
    // authenticated development session for all server requests.
    await page.route("**/api/auth/user", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...loginUser, role: "user" }) }),
    );
    await page.route("**/api/v1/me/subscriptions", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(subscriptions) }),
    );
    await page.route("**/api/v1/me/usage/8001", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ dataUsed: 0.25, totalRecords: 1 }) }),
    );
    await page.route("**/api/v1/me/usage/8001/remaining", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        data: { used: 0.25, limit: 1, remaining: 0.75, unit: "GB", unlimited: false },
      }) }),
    );
    await page.goto(`${BASE}/me/plans`, { waitUntil: "domcontentloaded" });

    const stack = page.locator('[data-testid="plan-stack-task800-payg"]');
    await stack.waitFor({ state: "visible", timeout: 15_000 });
    assert((await page.locator('[data-testid^="plan-stack-"]').count()) === 1, "repeated plan instances render as one stack");
    assert((await page.locator('[data-testid="text-stack-summary-task800-payg"]').innerText()).includes("1 active · 2 queued · 3 GB total"), "summary reports active, queued, and aggregate data");
    assert((await page.locator('[data-testid="text-stack-usage-8001"]').innerText()).includes("0.25 GB used · 0.75 GB remaining"), "synchronized usage is separate from provisioned total");
    assert(!(await page.locator('[data-testid="row-subscription-8002"]').isVisible()), "allocation queue starts collapsed");

    await page.locator('[data-testid="stack-details-task800-payg"] summary').click();
    assert(await page.locator('[data-testid="row-subscription-8001"]').isVisible(), "active allocation appears first after expansion");
    assert((await page.locator('[data-testid="row-subscription-8002"]').innerText()).includes("Queue position 1"), "first queued allocation has an explicit queue position");
    assert((await page.locator('[data-testid="row-subscription-8003"]').innerText()).includes("Queue position 2"), "second queued allocation has an explicit queue position");
    assert((await page.locator('[data-testid="row-subscription-8002"]').innerText()).includes("Top-up"), "queued top-up keeps its label");

    const history = page.locator('[data-testid="subscription-history"]');
    assert(await history.isVisible(), "history section follows current stacks");
    assert(!(await page.locator('[data-testid="history-subscription-7999"]').isVisible()), "history starts collapsed");
    await history.locator("summary").click();
    assert(await page.locator('[data-testid="history-subscription-7999"]').isVisible(), "cancelled allocation remains available in history");

    const box = await stack.boundingBox();
    assert(!!box && box.width <= 390, `stack fits the 390px mobile viewport (${Math.round(box?.width || 0)}px)`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 1, `page has no horizontal mobile overflow (${overflow}px)`);
    console.log("\ntask800-ui: PASS");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});